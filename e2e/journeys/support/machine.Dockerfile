# A server as somebody would rent one: Ubuntu with its own Docker, and nothing of Tilee. Every Tilee of
# the journeys (e2e/journeys/) runs inside one, set up with the commands of docs/running-a-server.md: the
# names, networks and volumes are the real ones, several servers fit on one computer, and removing
# the container removes everything a journey made.
FROM docker:29.1.3-dind@sha256:173f284a4299164772a90f52b373e73e087583c0963f1334c9995f190ef6f3f5 AS docker
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl docker-buildx docker-compose-v2 docker.io git iproute2 iptables openssl python3 \
 && rm -rf /var/lib/apt/lists/*
# Docker's own few lines that let its daemon run inside a container (cgroups, mounts).
COPY --from=docker /usr/local/bin/dind /usr/local/bin/dind
VOLUME /var/lib/docker
WORKDIR /srv/tilee
# scripts/lib.sh reads the routes only on the machine that Docker runs on, and takes /.dockerenv as the
# sign of a container that is not. This one is that machine.
ENTRYPOINT ["sh", "-c", "rm -f /.dockerenv && exec dind dockerd"]
