#!/usr/bin/env python3
"""Moves the weights of the encoder in a model's folder into a file of their own, so that the running
service has them mapped from the disk: the system may drop them when memory is short, and reads them
again. In one file with the graph they would be copied into the service's memory, about 0.6 GB.
docker/speech.Dockerfile runs it while the image is built, with the packages of split-requirements.txt.

  python3 split_weights.py <folder>
"""

from __future__ import annotations

import sys
from pathlib import Path

import onnx

NAME = "encoder.int8"

graph = Path(sys.argv[1]) / f"{NAME}.onnx"
whole = onnx.load(graph)
graph.unlink()
onnx.save(whole, graph, save_as_external_data=True, all_tensors_to_one_file=True, location=f"{NAME}.weights")
# onnx makes it for its own user alone, and the service runs as another.
graph.with_suffix(".weights").chmod(0o644)
