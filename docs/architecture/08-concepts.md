# 8. Concepts

What holds in every part, so that no part has to decide it again.

- [Accounts, handles and addresses](#accounts-handles-and-addresses)
- [Where the data is](#where-the-data-is)
- [Order](#order)
- [Many accounts](#many-accounts)
- [Live connections](#live-connections)
- [Where trust ends](#where-trust-ends)
- [Who may do what](#who-may-do-what)
- [Texts and languages](#texts-and-languages)
- [Errors, limits and the log](#errors-limits-and-the-log)
- [Few and deep modules](#few-and-deep-modules)
- [Rules for what is written in Rust](#rules-for-what-is-written-in-rust)
- [Tests](#tests)

## Accounts, handles and addresses

**A number is who somebody is. A handle is what they are called.**

- **Every account has a number** of 15 digits, drawn at random when it is made and never changed. Everything of an account is kept under its number: each row, each right, each folder.
- **A handle is held once**, in the account's own row. What comes in names a handle, and the number is looked up once, at the edge. What goes out, to a person, an app, a workspace, a mail or the log, names the handle again.
- **Nobody is told a number**, although it is no secret, so that nothing outside comes to depend on it. It stands only inside signed addresses and keys that the hub alone reads. Another server gets a name made from it with a key of this server's.
- **A deleted account's handle** can be taken again after 12 months, by an account with another number, which finds nothing of the one before.
- **Workspaces go by the handle**, because their containers and volumes are what an operator sees.

**An address names the server too:** `anna@tilee.example` for a person, `@anna@tilee.example/budget` for a tile. Here, `anna` and `@anna/budget` are enough, and an address with this server's own name is made the short one before anything is looked up. The server's name is the host of `PUBLIC_ORIGIN`, so whoever moves a server to another host changes the addresses of everybody on it. The rules crate alone reads and writes addresses, held to `docs/test-vectors/addresses.json`.

## Where the data is

| Data | Where | Who opens it |
|---|---|---|
| Accounts, sessions and tokens (as hashes), lists and shares, questions about tiles and wishes for them, the library, what waits to be sent | `hub.sqlite` | storage, `Directory`; what only one area keeps there, that area asks for |
| What an account's tiles hold and held before, proposals, the texts of Today, copies of notes shown to others; its chat and runs; the conversations of its plain chat; its small things, such as routines, rules, projects, and what its workspace last reported | `users/<number>/data.sqlite` | storage, `Store`; the chat and runs are asked for by the chat, the plain chat's by talk |
| A board's files as the hub serves them: the draft, and what is published | `users/<number>/snapshots/`; what boards have in common once in `snapshots/blobs/` | views |
| Published sites | `users/<number>/sites/` | sites |
| The last states of a board without a workspace | `users/<number>/hub-history/` | history |
| This server's key for others; the servers it knows, what is shared with people there, copies of tiles from there | `server-key`, `servers.sqlite` | servers |
| The last week's events | `events.sqlite` | events |
| The secret behind signed and sealed addresses | `secret` | kit |
| A board's source and its history | The workspace's git repository | runner |
| What the assistant noted | The workspace's `memory/`, never committed | runner |
| Agents' sign-ins, secrets for scripts | The workspace's home volume. **Never the hub, and in no backup** | runner |
| The workspace's own tables and large files | Its database volume and its file space | |

**One file has one part that opens it.** Its form is known there and nowhere else.

**A board lives in one of three places:** on the hub alone; in a workspace the server made; or in one on its person's own computer. Only in the first case does the hub change the board itself. Otherwise every change goes through the runner and becomes a commit.

**A form changes forwards.** A database is taken step by step to the form the program knows, and a program refuses a file from a newer one. Going back after such a step means restoring a backup ([deployments](../deployments.md#migrations-and-going-back)). Only an update of the ready server can go back without one, to the moment before it, and only when the new version does not work from its first minute ([why](09-decisions.md#32-an-update-that-fails-goes-back-with-the-data)).

**What two programs of ours say to each other is described once,** in `crates/rules`: `triggers.rs` for the hub and a workspace's runner, `provisioning.rs` for the hub and a provisioner, `computer.rs` for the hub and a computer with the server's model. What the programs that set a server up say to each other is in a crate of its own, `crates/setup`, as the installer is made for three systems and would take the rest of the rules with it. Both sides are built from it, though one may run an older or a newer version than the other. So a form that was released stays as it is, what is new in one may be missing, and a runner passes over what it does not know. The tests of the ready server hold each line that it says to `docs/test-vectors/setup.json`, which has every form once.

## Order

The hub works on many threads. Three rules say what comes before what. No lock is held while something is waited for.

1. **What is between accounts is decided on the directory's thread, in one function**: the check of a right and the change it allows. Nothing comes between.
2. **What belongs to one account is done in one function on the thread that has its file.** The functions of one account run one after the other, each in one transaction. Nothing is copied into memory to be changed there.
3. **A right from the directory and a write to an account's file:** the function on the directory's thread hands the write to the account's thread itself (`change_if` in the [kit](05-building-blocks.md#kit)). So once "stop sharing" is answered, no write that it forbids takes effect.

```rust
kit.change(&account, move |own| {
    let mut routine: Routine = own.get(&id)?.ok_or_else(gone)?;
    routine.pause();
    own.put(&routine)?;
    own.after(move || live.tell(&pages, &Event::changed("routines")));   // only once it is kept
    Ok(())
})
.await
```

**What others are told, they are told by the same function**, with `after`: it goes out once the change is kept, in the order in which things were kept.

**What was read before a person decided** is checked again when they have. A tile's data is written with the version it was made from, a proposal with what the tile held then, and what somebody confirms with the hash of what they saw.

**Long work** that takes many steps begins with a mark in the database and can be gone on with by whoever finds it. A step may come twice and does no harm.

## Many accounts

What the hub does depends on who is active, not on who has an account.

- **A timer reads what is due and not a table.** What is due in the accounts' own files is known without opening them. A test asks SQLite how it answers each statement of a timer, and fails when one reads a whole table that grows with the accounts (`e2e/api/operator/plans.test.ts`).
- **A fault ends its round, not the hub.** Never two rounds of one timer at once.
- **Who is concerned is asked once, for all of them together,** never one by one: everybody who may see a tile that changed, for example. It is the same rule as for one person, in `crates/storage/src/directory/sharing/access.rs`.
- **What takes long has its own threads and its own bounds**, so that it holds up nobody who does not need it.
- **What is for many is written once.**
- **Nobody comes back at the same moment** ([after a restart](06-runtime-view.md#10-the-hub-starts-again)).

[The hub under load](../../eval/README.md#the-hub-under-load) measures it with made-up accounts.

## Live connections

Pages, workspaces and connectors each hold a stream open, on which the hub tells them something.

- **It belongs to whoever opened it, and ends when their session or token does.** There is one mechanism for all three, so no way to sign out can forget one of them.
- **An event says that something is new, and mostly not what.** The page then reads it, and every read is checked. So an event that comes late or twice gives nobody anything.
- **It is written once, however many hear it.** Who reads slowly waits by themselves.
- **After a gap, the page reads everything once more** and does not rely on what it missed.

## Where trust ends

```mermaid
flowchart LR
    subgraph S1["Nobody checked it"]
        Tile["Tiles"]
        Agent["Agents and<br/>their commands"]
        Script["Scripts, jobs,<br/>projects"]
        Web["Other servers, galleries,<br/>pipelines, mail"]
    end
    subgraph S2["Ours, on somebody's machine"]
        Page["Page"]
        Runner["Runner"]
    end
    Hub["<b>Hub</b><br/>decides"]
    Prov["Provisioner<br/>root on its machine"]

    Tile -->|"1. another origin,<br/>a sandbox"| Page
    Page -->|session| Hub
    Agent -->|"3. a Unix user<br/>of its own"| Runner
    Script -->|"3."| Runner
    Runner -->|"2. a token for<br/>one account"| Hub
    Hub -->|"4. a kind of job,<br/>a handle, a token"| Prov
    Web -->|"5. checked before<br/>it is kept"| Hub
```

1. **The page and the tiles.** A tile is code that an agent or a stranger wrote. It runs on another origin, in a sandbox, under a policy that refuses the network, and gets its data through the page alone. Its document is served only at an address the hub signed or sealed. One thing that nobody checked reaches the page itself: CSS that a person has for their own board, which their builder may have written. It is on nobody else's page, the page's policy lets it load nothing from outside, and it is out in every window and while anything waits for the person's yes ([`DESIGN.md`](../../DESIGN.md), "The styles are choices").
2. **The hub and every workspace.** What a runner sends comes from a machine the hub does not control. A workspace's token acts for one account and on the workspace's own paths. A run of an agent gets a token that ends with it and may only what its kind of run may: in a chat, the assistant changes the data its person may change, and no more.
3. **Inside a workspace.** The runner, each agent, the commands of builder and assistant, the scripts, the jobs, the database and each project are Unix users of their own, so an agent that was talked into something reaches only what its user reaches. The start program gives up every right before anything else runs, and one service for each user is the only way from one to another.
4. **The hub and the provisioner.** The provisioner is root on its machine. It takes a job's kind, a handle and a token from the hub, and everything else from its own settings.
5. **The hub and the outside.** A gallery's idea, a publish, a mail address, a message from Telegram, a tile from another server: each is a stranger's, and is checked before it is kept or shown. An AI app that a person let in may what that person allowed and what an assistant may, and what it reads leaves the server for its vendor.
6. **The operator** can read everything on the server. Nothing in Tilee protects people from whoever runs their server.

[What a server keeps apart](../operator-guide.md) has all of it in full, every key and token, and [what stays open](../operator-guide.md#what-stays-open).

**Keys and secrets.** Passwords are kept with scrypt, every code and token as a hash. What the server signs, it signs with keys drawn from its one secret, another one for each purpose. Agents' sign-ins and scripts' secrets are encrypted in the page for the workspace, and the hub passes on what it cannot read.

## Who may do what

- **A route says who may use it, where it is defined** (`Routes::at` in the [kit](05-building-blocks.md#kit)). No route can be made without saying so, and there is no central list to forget it in. Only the table of what an agent's run may is in the rules crate, because the runner applies it as well.
- **Who may see a tile is one function** (`admit` in `access.rs`), for one person and for thousands. What is refused looks like what does not exist.
- **Only a person in the page, with a session, changes who sees something**, allows a routine, lets an app in or makes a token. No agent, script or app reaches those routes.
- **What an agent proposes waits for a yes**: a routine or a change of one, a package, contents for a tile, a question to others, a change of the person's settings.
- **What a tile's buttons do outside of Tilee has a yes of its own**, once for each tile, to the actions, hosts and keys together, and only its owner presses them. An agent can write such a tile, and neither agree for its person nor press.
- **What another person wishes for waits for the owner's press.** No text of somebody else's starts an agent. The owner reads it, hands it on, and what comes of it is theirs alone until they give it to everybody.
- **What decides who may do what cannot be proposed at all**: sharing, how much of the internet an agent has, signing in, apps with access. An agent can hand over the page of the settings where that is decided, and no more.
- **An agent asks for a key by its name.** The page draws the field, outside any tile and only for a key that a tile of the person's names. The value goes from there to the workspace or the connector as from the settings, and nothing about it passes the chat.

## Texts and languages

- Every text a person sees exists in English and German, side by side. The rules crate has those the server says.
- An agent gets texts by others as quotations and is told so.
- Text from outside is cut, and freed of characters nobody can see, by whoever shows it. The rules crate has the classes of characters.
- Times are kept as UTC and shown in the person's time zone. "Today" is the day in that zone.

## Errors, limits and the log

- **An error for a caller is a type** and has a code in the API, which stays. One that somebody only reads is a sentence.
- **Nothing from outside causes a panic.** Should one happen, it ends one task and not the server.
- **What can be asked without bound has a limit**, and a refusal says how long to wait (`Retry-After`). What must not be guessed refuses new callers when its table is full, so that nobody can have their own tries forgotten; and no network gets more than its share of the table.
- **A handle is never locked** because of failed tries, or anybody could lock out anybody.
- **The log** has one line for each event: its name and its fields. Never a token, a secret or what people wrote. A mail address is there only as a keyed hash. What anybody on the internet can cause comes once a minute with a count.
- **Numbers and events** for a monitoring program name no person ([events](../events.md)).

## Few and deep modules

From John Ousterhout's "A Philosophy of Software Design". A module is worth its interface when it hides a lot.

- **Start from what callers need.** As few functions as they can do with. Then hide the rest: SQL, forms on the disk, the order of steps, timers, second tries.
- **If a caller has to know in which order to call two functions, make them one.** If a function only passes on to another, it goes. If a setting can have a right value of its own, nobody is asked for it.
- **One decision, one place:** a form, a limit, who may do what.
- **No bag of parts.** A part is given the few others it needs, and not everything there is.
- **A type that holds only what is valid** is better than a check that everybody has to remember, and an error that cannot happen better than one that is handled. Deleting what is not there is simply done.
- **`pub` means that another crate calls it now.**

## Rules for what is written in Rust

One Cargo workspace for the whole repository: `Cargo.toml`, `Cargo.lock` and `rust-toolchain.toml` at its root, each part a crate under `crates/`. The crate in `crates/link` is the package `tilee-link`. `rustup` installs the right toolchain by itself with the first `cargo` command.

- **A part is a library** with its tests. A program (`main.rs`) is thin: it reads settings and calls the library.
- **A rule that several sides decide is written once.** Where it has to be in Rust and in TypeScript, both are held to its cases in `docs/test-vectors/`.
- **Dependencies.** What more than one crate uses stands in `[workspace.dependencies]`, and a crate names it with `workspace = true`. Take a crate only for what would be hard to get right, and only the features in use.
- **`tokio` with several threads and `axum`** for the hub, `jiff` for time zones. Reaching out goes through `crates/net` alone.
- **Cryptography is `aws-lc-rs`**, for signatures as well as for TLS ([decision 14](09-decisions.md#14-one-library-for-all-cryptography)).
- **Errors.** A library's error is a type of its own (`thiserror`) when its callers decide by it, and `anyhow` when somebody only reads it.
- **No `unsafe`.** The workspace forbids it.
- **Logs** go through `tilee-log`, and what anybody on the internet can cause through `Log::seldom`.

**Before you propose a change:**

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

`cargo test --package tilee-log` tests one crate. The check "Rust" on GitHub runs all three, and the tests that only root can run: `cargo test --package tilee-workspace -- --ignored`, on Linux with `git`, `nft`, `tini`, PostgreSQL 17, Python with `venv`, and a Chromium without a window at `/usr/lib/chromium/chromium-headless-shell` (Debian's package `chromium-headless-shell`, or [what GitHub takes](../../.github/actions/workspace-machine/action.yml)).

### Images

A program is built in a stage of its Dockerfile from the official Rust image, fixed by digest at the version of `rust-toolchain.toml`: on Alpine for a program that stands alone in an empty image, on Debian for what runs beside others. `docker/rust.sh` compiles it, in two layers: first the libraries of others, from an outline of the workspace that has only what each `Cargo.toml` says, then our crates. So a change of ours compiles no library again, neither on GitHub nor on a server that builds its images itself. Leave `rust-toolchain.toml` out of the stage, or `rustup` fetches the tools for development there too. The Dockerfiles build with Docker's classic builder, as every image here ([without buildx](../../docker/README.md#without-the-buildx-plugin)).

**Raising Rust's version** is a commit of its own: `rust-toolchain.toml`, and the version and digest of the Rust images in `docker/` ([raising a version](../../docker/README.md#raising-a-version)).

## Tests

| Where | What they are for |
|---|---|
| In a crate, beside the code or in `tests/` | Rules, forms, decisions. They need neither Docker nor the network |
| `crates/workspace/tests/machine/` | Who reaches what in a workspace's container: the real start, users and packet filter, in a container that the tests make themselves. They need root |
| [`e2e/api/`](../../e2e/api/README.md) | The hub from outside, over HTTP, as a page, a runner, a stranger and an operator meet it. They know nothing of its inside |
| [`e2e/workspace/`](../../e2e/workspace/README.md) | A real workspace on a real hub: what a person asks for on their page, what the runner makes of it, and what is in the repository then. It runs in the container that `crates/workspace/tests/machine/` makes |
| [`e2e/template/`](../../e2e/template/README.md) | What every workspace gets: `bin/board` on a real hub, the manuals and the examples |
| `shell/test/` | What the page works out by itself, without a browser and without a server |
| `e2e/tests/` | The page in a browser, with a runner that plays its part |
| `e2e/scripts/` | The operator's scripts, run for real against a stand-in for Docker |
| [`e2e/journeys/`](../../e2e/journeys/README.md) | A few stories with whole Tilees: real containers, a power cut, an update, two servers |

- **A test holds a behaviour and not a shape.** One that breaks when only the inside changes is wrong.
- **Time is moved, not waited for.** A test moves the clock, and what waits for a moment happens.
- **What goes over the network or into a file for longer** (events, the protocol between servers, addresses) has its description in `docs/`, and a test that reads it.
- **A security fix comes with a test** that fails without it.
