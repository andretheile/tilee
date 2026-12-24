# Contributing

## Getting the tree running

You need macOS or Linux, Node.js 22.22 or later (the images use Node 24), [pnpm](https://pnpm.io/) 10, [Rust](https://rustup.rs) and git. The hub is written in Rust ([the rules it follows](docs/architecture/08-concepts.md#rules-for-what-is-written-in-rust)) and the page in TypeScript. Docker is needed only for the images and for the tests that start containers.

```sh
pnpm install
pnpm dev:init    # makes dev-workspace/ from workspace-template/, with git and a first commit
pnpm dev         # the hub in local mode, with the page changing as you save
```

The first start compiles the hub, which takes a few minutes; later ones compile what changed. Open http://localhost:4400. There Vite serves the page as it is in `shell/src` and asks the hub, which is behind it on port 4403, for everything else (`tools/dev/start.mjs`; the tiles have port 4401 and the hot reload 4402). After a change to the hub, start `pnpm dev` again. In local mode the hub reads the board from `dev-workspace/` (`WORKSPACE_DIR` names another folder); change it by hand, with `dev-workspace/bin/board`, or with your own agent CLI started in that folder. `pnpm build` then `pnpm start` runs both as they are shipped instead.

Server mode, with accounts, runs the same way with a data folder of its own:

```sh
MODE=server DATA_DIR=./data-server pnpm dev
MODE=server DATA_DIR=./data-server pnpm -s hub:admin invite     # in a second terminal: prints a one-time invitation link
```

In server mode the hub refuses to start while `GITHUB_TOKEN` is in its environment (a token belongs in a file): run `env -u GITHUB_TOKEN …` where your shell sets it, for the browser tests too.

A board in server mode comes from a workspace's runner, which runs only inside the workspace image, so a real workspace needs Docker: see [`docker/README.md`](docker/README.md). The browser tests use a fake runner (`e2e/support/fake-runner.ts`) instead.

[`docs/architecture/`](docs/architecture/README.md) says how Tilee is built and why, and [its chapter 5](docs/architecture/05-building-blocks.md) where each part lives in the tree. A change that makes one of its sentences untrue corrects the sentence too.

## Tests

Run the checks and the suites your change can reach. None of these talks to a real outside service or a real agent: agent CLIs are stand-ins (`runner/test/fixtures/fake-cli/`).

| Command | What it tests | Needs |
|---|---|---|
| `pnpm typecheck` | Types of the page and of the tests | Node |
| `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked` | Everything written in Rust, each crate by itself ([the rules they follow](docs/architecture/08-concepts.md#rules-for-what-is-written-in-rust)); `cargo test -p tilee-<crate>` is one of them | Rust, through `rustup` |
| `pnpm api:test` | The hub from outside, over HTTP, as the page, a workspace, a stranger and an operator meet it ([e2e/api](e2e/api/README.md)); `pnpm api:test <file>` is one file | Node, Rust |
| `pnpm shell:test` | What the page works out by itself, without a browser and without a server (`shell/test/`) | Node |
| `pnpm runner:test` | The runner, with stand-in CLIs | Node, git, Python 3, Rust |
| `pnpm provisioner:test` | The provisioner | Node, Rust |
| `pnpm scripts:test` | The operator's scripts (`scripts/`), run for real against a stand-in for Docker (`e2e/scripts/`) | Node, Python 3, Rust |
| `pnpm deploy:test` | The deployer (`tools/deploy/deploy`), with stand-ins for Docker, the repository and GitHub's API | Linux: bash 4 or later, git, Python 3, curl, flock, pkill |
| `pnpm gallery:check`, `pnpm gallery:test` | The starters, the ideas and the copy of the shared gallery; the starters in a browser | Node; Playwright's Chromium for `gallery:test` |
| `pnpm eval:test` | The benchmark's checks and its table (`eval/`), without a hub | Node |
| `pnpm looks` | Draws the looks on a sample board and measures contrast and touch sizes, for whoever changes how the page looks; the pictures go to `e2e/looks/out/`. The README's pictures are its `<look>-<light or dark>-desk-board.png`, made smaller | `pnpm build` first, and `pnpm exec playwright install chromium` once |
| `pnpm films` | Records six short films of the board with made-up people, each as a GIF, an MP4 and a small MP4 in `e2e/films/out/`; the tests' stand-in plays the agent. The README's clips are its `build.gif`, `day.gif`, `memory.gif` and `together.gif`, copied to `docs/media/`. The documentation pages' (`/help/tiles`) are `file` and `start`, whose `.small` files are copied to `shell/src/clips/`. `pnpm films -g build` records one, and with `DRAFT=1` before it only a sheet of its pictures | `pnpm build` first, `pnpm exec playwright install chromium` once, and ffmpeg |
| `pnpm e2e` | Builds, then runs every browser test (Playwright, Chromium): local mode, and server mode with the fake runner | `pnpm exec playwright install chromium` once |
| `pnpm exec playwright test -c e2e/playwright.config.ts <spec>` | One browser test file, after `pnpm build` | As above |
| `E2E_REAL_RUNNER=1 pnpm exec playwright test -c e2e/playwright.config.ts real-runner` | The real runner against the real hub, without Docker, with stand-in CLIs | `pnpm build && pnpm runner:build` first |
| `BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/<package> exec vitest run test/<file>` | The tests that build images and start containers: in the runner `containers`, `copilot-container`, `agy-container`, `grok-container`, `opencode-container`, `intake-container`, `mail-container`, `connector-container`, `embed-service`, `lazy-database-pg`, `slot-roles-pg`; in the hub `sql-shape-pg`, `assistant-tables-pg` | Docker; some take half an hour |
| `BOARD_CONTAINER_TEST=1 pnpm scripts:test container workspaces-docker` | The provisioner in its container, and the scripts, on a real Docker | Docker; about half an hour |
| `node tools/mcp-check/mcp-check.mjs` | Apps with access from end to end against a real hub process in server mode with `MCP=on`, without a browser or a real vendor: discovery, registration, consent, tokens, MCP calls in both generations of the protocol, refresh with reuse, revocation; one line per step (it waits a minute for a refresh token's grace) | Node |
| `tools/own-machine-check` | A workspace on a person's own computer, built and started as `compose.workspace.yaml` does, and what it made | Docker |
| `pnpm journeys` | Whole Tilees, each on a server of its own with its real proxy, provisioner and workspaces, used by people in browsers: arriving, building, sharing, an update, a power cut, moving, sleeping, scripts without an AI, workspaces on another machine, and two servers. How to write one: [`e2e/journeys/README.md`](e2e/journeys/README.md) | Docker with privileged containers, and `pnpm exec playwright install chromium` once |
| `E2E_CONTAINERS=1 pnpm exec playwright test -c e2e/playwright.config.ts --workers=1 <spec>` | The real hub, provisioner and workspaces in containers, driven by a browser: `containers`, `provisioner-containers`, `sleep-containers`, `archive-containers` | Docker |
| `pnpm audit` | The packages of the lock file against the advisories of the npm registry; it needs the network. Not part of the workflow, so that an advisory published overnight does not stop unrelated pull requests: run it now and then and before a release. One advisory is ignored on purpose (`auditConfig` in `pnpm-workspace.yaml`: the folder `provisioner` has the name of a malicious package), so "1 ignored" is as it should be and the exit code is 0 when nothing else is found | Node, pnpm |

The container tests make Docker objects named `board-…` and remove them at the end: run them on a machine meant for tests, never on a server that runs Tilee.

The suites are held on Linux, where the workflow runs them. On macOS a few of their tests fail that pass there: those of `e2e/scripts/start.test.ts` and `e2e/scripts/networks.test.ts` that read the host's routes (they need the `ip` command); in the runner, tests of `test/sites.test.ts`, the tests that start an exec service of `runner/exec/board_exec.py`, which needs `os.pipe2` and `prctl`, Linux's alone (all of `test/fresh-home.test.ts` and `test/compile-cache.test.ts`, two of `test/kept-services.test.ts` and one of `test/separation.test.ts`), and three of `test/board-prep.test.ts`, which need `os.O_PATH`; in the hub, one of `test/archive-tool.test.ts`, whose stand-in finds a folder's path in `/proc`; and four browser tests about keys, in `keyboard.spec.ts` and `search.spec.ts`. The hub's tests that measure time can fail on a machine that is busy with something else: run such a file by itself before you look for a fault.

### What runs on a pull request

`.github/workflows/test.yml` runs on every pull request and every push to `main` and `dev`, without any secret: the type checks and the build; the parts written in Rust; the suites of the hub, the runner and the provisioner, the hub from outside (`pnpm api:test`), `pnpm scripts:test`, `pnpm deploy:test`, `pnpm gallery:check`, `pnpm gallery:test` and `pnpm eval:test`; the browser tests; and the journeys. The hub's suite, the browser tests and the journeys are split over several jobs each (`--shard`); the checks "Hub suite" and "Browser suite" sum theirs up, because `main` requires them by name. The hub's parts written in Rust are built once, by the job "Rust parts", without link-time optimization; the images, which the journeys and `hub-image.yml` start, have them as they are shipped.

A merge into `dev` runs none of this again when the pull request passed all of it with exactly the files that are on `dev` after the merge. So bring your branch up to date with `dev` before the last run, and merge when "All checks" is there: the merge is then on its way to the stage at once instead of after a second round.

After all of these but the journeys passed for a push to `dev` or `main`, its job "Deploy to dev" or "Deploy to prod" waits until that stage runs the commit ([`docs/deployments.md`](docs/deployments.md)). It does not run the other tests that need Docker (`BOARD_CONTAINER_TEST=1`, `E2E_CONTAINERS=1`), the real runner (`E2E_REAL_RUNNER=1`) or `tools/own-machine-check`: when your change reaches the images, the workspace, the provisioner or the scripts, run those yourself as the table says and say so in the pull request.

Two more build an image when something that goes into it changes, for x86-64 and arm64, and publish nothing: `hub-image.yml`, which also starts the hub, and `workspace-image.yml`, for the workspace image without agent programs; neither runs a suite.

Dependabot (`.github/dependabot.yml`) opens pull requests to `dev`, not to `main`, once a week: one for the minor and patch updates of the packages, one for those of the Rust crates, one for those of the actions, and one for each major update; a release has to be several days old before it is offered. It does not watch the base images in `docker/` (it does not read `ARG … _IMAGE=`): those are raised by hand, as [`docker/README.md`](docker/README.md) says. Its pull requests run the same checks as yours, and are read and merged like yours.

### A release

Raise the version in `package.json` and in the README's status box, bring `dev` into `main`, and make a release on GitHub with the tag `v<version>` on that commit of `main`. `.github/workflows/release.yml` then builds the images, runs the journeys with exactly these, and only then signs and publishes them and puts the checksums on the release's page; its last job fetches them as a server does, and brings a running Tilee over to them. A version that was published keeps its images: a mistake is corrected with a new version. The workflow can also be started by hand on a branch, to try a change to it: it then publishes only under the commit's name, which no server takes for a release.

## Proposing a change

- For anything larger than a small fix, open an issue first and say what you want to change and why.
- Branch from `dev` and open the pull request against `dev`. `main` is what the live installation runs; it gets its changes from `dev`, with a release.
- In a pull request, say which behaviour the change adds or changes, and add or change the tests that show it. A security fix comes with a test that fails before it.
- Keep names that installations have data under as they are: setting names, routes, file formats, Docker objects' names (`board-…`). A change to the hub's database is a new step at the end of `Tables::HUB` in `crates/storage/src/directory/tables.rs`, never a change to `hub.sql` beside it or to a step that was released; a test there fails otherwise.
- A security weakness is not reported in an issue: see [`SECURITY.md`](SECURITY.md).

By contributing you agree that your contribution is licensed under the [Apache License, Version 2.0](LICENSE).
