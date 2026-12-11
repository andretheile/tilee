"""The two ways the embedding service makes vectors.

`HashBackend` makes them from a hash of the words, without a model and the same every time; it is for
tests and development and needs nothing beyond Python's standard library. `ModelBackend` runs
EmbeddingGemma 2, text only, with ONNX Runtime: the 8-bit build of the model's text part
(model.json says which files, from where, and their checksums; the self-test against reference.json
shows that its vectors are those of Google's own checkpoint). Neither keeps anything between calls.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import time
from pathlib import Path

DIM = 768
# The most tokens of one text the service takes, the model's instruction included; a longer text is
# cut there and marked (`truncated`). The model itself takes 8,192, but time and memory grow faster
# than the length on a CPU: 2,048 tokens take about 8 s on two threads, and the hub's parts of a
# widget are about 1,000 (hub/src/embed-text.ts).
MAX_TOKENS = 2048
# The model's own instructions (its config_sentence_transformers.json, prompts "SearchQuery" and
# "Document"). A document's text comes from the hub as `title: <title> | text: <content>`, the
# model's form for a document with a title, so the service adds nothing to it; a document without
# that form gets `title: none | text: `, as the model card says.
QUERY_PREFIX = "task: search result | query: "
DOCUMENT_PREFIX = "title: none | text: "
TITLED = re.compile(r"title: [^\n|]{1,200} \| text: ")

HERE = Path(__file__).resolve().parent


def clean(text: str) -> str:
    """The text with lone surrogates replaced, so that every text can be encoded as UTF-8."""
    return text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def unit(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vector))
    if norm == 0 or not math.isfinite(norm):
        out = [0.0] * len(vector)
        out[0] = 1.0
        return out
    return [x / norm for x in vector]


class HashBackend:
    """Words hashed into 768 numbers (EMBED_BACKEND=hash). The same words give the same vector, for a
    query and for a document alike; texts that share words have a high cosine."""

    model = "hash"

    def __init__(self) -> None:
        self.max_tokens = MAX_TOKENS

    def embed(self, task: str, texts: list[str]) -> list[tuple[list[float], bool, int]]:
        out = []
        for text in texts:
            words = re.findall(r"\w+", clean(text).lower())
            truncated = len(words) > self.max_tokens
            vector = [0.0] * DIM
            for word in words[: self.max_tokens]:
                # The first 8 bytes of SHA-256, little-endian: the hub's tests make the same (hub/test/embed-stand-in.ts).
                h = int.from_bytes(hashlib.sha256(word.encode("utf-8")).digest()[:8], "little")
                vector[h % DIM] += 1.0 if (h >> 63) & 1 else -1.0
            out.append((unit(vector), truncated, min(len(words), self.max_tokens)))
        return out


def cpu_threads() -> int:
    """How many threads to compute with: the container's CPU limit (cgroup v2 `cpu.max`), else the
    machine's processors. More threads than the limit only wait for each other."""
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()[:2]
        if quota != "max":
            return max(1, int(int(quota) / int(period)))
    except (OSError, ValueError):
        pass
    return max(1, min(os.cpu_count() or 1, 8))


class ModelBackend:
    """EmbeddingGemma 2, text only, with ONNX Runtime on the CPU, one text at a time."""

    def __init__(self, model_dir: Path, threads: int | None = None) -> None:
        import numpy as np  # noqa: F401  (only the model needs these; the hash backend does not)
        import onnxruntime as ort
        from tokenizers import Tokenizer

        spec = json.loads((HERE / "model.json").read_text())
        self.model = spec["name"]
        self.max_tokens = MAX_TOKENS
        self.tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        self.tokenizer.no_padding()
        self.tokenizer.enable_truncation(max_length=MAX_TOKENS)
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads or cpu_threads()
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        # No memory arena: what a long text needed is given back after it, so that the service holds
        # little between requests (about 0.35 GB instead of what its longest text took).
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
        options.log_severity_level = 3
        self.session = ort.InferenceSession(str(model_dir / spec["onnx"]), sess_options=options, providers=["CPUExecutionProvider"])
        self.threads = options.intra_op_num_threads

    def embed(self, task: str, texts: list[str]) -> list[tuple[list[float], bool, int]]:
        import numpy as np

        out = []
        for text in texts:
            text = clean(text)
            if task == "query":
                text = QUERY_PREFIX + text
            elif task == "document" and not TITLED.match(text):
                text = DOCUMENT_PREFIX + text
            # A document that carries its title already (the hub's documentText): the text as it is.
            encoding = self.tokenizer.encode(text)
            ids = np.asarray([encoding.ids], dtype=np.int64)
            none = np.zeros((0, 512), dtype=np.float32)
            (vectors,) = self.session.run(
                ["sentence_embedding"],
                {"input_ids": ids, "attention_mask": np.ones_like(ids), "image_features": none, "video_features": none, "audio_features": none},
            )
            vector = np.asarray(vectors[0], dtype=np.float64)
            norm = float(np.linalg.norm(vector))
            if not math.isfinite(norm) or norm == 0:
                raise ValueError("the model gave no usable vector")
            out.append(((vector / norm).tolist(), len(encoding.overflowing) > 0, len(encoding.ids)))
        return out


def load(name: str, model_dir: Path) -> HashBackend | ModelBackend:
    if name == "hash":
        return HashBackend()
    if name == "model":
        return ModelBackend(model_dir)
    raise SystemExit(f'EMBED_BACKEND must be "model" or "hash", not {name!r}')


def self_test(backend: ModelBackend) -> float:
    """The model card's own example against the vectors of Google's checkpoint (reference.json):
    the smaller cosine of the two. Run when the image is built and by the container test."""
    reference = json.loads((HERE / "reference.json").read_text())
    started = time.monotonic()
    (query, _, _), = backend.embed("query", [reference["query"]["text"]])
    (document, _, _), = backend.embed("document", [reference["document"]["text"]])
    cosines = [sum(a * b for a, b in zip(got, reference[key]["vector"])) for key, got in (("query", query), ("document", document))]
    print(json.dumps({"event": "self-test", "cosines": [round(c, 6) for c in cosines], "ms": round((time.monotonic() - started) * 1000)}), flush=True)
    return min(cosines)
