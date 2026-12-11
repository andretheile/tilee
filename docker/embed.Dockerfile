# The embedding service, board-embed: Google's EmbeddingGemma 2, text
# only, behind GET /healthz and POST /v1/embed, as a user that is not root. Build from the
# repository root:
#
#   docker build -f docker/embed.Dockerfile -t board-embed .
#
# compose.embed.yaml runs it; docker/README.md ("Finding widgets by meaning") says how to switch it
# on. It builds with Docker's classic builder too, which the server has (no BuildKit there): nothing
# in it is BuildKit's alone, which runner/test/dockerfiles.test.ts checks. It builds on amd64 and on
# arm64 alike: every package is a wheel for both, fixed with its hashes in embed/requirements.txt.
#
# The model's files are downloaded while the image is built, each from its repository at a fixed
# revision and checked against its SHA-256 (embed/model.json, embed/fetch_model.py); no account and
# no token is used. Then the model is run on the model card's own example and compared with the
# vectors of Google's checkpoint (embed/reference.json): a build whose vectors differ fails. The
# running container fetches nothing and has no way out (compose.embed.yaml).

# Python 3.13.18 on Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and
# arm64), read from Docker Hub for python:3.13.18-slim-trixie.
ARG PYTHON_IMAGE=python:3.13.18-slim-trixie@sha256:7249d5587b78209a006dc4a3b5340678f84ea729239193aa559962cd8c1fce50

# ---------------------------------------------------------------- packages and the model's files
FROM ${PYTHON_IMAGE} AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1 PYTHONDONTWRITEBYTECODE=1
COPY embed/requirements.txt /tmp/embed/requirements.txt
RUN python -m venv /opt/embed/venv \
 && /opt/embed/venv/bin/pip install --no-deps --require-hashes --only-binary=:all: -r /tmp/embed/requirements.txt \
 && /opt/embed/venv/bin/python -c "import onnxruntime, numpy, tokenizers"
COPY embed/fetch_model.py embed/model.json /tmp/embed/
RUN python -I /tmp/embed/fetch_model.py /tmp/embed/model.json /opt/embed/model
COPY embed/backends.py embed/server.py embed/model.json embed/reference.json /opt/embed/app/
# The model's vectors for the model card's example must be those of Google's checkpoint.
RUN EMBED_MODEL_DIR=/opt/embed/model /opt/embed/venv/bin/python -I -B /opt/embed/app/server.py --self-test \
 && /opt/embed/venv/bin/python -I -m compileall -q /opt/embed/app

# ---------------------------------------------------------------- the service
FROM ${PYTHON_IMAGE}
# A user of its own, without a home or a shell; no program in the image can gain rights.
RUN groupadd --gid 10001 embed \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin embed \
 && find / -xdev -type f -perm /6000 -exec chmod ug-s {} + \
 && rm -rf /var/lib/apt/lists/* /root/.cache
COPY --from=build /opt/embed /opt/embed
ENV EMBED_MODEL_DIR=/opt/embed/model HOME=/tmp
USER 10001:10001
WORKDIR /tmp
# The port answers 503 while the model loads (a few seconds), 200 once it is ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["/opt/embed/venv/bin/python", "-I", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4)"]
# -I: no environment variable or folder of the user's changes what Python loads; -B: nothing is
# written (the root file system is read-only); -u: the log reaches `docker logs` line by line.
ENTRYPOINT ["/opt/embed/venv/bin/python", "-I", "-B", "-u", "/opt/embed/app/server.py"]
