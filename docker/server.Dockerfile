# The ready server's image: one program that sets a whole Tilee up on a machine with Docker and nothing
# else, and looks after it (scripts/server; docker/README.md, "The ready server"). It holds the
# release's compose files and scripts, and what they need: bash, the Docker command-line program with
# Compose, ip, curl, Python and a program that draws a link as a picture. The images of Tilee itself are
# not in it: it fetches those of its own release and checks their signature. Build it from the root of
# the repository:
#
#   docker build -f docker/server.Dockerfile -t board-server .
#
# To try it with images you built (board-hub, board-provisioner, board-workspace):
#
#   docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock -e TILEE_IMAGES=here board-server
#
# It builds with Docker's classic builder too, which e2e/scripts/dockerfiles.test.ts checks.

# The same as in provisioner.Dockerfile.
ARG DEBIAN_IMAGE=debian:13.8-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG DOCKER_CLI_IMAGE=docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439

FROM ${DOCKER_CLI_IMAGE} AS docker-cli

FROM ${DEBIAN_IMAGE}
ARG DOCKER_VERSION_FIXED=29.10.2
# From Debian's repository at build time, with its security updates.
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl iproute2 nano procps python3 qrencode; \
    rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
RUN set -eu; \
    docker --version | grep -q "^Docker version ${DOCKER_VERSION_FIXED}, "; \
    docker compose version
# What a checkout has at the same places, and only what running a server needs of it.
COPY package.json LICENSE NOTICE THIRD-PARTY-NOTICES.md .env.example compose*.yaml /opt/tilee/
COPY docker/Caddyfile docker/README.md /opt/tilee/docker/
COPY scripts/ /opt/tilee/scripts/
WORKDIR /opt/tilee
ENTRYPOINT ["/opt/tilee/scripts/server"]
