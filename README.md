<div align="center">

# Tilee

**Small apps for you and the people around you. Your own AI coding agent builds them, and everyone else just uses them.**

[What it is](#what-it-is) · [How it fits together](#how-it-fits-together) · [Try it](#try-it-on-your-computer) · [Your agent](#your-agent-and-what-it-costs) · [Security](#security-and-privacy) · [What it needs](#what-it-needs) · [Run a server](#run-a-server) · [Docs](#more-documentation)

</div>

> **Status: beta, version 0.4.0.** Things still change from one version to the next. You can try Tilee at [tilee.app](https://tilee.app), which has open sign-up for a limited number of accounts, or run it yourself, on your computer or on a server. Without an account you can try ready-made tiles in [its gallery](https://tilee.app/gallery). tilee.app is a beta too: nothing on it is safe from loss, so put nothing there that you cannot lose, and a workspace there holds the sign-in of your agent ([Security and privacy](#security-and-privacy)). Tilee has a large test suite, but it is not a finished service.

## What it is

Tilee is a board of **tiles**. A tile is a small app made for one situation in your life: a shopping list your household edits together, a sourdough planner that checks your flour against the next bake, a budget, a chore plan. Each keeps its own data and shows it live. You don't pick from a fixed set. You tell your own AI coding agent in plain words what you want, it writes or changes the tile, and the board shows the change as soon as it is saved. For example:

> *"Add a stock section to my sourdough planner and compare it with the bake plan, so I see what to buy before I start."*

**One person builds, everyone uses.** Only the person who builds needs an AI agent. The people you share a tile with, a family, a club or a small team, open it and use it without any AI of their own. Clay Shirky called software made for one particular group [situated software](https://gwern.net/doc/technology/2004-03-30-shirky-situatedsoftware). Tiles are situated apps, and an agent makes them quick enough to be worth building for five people.

Here the builder finds a sourdough planner that someone on the server offered, puts it on the board, and adds a stock tab to it:

![The builder finds a sourdough planner in the server's library and puts it on the board; asked for a stock section, it changes the tile, and the new Stock tab shows up while it works.](docs/media/builder.gif)

- **Live without the AI.** A tile's data is refreshed by a small script that uses no AI model, so a tile stays current without using your agent.
- **Now.** A strip at the top for what matters today, put there by your assistant, a routine or a tile's script, and gone when its time is up.
- **Two chats with your agent.** *Assistant* works with your data and your day; *Builder* changes tiles, layout and look, and each of its changes is a commit in your board's history that you can restore.
- **Tiles around a program.** Your agent can set up a program from PyPI in your workspace, at exact versions and only after your yes to its packages and the hosts it may reach, and build a tile around it. The tile first shows a set-up card that walks you through signing in to the service and a first import.
- **Jobs and what collects over time.** A long task, such as importing years of history, is a job you start on the tile, which shows its progress and lets you stop it; a job may ask you one thing first, such as how far back to go. What a workspace collects stays in its own PostgreSQL database and file space.
- **Yours to arrange.** Light and dark, several styles, accent colour, fonts and backgrounds; arranging by drag or keyboard; works on a phone; English and German. Where the server's operator has set it up, you can also write to your assistant through Telegram (which passes it through Telegram's servers) and be told things there or by mail.
- **Apps with access.** Where the server's operator has switched it on, you can add your board to an AI app of your own, such as Claude (also in its phone apps) or ChatGPT, as a remote MCP server. You sign in at your server and choose what the app may do: read your tiles, change their data and Today, and message your assistant, never more than your assistant may in a chat. In Settings you see each app and can remove its access.
- **Help on the page.** `/help` (German `/hilfe`) explains the board part by part for the people who use it, as this server is set up; every page links it.

**A gallery** of starter tiles (weather, to-do, shopping list, budget, chores, birthdays, habits and more), tiles other people on your server offered, and tile ideas from public galleries. Try a tile before you take it, use it as it is or have your agent reshape it; one that brings scripts or a project of packages shows them, with their packages and hosts, before you take it. A tile you offered can be proposed for everyone to the [gallery of tile ideas](https://github.com/andretheile/tilee-gallery): with a GitHub account of your own, or, where the server's operator has set it up, from the page without one, after the server's administrator has looked at it. Adding a tile from the gallery needs no AI:

![In the gallery, a weekly whiteboard that someone on the server offered is added to the board, with no AI connected yet.](docs/media/gallery.gif)

**Share one tile, not your board.** With one person by their handle, with several at once, with everyone on your server, or by a public link. Give them edit rights, and two people changing the tile at once do not silently undo each other.

Here the assistant clears the shopping list and adds what the sourdough planner is missing, and the list is then shared with the family, who may edit it:

![Asked in the chat, the assistant reads the shopping list and the sourdough planner, clears the list and adds the whole wheat flour the bake still needs; the list is then shared with a list of people called Family, with edit rights.](docs/media/assistant-sharing.gif)

## How it fits together

- **The hub** is the server. It keeps the accounts, each board, every tile's data and who may see what, and it serves the page you open in your browser. Its database is SQLite. No AI agent runs on it.
- **A workspace** is a Docker container that belongs to one person. It holds that person's board as files in a Git repository, their own agent's command-line tool (CLI) with their own sign-in, the scripts and jobs of their tiles, and what collects over time: a PostgreSQL database of its own and a file space. It runs on the hub's server, or on the person's own computer; either way it connects to the hub, never the other way round.
- **The runner** is the small program inside a workspace that talks to the hub: it sends the board's files up, starts your agent when you write in the chat or a routine comes due, and runs the refresh scripts and jobs.
- **Tiles** are shown in sandboxed frames that come from a second address of the hub, kept apart from the page itself.

Depending on how its server is set up, an account may also have no workspace: then the hub keeps its board alone, with the gallery's tiles that need no script, its look and what others share with it. Building and changing tiles with an agent needs a workspace.

```mermaid
flowchart LR
    Browser["Browser or phone"] <-->|HTTPS| Hub["Hub: accounts, boards, tile data (SQLite)"]
    Hub -->|tile pages, second origin| Tiles["Tiles in sandboxed frames"]
    Browser --- Tiles
    Workspace["Workspace (Docker): Git repo, your agent CLI, scripts and jobs, PostgreSQL, file space, runner"] -->|connects out| Hub
```

More in [`docs/architecture.md`](docs/architecture.md).

## Try it on your computer

This runs a board on its own, on your computer, with no account and no Docker. You need macOS or Linux, Node.js 22.22 or later, [pnpm](https://pnpm.io/) 10 and git. In a copy of this repository:

```sh
pnpm install
pnpm dev:init    # makes dev-workspace/, the board's folder, from workspace-template/
pnpm dev
```

Open **http://localhost:4400**. The board of `dev-workspace/` starts empty.

In a second terminal, change the board from its folder. The page updates without a reload. Here the two reference tiles that the builder copies from, in `examples/`, become tiles of the board:

```sh
cd dev-workspace
mkdir -p widgets && cp -R examples/todo examples/weather widgets/
echo '{"version":1,"title":"My board","pinned":[{"widget":"todo","x":0,"y":0,"w":3,"h":3},{"widget":"weather","x":3,"y":0,"w":4,"h":3}]}' > board.json
./bin/board check                         # checks every tile and lists their errors
echo '{"items":[{"id":"1","text":"Try Tilee","done":false}]}' | ./bin/board data set todo -
./widgets/weather/refresh.mjs             # fetches a forecast from Open-Meteo (the place is set at the top of the script)
```

**What this local board has, and what it lacks.** It has the board, live updates, `bin/board` and the look from `theme.json`, and any file you edit under `dev-workspace/widgets/` shows on the board when you save it. It has no accounts, no chat in the page, no gallery, no sharing and no history panel, and nothing runs a refresh script by itself.

**To have an agent build tiles here,** start your own coding agent CLI (for example Claude Code or Codex, signed in with your own account) inside `dev-workspace/` and ask it for a tile, such as *"Make a tile that counts down to my holiday on 12 July."* It follows `AGENTS.md` in that folder, and the board shows each file as it is saved. It runs as you, with your rights, like any program you start yourself.

For the chat in the page, the gallery, sharing and history, you need a server: see [Run a server](#run-a-server).

## Your agent and what it costs

Tilee has no AI of its own. Each person connects their own coding agent in their own workspace and signs in on the vendor's own site. From the page you can connect **Claude Code**, **Codex**, **GitHub Copilot CLI**, **Grok Build** and the **Antigravity CLI**; **OpenCode** (which takes API keys of many providers; in a server's image only when it is built with it) is signed in from a terminal in the workspace ([`docker/README.md`, "Signing in to an agent"](docker/README.md#signing-in-to-an-agent)). You can switch agents and choose a model for each kind of run; your tiles, their data and the board's history stay where they are. Here a new account gets its workspace and connects the Antigravity CLI through Google's own sign-in page:

![A new account gets its workspace, connects the Antigravity CLI in the Agents panel through Google's sign-in page, and the board's first steps then show the AI as connected.](docs/media/your-ai.gif)

- **What it costs.** The software costs nothing. Agent runs use your own subscription or API key and count against its allowance; looking at the board and refresh scripts use none. Without an agent you can still add tiles from the gallery and use what others share with you.
- **Open models, at a provider or at home.** You don't need one of the big vendors. Through OpenCode, open-weight models such as DeepSeek V4.1 Flash and Qwen4 35B do both jobs, building tiles and assisting, at about a cent per task ([first benchmark](eval/REPORT.md)). A workspace on your own computer can also use a model that runs at home, on a PC with a graphics card or a Mac mini. A 20B model there already does the assistant's job; building tiles is not dependable with it yet, which should change as local models get more efficient.
- **When your agent runs.** When you send it a message, and by itself only for routines you have set up or allowed: on their schedule, or when a tile's script asks for its routine, if you allowed that as well. A routine your agent proposes does not run until you allow it.
- **Vendors' terms.** Whether a vendor lets you use your subscription in a workspace on a server that someone else runs and others share, or for routines that run while you are away, depends on that vendor's terms: check them before you sign in. An API key is the way vendors offer for running their agent on a server.

## Security and privacy

- **A workspace on a server holds your agent's sign-in**, and whoever runs that server can reach it, as they can the accounts and every board with its data. Use a server whose operator you trust, or run your own. A workspace on your own computer keeps your agent's sign-in, your tiles' keys, its database and its file space there; your board and its data are still kept by the hub.
- **People you share a tile with** see that tile and its data, and nothing else of your board. Stopping a share stops their access from then on; what they saw before, they may have kept.
- **Your sign-ins and keys.** The board never asks for your vendor password. Where the page passes something on for you (the code a vendor's sign-in page shows, or a key a tile's script needs), your browser encrypts it for your workspace, and the hub relays it without being able to read it.
- **Tiles are sandboxed, with known limits.** A tile runs in a sandboxed frame on a separate origin and cannot read the page, your session or other tiles. It can still use scripts from two code hosts (`cdn.jsdelivr.net`, `cdnjs.cloudflare.com`), which the hub fetches and serves itself so that no viewer's browser asks them, and send what it holds to any address through the browser's WebRTC: a tile someone else wrote is their code, and the page says so before you take one.
- **Agents in a workspace.** The agent CLIs, the refresh scripts and the runner run as separate Unix users, so that what an agent runs is kept away from the workspace's token, your tiles' keys and other agents' sign-ins. How far each agent is also kept from its own sign-in differs by agent, and the agents panel shows it. Text in a mail or on a web page can still steer an agent that reads it: a routine your agent proposes, a project of packages it wants to set up, a job it wants to start and a site an embed tile wants to show wait for your approval.
- **An app you let in** (Apps with access) sends what it reads to its vendor: your tiles' data, Today, your routines and your assistant's answers, the data of tiles others share with you, and the names and handles of other people (who changed a tile, who shares a tile). The hub cannot see or limit what the vendor's app does with it, and text in a tile can steer the vendor's model as it can steer your agent. An app's tokens work only at the board's MCP endpoint, and a routine it proposes waits for your approval. No vendor's app has been tried with it yet.

The details, and what stays open, are in [`docs/operator-guide.md`](docs/operator-guide.md). To report a security weakness, see [`SECURITY.md`](SECURITY.md).

## What it needs

Tilee's containers run on **64-bit Linux, on x86-64 (amd64) or arm64**: a Linux server or computer, or Docker Desktop, which runs them in a Linux machine of its own. A 32-bit system, such as the 32-bit Raspberry Pi OS, does not work. Docker Engine 26 or later and Docker Compose 2.26 or later. A Raspberry Pi 4 or 5 with the 64-bit system is expected to work but has not been tried: [`docker/README.md`, "On a Raspberry Pi"](docker/README.md#on-a-raspberry-pi).

| | Memory | Processors | Disk |
|---|---|---|---|
| **A hub alone** (boards kept by the hub, or workspaces on people's own computers) | 1 GB; 2 GB recommended | 2 | 10 GB; an SSD recommended |
| **A hub with the workspaces it runs** | 4 GB for one person; about 1.5 GB more for each workspace awake at the same time: 8 GB for a family, 16 GB for about ten people whose workspaces sleep when unused | 2; 4 recommended | about 25 GB, and room for each workspace's allowance (8 GB by default); an SSD |
| **A workspace on your own computer** | 2 GB, with `BOARD_WS_MEMORY=1g` and one agent; 4 GB recommended | 2 | 15 GB free to build its image; an SSD recommended |

The memory a server gives each workspace is a limit, not what it uses: the provisioner gives each 1.5 GB (`PROVISION_MEMORY`) and starts no more than fit in its budget (`PROVISION_MEMORY_BUDGET`, 12 GB), and `scripts/add-workspace` gives 2 GB (`BOARD_WS_MEMORY`). Measured on x86-64: an idle hub about 180 MB, the provisioner about 30 MB, search by meaning (optional) about 410 MB, a workspace about 180 MB while idle and about 660 MB after agent runs. Docker must be able to limit a container's memory; where it cannot, the scripts refuse to start other people's workspaces ([`docker/README.md`, "When Docker cannot limit memory"](docker/README.md#when-docker-cannot-limit-memory)). Building the workspace image with every agent program takes about 3 GB of disk for the image and more while it builds; without agent programs (`WITH_AGENTS=0`) it is much smaller.

**Network.** A hub needs ports 80 and 443 reachable from its users (and from Let's Encrypt, for Caddy's certificates), two host names, and outgoing HTTPS (certificates, the tiles' script libraries it fetches, public galleries of tile ideas), plus your mail server if you set up mail. A workspace needs only outgoing HTTPS: to its hub, to its agent's vendor, to package registries and to whatever its tiles' scripts fetch. It opens no port, on a server or on your own computer.

## Run a server

A server runs the hub and, if you like, the workspaces of the people on it. You need a Linux server with Docker Engine 26 or later and Docker Compose 2.26 or later ([What it needs](#what-it-needs)), ports 80 and 443 open, and two host names pointing at it: one for the board and one for the tiles, best on different domains. In a copy of this repository on the server:

```sh
cp .env.example .env     # set BOARD_HOST, WIDGET_HOST and ACME_EMAIL
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/up               # builds and starts the hub behind Caddy, and waits until it is healthy
```

Start and update the hub with `scripts/up` every time: a plain `docker compose up` leaves existing workspaces unable to reach a new hub container. [`docker/README.md`](docker/README.md) goes on from here: TLS behind an existing Traefik, the first account and its workspace, who may sign up, mail, backups and updates. By default new accounts come by invitation from you, and you make their workspaces on the server; a server can also let people run their workspace on their own computer.

## Writing a tile

Every tile is a small folder in the workspace, with no build step:

```text
widgets/todo/
├── widget.json   # title, default size, and an optional refresh schedule
├── index.html    # one self-contained page: HTML, CSS and JavaScript
└── refresh.mjs   # optional: a script that fetches fresh data, without an AI model
```

Inside `index.html` the hub provides `window.board`: `board.data` and `board.onData(fn)` to read the tile's data, `board.setData(value)` and `board.update(fn)` to change it (`update` tries again when someone else changed the data meanwhile), and `board.theme` with `board.onTheme(fn)`; and CSS variables such as `--board-surface`, `--board-fg` and `--board-accent`, so that the tile matches the board's look. The full rules are in [`workspace-template/AGENTS.md`](workspace-template/AGENTS.md), which your agent reads. Files, code and commands say `widget` where the page says tile.

## More documentation

| Document | Read it for |
|---|---|
| [`docker/README.md`](docker/README.md) | Running a server: deploying, settings, workspaces, agents' sign-in, mail, Telegram, the provisioner, updates, backups |
| [`docs/operator-guide.md`](docs/operator-guide.md) | What a server keeps apart: tokens, the tiles' sandbox, who runs as whom in a workspace, what an agent can reach, what stays open |
| [`docs/publishing.md`](docs/publishing.md) | Publishing tiles, data or a static site into an account from another repository or CI |
| [`workspace-template/AGENTS.md`](workspace-template/AGENTS.md) | The manual your agent follows when it builds tiles, with its chapters in [`manual/`](workspace-template/manual/) (projects, package tiles, jobs, the database and file space) |
| [`docs/architecture.md`](docs/architecture.md) | The parts, what talks to what, where trust ends, and where each part lives in the tree |
| [`DESIGN.md`](DESIGN.md) | The board's look: what holds for every style, and the standard look |
| [`gallery/README.md`](gallery/README.md), [`tilee-gallery`](https://github.com/andretheile/tilee-gallery) | The starters and the copy of the shared gallery in this tree; the gallery of tile ideas itself, and how to propose one |
| [`eval/README.md`](eval/README.md) | Comparing agents and models on fixed builder and assistant tasks, against your own hub |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Getting the tree running, the tests, and proposing a change |

## Questions and reports

- Questions, ideas and bugs: open an issue in this repository.
- A security weakness: report it privately, as [`SECURITY.md`](SECURITY.md) says, not in a public issue.

## Licence

Tilee is licensed under the [Apache License, Version 2.0](LICENSE).
