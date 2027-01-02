#!/usr/bin/env python3
"""The speech service, `board-speech`: turns what somebody said into words.

  GET  /healthz    200 { "ok": true, "model" } once the model is loaded, 503 before
  POST /v1/words   the sound itself: 16-bit PCM, little-endian, 16,000 samples a second, one
                   channel, 0.1 to 30 seconds of it: 200 { "model", "text" }

The language is found by the model. Only Python's standard library, and for the model sherpa-onnx
and numpy (backends.py). It works on one request at a time; at most 16 others wait in their order,
and beyond that the answer is 503 `busy`. A request whose caller has gone while it waited is dropped.
It keeps nothing, and its log has neither sound nor words: for each request only how long the sound
was, how long it waited and how long the answer took.

Settings: SPEECH_BACKEND (`model`, the default, or `length` for tests, which answers with how long
the sound was), SPEECH_PORT (8080), SPEECH_MODEL_DIR (/opt/speech/model). `python3 server.py
--self-test <file.wav> <words>` checks the model on a recording and exits; the image's build runs it.
"""

from __future__ import annotations

import json
import os
import select
import socket
import sys
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backends  # noqa: E402

BYTES_A_SECOND = backends.RATE * 2
MIN_BODY = BYTES_A_SECOND // 10
MAX_BODY = BYTES_A_SECOND * 30
MAX_WAITING = 16
# Connections at once, the waiting ones included; more are closed at once. Only the hub can connect.
MAX_CONNECTIONS = MAX_WAITING + 8
# How long a caller may take to send its request (headers and body).
READ_TIMEOUT_S = 10
PATHS = "the paths are GET /healthz and POST /v1/words"


def log(event: str, **fields) -> None:
    line = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}
    sys.stdout.write(json.dumps(line) + "\n")
    sys.stdout.flush()


class Gate:
    """One request at a time, the others in their order."""

    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.busy = False
        self.queue: deque[object] = deque()

    def enter(self, gone) -> bool | None:
        """True once it is this request's turn; False when too many wait; None when its caller went
        away while it waited (`gone()` is asked every 200 ms)."""
        with self.cond:
            if len(self.queue) >= MAX_WAITING:
                return False
            ticket = object()
            self.queue.append(ticket)
            while self.busy or self.queue[0] is not ticket:
                self.cond.wait(0.2)
                if gone():
                    self.queue.remove(ticket)
                    self.cond.notify_all()
                    return None
            self.queue.popleft()
            self.busy = True
            return True

    def leave(self) -> None:
        with self.cond:
            self.busy = False
            self.cond.notify_all()


class State:
    backend = None
    loading_error: str | None = None
    gate = Gate()
    connections = threading.BoundedSemaphore(MAX_CONNECTIONS)


def peer_gone(sock: socket.socket) -> bool:
    """True when the caller closed its side: the socket is readable and has nothing more to read."""
    try:
        readable, _, _ = select.select([sock], [], [], 0)
        return bool(readable) and sock.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = "board-speech"
    sys_version = ""
    protocol_version = "HTTP/1.0"
    timeout = READ_TIMEOUT_S

    # The standard handler writes every request line and error to stderr; this one logs itself.
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass

    def send_json(self, status: int, body: dict) -> None:
        data = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass

    def refuse(self, status: int, code: str, message: str) -> None:
        log("refused", status=status, code=code)
        self.send_json(status, {"error": {"code": code, "message": message}})

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/healthz":
            return self.refuse(404, "not_found", PATHS)
        if State.backend is None:
            return self.send_json(503, {"ok": False, "error": {"code": "loading", "message": State.loading_error or "the model is loading"}})
        self.send_json(200, {"ok": True, "model": State.backend.model})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/v1/words":
            return self.refuse(404, "not_found", PATHS)
        started = time.monotonic()
        length = self.headers.get("Content-Length")
        if self.headers.get("Transfer-Encoding") or length is None or not length.isdigit():
            return self.refuse(400, "invalid_body", "send the sound with a Content-Length")
        size = int(length)
        if size > MAX_BODY:
            return self.refuse(413, "too_large", "the sound may be 30 seconds long at most")
        if size < MIN_BODY or size % 2:
            return self.refuse(400, "invalid_body", "the sound is 16-bit PCM of a tenth of a second at least")
        try:
            sound = self.rfile.read(size)
        except OSError:
            return
        if len(sound) != size:
            return
        if State.backend is None:
            return self.refuse(503, "loading", "the model is loading")
        seconds = round(size / BYTES_A_SECOND, 1)
        turn = State.gate.enter(lambda: peer_gone(self.connection))
        if turn is False:
            return self.refuse(503, "busy", f"{MAX_WAITING} requests wait already; try again later")
        if turn is None:
            return log("gone", seconds=seconds)
        waited = time.monotonic() - started
        try:
            text = State.backend.words(sound)
        except Exception as error:  # noqa: BLE001  (whatever a sound does, the service answers and stays)
            log("failed", seconds=seconds, error=type(error).__name__)
            return self.send_json(500, {"error": {"code": "failed", "message": "the model could not read this sound"}})
        finally:
            State.gate.leave()
        self.send_json(200, {"model": State.backend.model, "text": text})
        log("words", seconds=seconds, waited_ms=round(waited * 1000), ms=round((time.monotonic() - started) * 1000))


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def process_request(self, request, client_address) -> None:
        # At most MAX_CONNECTIONS at once; one more is closed without an answer.
        if not State.connections.acquire(blocking=False):
            log("refused", status=0, code="connections")
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            State.connections.release()

    def handle_error(self, request, client_address) -> None:
        # Never a traceback: it could hold a part of what was said.
        log("error", error=type(sys.exc_info()[1]).__name__)


def load(name: str, model_dir: Path) -> None:
    started = time.monotonic()
    try:
        backend = backends.load(name, model_dir)
        # The first sound takes longer than those after it. Nobody waits for this one.
        backend.words(bytes(BYTES_A_SECOND))
    except Exception as error:  # noqa: BLE001
        State.loading_error = f"the model did not load: {type(error).__name__}"
        return log("load-failed", error=type(error).__name__, detail=str(error)[:300])
    State.backend = backend
    log("ready", model=backend.model, ms=round((time.monotonic() - started) * 1000))


def main() -> None:
    name = os.environ.get("SPEECH_BACKEND", "").strip() or "model"
    model_dir = Path(os.environ.get("SPEECH_MODEL_DIR", "/opt/speech/model"))
    if "--self-test" in sys.argv:
        recording, words = sys.argv[sys.argv.index("--self-test") + 1 :]
        heard = backends.load("model", model_dir).words(backends.recorded(Path(recording)))
        print(heard)
        sys.exit(0 if heard == words else 1)
    port = int(os.environ.get("SPEECH_PORT", "8080"))
    server = Server(("0.0.0.0", port), Handler)
    log("start", backend=name, port=server.server_address[1])
    # The port answers at once (503 loading) while the model loads in the background.
    threading.Thread(target=load, args=(name, model_dir), daemon=True).start()
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
