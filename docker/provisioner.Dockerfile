# Provisioner image: Node, the Docker command-line program and bash at
# fixed versions, the repository's scripts/, and the provisioner (provisioner/). Build it from the
# repository root and from the same commit as the workspace image, so that its scripts fit the image
# they start:
#
#   docker build -f docker/provisioner.Dockerfile -t board-provisioner .
#
# scripts/up builds and starts it (scripts/start-provisioner) when .env sets PROVISIONER_SOCKET;
# docker/README.md, "The provisioner", says how it runs. It builds with Docker's classic builder,
# which the server has (no BuildKit there): nothing in it is BuildKit's alone, which
# runner/test/dockerfiles.test.ts checks. It never pulls an image at run time.

# Node 24.22.3 on Debian 13 (trixie), slim, as in hub.Dockerfile and workspace.Dockerfile. Its bash is
# Debian's, fixed by this digest; BASH_VERSION_FIXED below checks it.
ARG NODE_IMAGE=node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4
# The Docker command-line program, a static binary, from Docker's official image: the digest of the
# multi-platform index (amd64 and arm64 among others), read with
# `docker buildx imagetools inspect docker:28.5.2-cli`. It talks to any engine of API 1.24 or later.
ARG DOCKER_CLI_IMAGE=docker:28.5.2-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d
# As "packageManager" in package.json.
ARG PNPM_VERSION=10.33.4

FROM ${DOCKER_CLI_IMAGE} AS docker-cli

# ---------------------------------------------------------------- build the provisioner
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY hub/package.json hub/
COPY shell/package.json shell/
COPY runner/package.json runner/
COPY provisioner/package.json provisioner/
RUN pnpm install --frozen-lockfile --filter @tilee/provisioner...
COPY provisioner/ provisioner/
RUN pnpm --filter @tilee/provisioner build

# ---------------------------------------------------------------- the provisioner
FROM ${NODE_IMAGE}
ARG DOCKER_VERSION_FIXED=28.5.2
ARG BASH_VERSION_FIXED=5.2.37
ENV NODE_ENV=production
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
# The provisioner's user (4411) and the group of the hub's socket folder (4410); the
# Docker socket's group differs per machine and is added where the container starts
# (scripts/start-provisioner). The state folder and the token's folder are its own, mode 0700:
# Docker gives a new, empty volume mounted there the folder's owner and mode. What it needs at run
# time and nothing more: no npm, no corepack, no yarn, and no program that is setuid or setgid.
RUN set -eu; \
    docker --version | grep -q "^Docker version ${DOCKER_VERSION_FIXED}, "; \
    bash --version | head -n 1 | grep -q "version ${BASH_VERSION_FIXED}("; \
    groupadd --gid 4410 board-provision; \
    groupadd --gid 4411 provisioner; \
    useradd --uid 4411 --gid 4411 --groups board-provision --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin provisioner; \
    install -d -o 4411 -g 4411 -m 0700 /var/lib/board-provisioner /run/secrets; \
    install -d -o root -g root -m 0755 /run/board-provision /opt/board/scripts /opt/board-provisioner /opt/board-provisioner/docker-config; \
    rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*; \
    find / -xdev -perm /6000 -type f -exec chmod a-s {} +
COPY scripts/ /opt/board/scripts/
COPY provisioner/package.json /opt/board-provisioner/package.json
COPY --from=build /src/provisioner/dist /opt/board-provisioner/dist
RUN chmod 0755 /opt/board-provisioner/dist/main.js \
 && ln -s /opt/board-provisioner/dist/main.js /usr/local/bin/board-provisioner \
 && node --version | grep -qx 'v24.22.3'
# Only an image built for tests (--build-arg BOARD_TEST_BUILD=1, the real-Docker
# tests) has this mark, and only such a provisioner honours the settings that make the bounds on
# stopping a workspace (2 minutes after a start, 6 stops an hour) smaller. scripts/start-provisioner
# builds without it; the folder is root's and the root file system
# read-only, so nothing at run time can make one.
ARG BOARD_TEST_BUILD=
RUN if [ -n "${BOARD_TEST_BUILD}" ]; then printf '%s\n' 'built for tests (BOARD_TEST_BUILD): never run on a server' > /opt/board-provisioner/TEST-BUILD; fi
USER 4411:4411
WORKDIR /
# The base image's entrypoint is a shell script; the provisioner starts without one.
ENTRYPOINT []
CMD ["node", "/opt/board-provisioner/dist/main.js", "run"]
