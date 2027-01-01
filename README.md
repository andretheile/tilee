<div align="center">

# Tilee

**Personal apps you can change until they fit. Your own AI coding agent builds and changes them, Tilee runs them, and the people you share them with just use them.**

All of it can run on your own PC, with an open model as the AI for the whole family and without a subscription.

[What it is](#what-it-is) · [What it does](#what-it-does) · [AI at home](#your-own-ai-at-home) · [Try it](#try-it-on-your-computer) · [Your AI](#your-ai-and-what-it-costs) · [Run a server](#run-a-server) · [Security](#security-and-privacy) · [Docs](#documentation)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/board-dark.png">
  <img src="docs/media/board-light.png" width="860" alt="A board with made-up data. The day's sentence, “Maya turns 30 today. You bring the cake.”, is the headline, with four lines of what is due under it. Below are tiles for weather, to-dos, birthdays, a budget, habits, a countdown and a shopping list.">
</picture>

</div>

> **Status: beta, version 0.6.18.** Things still change from one version to the next, and nothing on a server that runs Tilee is safe from loss. Try ready-made tiles in the [gallery](https://tilee.app/gallery) without an account, sign up at [tilee.app](https://tilee.app) while it has places, or run Tilee yourself.

## What it is

Tilee is a board of **tiles**. A tile is an app made for one situation in your life: a shopping list your household edits together, a budget, a chore plan, a sourdough planner that checks your flour against the next bake. It can be one list, or a whole app with a menu, tabs and windows. You tell your own AI coding agent in plain words what you want. It writes or changes the tile, and the board shows the change as soon as it is saved:

> *"Add a stock section to my sourdough planner and compare it with the bake plan, so I see what to buy before I start."*

![A clip with made-up data. Someone types this request into the chat of the Builder, next to a sourdough planner on the board. The tile gets a section “Stock”, which marks that 30 g of whole wheat flour have to be bought.](docs/media/build.gif)

**It runs where it is built.** An AI can write an app in minutes. Then the app needs a place to run, somewhere to keep its data and a way for others to open it. A tile has all three as soon as it is saved: Tilee serves it, keeps its data and lets in whom you choose. There is nothing to deploy and no hosting to look for: one server runs them all, [tilee.app](https://tilee.app) or one of your own.

**One person builds, everyone uses.** Only the person who builds needs an AI. The family, club or small team a tile is shared with opens it and uses it without one. Clay Shirky called software made for one particular group [situated software](https://gwern.net/doc/technology/2004-03-30-shirky-situatedsoftware). An agent makes it quick enough to be worth building for five people.

## What it does

### Tiles

- **Ready-made or your own.** The gallery has starters (weather, calendar, to-do, shopping, budget, chores, birthdays, contracts, a photo slideshow and more), tiles that people on your server offered, and tiles from the [shared gallery](https://github.com/andretheile/tilee-gallery). Try one before you take it, use it as it is, or have your agent change it. Taking one needs no AI.
- **Current without AI.** A small script fetches a tile's fresh data on a schedule and uses no AI model. You can write one yourself on the page, in Python, JavaScript or for the shell, and its tile shows what it prints.
- **Buttons that do something.** A tile can change something at a service, such as the volume of the music in the kitchen, once you allowed what its buttons may do.
- **Files.** Give a tile a spreadsheet, a photo or a duty roster. You see what would change, and nothing is written until you say so.
- **A way back.** Undo a change to a tile's contents for up to 30 days. Every version of a tile and of the board is in its history.
- **Larger things.** A tile can stand on a program from PyPI, a long import that runs as a job, and a PostgreSQL database of your own.

### Your day and your assistant

![A clip with made-up data. A board opens on the sentence “Maya turns 30 today, and it stays dry until tonight.” A line in Today and a to-do are ticked off, and the Budget tile opens in a window. Then the same board goes through five looks.](docs/media/day.gif)

- **Today** stands at the top: what is due or overdue in your tiles, without any AI. Tick it there, or put it off until tomorrow.
- **Two chats.** The *Builder* changes tiles, layout and look. The *Assistant* works with your data and your day and never changes a tile. Each tile can have a chat of its own.
- **Routines** let the assistant do something on a schedule, such as a summary every morning. One that your agent proposes runs only after you allow it.
- **What it knows about you** is yours to read, correct and delete, as pages or as a picture, linked with your own notes in the tile Notebook. You can show single notes to other people.
- **Away from the board** it reaches you by notification, Telegram or mail, and you can let your own AI app, such as Claude, use the board over MCP. Each server decides which of these it offers.

![A clip with made-up data. The tile Notebook opens, and someone writes a note, “Emil’s birthday”, with two names in brackets, which become links. The graph shows it among the other notes and what the assistant noted. Pressing Emil, then Swimming, brings each to the middle with what is known about it, and from there the note about swimming opens.](docs/media/notebook.gif)

### Together

- **Share one tile, not your board:** with one person by their handle, with a list of people, with everyone on your server, or by a public link. You choose who can look and who can tick and add.
- **Ask the others.** "Who can drive on Saturday?" is answered with one press, and a yes can enter itself in the tile.
- **Wish for a change.** Whoever has your tile says what is missing. Your builder makes it with one press of yours, you look at it first, and then everybody has it.
- **See what changed.** A tile says "Mira added 3 things" since you last looked.
- **What must fit.** Give your assistant a rule, such as "every match has four cars". From then on the server checks it without AI and tells you in Today what does not fit.

![A clip with made-up people. Kim shares the tile “Daycare” with Grandma, who opens it on a phone. Nobody can collect Emil on Thursday, so Kim asks her. Grandma presses Yes, and her name stands in the tile on both screens.](docs/media/together.gif)

### Your look

Six looks, each in light and dark: Calm, Glazed tiles, Tear-off calendar, One line each, Terminal and Contrast. The board works on a phone, by keyboard and on a wall tablet, in English and German.

![The same board in the six looks: Calm, Glazed tiles and Tear-off calendar above, One line each, Terminal and Contrast below.](docs/media/looks.png)

## Your own AI at home

A PC with a graphics card, or a Mac with an M chip, can be the AI for everyone on your server. It runs an open model, so nobody needs a subscription or a key, and what you write goes to that computer and to no AI vendor.

**Tried and measured:** on a PC with a Radeon card with 16 GB, the open model Muse Glimmer 1.5 30B did 21 everyday tasks as the Assistant and the Builder, three times each, and failed none. See [the results](eval/REPORT-2026-12-30.md) and [the benchmark with all its tasks](eval/README.md), or [run it on your own computer](eval/local/README.md).

![Two screens with made-up people, in which a stand-in plays the AI. On a computer, Kim has asked the chat which paint fits an old wooden door and has an answer in three steps; beside it is the list of Kim's conversations. On a phone, Alex begins one and chooses between two models: “Family AI”, on the PC in the study, and “Homework AI”, on the Mac mini.](docs/media/chat.png)

- **A chat for the family,** at `/chat` behind your server's address. You ask, read, and go on later on another device. Everybody has conversations of their own, and on a phone it can stand on the home screen as an app beside the board. It only talks: it sees nothing of the board and does not look on the internet.
- **The same AI on the board.** There it is the Assistant, does the routines and builds tiles as the Builder. When it searches the web for that, the search words go to Exa, a search service.
- **Several models, with names of your own,** such as "Family AI" and "Homework AI", on as many computers as you like. You say who may use which, and people choose one for each conversation. With your key from OpenRouter you can add paid ones, with a monthly limit for each person.
- **One line connects a computer.** You paste it into the terminal there. It fetches a model that fits the graphics card, or takes one that Ollama, LM Studio, vLLM or llama.cpp has there already. The computer calls your server, so nothing at home has to be opened.

**Everything on one computer:** [Tilee Server](https://tilee.app/selfhost) sets up the board and the chat on a PC or a Mac, with the model if its graphics card can carry one, and without a terminal ([more](#run-a-server)). Or [just the chat](docker/README.md#just-the-chat), which needs little memory; the boards can come later with one click.

**What to expect.** It is slower than the large AIs: in that benchmark a task took the Assistant half a minute to 3 minutes, and a tile the Builder mostly 4 to 10 minutes. A card from 8 GB or a Mac from 16 GB gets a smaller model, which we have not measured, and we have not tried a large one on a Mac or an NVIDIA card yet: [tell us](https://github.com/andretheile/tilee/issues) how yours does. The AI is there while its computer is awake, and whoever has that computer could read what is asked. [The guide](docker/README.md#the-servers-own-ai) has the details.

## How it fits together

```mermaid
flowchart LR
    Browser["Browser or phone"] <-->|HTTPS| Hub["Hub: accounts, boards, tile data (SQLite)"]
    Hub -->|second origin| Tiles["Tiles in sandboxed frames"]
    Browser --- Tiles
    Workspace["Workspace (Docker): board as a Git repository, your agent, scripts, PostgreSQL"] -->|connects out| Hub
    Model["Open model on a computer at home (optional)"] -->|connects out| Hub
```

- **The hub** is the server. It keeps accounts, boards and tile data, decides who sees what, and serves the page. No agent runs on it.
- **A workspace** is one person's Docker container, on the hub's server or on their own computer. It holds their board as a Git repository, their agent with its sign-in, and their tiles' scripts and database. It always connects to the hub, never the other way round.
- **An open model** can be the AI for everyone on the server. Its computer connects to the hub too, and answers what the chat and the agents ask.
- **Without a workspace** the hub keeps a board by itself: tiles from the gallery that need no script, sharing, the look and the family chat all work, and there is no agent.

[`docs/architecture/`](docs/architecture/README.md) has the details.

## Try it on your computer

This is a board of its own, without an account or Docker. You need macOS or Linux, Node.js 22.22 or later, [pnpm](https://pnpm.io/) 10, [Rust](https://rustup.rs) and git. In a copy of this repository:

```sh
pnpm install
pnpm dev:init    # makes dev-workspace/, the board's folder
pnpm dev         # then open http://localhost:4400
```

The board starts empty. In a second terminal, put the two example tiles on it:

```sh
cd dev-workspace
mkdir -p widgets && cp -R examples/todo examples/weather widgets/
echo '{"version":1,"title":"My board","pinned":[{"widget":"todo","x":0,"y":0,"w":3,"h":3},{"widget":"weather","x":3,"y":0,"w":4,"h":3}]}' > board.json
./bin/board check                 # checks every tile and lists its errors
./widgets/weather/refresh.mjs     # fetches a forecast from Open-Meteo
```

To have tiles built, start your own coding agent (such as Claude Code or Codex) in `dev-workspace/` and ask for one: *"Make a tile that counts down to my holiday on 12 July."* It follows the `AGENTS.md` there, and the board shows each file as it is saved. It runs as you, with your rights.

This local board has no accounts, chat, gallery, sharing or history, and runs no script by itself. For those you need a server.

## Your AI and what it costs

Tilee costs nothing. The AI is an [open model at home](#your-own-ai-at-home) for everyone on the server, or each person connects their own agent and signs in on its vendor's site, with a subscription or an API key. Both work side by side.

- **Agents:** Claude Code, Codex, GitHub Copilot CLI, Grok Build and the Antigravity CLI connect from the page, which also installs them where a server does not have them. So does OpenCode, with the key of one of many providers. You can switch at any time, and your tiles and data stay.
- **When it runs:** when you write to it, and by itself only for routines you set up or allowed. Looking at the board and refreshing tiles use none of your plan.
- **Open models from a provider** work through OpenCode. In our small benchmark two of them built every tile asked for, at about a cent per task ([results](eval/REPORT.md)).
- **Vendors' terms** decide whether your subscription may be used on a server that someone else runs, or for routines while you are away. Check them before you sign in. An API key is the way vendors offer for servers.

## Run a server

At home, without a terminal: [Tilee Server](https://tilee.app/selfhost) for macOS, Windows and Linux, which brings Docker along and later manages it all. Or one command on a computer with Docker, at home or rented:

```sh
docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server
```

Both ask a few questions, in English or German, set everything up and show your invitation as a link and as a picture to scan. You need no domain: at home, your family gets in through a tunnel, by your router's own name, or in the home network only; on a rented server, by a name or its bare address. Nothing depends on tilee.app. [The ready server](docker/README.md#the-ready-server) says what each way means, and how the same later invites people, updates, backs up and removes it all. If the computer's graphics card can carry an open model, that is [the AI for everyone](#your-own-ai-at-home). Otherwise each person connects their own.

By hand, you need a copy of this repository on a 64-bit Linux server, two host names that point at it (one for the board, one for the tiles, best on different domains) and ports 80 and 443 open:

```sh
cp .env.example .env     # set BOARD_HOST and WIDGET_HOST
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/up               # builds and starts the hub behind Caddy, and waits until it is healthy
```

Always start and update the hub with `scripts/up`, not with `docker compose up`, which leaves the workspaces unable to reach it. Instead of building the hub, you can run the [signed image of a release](docker/README.md#official-builds) (after version 0.5.0). [`docker/README.md`](docker/README.md) goes on from here: the first account, who may sign up, an existing Traefik, mail, Telegram, updates and backups.

### What it needs

64-bit Linux on x86-64 or arm64, or Docker Desktop, with Docker Engine 26 and Docker Compose 2.26 or later.

| | Memory | Processors | Disk (SSD) |
|---|---|---|---|
| **A hub alone** | 1 GB; 2 GB recommended | 2 | 10 GB |
| **A hub with the workspaces it runs** | 4 GB for one person, 8 GB for a family, 16 GB for about ten people | 2; 4 recommended | about 25 GB, and up to 8 GB for each workspace |
| **A workspace on your own computer** | 2 GB with one agent; 4 GB recommended | 2 | 15 GB free |

What these numbers rest on, and what a server has to reach, is in [`docker/README.md`, "How much a server needs"](docker/README.md#how-much-a-server-needs).

## Security and privacy

- **Whoever runs a server can read what is on it:** accounts, boards, their data, and the agents' sign-ins in the workspaces it runs. Use a server whose operator you trust, or run your own. A workspace on your own computer keeps the sign-ins, keys, scripts and database there, while your board and its data still go through the hub.
- **People you share a tile with** see that tile and its data, and nothing else of your board.
- **What your assistant noted** is yours alone, until you show somebody single notes. They see the words you showed them, only to look, and what your assistant adds or changes later waits for your yes.
- **A tile runs in a sandboxed frame** on a separate origin and cannot read the page, your session or other tiles. It can still pass on what you type into it (through WebRTC), so take a tile only from someone you trust. The page says so before you take one, and shows its scripts.
- **In a workspace**, agents, scripts and the program that talks to the hub run as separate Unix users, away from each other's sign-ins and keys. A mail or a web page can still steer an agent that reads it, so routines, packages and jobs it proposes wait for your yes.
- **An AI app you let in** sends what it reads to its vendor, including tiles that others share with you. If it may write to your assistant, it can also learn what the assistant read for you before in the same conversation, such as notes that others show you.

[`docs/operator-guide.md`](docs/operator-guide.md) says how each of these holds and what stays open. Report a weakness privately, as [`SECURITY.md`](SECURITY.md) says.

## Writing a tile

A tile is a small folder with no build step. Files and commands call it a `widget`.

```text
widgets/todo/
├── widget.json   # title, default size, and an optional refresh schedule
├── index.html    # one self-contained page: HTML, CSS and JavaScript
└── refresh.mjs   # optional: fetches fresh data, without an AI model
```

In the page, `board.onData(fn)` reads the tile's data, `board.update(fn)` changes it without undoing what someone else changed meanwhile, and CSS variables such as `--board-accent` follow the board's look. The full rules are in [`workspace-template/AGENTS.md`](workspace-template/AGENTS.md), the manual your agent reads.

## Help build it

Tilee needs people who work on its code: the server and the workspaces in Rust, the page in TypeScript. The [good first issues](https://github.com/andretheile/tilee/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) name the files to start in and the tests to run, and [`CONTRIBUTING.md`](CONTRIBUTING.md#your-first-change-to-the-code) takes you from there to a pull request.

Open source needs strong hosting, and open models that build for it. Two pieces of that are missing here: [hosting open source programs that keep running](https://github.com/andretheile/tilee/issues/14), and [letting a website that you publish show live data](https://github.com/andretheile/tilee/issues/5).

![A clip with made-up people, in which a stand-in plays the AI. Sam asks for an app for a hack night, and an open model builds it on the board. Noor opens it on a phone and ticks off the projector, and it is ticked on Sam's board too. Then a list says what works today, apps on a server of your own and open models that build them, also one on your own computer, and which two pieces are still to be built.](docs/media/contribute.gif)

## Documentation

| Document | Read it for |
|---|---|
| Help, at `/help` on every server | Using the board, in short, and the full documentation, a page for each topic; in English and German |
| [`docker/README.md`](docker/README.md) | Running a server: settings, workspaces, sign-in, mail, updates, backups |
| [`docs/operator-guide.md`](docs/operator-guide.md) | What a server keeps apart, what an agent can reach, what stays open |
| [`docs/architecture/`](docs/architecture/README.md) | How Tilee is built and why, for developers, in the twelve chapters of [arc42](https://arc42.org): what it must do, its parts, what happens in them, the decisions with their reasons, the risks |
| [`docs/between-servers.md`](docs/between-servers.md) | How two Tilee servers share a tile: keys, signed messages, who may take part |
| [`docs/events.md`](docs/events.md) | Everything a server gives out to a monitoring program of its operator's |
| [`docs/publishing.md`](docs/publishing.md) | Publishing a tile, its data or a static site from another repository |
| [`docs/deployments.md`](docs/deployments.md) | Deploying a server from GitHub, branch by branch |
| [`workspace-template/AGENTS.md`](workspace-template/AGENTS.md) | Building tiles, with chapters in [`manual/`](workspace-template/manual/) |
| [`DESIGN.md`](DESIGN.md) | The looks, and what holds for each of them |
| [`gallery/README.md`](gallery/README.md) | The starters, and the copy of the shared gallery |
| [`eval/README.md`](eval/README.md) | Comparing agents and models, and the hub under load |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Your first change, getting the tree running, the tests, proposing a change |

Questions, ideas and bugs are welcome as [issues](https://github.com/andretheile/tilee/issues).

## Licence

[Apache License, Version 2.0](LICENSE). Parts made by others are listed in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
