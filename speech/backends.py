"""What turns a sound into words, for server.py: the model, or for tests how long the sound was.

`model` is Moondream's Parakeet Ultra, NVIDIA's Parakeet TDT 0.6B v3 trained further (25 languages of
Europe, which it tells apart by itself), in the 8-bit build of the sherpa-onnx project, run by that
project's library on the processor alone.
"""

from __future__ import annotations

import json
import os
import time
import wave
from pathlib import Path

RATE = 16_000


class ModelBackend:
    def __init__(self, folder: Path) -> None:
        import sherpa_onnx

        spec = json.loads((Path(__file__).resolve().parent / "model.json").read_text())
        self.model = spec["name"]
        # Without the copies of its weights that ONNX Runtime would make for speed (ort.config), and with
        # the weights in a file of their own (split_weights.py), the model takes a third of the memory
        # and is as quick on the processors that were measured. Without a store of its own for what it
        # computes with (EnableCpuMemArena), it gives back what a phrase took, about 620 MB after a long
        # one, and is as quick.
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(folder / "encoder.int8.onnx"),
            decoder=str(folder / "decoder.int8.onnx"),
            joiner=str(folder / "joiner.int8.onnx"),
            tokens=str(folder / "tokens.txt"),
            model_type="nemo_transducer",
            num_threads=threads(),
            provider=f"cpu:{Path(__file__).resolve().parent / 'ort.config'}",
        )

    def words(self, sound: bytes) -> str:
        import numpy

        # In perfect silence, which no microphone gives, the model hears a letter.
        if not any(sound):
            return ""
        samples = numpy.frombuffer(sound, dtype="<i2").astype(numpy.float32) / 32768
        stream = self.recognizer.create_stream()
        stream.accept_waveform(RATE, samples)
        self.recognizer.decode_stream(stream)
        return stream.result.text.strip()


class LengthBackend:
    """For tests: `2.5 seconds`, and nothing for silence; each after SPEECH_TEST_DELAY_MS."""

    model = "length"

    def words(self, sound: bytes) -> str:
        time.sleep(int(os.environ.get("SPEECH_TEST_DELAY_MS", "0")) / 1000)
        return f"{len(sound) / 2 / RATE:.1f} seconds" if any(sound) else ""


def threads() -> int:
    """As many as the container may use: its limit of processors, 4 at the most."""
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()
        allowed = int(quota) / int(period)
    except (OSError, ValueError):
        allowed = os.cpu_count() or 1
    return max(1, min(4, round(allowed)))


def load(name: str, folder: Path) -> ModelBackend | LengthBackend:
    if name == "model":
        return ModelBackend(folder)
    if name == "length":
        return LengthBackend()
    raise ValueError(f'SPEECH_BACKEND must be "model" or "length", got "{name[:40]}"')


def recorded(path: Path) -> bytes:
    """The sound in a WAV file of the form that the service takes."""
    with wave.open(str(path), "rb") as file:
        if (file.getframerate(), file.getnchannels(), file.getsampwidth()) != (RATE, 1, 2):
            raise ValueError(f"{path.name}: 16-bit PCM with one channel and {RATE} samples a second is needed")
        return file.readframes(file.getnframes())
