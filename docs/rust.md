# The parts written in Rust

Tilee's backend moves from TypeScript to Rust one part at a time. The page and the tiles' scripts stay TypeScript and JavaScript. This page has the rules that every Rust part follows.

## Where it is

One Cargo workspace for the whole repository: `Cargo.toml`, `Cargo.lock` and `rust-toolchain.toml` at its root, and each part a crate under `crates/`. A crate in `crates/link` is the package `tilee-link`.

| Crate | What it is |
|---|---|
| `crates/events` | What happens on a server, as a monitoring program may read it: which events there are, what is in them, and the last week of them ([What happens on a server](events.md)) |
| `crates/front` | The web front: the program that answers on the hub's two ports, sends the page's own files, compresses the tiles' documents, sends the files the hub hands out, passes requests on to the hub and holds the live connections |
| `crates/link` | The link between the hub and the other machines that workspaces run on. A program, both ends of it in one image (`docker/link.Dockerfile`) |
| `crates/clock` | A moment, as every program counts and writes it, and the clock that a test can set |
| `crates/log` | The log of every Rust program: one line per event, in the form the provisioner and the runner write |
| `crates/views` | The files of every board on the hub's disk: an account's two views, each replaced whole and read back checked, and one copy of what boards have in common |
| `crates/sites` | The files of the sites that workspaces publish, each site replaced whole |
| `crates/gallery` | What tiles are made from and handed on by: the document that shows a tile, with the SDK in it, and the gallery's starters and ideas |
| `crates/history` | The last states of a board that lives on the hub |
| `crates/disk` | What the three before it keep files with: nothing is reached through a link, and a folder is the old one or the new one, never half of each |
| `crates/net` | How Tilee reaches others: requests, for an address that a stranger chose only to public ones |
| `crates/stand-ins` | What the tests reach in place of the servers outside, each on this machine. No program has it |
| `crates/pictures` | Draws a picture that somebody gave anew, from its pixels alone. A program that the hub starts for each one |
| `crates/search` | Finds what answers a request by meaning: it prepares the texts of the tiles for a model that makes vectors of them, and compares the vectors |
| `crates/rules` | What Tilee decides by rule alone, for every program of it: no file, no clock and no network |
| `crates/kit` | What every part of the new hub uses: limits on how often something may be tried, and the hub's secret with the keys drawn from it |
| `crates/entry` | How people get into Tilee, each way ending in the one place that begins a session. So far passkeys |
| `crates/zip` | The archive of a download, made in parts and sent while it is made |
| `crates/node` | What the hub's Node process loads: one addon, `hub/native/tilee.node`, for all of the hub's parts written in Rust |
| `crates/servers` | What this server is to other ones: its key, the servers it knows, signed messages and the tiles shared between them ([Between servers](between-servers.md)) |
| `crates/sqlite` | Opening the one database file of a part (`crates/events`, `crates/servers`) and bringing it up to date |
| `crates/storage` | What the hub keeps for each account in a file of its own: what the tiles hold (asked through `DataStore`, `hub/src/store.ts`), the chat (`ChatStore`, `hub/src/chat-store.ts`) and its small things, such as its routines (`AccountRecords`, `hub/src/account-records.ts`) |
| `crates/workspace` | What a workspace's container is made of: one program, `tilee-workspace`, called by many names, each of which does one thing as one of the workspace's users. It takes the place of `runner/exec` once all of it is there |

`rustup` installs the toolchain that `rust-toolchain.toml` names by itself, with the first `cargo` command in the repository. The hub needs it, because parts of it are written in Rust: `pnpm dev`, `pnpm build` and `pnpm test` build them first. Nobody needs Rust to work on the page, the runner or the provisioner.

## The hub's parts

The hub is a Node process. In front of it stands a program of its own, the web front (`crates/front`), which the hub starts and which nothing but its sockets connects to it ([architecture](architecture.md)). A picture that comes from a workspace is drawn anew by a program too (`crates/pictures`), one for each picture, so that a file made to harm a decoder meets nothing of the hub's. Everything else in Rust the hub loads, as one addon. There is one for all of them, so that there is one file to build, to carry in the image and to load, and one copy of every library in it.

- **The part itself** is a crate of its own that knows nothing of Node.
- **Its binding** is one file in `crates/node/src/`, with one class or a few functions that only pass calls on.
- **Its types** stand in `hub/src/native.ts`, the one place that loads the addon. The rest of the hub imports `native` from there.

`pnpm native` builds the programs that the hub starts, the web front and the one that draws a picture, at `target/release/`, and the addon, which it puts at `hub/native/tilee.node`; when nothing changed, that takes a moment. The hub's image builds the same in a stage of its own.

A call that only computes may answer at once. Whatever opens a file or may take longer than about a millisecond answers with a promise, and works on another thread: the hub's main thread serves every person on the server. Node has four threads for files, which `off_the_loop` (`crates/node/src/work.rs`) uses too; what computes for more than a few milliseconds gets a thread of its own with `on_a_thread`, so that no file waits for it. A binding whose answers must come in an order gives them all through one function of its caller's (`Store` in `crates/node/src/store.rs`, `AccountFiles` in `hub/src/account-files.ts`): Node settles promises of different calls in any order.

**Every database file is opened by the addon's SQLite.** Node carries one of its own, and two of them in one process undo each other's file locks. So the hub never uses `node:sqlite`, and neither do its tests: what is asked in SQL from TypeScript goes through `Database` in `hub/src/sqlite-db.ts`, which is for what is in `hub.sqlite` still, and answers on the main thread.

The accounts in that file, how they come and go, who is signed in and who may see a shared tile, are asked for and changed in Rust (`Directory` and `Everyone` in `crates/storage/src/directory/`), by every part of the server alike. A service in Rust has the file open on a thread of its own and awaits the answers. The hub's TypeScript asks on its main thread and has the answer at once (`Database.ask()`): each question reads a few rows by an index, and so nothing comes between a check of a right and the act that it allows. What may be refused answers with one of the reasons in `refusal.rs`, which are the codes of the hub's API. Codes, tokens and passwords get there only as their hashes.

## Before you propose a change

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

The check "Rust" of `.github/workflows/test.yml` runs these three. `cargo test --package tilee-log` tests one crate.

## Rules

- **What a part knows is behind a small interface.** A crate is a library that holds everything the part does, with tests. A program (`main.rs`) or a binding for Node is thin: it reads settings and calls the library.
- **A part moves over in one go.** First the TypeScript around it gets one small interface that all callers use. Then the part is designed anew in Rust behind that interface, the same tests run against both, and the old code is deleted. Two versions of a part never stay side by side.
- **A rule that several sides decide is written once.** The page, the hub and the runner share `rules/`. A Rust part that needs one of these rules does not copy it: it gets the answer from the side that has it, or the rule moves over for every side. A rule that has to be in both languages has its cases in `docs/test-vectors/`, and both are held to them.
- **Dependencies.** What more than one crate uses stands in `[workspace.dependencies]` of the root `Cargo.toml`, and a crate names it with `workspace = true`. Take a crate only for what would be hard to get right, and only the features in use.
- **Cryptography is `aws-lc-rs`**, for signatures as well as for TLS (`rustls` with its `aws-lc-rs` provider), so that a program holds one such library and not two.
- **Errors.** A library's error is a type of its own (`thiserror`) when its callers decide by it, and `anyhow` when somebody only reads it. Nothing that comes from outside may cause a panic. A panic unwinds, so it ends one task or one call and not the server.
- **No `unsafe`.** The workspace forbids it. A binding whose macros need it (Node's) is a crate that does nothing else and has `[lints]` of its own.
- **Logs** go through `tilee-log`: an event's name and its fields, never a token or a secret. What anybody on the internet can cause goes through `Log::seldom`.
- **Tests** are Rust's own: beside the code for a unit, in the crate's `tests/` for what others use. They need neither Docker nor the network.

## Images

A program is built in a stage of its Dockerfile from the official Rust image, fixed by digest at the version of `rust-toolchain.toml`: on Alpine for a program that stands alone in an empty image, on Debian for what runs beside Node. Build with `cargo build --release --locked --package <name>`. Leave `rust-toolchain.toml` out of the stage, or `rustup` there fetches the tools for development too. The Dockerfiles build with Docker's classic builder, as every image here ([`docker/README.md`](../docker/README.md#without-the-buildx-plugin)).

**Raising Rust's version** is a commit of its own: `rust-toolchain.toml`, and the version and digest of the Rust images in `docker/` (["Raising a version"](../docker/README.md#raising-a-version)).
