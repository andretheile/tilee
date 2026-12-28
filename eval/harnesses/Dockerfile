# A workspace's image with another harness where OpenCode is (README.md): everything else in it is as Tilee ships it. One
# target for each: opencode-1, opencode-2, hermes. compare.mjs builds them, on an image with WITH_OPENCODE=1. Which model they
# ask is in /opt/harness/model.json, which compose.yaml gives them.

ARG WORKSPACE_IMAGE=tilee-workspace:local
# Its own image, for amd64 and arm64: https://hub.docker.com/r/nousresearch/hermes-agent
ARG HERMES_IMAGE=nousresearch/hermes-agent:v1.1.2@sha256:9f8dd7b15c93167a77a9fc0b72eca822d1ff35c322f5cdd0381c3bb18ca3d312

FROM ${HERMES_IMAGE} AS hermes-program
USER root
# Without what its pages, its app and its browser need. Its Python is one of its tools, and the environment finds it
# through a link outside of its folder, which is made to lead inside.
RUN set -eu; cd /opt/hermes; \
    rm -rf uv-cache apps node_modules ui-tui web evals contributors plugin-catalog optional-skills tests-js; \
    rm -rf tools/chromium-* tools/ffmpeg-* tools/node-* tools/npm-* tools/uv-*; \
    python="$(ls -d /opt/hermes/tools/python-3*/bin)"; \
    sed -i "s,^home = .*,home = ${python}," .venv/pyvenv.cfg; \
    ln -sfn "${python}/python3" .venv/bin/python

FROM ${WORKSPACE_IMAGE} AS workspace
USER root
RUN install -d -m 0755 /opt/harness

FROM workspace AS opencode-1
COPY --chmod=0755 opencode.mjs /opt/harness/
RUN set -eu; mv /opt/opencode/opencode /opt/harness/opencode; ln -s /opt/harness/opencode.mjs /opt/opencode/opencode; \
    echo 1 > /opt/harness/version

FROM workspace AS opencode-2
ARG OPENCODE_VERSION=2.6.7
# Of the files that npm has for @opencode/cli-linux-x64-baseline and @opencode/cli-linux-arm64.
ARG OPENCODE_SHA256_AMD64=c25f16a0ccd911d9f84ebb672b6dfb6504479d0458e3238c27840624c17af2a8
ARG OPENCODE_SHA256_ARM64=844e642c5e194f58e0fa30d975edf222ba16549f449a51b726377f034640d5c7
COPY --chmod=0755 opencode.mjs /opt/harness/
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
      amd64) name=cli-linux-x64-baseline; sum="${OPENCODE_SHA256_AMD64}" ;; \
      arm64) name=cli-linux-arm64; sum="${OPENCODE_SHA256_ARM64}" ;; \
      *) echo "OpenCode 2 is not there for this processor" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://registry.npmjs.org/@opencode/${name}/-/${name}-${OPENCODE_VERSION}.tgz" -o /tmp/opencode.tgz; \
    echo "${sum}  /tmp/opencode.tgz" | sha256sum -c --quiet -; \
    tar -xzf /tmp/opencode.tgz -C /tmp package/bin/opencode; \
    install -m 0755 /tmp/package/bin/opencode /opt/harness/opencode; \
    rm -rf /tmp/package /tmp/opencode.tgz; \
    ln -sf /opt/harness/opencode.mjs /opt/opencode/opencode; \
    echo 2 > /opt/harness/version

FROM workspace AS hermes
COPY --from=hermes-program /opt/hermes /opt/hermes
COPY --chmod=0755 hermes.py /opt/harness/
RUN set -eu; ln -sf /opt/harness/hermes.py /opt/opencode/opencode; \
    python3 -I -c 'import json; print(json.load(open("/opt/hermes/install-stamp.json"))["displayVersion"])' > /opt/harness/version
