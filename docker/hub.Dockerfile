# Hub image: the hub with the built page, as a user without rights, with its data in the volume at
# /data. Build from the repository root:
#
#   docker build -f docker/hub.Dockerfile -t board-hub .
#   docker build -f docker/hub.Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t board-hub .
#
# It builds with Docker's classic builder too, which the server has (no BuildKit there): nothing in
# it is BuildKit's alone, which e2e/scripts/dockerfiles.test.ts checks.
#
# compose.yaml runs it in server mode. The admin CLI runs inside the container:
#   docker exec board-hub tilee-hub admin <command>
#
# The base images are fixed by digest and pnpm by version;
# "Raising a version" in docker/README.md says how to change them. What the programs are made of is
# fixed by Cargo.lock, and what the page is by pnpm-lock.yaml.

# Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and arm64), read with
# `docker buildx imagetools inspect debian:13.8-slim`. The same as in provisioner.Dockerfile.
ARG DEBIAN_IMAGE=debian:13.8-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# Rust 1.97.0, the version of rust-toolchain.toml, on the same Debian.
# The digest of the multi-platform index of rust:1.97.0-slim-trixie.
ARG RUST_IMAGE=rust:1.97.0-slim-trixie@sha256:686a437ead83701e8f871e66e838c3ec55f46b5fc235b025756396ac823bdc51
# Node 24.22.3 on the same Debian, which builds the page and is not in the image: the digest of the
# multi-platform index, the same as in workspace.Dockerfile.
ARG NODE_IMAGE=node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4
# As "packageManager" in package.json.
ARG PNPM_VERSION=10.33.4

# ---------------------------------------------------------------- the programs
# Without rust-toolchain.toml, which would have rustup fetch the tools for development too.
FROM ${RUST_IMAGE} AS programs
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
# A compiler takes up to 1 GB, and other people's workspaces may run beside this: so no more of them at once
# than there are GB free, or processors.
RUN free="$(awk '/^MemAvailable:/ {print int($2 / 1000000)}' /proc/meminfo)"; jobs="$(nproc)"; \
    if [ "$free" -lt "$jobs" ]; then jobs="$free"; fi; \
    if [ "$jobs" -lt 1 ]; then jobs=1; fi; \
    cargo build --release --locked --jobs "$jobs" --package tilee-hub --package tilee-pictures

# ---------------------------------------------------------------- the page
FROM ${NODE_IMAGE} AS page
ARG PNPM_VERSION
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY shell/package.json shell/
COPY rules/package.json rules/
RUN pnpm install --frozen-lockfile --filter @tilee/shell...
COPY rules/ rules/
COPY shell/ shell/
RUN pnpm --filter @tilee/shell build

# ---------------------------------------------------------------- the hub
FROM ${DEBIAN_IMAGE}
# The commit the image is built from, which /api/health names: --build-arg REVISION=$(git rev-parse
# HEAD). Left out, the hub names none.
ARG REVISION=
# The release this is (v0.6.0), which only .github/workflows/release.yml sets, and the repository it is
# built from, an https address: whoever builds from changed code names theirs, and the hub then says
# that it is a changed build (docs/between-servers.md).
ARG BUILD_RELEASE=
ARG BUILD_SOURCE=
ENV HOST=0.0.0.0 \
    PORT=4400 \
    WIDGET_PORT=4401 \
    DATA_DIR=/data \
    SHELL_DIST_DIR=/usr/share/tilee/page \
    GALLERY_DIR=/usr/share/tilee/gallery \
    REVISION=${REVISION} \
    BUILD_RELEASE=${BUILD_RELEASE} \
    BUILD_SOURCE=${BUILD_SOURCE}
# The hub's user is 1000, whose the data is. The folder of the provisioner's socket is its own; the group
# board-provision (gid 4410, which the provisioner's process is in) may enter it, and its setgid bit gives
# the socket that group; a new volume board-provision mounted here takes all of this over. The hub makes
# the socket mode 660. Its user is in the group too, so that it can give the socket the folder's group
# should the volume have lost the setgid bit. No program here is setuid or setgid.
RUN set -eu; \
    groupadd --gid 4410 board-provision; \
    groupadd --gid 1000 hub; \
    useradd --uid 1000 --gid 1000 --groups board-provision --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin hub; \
    install -d -o hub -g hub -m 0755 /data; \
    install -d -o hub -g board-provision -m 2750 /run/board-provision; \
    find / -xdev -perm /6000 -type f -exec chmod a-s {} +
COPY --from=programs /src/target/release/tilee-hub /src/target/release/tilee-picture /usr/local/bin/
COPY --from=page /src/shell/dist /usr/share/tilee/page
# The gallery's starters and ideas, and the copy of the product's gallery of shared ideas, which every
# build carries.
COPY gallery/ideas.json /usr/share/tilee/gallery/ideas.json
COPY gallery/starters/ /usr/share/tilee/gallery/starters/
COPY gallery/shared/ /usr/share/tilee/gallery/shared/
USER hub
EXPOSE 4400 4401
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["tilee-hub", "healthy"]
CMD ["tilee-hub"]
