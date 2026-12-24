# Hub image: the hub with the built shell, as a non-root user, with
# its data in the volume at /data. Build from the repository root:
#
#   docker build -f docker/hub.Dockerfile -t board-hub .
#   docker build -f docker/hub.Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t board-hub .
#
# It builds with Docker's classic builder too, which the server has (no BuildKit there): nothing in
# it is BuildKit's alone, which runner/test/dockerfiles.test.ts checks.
#
# compose.yaml runs it in server mode. The admin CLI runs inside the container:
#   docker exec board-hub node hub/dist/admin.js <command>
#
# The base image is fixed by digest and pnpm by version;
# "Raising a version" in docker/README.md says how to change them. The hub's own dependencies are
# fixed by pnpm-lock.yaml, and those of its parts written in Rust by Cargo.lock.

# Node 24.22.3 on Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and arm64),
# read with `docker buildx imagetools inspect node:24.22.3-trixie-slim`. The same as in
# workspace.Dockerfile.
ARG NODE_IMAGE=node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4
# Rust 1.97.0, the version of rust-toolchain.toml, on the same Debian: the Node above loads what it builds.
# The digest of the multi-platform index of rust:1.97.0-slim-trixie.
ARG RUST_IMAGE=rust:1.97.0-slim-trixie@sha256:686a437ead83701e8f871e66e838c3ec55f46b5fc235b025756396ac823bdc51
# As "packageManager" in package.json.
ARG PNPM_VERSION=10.33.4

# ---------------------------------------------------------------- the hub's parts written in Rust
# Without rust-toolchain.toml, which would have rustup fetch the tools for development too.
FROM ${RUST_IMAGE} AS native
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
RUN cargo build --release --locked --package tilee-front --package tilee-pictures --package tilee-node

# ---------------------------------------------------------------- build hub and shell
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY hub/package.json hub/
COPY shell/package.json shell/
COPY runner/package.json runner/
COPY rules/package.json rules/
RUN pnpm install --frozen-lockfile --filter @tilee/hub... --filter @tilee/shell...
COPY rules/ rules/
COPY hub/ hub/
COPY shell/ shell/
# The gallery's starters and ideas and the one program that renders them: the hub imports
# gallery/render.mjs as ../../gallery/render.mjs. And the copy of
# the product's gallery of shared ideas, which every build carries.
COPY gallery/render.mjs gallery/render.d.mts gallery/ideas.json gallery/
COPY gallery/starters/ gallery/starters/
COPY gallery/shared/ gallery/shared/
RUN pnpm --filter @tilee/shell build \
 && pnpm --filter @tilee/hub build:js

# ---------------------------------------------------------------- production dependencies only
FROM ${NODE_IMAGE} AS deps
ARG PNPM_VERSION
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY hub/package.json hub/
COPY shell/package.json shell/
COPY runner/package.json runner/
COPY rules/package.json rules/
RUN pnpm install --frozen-lockfile --prod --filter @tilee/hub

# ---------------------------------------------------------------- the hub
FROM ${NODE_IMAGE}
# The commit the image is built from, which /api/health names: --build-arg REVISION=$(git rev-parse
# HEAD). Left out, the hub names none.
ARG REVISION=
# The release this is (v0.6.0), which only .github/workflows/release.yml sets, and the repository it is
# built from, an https address: whoever builds from changed code names theirs, and the hub then says
# that it is a changed build (own-build.ts of the hub).
ARG BUILD_RELEASE=
ARG BUILD_SOURCE=
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4400 \
    WIDGET_PORT=4401 \
    DATA_DIR=/data \
    REVISION=${REVISION} \
    BUILD_RELEASE=${BUILD_RELEASE} \
    BUILD_SOURCE=${BUILD_SOURCE}
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/hub/node_modules hub/node_modules
COPY --from=build /src/package.json package.json
COPY --from=build /src/hub/package.json hub/package.json
COPY --from=build /src/hub/dist hub/dist
COPY --from=native /src/target/release/libtilee_node.so hub/native/tilee.node
# The rules the hub shares with the runner (the workspace package @tilee/rules, which
# hub/node_modules/@tilee/rules links to): TypeScript that Node runs as it is.
COPY --from=build /src/rules rules
COPY --from=build /src/shell/dist shell/dist
COPY --from=build /src/gallery gallery
# Where the hub looks for them in a checkout too (its frontProgram and pictureProgram).
COPY --from=native /src/target/release/tilee-front /src/target/release/tilee-picture target/release/
# The folder of the provisioner's socket: the hub's user owns
# it, the group board-provision (gid 4410, which the provisioner's process is in) may enter it, and
# its setgid bit gives the socket that group; a new volume board-provision mounted here takes all of
# this over. The hub makes the socket mode 660. The hub's user is in the group too, so that it can
# give the socket the folder's group should the volume have lost the setgid bit.
RUN groupadd --gid 4410 board-provision \
 && usermod --append --groups board-provision node \
 && mkdir -p /data /run/board-provision \
 && chown node:node /data \
 && chown node:board-provision /run/board-provision \
 && chmod 2750 /run/board-provision
USER node
EXPOSE 4400 4401
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "hub/dist/main.js"]
