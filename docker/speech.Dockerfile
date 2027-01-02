# The speech service, board-speech: Moondream's Parakeet Ultra behind GET /healthz and
# POST /v1/words, as a user that is not root. Build from the repository root:
#
#   docker build -f docker/speech.Dockerfile -t board-speech .
#
# compose/speech.yaml runs it; docs/running-a-server.md ("Speaking to Tilee") says how to switch it on. It
# builds with Docker's classic builder too, which the server has (no BuildKit there): nothing in it
# is BuildKit's alone, which e2e/scripts/dockerfiles.test.ts checks. It builds on amd64 and on arm64
# alike: every package is a wheel for both, fixed with its hashes in docker/speech/requirements.txt.
#
# The model's files are downloaded while the image is built, each from its repository at a fixed
# revision and checked against its SHA-256 (docker/speech/model.json, docker/embed/fetch_model.py); no
# account and no token is used. Its weights get a file of their own (docker/speech/split_weights.py).
# Then the model hears docker/speech/reference.wav: a build that understands anything but the sentence
# in it fails. The running container fetches nothing and has no way out (compose/speech.yaml).

# Python 3.13.18 on Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and
# arm64), read from Docker Hub for python:3.13.18-slim-trixie.
ARG PYTHON_IMAGE=python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

# ---------------------------------------------------------------- packages and the model's files
FROM ${PYTHON_IMAGE} AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1 PYTHONDONTWRITEBYTECODE=1
COPY docker/speech/requirements.txt /tmp/speech/requirements.txt
RUN python -m venv /opt/speech/venv \
 && /opt/speech/venv/bin/pip install --no-deps --require-hashes --only-binary=:all: -r /tmp/speech/requirements.txt \
 && /opt/speech/venv/bin/python -c "import sherpa_onnx, numpy"
COPY docker/embed/fetch_model.py docker/speech/model.json /tmp/speech/
RUN python -I /tmp/speech/fetch_model.py /tmp/speech/model.json /opt/speech/model
COPY docker/speech/split-requirements.txt docker/speech/split_weights.py /tmp/speech/
RUN python -m venv /tmp/split \
 && /tmp/split/bin/pip install --no-deps --require-hashes --only-binary=:all: -r /tmp/speech/split-requirements.txt \
 && /tmp/split/bin/python -I /tmp/speech/split_weights.py /opt/speech/model \
 && rm -rf /tmp/split
COPY docker/speech/backends.py docker/speech/server.py docker/speech/model.json docker/speech/ort.config docker/speech/reference.wav /opt/speech/app/
# The sentence is a synthetic voice's.
RUN SPEECH_MODEL_DIR=/opt/speech/model /opt/speech/venv/bin/python -I -B /opt/speech/app/server.py --self-test /opt/speech/app/reference.wav "Was steht heute auf meiner Liste?" \
 && /opt/speech/venv/bin/python -I -m compileall -q /opt/speech/app

# ---------------------------------------------------------------- the service
FROM ${PYTHON_IMAGE}
# A user of its own, without a home or a shell; no program in the image can gain rights.
RUN groupadd --gid 10001 speech \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin speech \
 && find / -xdev -type f -perm /6000 -exec chmod ug-s {} + \
 && rm -rf /var/lib/apt/lists/* /root/.cache
COPY --from=build /opt/speech /opt/speech
ENV SPEECH_MODEL_DIR=/opt/speech/model HOME=/tmp
USER 10001:10001
WORKDIR /tmp
# The port answers 503 while the model loads (a few seconds), 200 once it is ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["/opt/speech/venv/bin/python", "-I", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4)"]
# -I: no environment variable or folder of the user's changes what Python loads; -B: nothing is
# written (the root file system is read-only); -u: the log reaches `docker logs` line by line.
ENTRYPOINT ["/opt/speech/venv/bin/python", "-I", "-B", "-u", "/opt/speech/app/server.py"]
