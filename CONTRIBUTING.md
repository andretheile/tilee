# Contributing

## Your first change to the code

Tilee needs people who work on the program itself: the server and the workspaces, written in Rust, and the page, written in TypeScript with React. You need to know only the one your change is in.

1. **Pick something small.** The [good first issues](https://github.com/andretheile/tilee/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) say what is there today, in which files to start and which tests to run. Say on the issue that you are on it. A fault you met yourself or a sentence that is wrong is as good a beginning.
2. **Get it running** on your own computer, as [the next section](#getting-the-tree-running) says. For most changes you need neither Docker nor an AI.
3. **Find the place** in the table below. [The folders](#the-folders) are below it. Each crate begins with a comment that says what it is for, and [chapter 5 of the architecture](docs/architecture/05-building-blocks.md) shows how they belong together.
4. **Change it, with a test** that fails without your change. While you work, run the tests in the table. You need not run every suite: the pull request does.
5. **Open a pull request against `dev`** and say what a person notices ([more on that](#proposing-a-change)).

| What you want to change | Where it is | Tests while you work |
|---|---|---|
| What people see and press | `shell/src/`, one folder for each area of the page ([which there are](docs/architecture/05-building-blocks.md#the-page)) | `pnpm shell:test`, and the browser test of that part in `e2e/tests/` |
| A sentence on the page | In `t('…')` where it is shown, in English; its German in its area's file in `shell/src/i18n/de/` | `pnpm shell:test`, which also finds a sentence without its German |
| What the server does, keeps or answers | The crate of that area in `crates/`, such as `entry` for signing in or `day` for routines | `cargo test -p tilee-<crate>`, then `pnpm api:test <file>` |
| How agents, scripts and jobs run | `crates/runner` and `crates/workspace` | `cargo test -p tilee-runner`; `pnpm workspace:test <file>` needs Linux |
| What the agents are told, and `bin/board` | `workspace-template/` | `pnpm template:test` |
| Installing, updating and backing up a server | `scripts/`, `docker/`, `compose.yaml`, `compose/` | `pnpm scripts:test <file>` |
| The ready server, which sets one up with a few questions | `crates/ready` | `cargo test -p tilee-ready`, `pnpm scripts:test` |
| Tilee Server, which shows those questions without a terminal | `crates/installer` | `cargo test -p tilee-installer` |
| Open models at home and the chat at `/chat` | `crates/ai` (the program on that computer), `crates/model` (who may ask which model) and `crates/talk`; the page of the chat in `shell/src/talk/` | `cargo test -p tilee-ai -p tilee-model -p tilee-talk`, and `e2e/tests/plain-chat.spec.ts` and `server-ai.spec.ts` |

Every sentence that a person sees is there in English and in German. If you speak only one of them, write the other as well as you can and say so in the pull request.

For something larger, look at the [open ideas](https://github.com/andretheile/tilee/issues/34) and say on the issue what you have in mind before you start.

## The folders

| Folder | What is in it |
|---|---|
| [`crates/`](crates/README.md) | Everything written in Rust: the server, a workspace's side of it, and the programs for a computer at home. A line for each crate is there |
| `shell/` | The page, in TypeScript with React |
| `workspace-template/` | What a new workspace's repository starts from: the agents' manuals, `bin/board` with which agents and scripts talk to the runner, example tiles |
| [`gallery/`](gallery/README.md) | The tiles to start from, ideas in words, the copy of the shared gallery |
| `compose/` | What can be added to a server. `compose.yaml` beside it is the server itself, and `compose.workspace.yaml` and `compose.connector.yaml` are for a person's own computer |
| [`docker/`](docker/README.md) | What the images are made of |
| `scripts/` | The commands of whoever runs a server |
| `docs/` | [Running a server](docs/running-a-server.md), [the architecture](docs/architecture/README.md) and [the other documents](README.md#documentation). `docs/test-vectors/` has cases of the rules that exist in two languages, which both are held to |
| `e2e/` | The tests from outside: the hub over HTTP, the page in a browser, a workspace, the operator's scripts, whole Tilees |
| [`eval/`](eval/README.md) | The benchmark for agents, and the hub under load |
| `tools/` | Publishing from another repository, the deployer of a stage, the start for developing, checks by hand |
| `.github/` | What GitHub runs on a pull request and for a release |

## Getting the tree running

You need macOS or Linux, Node.js 22.22 or later (the images use Node 24), [pnpm](https://pnpm.io/) 10, [Rust](https://rustup.rs) and git. The hub is written in Rust ([the rules it follows](docs/architecture/08-concepts.md#rules-for-what-is-written-in-rust)) and the page in TypeScript. Docker is needed only for the images and for the tests that start containers.

```sh
pnpm install
pnpm dev:init    # makes dev-workspace/ from workspace-template/, with git and a first commit
pnpm dev         # the hub in local mode, with the page changing as you save
```

The first start compiles the hub, which takes a few minutes; later ones compile what changed. Open http://localhost:4400. There Vite serves the page as it is in `shell/src` and asks the hub, which is behind it on port 4403, for everything else (`tools/dev/start.mjs`; the tiles have port 4401 and the hot reload 4402). After a change to the hub, start `pnpm dev` again. After a change to what a route takes or answers, `pnpm api:types` writes the page's types of it anew (`shell/src/server/api.ts`). In local mode the hub reads the board from `dev-workspace/` (`WORKSPACE_DIR` names another folder); change it by hand, with `dev-workspace/bin/board`, or with your own agent CLI started in that folder. `pnpm build` then `pnpm start` runs both as they are shipped instead.

Server mode, with accounts, runs the same way with a data folder of its own:

```sh
MODE=server DATA_DIR=./data-server pnpm dev
MODE=server DATA_DIR=./data-server pnpm -s hub:admin invite     # in a second terminal: prints a one-time invitation link
```

In server mode the hub refuses to start while `GITHUB_TOKEN` is in its environment (a token belongs in a file): run `env -u GITHUB_TOKEN …` where your shell sets it, for the browser tests too.

A board in server mode comes from a workspace's runner, which runs only inside the workspace image, so a real workspace needs Docker: see [`docs/running-a-server.md`](docs/running-a-server.md). The browser tests use a fake runner (`e2e/support/fake-runner.ts`) instead.

[`docs/architecture/`](docs/architecture/README.md) says how Tilee is built and why, and [its chapter 5](docs/architecture/05-building-blocks.md) where each part lives in the tree. A change that makes one of its sentences untrue corrects the sentence too.

## Tests

Run the checks and the suites your change can reach. None of these talks to a real outside service or a real model: agent CLIs are stand-ins (`e2e/fixtures/fake-cli/`), and the one journey with the real programs has a stand-in for their vendors' models.

| Command | What it tests | Needs |
|---|---|---|
| `pnpm typecheck` | Types of the page and of the tests | Node |
| `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked` | Everything written in Rust, each crate by itself, and the provisioner with the real scripts against a stand-in for Docker ([the rules they follow](docs/architecture/08-concepts.md#rules-for-what-is-written-in-rust)); `cargo test -p tilee-<crate>` is one of them | Rust, through `rustup`; Node |
| `pnpm api:test` | The hub from outside, over HTTP, as the page, a workspace, a stranger and an operator meet it ([e2e/api](e2e/api/README.md)); `pnpm api:test <file>` is one file | Node, Rust |
| `pnpm workspace:test` | A workspace on a real hub, in its container but without Docker ([e2e/workspace](e2e/workspace/README.md)); `pnpm workspace:test <file>` is one file | Linux with root; Node, Rust, git, Python, `tini`, `nftables` and PostgreSQL 17 |
| `pnpm template:test` | What every workspace gets from `workspace-template/`: `bin/board`, asked as an agent asks it, the manuals and the examples ([e2e/template](e2e/template/README.md)) | Node, Rust, git, Python; Playwright's Chromium |
| `pnpm shell:test` | What the page works out by itself, without a browser and without a server (`shell/test/`) | Node |
| `pnpm scripts:test` | The operator's scripts (`scripts/`), run for real against a stand-in for Docker, the compose files and the embedding service (`e2e/scripts/`) | Node, Python 3, Rust |
| `pnpm deploy:test` | The deployer (`tools/deploy/deploy`), with stand-ins for Docker, the repository and GitHub's API | Linux: bash 4 or later, git, Python 3, curl, flock, pkill |
| `pnpm gallery:check`, `pnpm gallery:test` | The starters, the ideas and the copy of the shared gallery, with its looks; the starters in a browser | Rust; for `gallery:test` Node and Playwright's Chromium too |
| `pnpm eval:test` | The benchmark's checks and its table (`eval/`), and small runs with hubs of their own | Node, Rust |
| `pnpm looks` | Draws the looks on a sample board and measures contrast and touch sizes, for whoever changes how the page looks; `LOOKS=<file.json>` before it draws the look of one file; the pictures go to `e2e/looks/out/`. The README's pictures are its `<look>-<light or dark>-desk-board.png`, made smaller | `pnpm build` first, and `pnpm exec playwright install chromium` once |
| `pnpm films` | Records short films of Tilee with made-up people, each as a GIF, an MP4 and a small MP4 in `e2e/films/out/`; the tests' stand-ins play the AI, the computer at home and Telegram, and nothing is installed in `home`. The README's clips are its `home.gif`, `build.gif`, `day.gif`, `notebook.gif`, `telegram.gif`, `together.gif`, `page.gif` and `contribute.gif`, copied to `docs/media/`. The documentation pages' (`/help/tiles`) are `file` and `start`, whose `.small` files are copied to `shell/src/clips/`. `minute.mp4` is a film of about a minute for posts, made of parts of the others, and its `.small` files are copied to `shell/src/clips/` too, for the page `/about`. What `contribute` says of Tilee stands in `e2e/films/cards.ts`: when one of the pieces it calls missing is there, change it and record the film again. `pnpm films -g build` records one, `pnpm films -g minute --no-deps` takes the others as they are, and with `DRAFT=1` before it only a sheet of pictures is drawn | `pnpm build` and `pnpm native` first, `pnpm exec playwright install chromium` once, ffmpeg and qrencode |
| `pnpm link-picture` | Draws `shell/public/link-picture.png`, the picture that a link to tilee.app shows in a post or a chat, from `e2e/films/link-picture.ts` | `pnpm exec playwright install chromium` once |
| `pnpm icons` | Draws the icons of the two apps in `shell/public/` from `favicon.svg` and `chat.svg` there, in the sizes that phones ask for | As above |
| `pnpm e2e` | Builds, then runs every browser test (Playwright, Chromium): local mode, and server mode with the fake runner | `pnpm exec playwright install chromium` once |
| `pnpm exec playwright test -c e2e/playwright.config.ts <spec>` | One browser test file, after `pnpm build` | As above |
| `BOARD_CONTAINER_TEST=1 pnpm scripts:test container workspaces-docker embed-service` | The provisioner in its container, the scripts, and the embedding service's image, on a real Docker | Docker; about half an hour |
| `tools/own-machine-check` | A workspace on a person's own computer, built and started as `compose.workspace.yaml` does, and what it made | Docker |
| `pnpm journeys` | Whole Tilees, each on a server of its own with its real proxy, provisioner and workspaces, used by people in browsers: arriving, building, sharing, an update, a power cut, moving, sleeping, scripts without an AI, workspaces on another machine, and two servers. How to write one: [`e2e/journeys/README.md`](e2e/journeys/README.md) | Docker with privileged containers, and `pnpm exec playwright install chromium` once |
| `INSTALLER=<program> pnpm exec playwright test -c e2e/installer/playwright.config.ts` | The installer on this very computer, from the first click to a board: [`e2e/installer/README.md`](e2e/installer/README.md) | Its images, and a computer that may become a Tilee |
| `JOURNEYS_AGENTS=<image> pnpm journeys agents` | The agents' real programs in a workspace image, against stand-ins for their vendors' models: after another version of one, or a change to how the runner starts them | As above, and that image |
| `E2E_CONTAINERS=1 pnpm exec playwright test -c e2e/playwright.config.ts --workers=1 <spec>` | The real hub, provisioner and workspaces in containers, driven by a browser: `containers`, `provisioner-containers`, `sleep-containers`, `archive-containers` | Docker |
| `pnpm audit` | The packages of the lock file against the advisories of the npm registry; it needs the network. Not part of the workflow, so that an advisory published overnight does not stop unrelated pull requests: run it now and then and before a release. | Node, pnpm |

The container tests make Docker objects named `board-…` and remove them at the end: run them on a machine meant for tests, never on a server that runs Tilee.

The suites are held on Linux, where the workflow runs them. On macOS a few of their tests fail that pass there: those of `e2e/scripts/start.test.ts` and `e2e/scripts/networks.test.ts` that read the host's routes (they need the `ip` command); one of `e2e/scripts/archive-tool.test.ts`, whose stand-in finds a folder's path in `/proc`; and four browser tests about keys, in `keyboard.spec.ts` and `search.spec.ts`. Tests that measure time can fail on a machine that is busy with something else: run such a file by itself before you look for a fault.

### What runs on a pull request

`.github/workflows/test.yml` runs on every pull request and every push to `main` and `dev`, without any secret: the type checks and the build; the crates (`cargo fmt`, `cargo clippy`, `cargo test`), and `crates/workspace` once more on Linux 6.8, which many a server has; the hub from outside (`pnpm api:test`, the check "Hub suite"); the page's suite; a workspace in its container and the template (`pnpm workspace:test` and `pnpm template:test`, the check "Runner suite"); `pnpm scripts:test`, `pnpm deploy:test`, `pnpm gallery:check`, `pnpm gallery:test` and `pnpm eval:test`; the browser tests; and the journeys. The browser tests and the journeys are split over several jobs each (`--shard`); the check "Browser suite" sums its jobs up, because `main` requires it by name, as it does "Hub suite" and "Runner suite". The programs that the tests start are built once, by the job "The hub, built"; the journeys and `hub-image.yml` build the images, with the same settings, and start those.

A merge into `dev` runs none of this again when the pull request passed all of it with exactly the files that are on `dev` after the merge. So bring your branch up to date with `dev` before the last run, and merge when "All checks" is there: the merge is then on its way to the stage at once instead of after a second round.

After all of these but the journeys passed for a push to `dev` or `main`, its job "Deploy to dev" or "Deploy to prod" waits until that stage runs the commit ([`docs/deployments.md`](docs/deployments.md)). It does not run the other tests that need Docker (`BOARD_CONTAINER_TEST=1`, `E2E_CONTAINERS=1`) or `tools/own-machine-check`: when your change reaches the images, the workspace, the provisioner or the scripts, run those yourself as the table says and say so in the pull request.

Two more build an image when something that goes into it changes, for x86-64 and arm64, and publish nothing: `hub-image.yml`, which also starts the hub, and `workspace-image.yml`, for the workspace image without agent programs; neither runs a suite. `installer.yml` builds the installers on macOS, Windows and Linux when they or the ready server's program change, and tries each on its system.

`trivy.yml` looks for known holes with [Trivy](https://trivy.dev), high and critical ones that a newer version closes. On a pull request it looks at the packages of the lock files and at the base images, and names in a warning what your change would bring in; it stays green and holds nothing up. Every night it looks at the published images too, and fails when a hole is new there. The log then only says how many, since everybody can read it: which ones stands on the repository's page under Security, Code scanning, for those with write access.

Dependabot (`.github/dependabot.yml`) opens pull requests to `dev`, not to `main`, once a week: one for the minor and patch updates of the packages, one for those of the Rust crates, one for those of the actions, and one for each major update; a release has to be several days old before it is offered. It does not watch the base images in `docker/` (it does not read `ARG … _IMAGE=`): those are raised by hand, as [`docs/running-a-server.md`](docs/running-a-server.md) says. Its pull requests run the same checks as yours, and are read and merged like yours.

### A release

Raise the version in `package.json` and in the README's status box, bring `dev` into `main`, and make a release on GitHub with the tag `v<version>` on that commit of `main`, not marked as a pre-release: the downloads on `/selfhost` and the servers' look for a newer version lead to the newest release, among which GitHub counts no pre-release. `.github/workflows/release.yml` then builds the images, runs the journeys with exactly these, and only then signs and publishes them and puts the checksums and the installers on the release's page; its last job fetches them as a server does, and brings a running Tilee over to them. Then start the workflow `installer.yml` by hand with `published`, which tries what people download now on macOS, Windows and Linux. A version that was published keeps its images: a mistake is corrected with a new version. The workflow can also be started by hand on a branch, to try a change to it: it then publishes only under the commit's name, which no server takes for a release.

## Proposing a change

- For anything larger than a small fix, open an issue first and say what you want to change and why.
- Branch from `dev` and open the pull request against `dev`. `main` is what the live installation runs; it gets its changes from `dev`, with a release.
- In a pull request, say which behaviour the change adds or changes, and add or change the tests that show it. A security fix comes with a test that fails before it.
- Keep names that installations have data under as they are: setting names, routes, file formats, Docker objects' names (`board-…`). A change to the hub's database is a new step at the end of `Tables::HUB` in `crates/storage/src/directory/tables.rs`, never a change to `hub.sql` beside it or to a step that was released; a test there fails otherwise.
- A security weakness is not reported in an issue: see [`SECURITY.md`](SECURITY.md).

By contributing you agree that your contribution is licensed under the [Apache License, Version 2.0](LICENSE).
