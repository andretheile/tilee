# 1. Introduction and goals

Tilee is a board of **tiles**. A tile is an app for one situation in somebody's life: a shopping list, a duty roster, a plan of who drives on Saturday. Its owner tells an AI coding agent of their own what they want, and the agent writes the tile. Everybody the tile is shared with just uses it, without an AI. Whoever likes runs Tilee on a server of their own, with an open model of their own as the AI for everybody there.

What a person can do with it is in the [README](../../README.md#what-it-does). This chapter has what shapes the architecture.

## What it has to do

| | Requirement | What it asks of the architecture |
|---|---|---|
| R1 | Show a board of tiles and keep what is in them | The board is quick and complete without any AI |
| R2 | Let a person's own agent build and change tiles | Somebody else's program runs here, with a sign-in of its owner's, and may be talked into anything |
| R3 | Run scripts and programs for a tile | Code nobody has checked runs on a schedule, also for people without an agent |
| R4 | Share one tile, with one person, a list, everybody on the server or the whole internet | Who may see what is decided at every read, and a share that ends has ended |
| R5 | Tell people what matters today, and reach them outside the board | One look at what is due everywhere, by page, mail, Telegram and notifications |
| R6 | Have an assistant that knows the person and works on a schedule | It reads much, writes little, and what it proposes waits for a yes |
| R7 | Run on somebody's own small server | One command, one computer, nothing else to operate |
| R8 | Serve very many people on one server | No work that grows with the number of accounts, and more machines where one is full |
| R9 | Share a tile with somebody on another server | Servers that need not trust each other |
| R10 | Give everybody on a server an AI without a subscription, for their board and for a chat like any other | The model is on a computer that nobody can call, and answers for many. Who may ask it is decided at one place |

## Quality goals

When two of these pull apart, the one further up wins.

| | Goal | What it means here |
|---|---|---|
| 1 | **Safe with strangers' code and words** | Tiles, scripts, agents, uploads and other servers are all taken for hostile. Whatever one of them does, it reaches only what its owner gave it |
| 2 | **Nothing lost, nothing half** | A crash, a power cut or two people writing at once leaves the old state or the new one. What somebody took back is gone from that moment |
| 3 | **Easy to run small** | A family's server is one computer with Docker and one command. Nothing in it needs an administrator who knows databases or queues |
| 4 | **Room for very many** | The same code serves two people and very many. What it costs depends on who is active, not on who has an account |
| 5 | **Easy to change** | Few parts that hide much. A change stays in one of them, and tests from outside say whether the behaviour held |

[Chapter 10](10-quality.md) turns them into scenarios with numbers.

## Who has a stake in it

| Who | What they expect of the architecture |
|---|---|
| **Owner of a board** | Their data stays, stays theirs, and is there quickly. They can see and take back what others and agents may do |
| **Somebody a tile is shared with** | It works at once, without an AI or a set-up. They are not watched |
| **Visitor without an account** | A public tile or page loads fast and asks for nothing |
| **Operator of a server** | One command to start and to update, a backup that can be restored, and plain words on what is not protected |
| **Administrator of a large server** | Numbers and events to watch, limits to set, more machines when it is full |
| **Contributor**, person or coding agent | They find the one place for a change, and learn from tests and not from users that something broke |
| **Author of a tile** in a gallery or another repository | A small format that stays, and an answer that says what is wrong |
| **Operator of another Tilee server** | A protocol that is written down and that no server can use against their people |
