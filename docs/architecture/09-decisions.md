# 9. Decisions

What was decided, against what, and why, so that nobody has to guess and nobody has to have the same discussion twice. A new decision goes to the end. One that no longer holds stays, and names the one that replaced it.

| | Decision | Since |
|---|---|---|
| [1](#1-one-code-for-the-small-server-and-the-very-large-one) | One code for the small server and the very large one | 23 December 2026 |
| [2](#2-the-backend-is-written-in-rust) | The backend is written in Rust | 23 December 2026 |
| [3](#3-a-new-hub-beside-the-old-one-and-one-change-over) | A new hub beside the old one, and one change-over | 24 December 2026 |
| [4](#4-one-program-and-workspaces-apart-from-it) | One program, and workspaces apart from it | 23 December 2026 |
| [5](#5-agents-and-scripts-never-run-on-the-hub) | Agents and scripts never run on the hub | from the beginning |
| [6](#6-a-tile-runs-on-an-origin-of-its-own) | A tile runs on an origin of its own | from the beginning |
| [7](#7-sqlite-one-file-for-each-account-and-one-for-what-is-between-them) | SQLite: one file for each account, and one for what is between them | 23 December 2026 |
| [8](#8-no-redis) | No Redis | 23 December 2026 |
| [9](#9-what-is-stored-is-changed-by-a-function-on-the-thread-that-has-the-file) | What is stored is changed by a function on the thread that has the file | 24 December 2026 |
| [10](#10-an-account-is-a-number-and-a-handle-only-its-name) | An account is a number, and a handle only its name | 23 December 2026 |
| [11](#11-a-route-says-who-may-use-it) | A route says who may use it | 24 December 2026 |
| [12](#12-a-hub-without-accounts-is-a-server-with-one) | A hub without accounts is a server with one | 24 December 2026 |
| [13](#13-a-live-connection-belongs-to-whoever-opened-it) | A live connection belongs to whoever opened it | 24 December 2026 |
| [14](#14-tests-from-outside-are-the-measure) | Tests from outside are the measure | 23 December 2026 |
| [15](#15-one-library-for-all-cryptography) | One library for all cryptography | 23 December 2026 |
| [16](#16-servers-trust-signatures-and-not-each-others-build) | Servers trust signatures, and not each other's build | 23 December 2026 |
| [17](#17-sharing-with-another-server-is-confirmed-like-a-payment) | Sharing with another server is confirmed like a payment | 23 December 2026 |
| [18](#18-watching-a-large-server-is-a-program-beside-tilee) | Watching a large server is a program beside Tilee | 23 December 2026 |
| [19](#19-the-repository-converts-no-old-installation) | The repository converts no old installation | 23 December 2026 |
| [20](#20-the-architecture-is-written-down-with-arc42) | The architecture is written down with arc42 | 24 December 2026 |

[Put off](#put-off) has what we did not do, and when to look at it again.

## 1. One code for the small server and the very large one

**Question.** Should there be a fork: one Tilee for people's own servers, and one for a hub with very many people?

**Decided.** One code. A small server uses the simple parts that are built in. A large one gets others behind the same interfaces, once it needs them.

**Why.** With a fork every fault is mended twice and every feature built twice, and the two soon stop understanding each other. Servers that are to share tiles have to speak the same language anyway.

**It costs** that each interface has to be drawn so that something larger fits behind it, before that exists.

## 2. The backend is written in Rust

**Question.** The hub was TypeScript on Node, with one main loop. Is that the right language for a server with many people?

**Decided.** Hub, runner and provisioner move to Rust. The page, the tiles' scripts and the tests in a browser stay TypeScript and JavaScript.

**Why.** What slowed the hub down first was work that grew with the number of accounts, and no language would have mended that ([it was mended first](10-quality.md#room-for-very-many)). About 60 to 65 % of its time went into SQLite, which is C already, so Rust alone would have made it at most 1.5 times as fast. The gain comes with what follows: work on many threads instead of one loop, storage that holds nobody up, and more and more logic of Tilee's own.

**Against C++.** Both are about as fast. In C++ a small mistake with memory brings the server down or opens it to somebody, and Tilee stands on the internet, takes strangers' files and talks to strangers' servers. Rust's compiler refuses most such mistakes, and most of two threads changing the same thing. It also checks what coding agents write, of whom many work here at once. C++ would win where a large C++ library is needed, and none is.

**It costs** slow builds, a second toolchain, and fewer people who know the language.

## 3. A new hub beside the old one, and one change-over

**Question.** How does a running server of 77,000 lines move to another language?

**Decided at first (23 December):** part by part. Each part gets a small interface in TypeScript, is written anew behind it in Rust, and its old code goes. Storage, files, search, live connections and sharing between servers moved like that.

**Decided then (24 December):** the rest moves at once. A new hub grows on a branch until the same tests pass on both. Then one pull request puts it in the old one's place.

**Done** on 25 December 2026. The runner of the workspaces goes the same way after it.

**Why the change.** What was left asks each other all the time. Moved route by route, the rule of who may do what would have existed in two languages for as long as it took. And a request that passes through both gains little.

**What stays the same** is what is on the disk and what goes over the wire. So the page and the runners work with either hub, and going back is starting the old one.

**It costs** that the work is seen late and all at once. [Tests from outside](#14-tests-from-outside-are-the-measure) are what makes that bearable.

## 4. One program, and workspaces apart from it

**Question.** Should Tilee become a set of services?

**Decided.** One split: workspaces, which can run on machines of their own. The hub stays one program, divided inside.

**Why.** An awake workspace is planned with about 1.5 GB of memory, while a busy hub used a quarter of one processor core. So workspaces are what fills a server, and they run other people's code, which belongs elsewhere anyway. Cutting up the hub would turn calls inside one program into calls over a network that can fail, for a part that is not full. Many small services are shallow modules with a network in between.

**Follows.** The hub's inner borders have to be held by crates and their interfaces, as no network does it.

## 5. Agents and scripts never run on the hub

**Decided.** The hub starts no agent, no git and no script. Each person has a workspace for that, a container of their own, and it calls the hub, never the other way round.

**Why.** An agent reads mails and web pages and can be talked into things. It must not stand next to other people's boards. And a workspace that calls out can stand behind a home router, on another machine or on the person's own computer, without anything being opened there.

**It costs** memory for each person who builds, and a stream on which the hub has to ask for what it wants. A board can also live on the hub alone, for people who need neither agent nor scripts.

## 6. A tile runs on an origin of its own

**Decided.** Tiles are served from a second host name, in a sandboxed frame without network and storage. They talk to the page alone, by `postMessage`.

**Why.** A tile is a program from an agent or a stranger, shown beside somebody's session. On the page's origin, one faulty tile would be enough to act as that person. A policy on an origin of its own is enforced by the browser and not by our care.

**It costs** a second host name for every operator, and that a tile can fetch nothing by itself: a script in a workspace does it. [One gap stays](11-risks.md#what-a-tile-can-send-out).

## 7. SQLite: one file for each account, and one for what is between them

**Question.** Does SQLite carry a hub with very many people, or should it be PostgreSQL?

**Decided.** SQLite, behind a small interface that answers asynchronously. What belongs to one account is in a file of its own. Accounts, sessions and shares are together in `hub.sqlite`.

**Why.** On a small server a database is then a file, with nothing to run. With a file for each account, accounts can be spread over threads now and over machines later, and nobody waits for somebody else's. Only what everybody needs at once does not split, and that is small.

**Later.** When a hub runs on more than one machine, `hub.sqlite` moves to PostgreSQL behind the same interface. The accounts' files stay SQLite there too.

## 8. No Redis

**Question.** Does asynchronous storage need Redis?

**Decided.** No.

**Why.** Asynchronous means that the server does not stand still while it waits. It needs nothing in between. Redis would help once several hubs run side by side and have to tell each other that a tile changed. Until then it is one more thing to run, which a family's server should never need.

**Follows.** Telling pages goes through one place, so that something like Redis can go behind it then.

## 9. What is stored is changed by a function on the thread that has the file

**Question.** With one loop, a check and the change it allowed had nothing between them, for free. What gives that to a program with many threads?

**Decided.** `look` and `change` take a function and run it on the thread that has the file. A change is one transaction. What it leaves for `after` happens once it is kept.

**Against** locks, which are forgotten or held too long; against records copied to memory and written back, which were what the old hub did and needed a version for each; and against a list of named questions, with which storage would grow with every area.

**It costs** that such a function must not wait for anything, and that a slow one holds up the accounts of its thread. The three rules are in [Order](08-concepts.md#order).

## 10. An account is a number, and a handle only its name

**Decided.** Every account has a number drawn at random, under which everything is kept. The handle is held once. To others, a person's address names their server.

**Why.** The handle was the key in over a hundred places. It could not be changed, nor given to somebody else without them inheriting something, and two servers could both have an "anna". This becomes harder with every account, so it came before everything that builds on it.

**It costs** a look-up at the edge for everything that comes in, and an operator has to ask whose folder it is.

## 11. A route says who may use it

**Decided.** Who may use a route is said with the route. One without that cannot be made. Only the table of what an agent's run may stays apart, in the rules crate, because the runner applies it too.

**Against** a central list of paths, as the old hub had. It has to be kept in step with 415 routes, and what is missing in it is found by whoever looks for gaps.

## 12. A hub without accounts is a server with one

**Decided.** The hub on a developer's computer has the same directory as a server, in a file of its own and with one account.

**Why.** Two modes were a question in every area. Now none knows of them.

## 13. A live connection belongs to whoever opened it

**Decided.** Pages, workspaces and connectors keep their streams by one mechanism. A stream ends when the session or token that opened it does.

**Why.** Each way to end a session once had to remember every kind of stream. One that is forgotten goes on telling somebody who may no longer hear it.

## 14. Tests from outside are the measure

**Decided.** Beside the tests of each crate there are tests that know only what goes over the wire (`e2e/api/`), only what a person sees (`e2e/tests/`), and whole Tilees with real containers (`e2e/journeys/`). They come first and not last.

**Why.** A test that knows the inside has to be rewritten with it, and so says nothing about a rewrite. These ran against the old hub and the new one until both passed them.

**It costs** time on every pull request, and care that they do not depend on how fast a machine is.

## 15. One library for all cryptography

**Decided.** `aws-lc-rs`, for signatures and for TLS.

**Against `ring`**, which has no key exchange that a later quantum computer cannot undo, and whose provider `rustls` calls deprecated since 0.23.48 for that reason.

**One exception:** `scrypt` for passwords comes from a crate of its own, as `aws-lc-rs` does not offer it. **And one loss:** identity providers that sign with Ed448 are not understood. We know of none.

## 16. Servers trust signatures, and not each other's build

**Question.** May only servers with an official Tilee share tiles? And can they prove that they have one?

**Decided.** Every server has a key and signs everything it says. Every official release is signed, and its signature is in a public log. A server says what it runs, and is **official**, **unproven** or **changed**. Official and unproven ones may take part, unproven ones may say less and are marked. Changed ones work for their own people, and their changes come into the network by a pull request.

**Why not a proof.** A changed server can name the checksum of an official one. No secret check, no blockchain and no program at the hub changes that, because the answer always comes from the server that is asked. Hardware that measures what was started could prove it, but few people have it at home. So nothing depends on the mark but how much a server may say.

**What protects people instead:** a server only ever gets what was shared with one of its own people, the owner's server decides at every read, and an administrator can shut any server out. [The protocol](../between-servers.md).

## 17. Sharing with another server is confirmed like a payment

**Decided.** As a bank confirms a payment, and not by believing the other side's software: a person confirms on their own server; they see exactly which tile goes to whom; the confirmation counts once and for that alone; and it can be taken back at any time, with a record on both sides.

## 18. Watching a large server is a program beside Tilee

**Decided.** Charts, alarms and rules against misuse for a large server belong to a closed program of its operator's. Tilee gives out [events](../events.md) for it, and everything that can be in them is public.

**Why.** Rules against misuse work better when they are not known. What is recorded about people has to be known. So the border goes between the two, and an event has no field that could hold a text. The rule of who may join stays open, because nobody can follow a rule they cannot read.

## 19. The repository converts no old installation

**Decided.** What was kept by version 0.5.0 is not read by the version after it. The one server with people on it is moved once, by a script outside the repository.

**Why.** Hardly anybody ran Tilee yet, and old forms in a new program stay for ever.

**It costs** that anybody else with 0.5.0 starts afresh, which the release has to say. From then on every change to a form is a step forward again.

## 20. The architecture is written down with arc42

**Decided.** These chapters, in the repository beside the code. Not on the documentation page in Tilee, which is for people who use it, and which has a link.

**Why.** Many work here at once, most of them coding agents that begin without knowing anything. A structure that is the same everywhere is one less thing to learn, and text beside the code changes with it in one pull request.

## Put off

| What | Why not now | Look again when |
|---|---|---|
| **PostgreSQL for accounts and sharing** | One more thing to run, for nothing | A hub has to run on two machines |
| **Redis, or something like it, between hubs** | There is one hub | The same |
| **A queue with workers of their own** | What takes long has its own threads in the hub | One machine is no longer enough for it |
| **Terraform** | With one server it saves nothing | The second server that we run ourselves |
| **Proof of what another server runs**, by hardware | Few have it, and it was broken with the machine in hand | Servers with many people want it from each other |
| **Changing a tile across servers**, lists, whole boards | Looking has to prove itself first | People ask for it |
