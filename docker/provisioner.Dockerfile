# Provisioner image: the provisioner (crates/provisioner), the Docker command-line program and bash at
# fixed versions, and the repository's scripts/. Build it from the repository root and from the same
# commit as the workspace image, so that its scripts fit the image they start:
#
#   docker build -f docker/provisioner.Dockerfile -t board-provisioner .
#
# scripts/up builds and starts it (scripts/start-provisioner) when .env sets PROVISIONER_SOCKET;
# docs/running-a-server.md, "The provisioner", says how it runs. It builds with Docker's classic builder,
# which the server has (no BuildKit there): nothing in it is BuildKit's alone, which
# e2e/scripts/dockerfiles.test.ts checks. It never pulls an image at run time.

# Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and arm64), read with
# `docker buildx imagetools inspect debian:13.8-slim`. Its bash is fixed by this digest, and
# BASH_VERSION_FIXED below checks it.
ARG DEBIAN_IMAGE=debian:13.8-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# The Docker command-line program, a static binary, from Docker's official image: the digest of the
# multi-platform index (amd64 and arm64 among others), read with
# `docker buildx imagetools inspect docker:29.10.2-cli`. It talks to any engine of API 1.24 or later.
ARG DOCKER_CLI_IMAGE=docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439
# Rust 1.97.0 on the same Debian, as in hub.Dockerfile (rust-toolchain.toml has the same version).
ARG RUST_IMAGE=rust:1.97.0-slim-trixie@sha256:686a437ead83701e8f871e66e838c3ec55f46b5fc235b025756396ac823bdc51

FROM ${DOCKER_CLI_IMAGE} AS docker-cli

# ---------------------------------------------------------------- build the provisioner
# As in hub.Dockerfile, the libraries of others first (docker/rust.sh).
FROM ${RUST_IMAGE} AS outline
WORKDIR /src
COPY Cargo.toml Cargo.lock docker/rust.sh ./
COPY crates/ crates/
RUN sh rust.sh outline /outline

FROM ${RUST_IMAGE} AS build
WORKDIR /src
COPY --from=outline /outline/ ./
RUN sh rust.sh libraries tilee-provisioner
COPY crates/ crates/
RUN sh rust.sh programs tilee-provisioner

# ---------------------------------------------------------------- the provisioner
FROM ${DEBIAN_IMAGE}
ARG DOCKER_VERSION_FIXED=29.10.2
ARG BASH_VERSION_FIXED=5.2.37
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
# The provisioner's user (4411) and the group of the hub's socket folder (4410); the
# Docker socket's group differs per machine and is added where the container starts
# (scripts/start-provisioner). The state folder and the token's folder are its own, mode 0700:
# Docker gives a new, empty volume mounted there the folder's owner and mode. No program in it is
# setuid or setgid.
RUN set -eu; \
    docker --version | grep -q "^Docker version ${DOCKER_VERSION_FIXED}, "; \
    bash --version | head -n 1 | grep -q "version ${BASH_VERSION_FIXED}("; \
    groupadd --gid 4410 board-provision; \
    groupadd --gid 4411 provisioner; \
    useradd --uid 4411 --gid 4411 --groups board-provision --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin provisioner; \
    install -d -o 4411 -g 4411 -m 0700 /var/lib/board-provisioner /run/secrets; \
    install -d -o root -g root -m 0755 /run/board-provision /opt/board/scripts /opt/board-provisioner /opt/board-provisioner/docker-config; \
    find / -xdev -perm /6000 -type f -exec chmod a-s {} +
COPY scripts/ /opt/board/scripts/
COPY --from=build /src/target/release/tilee-provisioner /usr/local/bin/board-provisioner
# Only an image built for tests (--build-arg BOARD_TEST_BUILD=1, the real-Docker
# tests) has this mark, and only such a provisioner honours the settings that make the bounds on
# stopping a workspace (2 minutes after a start, 6 stops an hour) smaller. scripts/start-provisioner
# builds without it; the folder is root's and the root file system
# read-only, so nothing at run time can make one.
ARG BOARD_TEST_BUILD=
RUN if [ -n "${BOARD_TEST_BUILD}" ]; then printf '%s\n' 'built for tests (BOARD_TEST_BUILD): never run on a server' > /opt/board-provisioner/TEST-BUILD; fi
USER 4411:4411
WORKDIR /
CMD ["board-provisioner", "run"]
