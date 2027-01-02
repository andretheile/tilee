#!/usr/bin/env python3
"""Downloads the model's files that model.json names into a folder, each from its repository at its
fixed revision, and checks each against its size and SHA-256.
docker/embed.Dockerfile and docker/speech.Dockerfile run it while the images are built; the running
services fetch nothing.

  python3 fetch_model.py <model.json> <folder>

Only the standard library, and no account: the files are public, and no token is ever sent (any
HF_TOKEN in the environment is ignored). A file already in the folder with the right sum is kept.
Exits with 1, and leaves no half file, when a download fails or a sum differs.
"""

from __future__ import annotations

import hashlib
import json
import sys
import time
import urllib.request
from pathlib import Path

BASE = "https://huggingface.co"
CHUNK = 1024 * 1024


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(CHUNK):
            digest.update(block)
    return digest.hexdigest()


def fetch(url: str, target: Path, size: int, expected: str) -> None:
    partial = target.with_name(target.name + ".part")
    for attempt in range(1, 4):
        digest = hashlib.sha256()
        got = 0
        try:
            # A plain request: no Authorization, a neutral User-Agent, redirects followed.
            request = urllib.request.Request(url, headers={"User-Agent": "board-embed-build"})
            with urllib.request.urlopen(request, timeout=60) as response, partial.open("wb") as out:
                while block := response.read(CHUNK):
                    out.write(block)
                    digest.update(block)
                    got += len(block)
        except OSError as error:
            print(f"{target.name}: attempt {attempt} failed ({type(error).__name__}: {error})", flush=True)
            partial.unlink(missing_ok=True)
            time.sleep(5 * attempt)
            continue
        if got != size or digest.hexdigest() != expected:
            partial.unlink(missing_ok=True)
            raise SystemExit(f"{target.name}: got {got} bytes with SHA-256 {digest.hexdigest()}, expected {size} bytes with {expected}")
        partial.rename(target)
        return
    raise SystemExit(f"{target.name}: could not be downloaded from {url}")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    spec = json.loads(Path(sys.argv[1]).read_text())
    folder = Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    for entry in spec["files"]:
        target = folder / entry["save"]
        if target.exists() and target.stat().st_size == entry["size"] and sha256(target) == entry["sha256"]:
            print(f"{target.name}: present", flush=True)
            continue
        url = f"{BASE}/{entry['repo']}/resolve/{entry['revision']}/{entry['path']}"
        started = time.monotonic()
        fetch(url, target, entry["size"], entry["sha256"])
        print(f"{target.name}: {entry['size']} bytes from {entry['repo']}@{entry['revision'][:12]}, checked, in {time.monotonic() - started:.0f} s", flush=True)


if __name__ == "__main__":
    main()
