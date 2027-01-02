# The embedding service, board-embed: Google's EmbeddingGemma 2, text
# only, behind GET /healthz and POST /v1/embed (crates/embed), as a user that is not root. Build from the
# repository root:
#
#   docker build -f docker/embed.Dockerfile -t board-embed .
#
# compose/embed.yaml runs it; docs/running-a-server.md ("Finding widgets by meaning") says how to switch it
# on. It builds with Docker's classic builder too, which the server has (no BuildKit there): nothing
# in it is BuildKit's alone, which e2e/scripts/dockerfiles.test.ts checks. It builds on amd64 and on
# arm64 alike.
#
# The model's files are downloaded while the image is built, each from its repository at a fixed
# revision and checked against its SHA-256 (docker/embed/model.json, docker/embed/fetch_model.py); no
# account and no token is used. The ONNX Runtime, which computes the model, is Microsoft's own build of
# it, taken out of their package for Python (docker/embed/requirements.txt). Then the model is run on the
# model card's own example and compared with the vectors of Google's checkpoint
# (docker/embed/reference.json): a build whose vectors differ fails. The running container fetches nothing
# and has no way out (compose/embed.yaml).

# Debian 13 (trixie), slim, the same as in hub.Dockerfile.
ARG DEBIAN_IMAGE=debian:13.8-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# Rust 1.97.0, the version of rust-toolchain.toml, on the same Debian.
# The digest of the multi-platform index of rust:1.97.0-slim-trixie.
ARG RUST_IMAGE=rust:1.97.0-slim-trixie@sha256:686a437ead83701e8f871e66e838c3ec55f46b5fc235b025756396ac823bdc51
# Python 3.13.18 on the same Debian, which only fetches and is not in the image: the digest of the
# multi-platform index (amd64 and arm64), read from Docker Hub for python:3.13.18-slim-trixie.
ARG PYTHON_IMAGE=python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

# ---------------------------------------------------------------- the model's files and what computes them
FROM ${PYTHON_IMAGE} AS model
COPY docker/embed/requirements.txt docker/embed/fetch_model.py docker/embed/model.json /tmp/embed/
RUN pip install --no-cache-dir --disable-pip-version-check --no-input --root-user-action=ignore \
      --no-deps --require-hashes --only-binary=:all: --target /tmp/packages -r /tmp/embed/requirements.txt \
 && install -D -m 0644 /tmp/packages/onnxruntime/capi/libonnxruntime.so.* /opt/embed/lib/libonnxruntime.so \
 && install -D -m 0644 /tmp/packages/onnxruntime/ThirdPartyNotices.txt /tmp/packages/onnxruntime/LICENSE /opt/embed/lib/ \
 && rm -rf /tmp/packages
RUN python -I /tmp/embed/fetch_model.py /tmp/embed/model.json /opt/embed/model

# ---------------------------------------------------------------- the program
# As in hub.Dockerfile, the libraries of others first (docker/rust.sh).
FROM ${RUST_IMAGE} AS outline
WORKDIR /src
COPY Cargo.toml Cargo.lock docker/rust.sh ./
COPY crates/ crates/
RUN sh rust.sh outline /outline

FROM ${RUST_IMAGE} AS program
WORKDIR /src
COPY --from=outline /outline/ ./
RUN sh rust.sh libraries tilee-embed
COPY crates/ crates/
COPY docker/embed/ docker/embed/
RUN sh rust.sh programs tilee-embed

# ---------------------------------------------------------------- the service
FROM ${DEBIAN_IMAGE}
# A user of its own, without a home or a shell; no program in the image can gain rights.
RUN groupadd --gid 10001 embed \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin embed \
 && find / -xdev -type f -perm /6000 -exec chmod ug-s {} +
COPY --from=model /opt/embed /opt/embed
COPY --from=program /src/target/release/tilee-embed /usr/local/bin/
USER 10001:10001
WORKDIR /tmp
# The model's vectors for the model card's example must be those of Google's checkpoint.
RUN tilee-embed --check
# The port answers 503 while the model loads (a second or two), 200 once it is ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["tilee-embed", "healthy"]
CMD ["tilee-embed"]
