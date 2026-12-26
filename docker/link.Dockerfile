# The link between the hub and the other machines that workspaces run on (crates/link): one static
# program in an empty image, without a shell or anything else. The same image is both ends of the link.
# Build it from the repository root:
#
#   docker build -f docker/link.Dockerfile -t board-link .
#
# compose.link.yaml builds and starts it beside the hub, scripts/join-hub on another machine. It
# builds with Docker's classic builder, as every image here (e2e/scripts/dockerfiles.test.ts).

# Rust 1.97.0 on Alpine, whose C library is linked into the program (rust-toolchain.toml has the same).
ARG RUST_IMAGE=rust:1.97.0-alpine3.23@sha256:ca0daf101eef0c8cd1e49dfc137154a220efb8c458c85a3eacacc7dfd5d9e04c

# As in hub.Dockerfile, the libraries of others first (docker/rust.sh).
FROM ${RUST_IMAGE} AS outline
WORKDIR /src
COPY Cargo.toml Cargo.lock docker/rust.sh ./
COPY crates/ crates/
RUN sh rust.sh outline /outline

FROM ${RUST_IMAGE} AS build
WORKDIR /src
COPY --from=outline /outline/ ./
RUN sh rust.sh libraries tilee-link
COPY crates/ crates/
RUN sh rust.sh programs tilee-link
# Its user (4412) alone opens the folder of its keys. The socket's folder belongs to the group 4410, as in
# the hub's image. Docker gives a new, empty volume mounted at either the folder's owner and mode.
RUN install -D target/release/tilee-link /program/usr/local/bin/tilee-link \
 && mkdir -p /state/var/lib/tilee-link /socket/run/board-provision \
 && chmod 0700 /state/var/lib/tilee-link \
 && chmod 2750 /socket/run/board-provision

FROM scratch
COPY --from=build /program/ /
COPY --from=build --chown=4412:4412 /state/ /
COPY --from=build --chown=4412:4410 /socket/ /
USER 4412:4410
ENTRYPOINT ["/usr/local/bin/tilee-link"]
CMD ["help"]
