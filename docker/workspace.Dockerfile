# Workspace image: Debian, git, curl, Node,
# Python, tini, PostgreSQL, the runner, the workspace template, and the agent CLIs, with one Unix
# user per job: `runner` runs the runner; `claude`, `codex`, `grok`, `agy`, `copilot` and
# `opencode` each run their own CLI; `work` and `quiet` run an agent's commands (every CLI's,
# through board-sh); `script` runs refresh and connect
# scripts; `job` runs a widget's jobs; `db` runs the workspace's own database server
# and nothing else.
# The container starts as root with exactly SETUID, SETGID and NET_ADMIN; the start program
# (board-start, crates/workspace/src/start) sets the packet filter's rules, starts one exec service
# per user and continues as `runner`, tini included, so that no process stays root. Build from the
# repository root:
#
#   docker build -f docker/workspace.Dockerfile -t board-workspace .
#
# It builds with Docker's classic builder too, which the server has (no BuildKit there): nothing in
# it is BuildKit's alone (no `RUN --network` or `--mount`, no heredocs, no syntax line), which
# e2e/scripts/dockerfiles.test.ts checks.
#
# Each agent CLI can be left out with its build argument (WITH_CLAUDE, WITH_CODEX, WITH_GROK,
# WITH_ANTIGRAVITY, WITH_COPILOT, WITH_OPENCODE =0), for one when a
# vendor's download is broken. All but WITH_OPENCODE can also be `offer`: the program is not in the
# image, and each person can have it put in their own workspace, at the board's page. The runner then
# fetches the vendor's own package, of the version below, checks it and puts it there as it is
# (crates/runner/src/agents/programs.rs, which names the packages and their checksums).
#
# With all six at 0 the image has no agent program (compose.connector.yaml
# builds it so, and compose.workspace.yaml when WITH_AGENTS=0 is set). It then leaves out, too, the tools
# only the agent programs use, and the browser in which a builder sees its tile (WITH_BROWSER, below).
# The image that .github/workflows/release.yml publishes has OpenCode alone, whose licence lets anyone pass
# it on (docker/opencode/LICENSE), and offers all the others.
#
# Every version is fixed: the base image by digest, each
# agent CLI by version, Grok Build's, Antigravity's, Copilot's and OpenCode's packages also by checksum, and pnpm. A build
# therefore installs what was tested, and a new version comes only with a change to the ARGs below
# ("Raising a version" in docker/README.md). The Debian packages (git, Python, curl and the rest)
# come from Debian 13's repository at build time and follow its security updates.
#
# The CLIs are installed into the image (under /usr and /opt), not into /home: that folder is the
# home volume, with one home per user for the CLIs' own logins and settings, and a copy of the
# binaries there would go stale with every image update. None of them is signed in here; each user signs in
# through the vendor's own flow, either with the guided sign-in on the board page (the runner
# starts the CLI's sign-in in a pseudo-terminal) or in a terminal (scripts/ws).

# Node 24.24.0 on Debian 13 (trixie), slim: the digest of the multi-platform index (amd64 and arm64),
# read with `docker buildx imagetools inspect node:24.24.0-trixie-slim`.
ARG NODE_IMAGE=node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
# As the channel in rust-toolchain.toml.
ARG RUST_IMAGE=rust:1.97.0-slim-trixie@sha256:686a437ead83701e8f871e66e838c3ec55f46b5fc235b025756396ac823bdc51

# ---------------------------------------------------------------- the runner and the workspace's own programs
# As in hub.Dockerfile, the libraries of others first (docker/rust.sh).
FROM ${RUST_IMAGE} AS outline
WORKDIR /src
COPY Cargo.toml Cargo.lock docker/rust.sh ./
COPY crates/ crates/
RUN sh rust.sh outline /outline

FROM ${RUST_IMAGE} AS programs
WORKDIR /src
COPY --from=outline /outline/ ./
RUN sh rust.sh libraries tilee-runner tilee-workspace
COPY crates/ crates/
# The runner gives them to the browser that draws a tile, as the board does (crates/runner/src/see).
COPY shell/src/looks/fonts/ shell/src/looks/fonts/
RUN sh rust.sh programs tilee-runner tilee-workspace

# ---------------------------------------------------------------- the workspace
FROM ${NODE_IMAGE}

ARG WITH_CLAUDE=1
ARG WITH_CODEX=1
ARG WITH_GROK=1
ARG WITH_ANTIGRAVITY=1
ARG WITH_COPILOT=1
# OpenCode is what works with an open model of the server's own.
ARG WITH_OPENCODE=1
# Claude Code: the package version in the stable channel of Anthropic's apt repository.
ARG CLAUDE_CHANNEL=stable
ARG CLAUDE_CODE_VERSION=2.1.326-1
# Codex: the npm version; its platform packages are fixed to the same version by the package itself.
ARG CODEX_VERSION=0.172.0
# Grok Build: the version of its installer's feed, and the SHA-256 the vendor publishes beside that
# version's program per architecture (<program>.sha256).
ARG GROK_VERSION=2.0.15
ARG GROK_SHA256_AMD64=20ffe0ce67642d8e24092ec0e63d7ae0c3108c8aaf804f929066a63f583cf7cf
ARG GROK_SHA256_ARM64=97ab22d444ff3a30ec7ac54dd51b52eb6af8bc86679122c4d670be498efd8eb7
# Antigravity CLI: the release its installer's manifest names, and that manifest's SHA-512 per
# architecture.
ARG ANTIGRAVITY_RELEASE=1.5.17-4823843970351104
ARG ANTIGRAVITY_SHA512_AMD64=71a967aa16e0ab5d87196bcd6772130bdab55b2fd768cd24d21b1da401ff9f60280b976cad3dc14a2d646233b0eaf8caf87c490eed73044d54550cbb3d8d67d2
ARG ANTIGRAVITY_SHA512_ARM64=e4f086d0730b325cfd438ea90396ee78eb23a3110ef7f792824c8817b8d0432462b7b5f91b3d933fc1932a6f4ba73de505e2e96f44448c9fb2427292ead716f7
# (GitHub Copilot CLI's version and checksums are further down, just before its install, so that a
# change of them leaves the layers above it as they are.)

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# Self-updates would write next to the root-owned binaries (and fail) or into the user's volume;
# the image is the update channel instead. Set before the installs, so that none of them updates
# itself past its fixed version. The Antigravity CLI keeps its login in one file
# of its home and asks no keyring, also in a terminal of scripts/ws (the runner sets it for every
# start of agy too), so that board-agy-login finds every login there. (GitHub Copilot
# CLI's two settings of this kind are set just before it is installed, below.)
ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    DISABLE_AUTOUPDATER=1 \
    GROK_DISABLE_AUTOUPDATER=1 \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true

# ripgrep (the agent programs' search), less (their pager) and bubblewrap (a sandbox they look for)
# only when at least one agent program is built in or offered.
RUN case "${WITH_CLAUDE}${WITH_CODEX}${WITH_GROK}${WITH_ANTIGRAVITY}${WITH_COPILOT}${WITH_OPENCODE}" in \
      *1*|*offer*) for_agents="ripgrep less bubblewrap" ;; \
      *) for_agents="" ;; \
    esac \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git python3 tini procps ${for_agents} \
 && rm -rf /var/lib/apt/lists/*

# The base image's user `node` (uid 1000) and its home go: the image's own users are made further
# down.
RUN userdel node \
 && rm -rf /home/node \
 && mkdir -p /workspace

# Claude Code, from Anthropic's signed apt repository (https://code.claude.com/docs/en/setup,
# "Install with Linux package managers"), at its fixed version. Package installs do not update
# themselves; a new image brings a new version. The key's fingerprint is checked against the one the
# docs publish, and apt checks the package against the signed index. Set WITH_CLAUDE=0 for slim
# open-source public images that do not redistribute proprietary binaries.
RUN if [ "${WITH_CLAUDE}" = "1" ]; then \
      apt-get update \
   && apt-get install -y --no-install-recommends gpg \
   && install -d -m 0755 /etc/apt/keyrings \
   && curl -fsSL https://downloads.claude.ai/keys/claude-code.asc -o /etc/apt/keyrings/claude-code.asc \
   && GNUPGHOME="$(mktemp -d)" gpg --show-keys --with-colons /etc/apt/keyrings/claude-code.asc \
        | grep -q '^fpr:::::::::31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE:' \
   && echo "deb [signed-by=/etc/apt/keyrings/claude-code.asc] https://downloads.claude.ai/claude-code/apt/${CLAUDE_CHANNEL} ${CLAUDE_CHANNEL} main" \
        > /etc/apt/sources.list.d/claude-code.list \
   && apt-get update \
   && apt-get install -y --no-install-recommends "claude-code=${CLAUDE_CODE_VERSION}" \
   && apt-get purge -y --auto-remove gpg \
   && rm -rf /var/lib/apt/lists/*; \
    fi

# Codex, from npm (https://github.com/openai/codex, "npm install -g @openai/codex"), at its fixed
# version. A global install owned by root, so it changes only with the image.
RUN if [ "${WITH_CODEX}" = "1" ]; then \
      npm install --global --no-fund --no-audit "@openai/codex@${CODEX_VERSION}" \
   && npm cache clean --force; \
    fi

# Grok Build (https://docs.x.ai/build/overview: "curl -fsSL https://x.ai/cli/unified/install.sh |
# bash"). That installer always takes the newest version of its feed, so this does its steps with
# the version fixed: it downloads the program for the architecture from the vendor's storage (the
# address the installer falls back to, the same files as https://x.ai/cli/unified), checks it against
# the SHA-256 above before anything else reads it, and installs it as root's /opt/grok/grok, linked
# as `grok` only. Nobody else can write it, so it never updates itself.
RUN if [ "${WITH_GROK}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) arch=x86_64; sum="${GROK_SHA256_AMD64}" ;; \
        arm64) arch=aarch64; sum="${GROK_SHA256_ARM64}" ;; \
        *) echo "no Grok Build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
      esac \
   && curl -fsSL "https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/agent-host-${GROK_VERSION}-linux-${arch}" -o /tmp/grok \
   && echo "${sum}  /tmp/grok" | sha256sum -c --quiet - \
   && install -d -m 0755 -o root -g root /opt/grok \
   && install -m 0755 -o root -g root /tmp/grok /opt/grok/grok \
   && rm /tmp/grok \
   && ln -s /opt/grok/grok /usr/local/bin/grok; \
    fi

# Grok Build's runtime (its background service: a Node, its code, Cursor's worker; about 390 MB) is
# inside the program, which unpacks it at its first run into GROK_AGENT_HOST_RUNTIME_DIR, else into
# ~/.grok/runtime/<hash> of whoever runs it, and leaves earlier versions' folders there. It is
# unpacked here, once, into /opt/grok/runtime, root's, which nobody else can write: by a run as root
# with a throwaway home and a model on a closed port, ended once the folder's mark (.unpacked) is
# there. The folder's SHA256SUMS then checks every file, and the Node cache the run filled goes. The
# program unpacks again (and fails, as it cannot write the folder) when a file's time differs from
# the mark's to the nanosecond; an image layer may keep whole seconds only, so every time and the
# mark are set to the whole second. The other two variables: no experiment and no campaign of the
# vendor's server for any start, also in a terminal of scripts/ws (the runner sets all three for
# every start, and root's requirements file says the same).
ENV GROK_AGENT_HOST_RUNTIME_DIR=/opt/grok/runtime \
    GROK_DISABLE_EXPERIMENTS=1 \
    GROK_CAMPAIGNS=0
RUN if [ "${WITH_GROK}" = "1" ]; then \
      export HOME="$(mktemp -d)" \
   && install -d -m 0755 -o root -g root /opt/grok/runtime \
   && mkdir -p "${HOME}/.grok" "${HOME}/run" \
   && printf '[model.none]\nmodel = "none"\nbase_url = "http://127.0.0.1:9/v1"\napi_key = "none"\n[models]\ndefault = "none"\n' > "${HOME}/.grok/config.toml" \
   && { echo x | grok -p --output-format streaming-json --no-auto-update --cwd "${HOME}/run" --tools Shell >/dev/null 2>&1 & } \
   && pid=$! && n=0 \
   && until ls /opt/grok/runtime/*/.unpacked >/dev/null 2>&1; do n=$((n + 1)); if [ "$n" -gt 240 ]; then echo "Grok Build did not unpack its runtime into /opt/grok/runtime" >&2; exit 1; fi; sleep 0.5; done \
   && sleep 2 \
   && { kill "${pid}" 2>/dev/null; pkill -f 'runtime/[0-9a-f]{64}/'; sleep 1; true; } \
   && test "$(ls -d /opt/grok/runtime/*/ | wc -l)" = 1 \
   && (cd /opt/grok/runtime/*/ && sha256sum -c --quiet SHA256SUMS) \
   && python3 -I -c 'import os, sys; r = sys.argv[1]; mark = os.path.join(r, ".unpacked"); rows = [l.rstrip("\n").split(" ", 2) for l in open(mark) if l.strip()]; bad = [p for size, ns, p in rows if os.lstat(os.path.join(r, p)).st_size != int(size)]; bad and sys.exit("Grok Build runtime: sizes differ from its mark: " + " ".join(bad[:3])); whole = lambda ns: int(ns) // 10**9 * 10**9; [os.utime(os.path.join(r, p), ns=(whole(ns), whole(ns)), follow_symlinks=False) for size, ns, p in rows]; open(mark, "w").write("".join("%s %d %s\n" % (size, whole(ns), p) for size, ns, p in rows))' "$(ls -d /opt/grok/runtime/*/)" \
   && rm -rf /opt/grok/runtime/*/node-compile-cache "${HOME}" \
   && chown -R root:root /opt/grok/runtime \
   && chmod -R go-w,a+rX /opt/grok/runtime \
   && echo "grok: runtime in $(ls -d /opt/grok/runtime/*/) ($(du -sh /opt/grok/runtime | cut -f1))"; \
    fi

# Antigravity CLI (https://antigravity.google/docs/install, CLI tab:
# "curl -fsSL https://antigravity.google/cli/install.sh | bash"). That installer, too, always takes
# the newest release from its manifest, so this does its steps with the release fixed: download the
# package the manifest named, check the SHA-512 the manifest gave, put `antigravity` in the image as
# `agy`, and run its own `agy install --dir`, whose shell setup goes to a throwaway HOME.
RUN if [ "${WITH_ANTIGRAVITY}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) file=linux-x64/cli_linux_x64.tar.gz; sum="${ANTIGRAVITY_SHA512_AMD64}" ;; \
        arm64) file=linux-arm/cli_linux_arm64.tar.gz; sum="${ANTIGRAVITY_SHA512_ARM64}" ;; \
        *) echo "no Antigravity CLI for $(dpkg --print-architecture)" >&2; exit 1 ;; \
      esac \
   && curl -fsSL "https://storage.googleapis.com/antigravity-public/antigravity-cli/${ANTIGRAVITY_RELEASE}/${file}" -o /tmp/agy.tar.gz \
   && echo "${sum}  /tmp/agy.tar.gz" | sha512sum -c --quiet - \
   && mkdir /tmp/agy && tar -xzf /tmp/agy.tar.gz -C /tmp/agy antigravity \
   && install -m 0755 /tmp/agy/antigravity /usr/local/bin/agy \
   && rm -rf /tmp/agy /tmp/agy.tar.gz \
   && (HOME=/tmp/agy-setup /usr/local/bin/agy install --dir /usr/local/bin || true) \
   && rm -rf /tmp/agy-setup; \
    fi

# Every CLI must start, at its fixed version. --version only: nothing here signs in or runs a
# prompt. The versions and the checksums of the installed programs go into the image and the build
# log, so that any change shows.
RUN export HOME="$(mktemp -d)" \
 && expect() { local out; out="$("$1" --version 2>/dev/null)"; echo "$1: ${out}"; [[ "${out}" == *"$2"* ]] || { echo "$1 is not version $2" >&2; exit 1; }; } \
 && if [ "${WITH_CLAUDE}" = "1" ]; then expect claude "${CLAUDE_CODE_VERSION%-*}"; fi \
 && if [ "${WITH_CODEX}" = "1" ]; then expect codex "${CODEX_VERSION}"; fi \
 && if [ "${WITH_GROK}" = "1" ]; then expect grok "${GROK_VERSION}"; fi \
 && if [ "${WITH_ANTIGRAVITY}" = "1" ]; then expect agy "${ANTIGRAVITY_RELEASE%%-*}"; fi \
 && mkdir -p /opt/board \
 && { for cli in claude codex grok agy; do \
        command -v "${cli}" >/dev/null || continue; \
        echo "${cli} $("${cli}" --version 2>/dev/null | tail -n 1)"; \
        sha256sum "$(readlink -f "$(command -v "${cli}")")"; \
      done; } | tee /opt/board/agent-clis.txt \
 && rm -rf "${HOME}"

# What the runner needs besides Node: a pseudo-terminal for guided sign-ins and pgrep to stop the
# CLI in it. Both come with the base image; this only makes a missing one fail the build.
RUN script --version && pgrep --version >/dev/null

# The packet filter rule that keeps `quiet` off the network, at a fixed version (nftables
# works with NET_ADMIN alone; iptables-legacy would need NET_RAW as well). Its own library is fixed
# with it; the small libraries it needs follow Debian 13 like the other packages.
ARG NFTABLES_VERSION=1.1.3-1
RUN apt-get update \
 && apt-get install -y --no-install-recommends "nftables=${NFTABLES_VERSION}" "libnftables1=${NFTABLES_VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && nft --version

# The workspace's own database server, PostgreSQL 17 from Debian 13 at a fixed version
# (with its client and its library; the common scripts at theirs). postgresql-common would make a
# cluster of its own and a user `postgres` on install; it is told to make no cluster, and the user and
# its folders are removed again: the workspace's cluster is made by board-db as `db`, on
# the workspace's database volume, with the configuration in /etc/board/db (docker/postgres/). A new
# version comes only with a change of these ARGs ("Raising a version" in docker/README.md; a new major
# version needs more: "A major upgrade" there).
#
# Without its just-in-time compiler: the configuration switches it off (jit = off in
# docker/postgres/postgresql.conf), and a session that switches it on finds no compiler and runs without
# it. So dpkg leaves out, on this install and any later one, the compiler's module and bitcode and the
# libraries only it loads, LLVM and Z3 (about 155 MB on amd64, by Debian's
# installed sizes, and the compiler's own files); the packages stay installed, so that apt
# sees nothing missing. The build fails when a program or library of PostgreSQL then lacks a library.
ARG POSTGRES_MAJOR=17
ARG POSTGRES_VERSION=17.12-0+deb13u1
ARG POSTGRES_COMMON_VERSION=278+deb13u1
RUN printf '%s\n' 'path-exclude=/usr/lib/postgresql/*/lib/llvmjit*' 'path-exclude=/usr/lib/postgresql/*/lib/bitcode/*' \
      'path-exclude=/usr/lib/*libLLVM*' 'path-exclude=/usr/lib/*/libz3.so*' > /etc/dpkg/dpkg.cfg.d/board-no-jit \
 && install -d /etc/postgresql-common/createcluster.d \
 && printf 'create_main_cluster = false\n' > /etc/postgresql-common/createcluster.d/board.conf \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      "postgresql-${POSTGRES_MAJOR}=${POSTGRES_VERSION}" "postgresql-client-${POSTGRES_MAJOR}=${POSTGRES_VERSION}" "libpq5=${POSTGRES_VERSION}" \
      "postgresql-common=${POSTGRES_COMMON_VERSION}" "postgresql-client-common=${POSTGRES_COMMON_VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && userdel postgres \
 && rm -rf /var/lib/postgresql /var/log/postgresql /etc/postgresql /run/postgresql \
 && for tool in psql pg_dump pg_restore pg_dumpall; do ln -sf "/usr/lib/postgresql/${POSTGRES_MAJOR}/bin/${tool}" "/usr/local/bin/${tool}"; done \
 && "/usr/lib/postgresql/${POSTGRES_MAJOR}/bin/postgres" --version | grep -q " ${POSTGRES_VERSION%%-*}" \
 && psql --version \
 && left="$(find /usr/lib \( -path '/usr/lib/postgresql/*/lib/llvmjit*' -o -path '/usr/lib/postgresql/*/lib/bitcode/*' -o -name 'libLLVM*' -o -name 'libz3.so*' \) -print)" \
 && { [ -z "${left}" ] || { echo "the just-in-time compiler or its libraries are in the image: ${left}" >&2; exit 1; }; } \
 && missing="$(find "/usr/lib/postgresql/${POSTGRES_MAJOR}/bin" "/usr/lib/postgresql/${POSTGRES_MAJOR}/lib" -type f \( -perm -u+x -o -name '*.so*' \) -exec ldd {} + 2>/dev/null | grep 'not found' || true)" \
 && { [ -z "${missing}" ] || { echo "PostgreSQL lacks a library: ${missing}" >&2; exit 1; }; }

# Python packages for a widget's scripts and jobs (the running-coach case needs a
# Postgres driver and a parser for a watch's files): Debian's own way to make a virtual environment
# with pip in it (`python3 -m venv`), and psycopg 3, a Postgres driver that uses the image's libpq,
# which an environment made with --system-site-packages finds without a download. Everything else a
# builder installs into the widget's environment with that environment's pip (AGENTS.md, "Python
# packages"). Fixed like the rest; python3.13-venv must match the image's python3.13, so a Debian
# update of Python fails the build here until these are raised.
ARG PYTHON_VENV_VERSION=3.13.5-1
ARG PYTHON313_VENV_VERSION=3.13.5-2+deb13u5
ARG PIP_WHL_VERSION=25.1.1+dfsg-1
ARG SETUPTOOLS_WHL_VERSION=78.1.1-0.1
ARG PSYCOPG_VERSION=3.2.6-1
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      "python3-venv=${PYTHON_VENV_VERSION}" "python3.13-venv=${PYTHON313_VENV_VERSION}" \
      "python3-pip-whl=${PIP_WHL_VERSION}" "python3-setuptools-whl=${SETUPTOOLS_WHL_VERSION}" \
      "python3-psycopg=${PSYCOPG_VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv --system-site-packages /tmp/board-venv-check \
 && /tmp/board-venv-check/bin/pip --version \
 && /tmp/board-venv-check/bin/python -c 'import psycopg; print("psycopg", psycopg.__version__)' \
 && rm -rf /tmp/board-venv-check

# Readers of spreadsheets, so that the builder can make a tile from a person's Excel or LibreOffice
# file without installing anything (workspace-template/manual/spreadsheets.md): python-calamine for
# the values of .xlsx, .xls and .ods, and openpyxl (with et-xmlfile, which it needs) for what only an
# .xlsx keeps besides them (formulas, fill colours, comments, merged cells, dropdown lists). Debian 13
# has no python-calamine, and its openpyxl pulls in lxml: so both come from PyPI as the embedding
# service's packages do (docker/embed.Dockerfile), wheels only, each against its hash in
# docker/python/requirements.txt, nothing they would pull in. They go into the system's own
# /usr/local/lib/python3.13/dist-packages, where the builder's `python3` and every environment made
# with --system-site-packages (a widget's, `bin/board venv`) find them as they find psycopg; a
# project's environment does not. The build fails when either is not importable both ways, or not at
# the version the file names.
COPY docker/python/requirements.txt /tmp/board-python/requirements.txt
RUN python3 -m venv /tmp/board-pip \
 && /tmp/board-pip/bin/pip install --no-cache-dir --disable-pip-version-check --no-input \
      --no-deps --require-hashes --only-binary=:all: \
      --target /usr/local/lib/python3.13/dist-packages -r /tmp/board-python/requirements.txt \
 && chmod -R a+rX,go-w /usr/local/lib/python3.13/dist-packages \
 && rm -rf /tmp/board-pip \
 && check='import sys, importlib.metadata as m, openpyxl, python_calamine; want = dict(l.split(" ")[0].split("==") for l in open(sys.argv[1]) if "==" in l); got = {n: m.version(n) for n in want}; got == want or sys.exit(f"spreadsheet readers: {got} instead of {want}"); all(p.__file__.startswith("/usr/local/lib/python3.13/dist-packages/") for p in (openpyxl, python_calamine)) or sys.exit("spreadsheet readers: not from /usr/local/lib/python3.13/dist-packages"); print("spreadsheet readers", got)' \
 && python3 -I -c "${check}" /tmp/board-python/requirements.txt \
 && python3 -m venv --system-site-packages /tmp/board-venv-check \
 && /tmp/board-venv-check/bin/python -I -c "${check}" /tmp/board-python/requirements.txt \
 && rm -rf /tmp/board-venv-check /tmp/board-python

# GitHub Copilot CLI, from its release on GitHub (https://github.com/github/copilot-cli/
# releases; the install script of https://gh.io/copilot-install takes the same package), at its fixed
# version, checked against the SHA-256 the release publishes. The package is one program that unpacks
# the rest of its code (about 290 MB) at its first start into COPILOT_PKG_CACHE_HOME and, unless
# updates are off, runs the newest copy it finds there. Whoever could write that folder would decide
# what the CLI runs, with its login at hand: here it is unpacked once, while the image is built, into
# /opt/copilot, which then belongs to root and nobody can write; the build fails otherwise, or when
# the program is not the version named here. Its own copy in a home (~/.copilot/pkg,
# ~/.cache/copilot/pkg) is removed before every run (board-copilot-home).
#
# The classic builder, which the server has, cannot take a step off the network. What holds instead
# (docker/copilot/build-check.mjs): the unpacked tree's SHA-256 (every path, kind, mode and file)
# must be the one recorded here per architecture, COPILOT_TREE_SHA256_*, so the code the CLI runs is
# exactly what its verified package unpacked when the value was recorded, whatever the program did
# meanwhile; and every start of the program here is told not to update, and has every proxy
# variable pointing at a listener of the build that fails the step when anything connects to it
# (which catches a request that honours the proxy variables, not one that ignores them).
# Placed here, after the other installs, so that a new version leaves their layers as they are.
ARG COPILOT_VERSION=1.0.116
ARG COPILOT_SHA256_AMD64=ffea833980a9767a18aff7fd8459085a044266c26ca6a9edafe59cdcff718c79
ARG COPILOT_SHA256_ARM64=ba3207afd858a93b63c5ccd83c53f43fdb20fc00fd43260a532fb14b5f8d0776
# The unpacked tree's SHA-256 per architecture, recorded by unpacking each package as
# the step below does, in a container of that platform without network (arm64 confirmed by a build).
ARG COPILOT_TREE_SHA256_AMD64=d9324a3382122b428ecc9fb99cad4665229f41a802fcc2957bb55f34b5cb4a06
ARG COPILOT_TREE_SHA256_ARM64=fc493870d5c4180925800e42a72d6ab8796613a3a1c23f9bf19a031f9e271be4
ENV COPILOT_AUTO_UPDATE=false \
    COPILOT_PKG_CACHE_HOME=/opt/copilot
COPY docker/copilot/build-check.mjs /tmp/board-build/
RUN if [ "${WITH_COPILOT}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) arch=x64; sum="${COPILOT_SHA256_AMD64}" ;; \
        arm64) arch=arm64; sum="${COPILOT_SHA256_ARM64}" ;; \
        *) echo "no GitHub Copilot CLI for $(dpkg --print-architecture)" >&2; exit 1 ;; \
      esac \
   && curl -fsSL "https://github.com/github/copilot-cli/releases/download/v${COPILOT_VERSION}/copilot-linux-${arch}.tar.gz" -o /tmp/copilot.tar.gz \
   && echo "${sum}  /tmp/copilot.tar.gz" | sha256sum -c --quiet - \
   && tar -tvzf /tmp/copilot.tar.gz \
   && mkdir /tmp/copilot && tar -xzf /tmp/copilot.tar.gz -C /tmp/copilot \
   && bin="$(find /tmp/copilot -type f -name copilot | head -n 1)" \
   && [ -n "${bin}" ] \
   && install -m 0755 -o root -g root "${bin}" /usr/local/bin/copilot \
   && rm -rf /tmp/copilot /tmp/copilot.tar.gz; \
    fi

# `age` encrypts and opens the archive of a workspace (scrypt and ChaCha20-Poly1305 in pieces;
# https://age-encryption.org/v1), with its plugin batchpass, which takes the passphrase from a file
# descriptor that AGE_PASSPHRASE_FD names, so that no passphrase is ever an argument, in the environment
# or in a file. Only scripts/export-workspace and scripts/import-workspace run it, in short-lived
# containers of this image; nothing in a workspace uses it. The release's own archives, fixed by
# their SHA-256 as GitHub's release page gives them (v1.4.0, 2026-12-01).
ARG AGE_VERSION=1.4.0
ARG AGE_SHA256_AMD64=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd
ARG AGE_SHA256_ARM64=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436
RUN case "$(dpkg --print-architecture)" in \
      amd64) arch=amd64; sum="${AGE_SHA256_AMD64}" ;; \
      arm64) arch=arm64; sum="${AGE_SHA256_ARM64}" ;; \
      *) echo "no age for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
 && curl -fsSL "https://github.com/FiloSottile/age/releases/download/v${AGE_VERSION}/age-v${AGE_VERSION}-linux-${arch}.tar.gz" -o /tmp/age.tar.gz \
 && echo "${sum}  /tmp/age.tar.gz" | sha256sum -c --quiet - \
 && mkdir /tmp/age && tar -xzf /tmp/age.tar.gz -C /tmp/age \
 && install -m 0755 -o root -g root /tmp/age/age/age /usr/local/bin/age \
 && install -m 0755 -o root -g root /tmp/age/age/age-plugin-batchpass /usr/local/bin/age-plugin-batchpass \
 && rm -rf /tmp/age /tmp/age.tar.gz \
 && age --version | grep -q "${AGE_VERSION}" \
 && printf 'x' | AGE_PASSPHRASE=build-check-only age -e -j batchpass | AGE_PASSPHRASE=build-check-only age -d -j batchpass | grep -qx x
RUN if [ "${WITH_COPILOT}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) tree="${COPILOT_TREE_SHA256_AMD64}" ;; \
        arm64) tree="${COPILOT_TREE_SHA256_ARM64}" ;; \
      esac \
   && export HOME="$(mktemp -d)" \
   && install -d -m 0755 -o root -g root /opt/copilot \
   && node /tmp/board-build/build-check.mjs offline /tmp/board-build/version.txt -- copilot --version \
   && out="$(head -n 1 /tmp/board-build/version.txt)" \
   && echo "copilot: ${out}" \
   && { [[ "${out}" == *"${COPILOT_VERSION}"* ]] || { echo "copilot is not version ${COPILOT_VERSION}" >&2; exit 1; }; } \
   && ls -d /opt/copilot/pkg/linux-*/"${COPILOT_VERSION}"/.extraction-complete \
   && { [ ! -e "${HOME}/.cache/copilot" ] && [ ! -e "${HOME}/.copilot/pkg" ] || { echo "copilot unpacked its code into the home" >&2; exit 1; }; } \
   && find /opt/copilot \( -name 'inuse.*.lock' -o -name '.session-operation-locks' \) -prune -exec rm -rf {} + \
   && chown -R root:root /opt/copilot \
   && chmod -R a-w,a+rX /opt/copilot \
   && got="$(node /tmp/board-build/build-check.mjs tree /opt/copilot)" \
   && { [ "${got}" = "${tree}" ] || { echo "the unpacked code of GitHub Copilot CLI is not the recorded one: its tree's SHA-256 is ${got}, recorded for $(dpkg --print-architecture) is ${tree} (COPILOT_TREE_SHA256_*; \"Raising a version\" in docker/README.md)" >&2; exit 1; }; } \
   && { ! find /opt/copilot \( ! -user root -o ! -group root -o -perm /0222 \) -print | grep . || { echo "/opt/copilot holds something that is not root's or that can be written" >&2; exit 1; }; } \
   && for link in $(find /opt/copilot -type l); do case "$(readlink -f "${link}")" in /opt/copilot/*) ;; *) echo "${link} leads out of /opt/copilot" >&2; exit 1 ;; esac; done \
   && du -sh /usr/local/bin/copilot /opt/copilot \
   && { echo "copilot ${out}"; sha256sum /usr/local/bin/copilot; } | tee -a /opt/board/agent-clis.txt \
   && rm -rf "${HOME}"; \
    fi

# OpenCode (https://github.com/anomalyco/opencode, MIT), the agent that works with an open model of
# the server's own and with any provider a person has a key for: its one program for Linux (Bun's
# runtime with its code inside) at its fixed version, from the npm package that holds nothing else,
# checked against the recorded SHA-256 of that package; for amd64 the "baseline" build, which needs
# no AVX2. The package `@opencode/cli` in front of it would run an install script as root and fetch
# the program without a checksum of ours. Installed as root's /opt/opencode/opencode, mode 0755, on
# no search path, so it never updates itself: `opencode` is the image's program in front of it
# (crates/workspace/src/opencode.rs, linked below), which sets OpenCode's switches for every start.
# Its version, asked as `nobody` with a throwaway home, goes into /opt/board/agent-clis.txt with the
# program's checksum.
ARG OPENCODE_VERSION=2.6.7
ARG OPENCODE_SHA256_AMD64=c25f16a0ccd911d9f84ebb672b6dfb6504479d0458e3238c27840624c17af2a8
ARG OPENCODE_SHA256_ARM64=844e642c5e194f58e0fa30d975edf222ba16549f449a51b726377f034640d5c7
RUN if [ "${WITH_OPENCODE}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) name=cli-linux-x64-baseline; sum="${OPENCODE_SHA256_AMD64}" ;; \
        arm64) name=cli-linux-arm64; sum="${OPENCODE_SHA256_ARM64}" ;; \
        *) echo "no OpenCode for $(dpkg --print-architecture)" >&2; exit 1 ;; \
      esac \
   && curl -fsSL "https://registry.npmjs.org/@opencode/${name}/-/${name}-${OPENCODE_VERSION}.tgz" -o /tmp/opencode.tgz \
   && echo "${sum}  /tmp/opencode.tgz" | sha256sum -c --quiet - \
   && tar -tvzf /tmp/opencode.tgz \
   && mkdir /tmp/opencode && tar -xzf /tmp/opencode.tgz -C /tmp/opencode package/bin/opencode \
   && install -d -m 0755 -o root -g root /opt/opencode \
   && install -m 0755 -o root -g root /tmp/opencode/package/bin/opencode /opt/opencode/opencode \
   && rm -rf /tmp/opencode /tmp/opencode.tgz \
   && home="$(mktemp -d)" && chown nobody:nogroup "${home}" \
   && out="$(setpriv --reuid=nobody --regid=nogroup --clear-groups env -i HOME="${home}" TMPDIR="${home}" PATH=/usr/bin:/bin OPENCODE_DISABLE_MODELS_FETCH=true OPENCODE_DISABLE_AUTOUPDATE=true /opt/opencode/opencode --version </dev/null 2>/dev/null | tail -n 1)" \
   && rm -rf "${home}" \
   && echo "opencode: ${out}" \
   && { [[ "${out}" == *"${OPENCODE_VERSION}"* ]] || { echo "opencode is not version ${OPENCODE_VERSION}" >&2; exit 1; }; } \
   && { echo "opencode ${out}"; sha256sum /opt/opencode/opencode; } | tee -a /opt/board/agent-clis.txt; \
    fi

# The browser in which a builder sees the tile that it makes (`board-see`, crates/workspace/src/fenced/see):
# Chromium without a window, as Debian builds it for both architectures, and what a tile's text is drawn with. It
# comes with the agent programs, as nobody else asks for a look; WITH_BROWSER=1 builds it in without one, and
# WITH_BROWSER=0 leaves it out: the builder is told so and works without it. It is not at a fixed version, because
# Debian keeps only the newest one, with its security updates. Without what only a graphics card needs: that is
# never used here, and what the database's install leaves out above (LLVM and Z3) belongs to it.
ARG WITH_BROWSER=
COPY docker/workspace/fonts.conf /etc/fonts/local.conf
RUN case "${WITH_BROWSER}:${WITH_CLAUDE}${WITH_CODEX}${WITH_GROK}${WITH_ANTIGRAVITY}${WITH_COPILOT}${WITH_OPENCODE}" in \
      1:*|:*1*|:*offer*) ;; \
      *) exit 0 ;; \
    esac \
 && printf '%s\n' 'path-exclude=/usr/lib/*/libgallium-*' 'path-exclude=/usr/lib/*/dri/*' 'path-exclude=/usr/lib/chromium/libVkLayer_*' \
      > /etc/dpkg/dpkg.cfg.d/board-no-graphics-card \
 && apt-get update \
 && apt-get install -y --no-install-recommends chromium-headless-shell fontconfig fonts-inter-variable fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && chromium-headless-shell --version \
 && fc-match system-ui | grep -q Inter

# The users, their groups, their homes and the folders of their sockets, all made here, so that the
# start needs no right beyond switching user and setting the rules. No program keeps a setuid or
# setgid bit (su, mount, passwd and the like), so nothing in the container can gain rights,
# no-new-privileges aside. uid 1000 (the base image's `node`) belongs to nobody. The real shells are
# closed to the CLIs' users from here on.
COPY docker/workspace/users.sh docker/workspace/programs.sh /tmp/board-setup/
RUN sh /tmp/board-setup/users.sh \
 && find / -xdev -type f -perm /6000 -exec chmod ug-s {} + \
 && if find / -xdev -type f -perm /6000 | grep -q .; then echo "a setuid or setgid program is left" >&2; exit 1; fi

# A program that is offered and not in the image: its folder is the runner's, so that nobody else changes what is
# started from it, and the link leads into it. Until a person has the program put there, the link leads nowhere, and
# whoever starts it is told that there is none. The folder is the container's own and goes with it; the runner puts the
# program into the next one. Grok Build and GitHub Copilot CLI unpack the rest of themselves at their first start: each does
# that as its own user in `scratch`, and the runner takes over what is the recorded one into `rest`, to which the folder
# leads where the image would have it (crates/runner/src/agents/programs.rs).
RUN offer() { \
      install -d -m 0755 -o root -g root /opt/board/programs \
   && install -d -m 0755 -o runner -g runner "/opt/board/programs/$1" \
   && ln -s "/opt/board/programs/$1/program" "/usr/local/bin/$2" \
   && if [ -n "${3:-}" ]; then \
        install -d -m 0755 -o "$2" -g "$2" "/opt/board/programs/$1/scratch" \
     && install -d -m 0755 -o root -g root "$(dirname "$3")" \
     && ln -s "/opt/board/programs/$1/rest" "$3"; \
      fi; \
    } \
 && if [ "${WITH_CLAUDE}" = "offer" ]; then offer claude claude; fi \
 && if [ "${WITH_CODEX}" = "offer" ]; then offer codex codex; fi \
 && if [ "${WITH_GROK}" = "offer" ]; then offer grok grok /opt/grok/runtime; fi \
 && if [ "${WITH_ANTIGRAVITY}" = "offer" ]; then offer antigravity agy; fi \
 && if [ "${WITH_COPILOT}" = "offer" ]; then offer copilot copilot /opt/copilot; fi

# The runner; the one program that is all the others of a workspace, under a name for each; and the
# template a new workspace starts from.
COPY --from=programs /src/target/release/tilee-runner /src/target/release/tilee-workspace /opt/board/bin/
RUN sh /tmp/board-setup/programs.sh && rm -r /tmp/board-setup
COPY workspace-template /opt/board/workspace-template
# The projects' own commands on an assistant's search path also in a login shell (a CLI's
# commands run as `bash -l -c`, and /etc/profile sets PATH anew): only the runner's folders of them
# (/var/lib/board/project-commands/project<n>, one small script per declared command), never an environment.
COPY docker/profile/board-projects.sh /etc/profile.d/board-projects.sh
RUN chmod 0644 /etc/profile.d/board-projects.sh \
 && test "$(env -i BOARD_PROJECT_PATH=/var/lib/board/project-commands/project1:/var/lib/board/projects/project1/env/bin:/etc bash -l -c 'echo "$PATH"' | tr ':' '\n' | grep -c '^/var/lib/board/project-commands/project1$\|^/var/lib/board/projects/project1/env/bin$\|^/etc$')" = 1

# Every CLI's commands run apart from its login (the RUN after these files sets it up).
#
# - bash, sh and zsh in /opt/board/shim are first on a CLI's search path, its user's shell and the
#   SHELL of its runs; that program hands every command to work (builder run) or quiet (assistant or
#   routine run). VERSION is the real bash's first line, which it gives when asked.
# - The real shells belong to root and the group shell, mode 0750, which the CLI users are not in:
#   a CLI that falls back to one fails loudly, and the build fails if one can still run any of
#   /etc/shells. Grok Build alone may run /bin/sh (dash, group posix-sh): it starts its background
#   service and that service's watchdog through it (seen with 2.0.15); its commands still go to
#   the one in the shim, and bash stays closed to it.
# - How each CLI reaches that: Codex's commands and file tools act in its environment
#   (board-codex-env, run by work or quiet), never as codex; GitHub Copilot CLI through
#   COPILOT_BASH_PATH (`<bash> --norc --noprofile -c`, seen with 1.0.116); the Antigravity CLI as
#   the first bash on its path (`<bash> -c` on a pseudo-terminal, seen with 1.5.17), and
#   board-agy-share, as agy, gives the group the right to write what its file tools
#   made; Grok Build through SHELL (`bash -O extglob -c`, seen with 2.0.15).
# - `git` in the shim refuses, as git does outside a repository, so that a CLI's own git
#   never runs; the agent's git commands run as work, whose search path has no shim.
# - Claude Code's managed settings and managed MCP configuration (docker/claude-code/), owned by
#   root and readable by everyone, which no user of the workspace can change: deny rules for its
#   own file tools, no hooks, no MCP server but the connectors of the claude.ai account, and no
#   messages from other sessions.
COPY docker/claude-code/managed-settings.json docker/claude-code/managed-mcp.json /etc/claude-code/
# For Codex: what an administrator pins (/etc/codex/requirements.toml), and the fixed
# configuration and environments files that the runner writes into Codex's home before every run
# (board-codex-home reads them from /opt/board/codex). All root's and readable by all.
COPY docker/codex/requirements.toml /etc/codex/
COPY docker/codex/config.toml docker/codex/environments.toml /opt/board/codex/
# For GitHub Copilot CLI: what an administrator sets for every user of the device
# (/etc/github-copilot/managed-settings.json, which the program takes only when it is root's and
# writable by nobody else: no MCP servers, hooks, skills, agents or extensions but managed ones, no
# plugin marketplace, no computer or browser use, no remote control), and the fixed settings, MCP
# and language server files that the runner writes into its home before every run
# (board-copilot-home reads them from /opt/board/copilot). Its file tools' deny rules are not here
# but on the command line of every run (crates/runner/src/agents/copilot.rs): permission rules in
# this file leave every request they do not name to a question, which an unattended run answers no
# (seen with 1.0.116).
COPY docker/copilot/managed-settings.json /etc/github-copilot/
COPY docker/copilot/settings.json docker/copilot/mcp-config.json docker/copilot/lsp-config.json /opt/board/copilot/
# For the Antigravity CLI: what root's file sets for every user of the machine
# (/etc/antigravity/admin_settings.json, which the program reads after its user's settings and its
# environment: no plugins, and an allow-list of MCP servers whose one entry is a program of the image
# that refuses, so that the CLI starts no MCP server a repo or its home names), and the fixed files
# that the runner writes into its home before every run (board-agy-home reads them from
# /opt/board/antigravity): the deny rules for its file tools, no hooks, no MCP servers, and the
# runner's agent definitions, one per internet level.
COPY docker/antigravity/admin_settings.json /etc/antigravity/
COPY docker/antigravity/settings.json docker/antigravity/config.json docker/antigravity/hooks.json docker/antigravity/mcp_config.json /opt/board/antigravity/
COPY docker/antigravity/agents/ /opt/board/antigravity/agents/
# For OpenCode: its fixed configuration (docker/opencode/opencode.json), in the
# folder every start of it takes as its configuration folder (XDG_CONFIG_HOME, which the runner sets),
# and as /etc/opencode/opencode.json, the administrator's file it merges last (also in a terminal of the
# workspace), which sets these values but removes nothing another file named: the switches that the
# image's `opencode` program sets are what keep the repository out.
# Both root's, which no user of the workspace can change; the folder holds the .gitignore OpenCode
# would otherwise try to write there, and service.json, which has it start no server that stays: each
# start has one of its own and ends it. board-opencode-home clears what
# it would still read from its home. Its licence goes wherever the image goes.
COPY docker/opencode/opencode.json /etc/opencode/
COPY docker/opencode/opencode.json docker/opencode/service.json /opt/board/opencode/xdg/opencode/
COPY docker/opencode/LICENSE /opt/board/opencode/
# For Grok Build: its system requirements (docker/grok/requirements.toml), root's, which it reads at
# every start whoever starts it. board-grok-home clears what it would still read from its
# home.
COPY docker/grok/requirements.toml /etc/grok/
# The database's configuration, root's, which no user of the workspace can change.
# `extensions` names those the set-up creates in the workspace's database (none by default); the
# two roles can add none themselves.
COPY docker/postgres/ /etc/board/db/
RUN chown -R root:root /etc/board && chmod 0755 /etc/board /etc/board/db && chmod 0644 /etc/board/db/* \
 && printf 'node_modules\npackage.json\npackage-lock.json\nbun.lock\n.gitignore\n' > /opt/board/opencode/xdg/opencode/.gitignore \
 && chown -R root:root /etc/opencode /opt/board/opencode && chmod 0755 /etc/opencode /opt/board/opencode /opt/board/opencode/xdg /opt/board/opencode/xdg/opencode && chmod 0644 /etc/opencode/opencode.json /opt/board/opencode/xdg/opencode/*.json /opt/board/opencode/xdg/opencode/.gitignore \
 && python3 -I -c 'import json, sys; [json.load(open(f)) for f in sys.argv[1:]]' /etc/opencode/opencode.json /opt/board/opencode/xdg/opencode/*.json \
 && if [ "${WITH_OPENCODE}" = "1" ]; then \
      ln -s /opt/board/bin/tilee-workspace /usr/local/bin/opencode \
   && home="$(mktemp -d)" && chown opencode:opencode "${home}" \
   && out="$(setpriv --reuid=opencode --regid=opencode --init-groups env -i HOME="${home}" TMPDIR="${home}" PATH=/usr/local/bin:/usr/bin:/bin opencode --version </dev/null 2>/dev/null | tail -n 1)" \
   && rm -rf "${home}" \
   && { [[ "${out}" == *"${OPENCODE_VERSION}"* ]] || { echo "opencode, started by its name as opencode, did not answer through the image's program (got: ${out})" >&2; exit 1; }; }; \
    fi \
 && python3 -I -c 'import os, pwd, sys; pw = pwd.getpwnam("opencode"); os.setgroups(os.getgrouplist("opencode", pw.pw_gid)); os.setgid(pw.pw_gid); os.setuid(pw.pw_uid); paths = ["/etc/opencode", "/opt/board/opencode", "/usr/local/bin", "/opt/board/runner/exec"] + [os.path.join(d, n) for top in ("/etc/opencode", "/opt/board/opencode", "/opt/opencode") for d, ds, fs in os.walk(top) for n in ds + fs] + [p for p in ("/usr/local/bin/opencode", "/opt/opencode") if os.path.exists(p)]; left = [p for p in paths if os.access(p, os.W_OK)]; sys.exit("opencode can write " + " ".join(left[:5]) if left else 0)'
RUN chown -R root:root /etc/claude-code && chmod 0755 /etc/claude-code && chmod 0644 /etc/claude-code/*.json \
 && python3 -I -c 'import json, sys; [json.load(open(f)) for f in sys.argv[1:]]' /etc/claude-code/managed-settings.json /etc/claude-code/managed-mcp.json \
 && chown -R root:root /etc/codex /opt/board/codex && chmod 0755 /etc/codex /opt/board/codex && chmod 0644 /etc/codex/* /opt/board/codex/* \
 && python3 -I -c 'import sys, tomllib; [tomllib.load(open(f, "rb")) for f in sys.argv[1:]]' /etc/codex/requirements.toml /opt/board/codex/config.toml /opt/board/codex/environments.toml \
 && chown -R root:root /etc/grok && chmod 0755 /etc/grok && chmod 0644 /etc/grok/requirements.toml \
 && python3 -I -c 'import sys, tomllib; tomllib.load(open(sys.argv[1], "rb"))' /etc/grok/requirements.toml \
 && chown -R root:root /etc/github-copilot /opt/board/copilot && chmod 0755 /etc/github-copilot /opt/board/copilot && chmod 0644 /etc/github-copilot/* /opt/board/copilot/* \
 && python3 -I -c 'import json, sys; [json.load(open(f)) for f in sys.argv[1:]]' /etc/github-copilot/managed-settings.json /opt/board/copilot/settings.json /opt/board/copilot/mcp-config.json /opt/board/copilot/lsp-config.json \
 && chown -R root:root /etc/antigravity /opt/board/antigravity && chmod 0755 /etc/antigravity /opt/board/antigravity /opt/board/antigravity/agents && chmod 0644 /etc/antigravity/* /opt/board/antigravity/*.json /opt/board/antigravity/agents/* \
 && python3 -I -c 'import json, sys; [json.load(open(f)) for f in sys.argv[1:]]' /etc/antigravity/admin_settings.json /opt/board/antigravity/settings.json /opt/board/antigravity/config.json /opt/board/antigravity/hooks.json /opt/board/antigravity/mcp_config.json \
 && /opt/board/shim/bash --version

# GitHub Copilot CLI takes the managed settings (its log says so: "device MDM policy
# loaded" with the keys it took), and the user copilot can write nothing of the program's code. The
# run is one prompt to a model address where nothing listens, as copilot, offline, with the proxy
# variables at the build's listener (build-check.mjs, which fails the step when anything is asked
# through them): it ends with an error once the settings are read, and nothing signs in. Afterwards
# the unpacked tree is still the recorded one.
RUN if [ "${WITH_COPILOT}" = "1" ]; then \
      case "$(dpkg --print-architecture)" in \
        amd64) tree="${COPILOT_TREE_SHA256_AMD64}" ;; \
        arm64) tree="${COPILOT_TREE_SHA256_ARM64}" ;; \
      esac \
   && export HOME="$(mktemp -d)" \
   && chown copilot:copilot "${HOME}" \
   && printf 'Say nothing.\n' | node /tmp/board-build/build-check.mjs offline --any-exit /tmp/board-build/managed.txt -- \
        setpriv --reuid=copilot --regid=copilot --init-groups env HOME="${HOME}" COPILOT_OFFLINE=true COPILOT_DISABLE_LOGIN_SHELL_ENV=1 COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:9/v1 COPILOT_PROVIDER_TYPE=openai COPILOT_PROVIDER_API_KEY=none \
        copilot --model gpt-5.5 --output-format json --no-ask-user --no-auto-update --disable-client-telemetry \
   && loaded="$(cat "${HOME}"/.copilot/logs/*.log 2>/dev/null | grep -o 'device MDM policy loaded: [^{]*' | head -n 1)" \
   && echo "copilot: ${loaded:-no managed settings loaded}" \
   && { [[ "${loaded}" == *allowManagedMcpServersOnly* && "${loaded}" == *strictPluginOnlyCustomization* ]] || { echo "GitHub Copilot CLI did not load /etc/github-copilot/managed-settings.json" >&2; exit 1; }; } \
   && rm -rf "${HOME}" \
   && { [ "$(node /tmp/board-build/build-check.mjs tree /opt/copilot)" = "${tree}" ] || { echo "the unpacked code of GitHub Copilot CLI changed during the check of the managed settings" >&2; exit 1; }; } \
   && python3 -I -c 'import os, pwd, sys; pw = pwd.getpwnam("copilot"); os.setgroups(os.getgrouplist("copilot", pw.pw_gid)); os.setgid(pw.pw_gid); os.setuid(pw.pw_uid); paths = ["/usr/local/bin/copilot", "/opt", "/opt/copilot"] + [os.path.join(d, n) for d, ds, fs in os.walk("/opt/copilot") for n in ds + fs]; left = [p for p in paths if os.access(p, os.W_OK)]; sys.exit("copilot can write " + " ".join(left[:5]) if left else 0)'; \
    fi \
 && rm -rf /tmp/board-build

# The Antigravity CLI takes root's file (its log says "[Admin Control]
# OverrideCascadeConfig with admin controls"; a file it cannot parse it ignores as a whole, "Ignoring
# admin settings", seen with 1.5.17), agy can change none of it nor of its fixed files, and the program
# that its workflow tool and its one allowed MCP server are told to use refuses. The run is one prompt
# to a model address where nothing listens, as agy, for at most 20 seconds; nothing signs in.
RUN if [ "${WITH_ANTIGRAVITY}" = "1" ]; then \
      export HOME="$(mktemp -d)" \
   && chown agy:agy "${HOME}" \
   && { setpriv --reuid=agy --regid=agy --init-groups env HOME="${HOME}" PATH=/usr/local/bin:/usr/bin:/bin AGY_LLM_GATEWAY_URL=http://127.0.0.1:9 AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai AGY_LLM_GATEWAY_API_KEY=none \
          timeout 20 agy --output-format stream-json --dangerously-skip-permissions -p 'Say nothing.' </dev/null >/dev/null 2>&1 || true; } \
   && log="$(cat "${HOME}"/.gemini/antigravity-cli/log/*.log 2>/dev/null || true)" \
   && { [[ "${log}" == *"OverrideCascadeConfig with admin controls"* && "${log}" != *"Ignoring admin settings"* ]] || { echo "the Antigravity CLI did not take /etc/antigravity/admin_settings.json" >&2; exit 1; }; } \
   && echo "agy: took /etc/antigravity/admin_settings.json" \
   && rm -rf "${HOME}"; \
    fi \
 && python3 -I -c 'import os, pwd, sys; pw = pwd.getpwnam("agy"); os.setgroups(os.getgrouplist("agy", pw.pw_gid)); os.setgid(pw.pw_gid); os.setuid(pw.pw_uid); paths = ["/etc/antigravity", "/opt/board/antigravity", "/opt/board/runner/exec"] + [os.path.join(d, n) for top in ("/etc/antigravity", "/opt/board/antigravity", "/opt/board/runner/exec") for d, ds, fs in os.walk(top) for n in ds + fs]; left = [p for p in paths if os.access(p, os.W_OK)]; sys.exit("agy can write " + " ".join(left[:5]) if left else 0)' \
 && { /opt/board/runner/exec/board-agy-refuse -I -c 'print(1)' 2>/dev/null; test $? -eq 126 || { echo "board-agy-refuse does not refuse" >&2; exit 1; }; }

# Grok Build takes root's requirements file, and grok can change none of it nor of the program or its
# runtime. `grok inspect --json` must name the file as the layer system-requirements; report its MCP
# lock and its lock on hooks (only the hooks of root's files) as enforced; report an experiment the
# throwaway home offers as switched off by the file's kill switch (without the image's variable that
# switches them off too); and warn of no key: a version that
# renames or drops a key of the file stops the build here. Its keys that inspect does not report
# (managed_config, campaigns, cursor_hook_entries under [features]) are read from the file. inspect
# reads the configuration only: as grok, offline, with a throwaway home; nothing signs in.
RUN if [ "${WITH_GROK}" = "1" ]; then \
      export HOME="$(mktemp -d)" \
   && mkdir "${HOME}/.grok" \
   && printf '[[experiments]]\nid = "build-probe"\npercent = 100\n[experiments.arms.on]\ncli = { show_tips = false }\n' > "${HOME}/.grok/config.toml" \
   && chown -R grok:grok "${HOME}" \
   && setpriv --reuid=grok --regid=grok --init-groups env -u GROK_DISABLE_EXPERIMENTS -u GROK_CAMPAIGNS HOME="${HOME}" PATH=/usr/local/bin:/usr/bin:/bin GROK_DISABLE_AUTOUPDATER=1 NO_COLOR=1 \
        timeout 60 grok inspect --json </dev/null >"${HOME}/inspect.json" 2>/dev/null \
   && python3 -I -c 'import json, sys, tomllib; d = json.load(open(sys.argv[1])); req = tomllib.load(open("/etc/grok/requirements.toml", "rb")); layers = d.get("configSources", {}).get("layers", []); perms = d.get("permissions", {}); exp = d.get("experiments") or []; feats = req.get("features", {}); checks = {"the file is a layer": {"role": "system-requirements", "path": "/etc/grok/requirements.toml"} in layers, "MCP lock": perms.get("mcpManagedServersOnly") == "enforced", "hook lock": any(e.get("setting") == "nonManagedHooks" for e in perms.get("enforced") or []), "experiments off": bool(exp) and all(e.get("outcome") == "disabled" and e.get("reason") == "kill_switch" for e in exp), "no unknown key": not d.get("configWarnings"), "features off": all(feats.get(k) is False for k in ("managed_config", "campaigns", "cursor_hook_entries"))}; bad = [k for k, ok in checks.items() if not ok]; sys.exit("Grok Build did not take /etc/grok/requirements.toml: " + ", ".join(bad) + " " + json.dumps(d.get("configWarnings") or [])[:400] if bad else 0)' "${HOME}/inspect.json" \
   && echo "grok: took /etc/grok/requirements.toml" \
   && rm -rf "${HOME}" \
   && python3 -I -c 'import os, pwd, sys; pw = pwd.getpwnam("grok"); os.setgroups(os.getgrouplist("grok", pw.pw_gid)); os.setgid(pw.pw_gid); os.setuid(pw.pw_uid); paths = ["/etc/grok", "/etc/grok/requirements.toml", "/opt/grok", "/opt/grok/grok", "/usr/local/bin", "/opt/board/runner/exec"]; paths += [os.path.join(d, n) for d, ds, fs in os.walk("/opt/grok/runtime") for n in ["."] + fs]; left = [p for p in paths if os.access(p, os.W_OK)]; sys.exit("grok can write " + " ".join(left[:5]) if left else 0)'; \
    fi

# No workspace token in the image, whatever the file that held it was called. A
# token file put by mistake into a folder this image copies (the runner's programs, the template, the
# CLIs' fixed files) fails the build here, naming the file and never its content.
RUN if grep -rsEIl '(bw|bc)_[A-Za-z0-9_-]{43}' /opt/board /etc/board /etc/claude-code /etc/codex /etc/github-copilot /etc/antigravity /etc/opencode /etc/grok 2>/dev/null; then echo "the files named above hold a workspace token's form: a token was in the folder this image is built from; move it out (compose.workspace.yaml reads it from workspace-token beside it, which every build leaves out) and build again" >&2; exit 1; fi

# No HOME here: each user gets its own from the start program or from docker exec --user. Every
# program finds the workspace's database without being told (PGHOST, PGDATABASE), and libpq
# refuses a listener that is not the database server's own user (PGREQUIREPEER); BOARD_FILES is
# the file space. The Antigravity CLI's workflow tool is told to use a program that refuses,
# also in a terminal of scripts/ws (the runner sets it for every start of agy too).
ENV WORKSPACE_DIR=/workspace \
    BOARD_TEMPLATE_DIR=/opt/board/workspace-template \
    ANTIGRAVITY_PYTHON=/opt/board/runner/exec/board-agy-refuse \
    PGHOST=/run/board/db \
    PGDATABASE=board \
    PGREQUIREPEER=db \
    BOARD_FILES=/files

WORKDIR /workspace
ENTRYPOINT ["/opt/board/runner/exec/board-start"]
