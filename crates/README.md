# The crates

Everything of Tilee that is written in Rust. Each crate begins with a comment that says what it is for and what it hides, and [chapter 5 of the architecture](../docs/architecture/05-building-blocks.md) says how they belong together. The package of `crates/day` is `tilee-day`, and so for all: `cargo test -p tilee-day`.

## The programs

Each is a program of its own, in an image or to download.

| Crate | What it is |
|---|---|
| [`hub`](hub/) | Tilee's hub: its areas put together, and the program that runs it |
| [`runner`](runner/) | A workspace's side of the hub: it keeps the hub's copy of the board, and does in the workspace what the hub asks for |
| [`workspace`](workspace/) | What a workspace's container is made of: its users kept apart, and the helpers that act as one of them each |
| [`provisioner`](provisioner/) | Makes, removes, stops and starts the workspaces of a machine, as the hub asks and the machine's settings allow |
| [`ready`](ready/) | The ready server's program: looks after a whole Tilee on a machine with Docker and nothing else |
| [`installer`](installer/) | The installer of a Tilee of one's own for Mac, Windows and Linux: sees to Docker and shows the ready server's questions as a page |
| [`ai`](ai/) | The program for a computer at home that gives a Tilee server its AI: it fetches a model that fits, runs it and connects |
| [`embed`](embed/) | The embedding service: turns texts into vectors, for finding tiles by meaning |
| [`link`](link/) | The link between the hub and the other machines that workspaces run on |
| [`pictures`](pictures/) | Draws a picture anew: decodes what came to its pixels and encodes them, so that nothing else of it goes on |

## The hub's areas

Each is a subject whole: its service, its SQL, its timers and its routes. An area uses those below it.

| Crate | What it is |
|---|---|
| [`apps`](apps/) | The AI apps that a person lets use their board: how one is let in, and what it can have done there |
| [`entry`](entry/) | How people get into Tilee: passwords, passkeys, identity providers and codes by mail |
| [`sharing`](sharing/) | Who sees what of whom: lists, shares, links, pages, and what the people of a tile are asked |
| [`day`](day/) | What a person's day brings: Today above their board, and what the tiles say for it |
| [`tiles`](tiles/) | All that is served at the address of the tiles: their documents and scripts, sites, and what was given to people |
| [`gallery`](gallery/) | What tiles are made from: the gallery's starters, and ideas in words |
| [`chat`](chat/) | What people and routines have their agents do, and what comes of it |
| [`talk`](talk/) | The plain chat: a person's own conversations with the server's model, without the board |
| [`workbench`](workbench/) | What a workspace does at its person's wish: connectors, secrets, queries, jobs, publishing |
| [`meaning`](meaning/) | Search by meaning: which tiles of a person's and which things of the library answer what somebody asks for in their own words |
| [`speech`](speech/) | Speaking to the assistant and the builder: what somebody said, in words |
| [`model`](model/) | The open model that a server has itself, for the agents of its workspaces |
| [`boards`](boards/) | What is on the boards, and what their tiles hold |
| [`workspaces`](workspaces/) | The hub's side of the workspaces: the line to each, what is asked on it, and who is there |
| [`channels`](channels/) | What reaches a person who does not look at their board, and what waits for them there |
| [`scripts`](scripts/) | The scripts that tiles load from the two code hosts: fetched once, kept, and handed out by their path |

## What every area uses

| Crate | What it is |
|---|---|
| [`kit`](kit/) | What every area of Tilee's hub uses |
| [`web`](web/) | How browsers reach Tilee's hub: its two ports, the files of the page, and what is sent from the disk |
| [`mail`](mail/) | The mails that Tilee's hub writes: who gets them, how many go in an hour, and when one is tried again |
| [`net`](net/) | How Tilee reaches others: guarded requests, mail, Telegram and web push |
| [`storage`](storage/) | Where Tilee's hub keeps what it stores |

## Parts that know one thing

| Crate | What it is |
|---|---|
| [`views`](views/) | The files of every board on the hub's disk: its two views, and one copy of what boards have in common |
| [`sites`](sites/) | The files of the sites that workspaces publish, on the hub's disk |
| [`history`](history/) | The last states of a board that lives on the hub |
| [`search`](search/) | Finds what answers a request by meaning: prepares the texts that get a vector, and compares the vectors |
| [`servers`](servers/) | What a Tilee server is to other ones: its key, signed messages, and tiles shared between two servers |
| [`events`](events/) | The way out for events: what happens on a server, for a monitoring program its operator runs beside it |
| [`document`](document/) | The document that shows a tile: its page in the viewer's language, with the SDK and the addresses of its scripts |
| [`check`](check/) | What is wrong with a tile before others get it, or with what is published from outside |
| [`zip`](zip/) | Zip archives made in parts, for files of up to 4 GB in all |

## The ground

What all of it stands on.

| Crate | What it is |
|---|---|
| [`rules`](rules/) | What Tilee decides by rule alone: no file, no clock and no network |
| [`clock`](clock/) | A moment, as every program of Tilee counts and writes it, and what time it is |
| [`disk`](disk/) | What the hub's parts keep as files: never through a link, and a folder replaced whole |
| [`sqlite`](sqlite/) | Opens a part's own SQLite file, and takes it to the form the part knows |
| [`log`](log/) | The log of Tilee's Rust programs: one line per event |
| [`setup`](setup/) | What the programs that set up a server of one's own say to each other |

## For the tests

No image has these.

| Crate | What it is |
|---|---|
| [`trial`](trial/) | Hubs for the tests from outside (e2e/api), many in one program: with a clock that is set and rounds that are asked for |
| [`stand-ins`](stand-ins/) | What the tests reach in place of the servers outside, each on this machine |
