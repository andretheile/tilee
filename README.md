<div align="center">

# Tilee

**Personal apps you can change until they fit. Your own AI coding agent builds and changes them, Tilee runs them, and the people you share them with just use them.**

**The AI can run on your own PC, too.** An open model on your graphics card builds the apps and chats with the whole family, without a subscription or a key. Or connect Claude Code, Codex and others.

Download Tilee Server for [**Windows**](https://github.com/andretheile/tilee/releases/latest/download/Tilee-Server-Windows.exe), [**Mac**](https://github.com/andretheile/tilee/releases/latest/download/Tilee-Server-Mac.dmg) or [**Linux**](https://github.com/andretheile/tilee/releases/latest/download/Tilee-Server-Linux-amd64.deb). It asks a few questions and sets up everything, also the AI. You need no terminal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/board-dark.png">
  <img src="docs/media/board-light.png" width="860" alt="A board with made-up data. The day's sentence, “Maya turns 30 today. You bring the cake.”, is the headline, with four lines of what is due under it. Below are tiles for weather, to-dos, birthdays, a budget, habits, a countdown and a shopping list.">
</picture>

</div>

> **Status: beta, version 0.7.2.** Things still change from one version to the next, and nothing on a server that runs Tilee is safe from loss. Try ready-made tiles in the [gallery](https://tilee.app/gallery) without an account, sign up at [tilee.app](https://tilee.app) while it has places, or run Tilee yourself.

## What it is

Tilee is a board of **tiles**. A tile is an app made for one situation in your life: a shopping list your household edits together, a budget, a chore plan, a sourdough planner that checks your flour against the next bake. It can be one list, or a whole app with a menu, tabs and windows. You tell your AI in plain words what you want. It writes or changes the tile, and the board shows the change as soon as it is saved:

> *"Add a stock section to my sourdough planner and compare it with the bake plan, so I see what to buy before I start."*

![A clip with made-up data. Someone types this request into the chat of the Builder, next to a sourdough planner on the board. The AI on their PC gives the tile a section “Stock”, which marks that 30 g of whole wheat flour have to be bought. At the end the settings show Claude as another AI to choose.](docs/media/build.gif)

The people in all pictures and films here are made up, and prepared answers stand in for the AI.

An AI can write an app in minutes. Then the app needs a place to run, somewhere to keep its data and a way for others to open it. A tile has all three as soon as it is saved: Tilee serves it, keeps its data and lets in whom you choose. One server runs all your tiles, your own or [tilee.app](https://tilee.app).

Only the person who builds needs an AI. The family, club or small team a tile is shared with opens it and uses it without one. Clay Shirky called software made for one particular group [situated software](https://gwern.net/doc/technology/2004-03-30-shirky-situatedsoftware). An agent makes it quick enough to be worth building for five people.

## Your own server, with its own AI

![A clip with made-up people, in which a stand-in plays the AI and nothing is installed. Kim sets up Tilee in the window of Tilee Server, for the home network only, and chooses the AI on the PC itself. A drawing shows the line to the internet being cut, while the PC with Tilee and an open AI model stays connected to laptop and phone. Then Alex asks the chat on a phone how candle wax comes out of a tablecloth and gets an answer, and Kim asks for a tile about running, which appears on the board.](docs/media/home.gif)

1. **Download Tilee Server and open it.** Windows and macOS warn you the first time, because they do not know its maker. The guide says [what to press](docs/running-a-server.md#tilee-server-without-a-terminal).
2. **Answer a few questions,** such as how your family gets to your Tilee and whether this computer is its AI. Tilee Server names the best model for your graphics card. It installs that and everything else, also Docker.
3. **Invite your family** with a link or with a picture to scan. They need no app and no account anywhere else.

Later the same window makes backups, updates Tilee and invites more people. Leave the computer on, as nobody gets in while it is off or asleep.

### What its AI does

- **It builds apps.** You describe one to the Builder, a chat beside your board, and the app appears there as a tile. An open model takes some minutes for that.
- **It helps with your day.** As the Assistant it changes what is in your apps, answers questions about them and does routines, such as a summary every morning.
- **It chats with everyone,** at `/chat` on your server. Each person has conversations of their own, on every device. This chat sees nothing of the boards and does not look on the internet.
- **It answers several people at once.** In our measurement it built an app and answered three chats beside that. Nobody waited longer than 22 seconds for the first word ([results](eval/REPORT-2027-01-01.md)).
- **No AI company reads along.** What you write goes to your own computer. Only when the AI searches the web do the search words go to Exa, a search service.

You can add more computers, each with a model and a name of its own, such as "Homework AI". A computer that has Ollama, LM Studio, vLLM or llama.cpp already keeps its model: [one line connects it](docs/running-a-server.md#the-servers-own-ai). And everyone can use an AI they pay for instead, such as [Claude Code or Codex](#your-ai-and-what-it-costs).

If you only want the chat, choose [just the chat](docs/running-a-server.md#just-the-chat). It needs little memory, and the boards can come later.

### Without internet

Once it is set up, Tilee also works in your home network with the internet cut off: boards, sharing at home, the chat with your own AI, and building tiles. For that, choose "Only in your home network" at the setup. Through Tailscale, which the setup recommends, nobody gets in without internet, not even at home.

Updates, new models and tiles that take something from the web still need the internet. The address in the home network is not encrypted, so browsers allow no notifications, no microphone and no passkeys there ([all ways compared](docs/running-a-server.md#how-people-get-to-it)).

We tried it with version 0.7.0 on Linux, in a simulated home network with small models, also after a restart. Not tried yet are a real phone, Windows, a Mac and the large model.

### What your computer needs

Tilee Server runs on Windows 10 or 11, on the last three versions of macOS, and on Debian and Ubuntu. Windows and macOS need 8 GB of memory for it. For the AI you need a graphics card or a Mac from this table:

| Graphics card | Or a Mac with an M chip | The model that Tilee Server offers |
|---|---|---|
| 24 GB | 32 GB | Muse Glimmer 1.5 30B |
| 16 GB | 24 GB | The same, compressed further |
| 10 or 12 GB | 16 GB | Qwen3.5 9B |
| 8 GB | | Qwen3.5 4B |

Without such a graphics card Tilee runs too. Then everyone [connects an AI of their own](#your-ai-and-what-it-costs), or another computer at home becomes the AI.

**Tried and measured:** on a PC with a Radeon card with 16 GB, Muse Glimmer 1.5 30B did 21 everyday tasks three times each and failed none. A task took the Assistant half a minute to 3 minutes. An app took the Builder mostly 4 to 10 minutes, which is slower than the large AIs. Here are [the results](eval/REPORT-2026-12-30.md), [the benchmark with all its tasks](eval/README.md) and [how to run it on your own computer](eval/local/README.md).

**Not tried yet:** our tests go through the whole installation on Windows, on Linux and on a Mac with an Intel processor. None of these computers has a graphics card, so Tilee Server has not yet set up a model on a real one in our tests. On a Mac with an M chip they only open the program. We have not measured the two smaller models either, nor a large one on a Mac or an NVIDIA card. [Tell us](https://github.com/andretheile/tilee/issues) how it goes on yours.

## What it does

### Tiles

- The gallery has starters (weather, calendar, to-do, shopping, budget, chores, birthdays, contracts, a photo slideshow and more), tiles that people on your server offered, and tiles from the [shared gallery](https://github.com/andretheile/tilee-gallery). Try one before you take it, use it as it is, or have the AI change it. Taking one needs no AI.
- A small script fetches a tile's fresh data on a schedule and uses no AI model. You can write one yourself on the page, in Python, JavaScript or for the shell, and its tile shows what it prints.
- **Buttons that do something.** A tile can change something at a service, such as the volume of the music in the kitchen, once you allowed what its buttons may do.
- Give a tile a spreadsheet, a photo or a duty roster. You see what would change, and nothing is written until you say so.
- You can undo a change to a tile's contents for up to 30 days, and every version of a tile and of the board is in its history.
- A tile can also stand on a program from PyPI, a long import that runs as a job, and a PostgreSQL database of your own.

### Your day and your assistant

![A clip with made-up data. A board opens on the sentence “Maya turns 30 today, and it stays dry until tonight.” A line in Today and a to-do are ticked off, and the Budget tile opens in a window. Then the same board goes through four looks.](docs/media/day.gif)

- Today stands at the top of the board: what is due or overdue in your tiles, without any AI. Tick it there, or put it off until tomorrow.
- There are two chats. The *Builder* changes tiles, layout and look. The *Assistant* works with your data and your day and never changes a tile. Each tile can have a chat of its own.
- Routines let the assistant do something on a schedule, such as a summary every morning. One that your agent proposes runs only after you allow it.
- What the assistant knows about you is yours to read, correct and delete, as pages or as a picture, linked with your own notes in the tile Notebook. You can show single notes to other people.
- Away from the board it reaches you by notification, Telegram or mail, and you can let your own AI app, such as Claude, use the board over MCP. Each server decides which of these it offers.

![A clip with made-up people, in which a stand-in plays the AI. In Telegram, Kim writes that milk and eggs are needed and that Emil needs 3 € for the zoo. Both appear on the board, in the shopping list and the to-dos. Then Kim asks Grandma in the tile “Daycare” to collect Emil on Thursday. Grandma gets the question in Telegram and presses Yes, and her name stands in the tile.](docs/media/telegram.gif)

![A clip with made-up data. The tile Notebook opens, and someone writes a note, “Emil’s birthday”, with two names in brackets, which become links. The graph shows it among the other notes and what the assistant noted. Pressing Emil, then Swimming, brings each to the middle with what is known about it, and from there the note about swimming opens.](docs/media/notebook.gif)

### Together

- Each tile has its own people, and nobody sees the rest of your board. You share it with one person, with a list of people, with everyone on your server, or by a public link. You choose who can look and who can tick and add.
- A page of your own shows the tiles you choose to everyone, always up to date, such as a running streak or a photo album.
- A tile can ask the others. "Who can drive on Saturday?" is answered with one press, and a yes can enter itself in the tile.
- Whoever has your tile can say what is missing. Your builder makes it with one press of yours, you look at it first, and then everybody has it.
- A tile says "Mira added 3 things" since you last looked.
- Give your assistant a rule, such as "every match has four cars". From then on the server checks it without AI and tells you in Today what does not fit.

![A clip with made-up people. Kim shares the tile “Daycare” with Grandma, who may look at it, and the shopping list with the whole family, who may change it. Grandma opens the list on a phone and adds plums for the cake, which stand on Kim's board too.](docs/media/together.gif)

![A clip with made-up people. Kim puts two tiles on a page that everyone can open: one that counts the days of running in a row, and a photo album. Kim enters today's run, and the page on somebody's phone goes from 41 to 42 days. Beside it, the family sees more on the same page: the daycare plan and the shopping list.](docs/media/page.gif)

### Your look

Seven looks, each in light and dark: Coloured tiles, Calm, Glazed tiles, Tear-off calendar, One line each, Terminal and Contrast. The board works on a phone, by keyboard and on a wall tablet, in English and German.

![The same board in the seven looks: Coloured tiles large, beside it Calm and Glazed tiles, below them Tear-off calendar, One line each, Terminal and Contrast.](docs/media/looks.png)

## Your AI and what it costs

Tilee costs nothing. The AI is an [open model at home](#your-own-server-with-its-own-ai) for everyone on the server, or each person connects their own agent and signs in on its vendor's site, with a subscription or an API key. Both work side by side, and everyone chooses for themselves.

- **Agents:** Claude Code, Codex, GitHub Copilot CLI, Grok Build and the Antigravity CLI connect from the page, which also installs them where a server does not have them. So does OpenCode, with the key of one of many providers. You can switch at any time, and your tiles and data stay.
- **When it runs:** when you write to it, and by itself only for routines you set up or allowed. Looking at the board and refreshing tiles use none of your plan.
- **Open models from a provider** work through OpenCode. In our small benchmark two of them built every tile asked for, at about a cent per task ([results](eval/REPORT.md)). With a key from OpenRouter you can also give everyone on your server a paid model, with a monthly limit for each person.
- **Vendors' terms** decide whether your subscription may be used on a server that someone else runs, or for routines while you are away. Check them before you sign in. An API key is the way vendors offer for servers.

## Run a server

**At home** you need only [Tilee Server](#your-own-server-with-its-own-ai). On a rented server, or on any computer with Docker, one command asks the same questions:

```sh
docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server
```

You need no domain. At home, your family gets in through a tunnel, by your router's own name, or in the home network only. On a rented server, they use a name or its bare address. Nothing depends on tilee.app. [The ready server](docs/running-a-server.md#the-ready-server) says what each way means, and how it invites people, updates, backs up and removes it all.

### By hand

For a server that you want to set up yourself, part by part. You need a copy of this repository on a 64-bit Linux server, two host names that point at it (one for the board, one for the tiles, best on different domains) and ports 80 and 443 open:

```sh
cp .env.example .env     # set BOARD_HOST and WIDGET_HOST
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/up               # builds and starts the hub behind Caddy, and waits until it is healthy
```

Always start and update the hub with `scripts/up`, not with `docker compose up`, which leaves the workspaces unable to reach it. Instead of building the hub, you can run the [signed image of a release](docs/running-a-server.md#official-builds) (after version 0.5.0). [`docs/running-a-server.md`](docs/running-a-server.md) goes on from here: the first account, who may sign up, an existing Traefik, mail, Telegram, updates and backups.

### What it needs

64-bit Linux on x86-64 or arm64, or Docker Desktop, with Docker Engine 26 and Docker Compose 2.26 or later.

| | Memory | Processors | Disk (SSD) |
|---|---|---|---|
| **A hub alone** | 1 GB; 2 GB recommended | 2 | 10 GB |
| **A hub with the workspaces it runs** | 4 GB for one person, 8 GB for a family, 16 GB for about ten people | 2; 4 recommended | about 25 GB, and up to 8 GB for each workspace |
| **A workspace on your own computer** | 2 GB with one agent; 4 GB recommended | 2 | 15 GB free |

What these numbers rest on, and what a server has to reach, is in [`docs/running-a-server.md`, "How much a server needs"](docs/running-a-server.md#how-much-a-server-needs).

## Security and privacy

- **Whoever runs a server can read what is on it:** accounts, boards, their data, and the agents' sign-ins in the workspaces it runs. Use a server whose operator you trust, or run your own. A workspace on your own computer keeps the sign-ins, keys, scripts and database there, while your board and its data still go through the hub.
- **People you share a tile with** see that tile and its data, and nothing else of your board.
- **What your assistant noted** is yours alone, until you show somebody single notes. They see the words you showed them, only to look, and what your assistant adds or changes later waits for your yes.
- **A tile runs in a sandboxed frame** on a separate origin and cannot read the page, your session or other tiles. It can still pass on what you type into it (through WebRTC), so take a tile only from someone you trust. The page says so before you take one, and shows its scripts.
- **In a workspace**, agents, scripts and the program that talks to the hub run as separate Unix users, away from each other's sign-ins and keys. A mail or a web page can still steer an agent that reads it, so routines, packages and jobs it proposes wait for your yes.
- **An AI app you let in** sends what it reads to its vendor, including tiles that others share with you. If it may write to your assistant, it can also learn what the assistant read for you before in the same conversation, such as notes that others show you.

[`docs/operator-guide.md`](docs/operator-guide.md) says how each of these holds and what stays open. Report a weakness privately, as [`SECURITY.md`](SECURITY.md) says.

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

### Run it from the source

This is for working on Tilee's code. To use Tilee, [download it](#your-own-server-with-its-own-ai) instead.

It starts a board of its own, without an account or Docker. You need macOS or Linux, Node.js 22.22 or later, [pnpm](https://pnpm.io/) 10, [Rust](https://rustup.rs) and git. In a copy of this repository:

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

## Documentation

| Document | Read it for |
|---|---|
| Help, at `/help` on every server | Using the board, in short, and the full documentation, a page for each topic; in English and German |
| [`docs/running-a-server.md`](docs/running-a-server.md) | Running a server: settings, workspaces, sign-in, mail, updates, backups |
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
