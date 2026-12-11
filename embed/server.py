#!/usr/bin/env python3
"""The embedding service, `board-embed`.

  GET  /healthz    200 { "ok": true, "model", "dim": 768 } once the model is loaded, 503 before
  POST /v1/embed   { "task": "query" | "document", "texts": [1 to 16 texts] }, at most 512 KB:
                   200 { "model", "dim", "vectors", "truncated" }

Only Python's standard library, and for the model ONNX Runtime, tokenizers and numpy
(backends.py). It works on one request at a time; at most 32 others wait, a search request before
any document, and beyond that the answer is 503 `busy`. A request whose caller has gone while it
waited is dropped without being computed. It keeps nothing, and its log has no text and no vector:
for each request only the task, how many texts came, how long they were (characters and tokens),
whether one was cut, how long it waited and how long the answer took.

Settings: EMBED_BACKEND (`model`, the default, or `hash`), EMBED_PORT (8080), EMBED_MODEL_DIR
(/opt/embed/model). `python3 server.py --self-test` checks the model against reference.json and
exits; the image's build runs it.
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

MAX_BODY = 512 * 1024
MAX_TEXTS = 16
MAX_WAITING = 32
# Connections at once, the waiting ones included; more are closed at once. Only the hub can connect.
MAX_CONNECTIONS = MAX_WAITING + 8
# How long a caller may take to send its request (headers and body).
READ_TIMEOUT_S = 10
# What is read and dropped of a body that is too large, before the 413 (Handler.drain).
DRAIN_MAX = 2 * 1024 * 1024


def log(event: str, **fields) -> None:
    line = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}
    sys.stdout.write(json.dumps(line) + "\n")
    sys.stdout.flush()


class Gate:
    """One request at a time. Waiting ones go in order, search requests before documents."""

    def __init__(self, max_waiting: int) -> None:
        self.max_waiting = max_waiting
        self.cond = threading.Condition()
        self.busy = False
        self.queue: deque[tuple[object, bool]] = deque()

    def enter(self, query: bool, gone) -> bool | None:
        """True once it is this request's turn; False when too many wait; None when its caller went
        away while it waited (`gone()` is asked every 200 ms)."""
        with self.cond:
            if not self.busy and not self.queue:
                self.busy = True
                return True
            if len(self.queue) >= self.max_waiting:
                return False
            ticket = object()
            if query:
                # After the queries that wait already, before the first document.
                at = next((i for i, (_, q) in enumerate(self.queue) if not q), len(self.queue))
                self.queue.insert(at, (ticket, query))
            else:
                self.queue.append((ticket, query))
            while self.busy or self.queue[0][0] is not ticket:
                self.cond.wait(0.2)
                if gone():
                    self.queue.remove(next(entry for entry in self.queue if entry[0] is ticket))
                    self.cond.notify_all()
                    return None
            self.queue.popleft()
            self.busy = True
            return True

    def leave(self) -> None:
        with self.cond:
            self.busy = False
            self.cond.notify_all()

    @property
    def waiting(self) -> int:
        with self.cond:
            return len(self.queue)


class State:
    backend = None
    loading_error: str | None = None
    gate = Gate(MAX_WAITING)
    connections = threading.BoundedSemaphore(MAX_CONNECTIONS)


def peer_gone(sock: socket.socket) -> bool:
    """True when the caller closed its side: the socket is readable and has nothing more to read."""
    try:
        readable, _, _ = select.select([sock], [], [], 0)
        if not readable:
            return False
        return sock.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = "board-embed"
    sys_version = ""
    protocol_version = "HTTP/1.0"
    timeout = READ_TIMEOUT_S

    # The standard handler writes every request line and error to stderr; this one logs itself.
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass

    def send_json(self, status: int, body: dict) -> None:
        data = json.dumps(body, separators=(",", ":")).encode()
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

    def drain(self, length: int) -> None:
        """Reads and drops what the caller sends of a body that is too large, for at most a second and
        DRAIN_MAX bytes, so that it gets the 413 instead of a connection reset while it still writes."""
        left = min(length, DRAIN_MAX)
        try:
            self.connection.settimeout(1.0)
            while left > 0:
                chunk = self.rfile.read1(min(left, 65536))
                if not chunk:
                    break
                left -= len(chunk)
        except OSError:
            pass

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/healthz":
            return self.refuse(404, "not_found", "the paths are GET /healthz and POST /v1/embed")
        if State.backend is None:
            return self.send_json(503, {"ok": False, "error": {"code": "loading", "message": State.loading_error or "the model is loading"}})
        self.send_json(200, {"ok": True, "model": State.backend.model, "dim": backends.DIM})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/v1/embed":
            return self.refuse(404, "not_found", "the paths are GET /healthz and POST /v1/embed")
        started = time.monotonic()
        length = self.headers.get("Content-Length")
        if self.headers.get("Transfer-Encoding") or length is None or not length.isdigit():
            return self.refuse(400, "invalid_body", "send the body with a Content-Length")
        if int(length) > MAX_BODY:
            self.close_connection = True
            self.drain(int(length))
            return self.refuse(413, "too_large", f"the body may have at most {MAX_BODY} bytes")
        try:
            raw = self.rfile.read(int(length))
        except OSError:
            return
        if len(raw) != int(length):
            return
        body = parse(raw)
        if isinstance(body, str):
            return self.refuse(400, "invalid_body", body)
        task, texts = body
        if State.backend is None:
            return self.refuse(503, "loading", "the model is loading")
        turn = State.gate.enter(task == "query", lambda: peer_gone(self.connection))
        if turn is False:
            return self.refuse(503, "busy", f"{MAX_WAITING} requests wait already; try again later")
        if turn is None:
            log("gone", task=task, texts=len(texts))
            return
        waited = time.monotonic() - started
        try:
            if peer_gone(self.connection):
                log("gone", task=task, texts=len(texts))
                return
            results = State.backend.embed(task, texts)
        except Exception as error:  # noqa: BLE001  (whatever a text does, the service answers and stays)
            log("failed", task=task, texts=len(texts), error=type(error).__name__)
            return self.send_json(500, {"error": {"code": "failed", "message": "the model could not embed these texts"}})
        finally:
            State.gate.leave()
        vectors = [[float(f"{x:.7g}") for x in vector] for vector, _, _ in results]
        truncated = [cut for _, cut, _ in results]
        self.send_json(200, {"model": State.backend.model, "dim": backends.DIM, "vectors": vectors, "truncated": truncated})
        log(
            "embed",
            task=task,
            texts=len(texts),
            chars=[len(t) for t in texts],
            tokens=[n for _, _, n in results],
            truncated=sum(truncated),
            waited_ms=round(waited * 1000),
            ms=round((time.monotonic() - started) * 1000),
        )


def parse(raw: bytes) -> tuple[str, list[str]] | str:
    """The task and the texts of a request, or what is wrong with it."""
    try:
        body = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return "the body must be JSON in UTF-8"
    if not isinstance(body, dict) or set(body) - {"task", "texts"}:
        return 'expected { "task": "query" or "document", "texts": [1 to 16 texts] }'
    task, texts = body.get("task"), body.get("texts")
    if task not in ("query", "document"):
        return 'task must be "query" or "document"'
    if not isinstance(texts, list) or not 1 <= len(texts) <= MAX_TEXTS or not all(isinstance(t, str) for t in texts):
        return f"texts must be a list of 1 to {MAX_TEXTS} texts"
    return task, texts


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
        # Never a traceback: it could hold a part of a text.
        log("error", error=type(sys.exc_info()[1]).__name__)


class SlowHash(backends.HashBackend):
    """The hash backend, each text taking a while: for the service's own tests of its queue."""

    def __init__(self, delay_s: float) -> None:
        super().__init__()
        self.delay_s = delay_s

    def embed(self, task, texts):
        time.sleep(self.delay_s * len(texts))
        return super().embed(task, texts)


def load(name: str, model_dir: Path) -> None:
    started = time.monotonic()
    try:
        backend = backends.load(name, model_dir)
        # Test switches, for the hash backend only (runner/test/embed-service.test.ts).
        if name == "hash":
            time.sleep(int(os.environ.get("EMBED_TEST_LOAD_DELAY_MS", "0") or 0) / 1000)
            delay = int(os.environ.get("EMBED_TEST_DELAY_MS", "0") or 0)
            if delay > 0:
                backend = SlowHash(delay / 1000)
        if isinstance(backend, backends.ModelBackend) and backends.self_test(backend) < 0.999:
            raise RuntimeError("the model's vectors differ from the reference")
    except Exception as error:  # noqa: BLE001
        State.loading_error = f"the model did not load: {type(error).__name__}"
        log("load-failed", error=type(error).__name__, detail=str(error)[:300])
        return
    State.backend = backend
    log("ready", model=backend.model, threads=getattr(backend, "threads", 1), max_tokens=backend.max_tokens, ms=round((time.monotonic() - started) * 1000))


def main() -> None:
    name = os.environ.get("EMBED_BACKEND", "").strip() or "model"
    model_dir = Path(os.environ.get("EMBED_MODEL_DIR", "/opt/embed/model"))
    if "--self-test" in sys.argv:
        backend = backends.ModelBackend(model_dir)
        ok = backends.self_test(backend) >= 0.9999
        sys.exit(0 if ok else 1)
    port = int(os.environ.get("EMBED_PORT", "8080"))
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
