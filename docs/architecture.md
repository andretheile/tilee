# Architecture

For a contributor: the parts of Tilee, what talks to what, where trust ends, and where each part lives in the tree. What a person sees is a **tile**; files, code and the API say `widget`.

## The parts

| Part | What it does | Where |
|---|---|---|
| Hub | The server: accounts, sessions, boards, tile data, sharing, chat, routines, the gallery, publishing, mail and Telegram. Answers for the page and the API on one site and for the tiles' documents on a second one, both behind the web front. SQLite through its Rust parts. Never runs an agent or git | `hub/src/` (`main.ts`, `hub.ts` wires it together) |
| Web front | The program in Rust that holds the hub's two ports: 4400 for the page and the API, 4401 for the tiles. It sends the files of the page's build itself, passes every other request on to the hub and holds every live connection for it. The hub starts it and starts it again should it end; it has no settings of its own | `crates/front/`; the hub's side is `hub/src/front.ts` |
| Page | The web page: the board, chat, settings, gallery, sharing. React, built with Vite; in development the hub runs Vite inside itself. It loads in parts, so that a visitor of a public link or a page does without the code of the board (`shell/src/App.tsx`, `BoardApp.tsx`, `SignedIn.tsx`) | `shell/src/` |
| Tile SDK | `window.board` inside every tile document: its data, its writes, the theme | `hub/src/sdk/widget-sdk.js` |
| Workspace | One person's Docker container: their board as a git repository, their agent CLIs, a PostgreSQL database, a file space | `docker/workspace.Dockerfile` |
| Runner | The program in a workspace that talks to the hub: uploads the board, runs agents, refresh scripts and jobs, answers the hub's requests | `runner/src/` (`runner.ts`; one adapter per agent CLI in `agents/`) |
| Workspace helpers | The start program, the services that run things as each Unix user, the shell shim, the database supervisor, the volume preparation | `runner/exec/` |
| Connector at home | The workspace's image started as a connector (`board-start --connector`) on a computer in a person's home network: runs only the refresh scripts of the tiles that person said yes to, each reaching only the addresses given for it. No repository, agent or database | `runner/src/connector.ts`, `connector-tiles.ts`; `compose.connector.yaml` |
| Shared rules | What the hub, the runner and partly the page must decide alike: a board's and a snapshot's form, kinds of tiles, notes, what must fit, which paths a run may use | `rules/` |
| Workspace template | What a new workspace's repository starts from: the agents' manuals (`AGENTS.md`, `manual/`, `ASSISTANT.md`), `bin/board`, example tiles | `workspace-template/` |
| Provisioner | Makes, stops and starts workspace containers for the hub; the only part that holds the Docker socket | `provisioner/src/` |
| Apps with access | The hub as a remote MCP server for an AI app a person lets in (Claude, ChatGPT, Gemini), with its own OAuth authorization server: the consent page, the tokens, the tools, and the list that holds an app to at most an assistant chat run's rights. Only in server mode with `MCP=on` | `hub/src/mcp-*.ts`, `hub/src/oauth-*.ts`; the page's `shell/src/components/Authorize.tsx` and `Apps.tsx` |
| Embedding service | Turns tiles and searches into vectors, for search by meaning | `embed/` |
| Gallery | The starters, ideas in words, and the copy of the shared gallery | `gallery/` |
| Publishing tools | Check and send a tile or site from another repository | `tools/publish/` |
| Server scripts and images | Starting the hub, making and updating workspaces, backups; the Dockerfiles and their fixed configurations | `scripts/`, `docker/`, `compose*.yaml` |
| Link | Carries the connections of a further machine's provisioner and workspaces to the hub, encrypted; one program for both ends, only with `compose.link.yaml` | `crates/link/` |
| Other servers | A tile shared with somebody on another Tilee server: this server's key, signed messages, what is shared with whom ([`between-servers.md`](between-servers.md)). The Rust crate knows and decides all of it; the hub's side carries its messages and shows the tiles. Only in server mode with `SERVERS=on` | `crates/servers/`; `hub/src/other-servers.ts` |
| Way out for events | What happens on the server, for a monitoring program of its operator's ([`events.md`](events.md)). Only with `compose.events.yaml` | `crates/events/`; `hub/src/events-out.ts` |
| Parts in Rust | The backend moves to Rust one part at a time; what they share and the rules they follow are in [`rust.md`](rust.md) | `crates/` |
| Browser tests | Playwright against the built hub, with a fake runner | `e2e/` |
| Benchmark | Fixed tasks for the builder and the assistant, run against a hub as a test account and checked by program; a table across runs | `eval/` |

The hub runs in one of two modes: `local`, one user and no sign-in, the board read from a folder on the same machine (what `pnpm dev` starts); and `server`, with accounts, where the board comes only from what each workspace's runner uploads.

## What talks to what

```mermaid
flowchart LR
    Browser["Browser"] -->|HTTPS| Proxy["Proxy (Caddy or Traefik)"]
    Proxy --> Front["Web front in the hub's container<br/>:4400 page and API<br/>:4401 tile documents, sites"]
    Front -->|"Unix sockets"| Hub["Hub"]
    Hub --- Data[("hub.sqlite,<br/>users/&lt;number&gt;/")]
    Runner["Runner in a workspace<br/>(on the server or the person's computer)"] -->|"HTTPS, or http://hub:4400 on its own network"| Front
    Provisioner["Provisioner"] -->|Unix socket| Hub
    Provisioner -->|Docker socket| Docker["Docker"]
    Hub -->|internal network| Embed["Embedding service"]
    Hub -->|outbound| Outside["Mail relay, Telegram,<br/>galleries"]
    CI["Another repository's CI"] -->|"PUT /api/publish/…"| Proxy
    Vendor["An AI app's vendor<br/>(an app a person let in)"] -->|"POST /api/mcp, /api/oauth/…"| Proxy
    Others["Other Tilee servers"] <-->|"signed messages"| Proxy
    Watch["Monitoring programs<br/>of the operator's"] -->|"internal network:<br/>numbers and events"| Hub
```

- **The web front** and the hub talk over three Unix sockets in a folder only they share: one for the requests of each port, and a link on which the hub says what to send on which live connection and the front says which one its reader left. An event that goes to many crosses the link once. A tile's document the front keeps compressed, but asks the hub at every request, which decides whether the caller may have it and says when the version kept is no longer the one (`ETag`, `If-None-Match`). A file that lies on the hub's disk (from a chat, a tile's picture, a site's, a tile's library, a background) the hub answers with its place alone (`handed` in `hub/src/http.ts`), and the front reads and sends it. The front passes on the address each request came from (`hub/src/caller.ts`); who is asking and what they may do is the hub's to decide.
- **The page** talks to the hub's API with its session cookie, and gets live updates on one event stream (`GET /api/events`). It never talks to a workspace.
- **A tile** runs in a sandboxed frame from the second origin. It talks only to the page, by `postMessage`, through the SDK; the page reads and writes its data at the hub. The tile never sees the session or who is looking.
- **A runner** always connects to the hub, never the other way round. It holds a stream open (`GET /api/workspace/triggers`) on which the hub sends requests (a chat message, a sign-in, a restore, a query of a tile), answers each (`POST /api/workspace/triggers/:id/result`), and uploads the board's files (`PUT /api/workspace/snapshot/draft` and `…/published`) and its history. While the stream is open, the workspace is online. On a server a workspace reaches the hub at `http://hub:4400` on its own Docker network; a workspace on a person's own computer uses HTTPS.
- **The provisioner** connects to the hub itself, over a Unix socket in a volume only the two share, receives jobs, and runs `scripts/add-workspace` and the like with the Docker socket.
- **The hub** reaches out only to the embedding service on an internal network, to a mail relay, to Telegram, to the galleries it follows; with `TILE_LIBRARIES=hub` (the default), to the two code hosts of tiles' libraries, `cdn.jsdelivr.net` and `cdnjs.cloudflare.com`, for a file a stored page names; with the gallery's App (`compose.gallery.yaml`), to GitHub's API at `api.github.com` to propose tiles; with `OIDC_FILE`, to the identity providers it names, at the addresses their issuers and discovery documents give, which may be private; with `DEVICE_NOTIFICATIONS` on, to the push services of Apple, Google, Mozilla and Microsoft when a message goes to a person's device; and, with `MCP=on`, to the https address of an app's metadata document when a signed-in person opens that app's consent page; and, with `SERVERS=on`, to the other servers that a person here shares a tile with or that say something to this one, and to GitHub for the list of official releases. The galleries, the code hosts, the push services, the metadata documents and the other servers are reached at public addresses only (`net-guard.ts`).
- **An AI app a person let in** calls the hub from its vendor's servers, never from the browser: discovery at `/.well-known/oauth-*`, sign-in through the consent page `/oauth/authorize` in the person's browser, tokens at `/api/oauth/token`, and its tool calls at `POST /api/mcp`. The hub never calls the app.

## Where the data is

| Data | Where |
|---|---|
| Accounts, lists and shares, questions about a tile with their answers, the library, tokens (as hashes) | `hub.sqlite` in the hub's data folder; its tables, their version and the steps to it are in `crates/storage/src/directory/` |
| This server's key for other servers; the servers it knows, what is shared with people on them, and the copies of tiles from there | `server-key` and `servers.sqlite` in the hub's data folder, opened by `crates/servers` alone |
| The last week's events for a monitoring program | `events.sqlite` in the hub's data folder, opened by `crates/events` alone |
| A tile's data, what it was before its last changes, the contents proposed for it that wait for the person's yes, the last answers of its queries, the texts of the person's Today, and copies of the notes they show to others; the chat: what was said in every conversation, the runs of the agents and their run tokens (as hashes); the account's small things: its routines, the rules of what must fit, its tile chats, the person's words on how their assistants should be, its projects with their settings, the tables its assistant may write, the settings of its agents, what its workspace last reported (agents, jobs, refreshes, storage), and which files wait for the workspace | `users/<number>/data.sqlite`, one file per account. The hub asks `DataStore` (`hub/src/store.ts`), `ChatStore` (`hub/src/chat-store.ts`) and `AccountRecords` (`hub/src/account-records.ts`), which pass the question to the store in Rust (`crates/storage`) through `AccountFiles` (`hub/src/account-files.ts`); nothing else opens these files, and their form stands in `crates/storage/src/file.rs` |
| The board's files as the hub serves them | `users/<number>/snapshots/` (a draft and the last commit), files shared between boards by content in `snapshots/blobs/`; the list of its versions in `users/<number>/history.json` |
| A board the hub keeps for an account without a workspace | `users/<number>/hub-history/` and the snapshots |
| The board's source and its history | The workspace's git repository (volume `board-ws-<handle>-repo`) |
| What the assistants noted about the person | The workspace's `memory/`, in the same volume as the repository and never committed; the hub only passes it on to its owner's page |
| Agents' sign-ins, secrets for tiles' scripts | The workspace's home volume, never the hub |
| The workspace's own tables and big files | Its database volume and file space |

**Numbers.** Every account has a number of 15 digits, drawn at random when it is made and never changed, out of so many that no second account gets it (`hub/src/account-ids.ts`). The hub keeps everything of an account under its number: each row, each right, each folder. The handle is only a name, held once, in the account's own row. Whatever comes in names a handle, and the hub looks up the number once, at the edge; whatever goes out, to a person, an app, a workspace, a mail or a log, names the handle again. A number is no secret, but nobody is told one, so that nothing outside the hub comes to depend on it; it stands only inside signed addresses and keys that the hub alone reads. A deleted account's handle may be taken again after 12 months, by an account with another number, which finds nothing of the one before. Workspaces go by the handle, because their containers and volumes are what an operator sees.

Every question to an account's file is answered with a promise, on a thread of the store's own. What is asked of one account takes effect in the order it was asked, and is answered in that order. So whoever writes checks the right in the same step as the call, with nothing awaited between the two (`hub/src/data-write.ts`), and a read asked after a write sees it. Where a change follows from what was read, it is written only over exactly that: a tile's data with the version it was made from (`base`), a text of Today over the text that was there (`changeToday` in `hub/src/now.ts`).

The small things of an account are *records*: each has a kind, an id and a body, and may say when it is to be looked at next (`Kind`, defined beside the code that has its rules, as `ROUTINE` in `hub/src/routines.ts`). `AccountRecords.of(account)` reads them all at once and is all that waits; what it gives is in memory, and is read and changed in one step, so that a check and the change it allows have nothing between them. What one step changes is written in one transaction right after it, and whoever tells a person that something is kept awaits `saved()`. A new kind needs no change to the file's form.

What a page sees of the chat is kept first and told after that, so every page hears of it in the order in which it is kept, and after a restart nothing is missing that a page has shown. The runs that wait or go are in the hub's memory besides (`hub/src/chat-runs.ts`), and each change of one is written through; only the words and steps of an answer that is still being written are nowhere else until the run ends.

**Handles and addresses.** People read handles: `anna`, and `@anna/budget` for a tile somebody else shares. The full address names the server too, `anna@tilee.example` and `@anna@tilee.example/budget`; the server's name is the host of `PUBLIC_ORIGIN`, so whoever moves a server to another address changes the full addresses of everybody on it. An address with this server's own name is the short one, before anything is looked up or stored. `rules/addresses.ts` is the one place that reads and writes them, and `docs/test-vectors/addresses.json` holds the cases for programs in other languages.

An account's board lives in one of three places: on the hub alone, with no workspace; in a workspace of the person's own; or in a workspace the server made. The hub edits a board itself only in the first case; otherwise every change goes through the runner and becomes a commit.

## How the hub stays quick with many accounts

The hub is one process with one main loop, and SQLite answers on that loop. So whatever is worked out for every account, on a timer or for one person's request, holds everybody up once there are many. These rules keep it from growing with the accounts; a change that adds a timer, a query or an event follows them:

- **A timer reads what is live, not a table.** Work that comes again and again is a `repeat()` (`hub/src/repeat.ts`): never two rounds at once, and a fault ends its round, not the hub. Its statements find their rows by an index of those that are due, running or waiting, and what is due in the accounts' own files the store knows without opening them (`AccountRecords.due()`). `hub/test/query-plans.test.ts` runs the timers of a whole hub, asks SQLite how it answers each statement, and fails when one reads a whole table that grows with the accounts; the exceptions stand there with their reasons.
- **Who is concerned is asked once.** What goes to everybody who may see a tile asks `SharingStore.admittedAmong()` about all of them together, and never `admission()` in a loop; both decide by the same rule, `admit()` in `crates/storage/src/directory/sharing/access.rs`. What only some accounts can care about is told to those (`hub/src/library-events.ts`, `hub/src/fits.ts`).
- **What takes long leaves the main loop.** Reading and checking large things goes to `HubWorkers.run(kind, payload)` (`hub/src/workers.ts`): data goes in, a promise comes back, and each kind has its own limits. What a workspace has to do goes to it as a request (`hub/src/triggers.ts`), whose kinds stand once in `hub/src/shared/triggers.ts`.
- **Open pages cost the main loop nothing.** The web front sends the page's own files, compresses the tiles' documents and keeps them so, sends the files the hub hands out, and holds the live connections and keeps them alive, and a slow reader waits there, not in the hub. The hub writes an event once, however many it goes to (`LiveStreams` in `hub/src/sse.ts`).
- **Nobody comes back at the same moment.** When the hub restarts, each page is told its own time to connect again (`comeBackMs()` in `hub/src/sse.ts`), the further apart the more pages there are, and each runner draws its own waits and heeds the hub's `Retry-After` (`retryDelay()` in `runner/src/timing.ts`).

[`eval/README.md`, "The hub under load"](../eval/README.md#the-hub-under-load) measures it with made-up accounts.

## Where trust ends

1. **The page and the tiles.** A tile is code an agent or a stranger wrote. It runs on another origin, in a sandbox, under a policy that refuses network access, and gets its data only through the page. Its document is served only at an address the hub signed or sealed (`hub/src/widget-server.ts`).
2. **The hub and every workspace.** What a runner sends is input from a machine the hub does not control, possibly a stranger's computer. A workspace token acts for one account and reaches only the workspace's paths; an agent run gets a run token that ends with the run and may only what its kind of run may (`hub/src/auth.ts`): in a chat, the assistant changes the data its person may change, no more. Who sees what is decided in one place (`hub/src/shares.ts` with `crates/storage/src/directory/sharing/access.rs`), and only a person with a session can change it (`hub/src/auth.ts`).
3. **Inside a workspace.** The runner, each agent CLI, the commands of builder and assistant runs, the scripts, the jobs, the database and each project run as Unix users of their own, so that a steered agent reaches only what its user reaches. The start program (`runner/exec/board-start`) gives up every right before anything else runs; the services in `runner/exec/board_exec.py` are the only way from one user to another, and all of them but the CLIs' users' and the mail helper's run with an id of their own as their real one, so that no process of the user they serve can stop them. [`operator-guide.md`](operator-guide.md) describes it for operators.
4. **The hub and the provisioner.** The provisioner holds the Docker socket and takes from the hub only a job's kind, a handle and a token; image, limits, mounts and commands come from its own settings and scripts.
5. **The hub and the outside.** A gallery's ideas, a publish from another repository, a mail address and a Telegram message are a stranger's input: each is checked before the hub keeps or shows it. An app a person let in (`MCP=on`) reaches the board from its vendor's servers with a token that works only at `/api/mcp`, and only for what that person allowed and what an assistant chat run may (`hub/src/mcp-rights.ts`), while one of the account's own runs is going only what that run may too, and nothing while a page account the person manages is working; what it reads then leaves the server for that vendor, and the hub cannot see what the vendor does with it.
6. **The server's operator** can read everything on the server. Nothing in the product protects people from the person who runs their server.

## Five flows

### A message to the builder

```mermaid
sequenceDiagram
    actor Owner as Person (page)
    participant Hub
    participant Runner
    participant Agent as Agent CLI
    actor Viewer as Someone the tile is shared with

    Owner->>Hub: POST /api/chat/messages (builder)
    Hub-->>Runner: request on the trigger stream, with a run token
    Runner->>Agent: start the CLI as its own user, with the message and AGENTS.md
    loop While the agent works
        Agent->>Agent: edits tiles (its commands run as work)
        Runner->>Hub: PUT /api/workspace/snapshot/draft
        Hub-->>Owner: event: the board changed (the draft, seen only by its owner)
        Runner->>Hub: POST /api/workspace/runs/:run/events (what the agent is doing)
    end
    Runner->>Runner: git commit
    Runner->>Hub: PUT /api/workspace/snapshot/published, PUT /api/workspace/history
    Hub-->>Owner: the answer and the new history entry
    Hub-->>Viewer: event: the shared tile changed (only now, and only if shared)
```

An assistant run goes the same way with these differences: its commands run as `quiet`, without network, and a command of a project runs as that project's fenced command user (`projcmd<n>`, through `runner/exec/board-command`), never as `quiet`; it may change only the tiles' data, the Now zone, routines and its notes, those of its own chat, which the runner opens for it ([the assistant's notes](operator-guide.md#the-assistants-notes)); and the runner puts back any other file it changed (`runner/src/guard.ts`). A routine is an assistant run that the hub's scheduler starts (`hub/src/routines.ts`), in a fresh agent session every time. So that the person can answer a routine, a chat run is told what routines wrote in its conversation since its agent last answered, and a routine's run its own last report and what was written there since; the texts are quoted as a record, never as instructions (`hub/src/chat-context.ts`).

### A file a tile reads

A tile may name a script that reads its kind of file (`intake` in its `widget.json`, `rules/intake.ts`). When a person adds a file to the tile, the hub (`hub/src/intakes-api.ts`) keeps it as it keeps a chat's attachment and sends the runner the trigger `intake`; a run may ask for the same with `bin/board data propose <tile> --file <path>`. The runner (`runner/src/intake.ts`) has the script read the file as the user `intake`, through the helper `runner/exec/board-intake`: without an AI model, network, secrets or database, with nothing of the workspace and the file space in reach but the tile's folder and that one file, for at most 60 seconds and 1 MB. The script gets the tile's contents of now and prints the new ones with what it was unsure about, or one sentence why the file is not of its kind. The runner posts either with the workspace token; the hub keeps the contents as a proposal (`hub/src/proposed-api.ts`), and they reach the tile only with the person's yes. When the tile changed meanwhile, the file is read again against what it holds then.

### What an assistant noted

An assistant's notes are Markdown files in the workspace's `memory/`, a folder for each chat: pages with a title, a kind, facts with where they come from, and links between them (`rules/note-pages.ts`). The assistant writes them with `bin/board notes`, which gives every fact a lasting mark, and a file it writes by hand is read as well. When the owner opens "What “…” knows", the page asks the hub (`hub/src/notes-api.ts`), the hub sends the runner the trigger `notes-list` or `notes-page`, and the runner (`runner/src/notes.ts`) reads the files through the repo's helper (`runner/exec/board-repo`) and answers; a change goes the same way as `notes-change`, between two runs, and names the note by the hash of what was shown. The hub keeps nothing of it but copies of what the person shows to others ([what the operator guide says](operator-guide.md#the-owner-reads-and-corrects-them)). What a person writes about how an assistant should be is the hub's own (`assistant_wishes`), and goes into the prompt of that chat's runs.

What only the person can decide about their notes comes with the list and is shown as "To check" (`shell/src/components/ToCheck.tsx`): two facts that disagree, one that is over, two pages about the same thing, and what somebody else wrote and the person has not confirmed. The first three are suggestions of an assistant (`bin/board notes clash`, `over` and `same`), kept beside the pages in the set's `.check.json` by the hash of what they are about, so that one goes by itself once its note is another one. An answer is a change as above. One routine of the person's may be marked to look for them (`tidies`; only a session marks one): its run gets the notes only to look at, `bin/board notes` refuses to change one there, and the runner keeps the pages before the run and puts back what is different after it (`runner/src/notes-look.ts`). The page offers that routine once a set has more than thirty pages.

Notes can name the board's tiles (`rules/note-tiles.ts`). A fact's source, or a link, is `tile:shifts`, or `tile:@mira/plan` for one that somebody else shares; a source may go on to one thing in the tile's data by its `id`, and to a stamp of what that thing held then (`tile:shifts#w2~0f3a9c1e`). `bin/board notes add --from tile:shifts#w2` works out the stamp, `--needs tile:shifts` says that a page depends on the tile, and `notes show <page or tile> --needs` lists what depends on it, in both directions; after `data set` the command names the notes whose thing is another one now and the pages that depend on the tile. When a page of notes is shown, the browser compares each such fact with the tile's data it has anyway (`Knows.tsx`), and says beside the fact when the tile says something else, or no longer has it. The person's answers are a message to the assistant, which names the fact and nothing the tile says, or the change `still`, which gives the source the new stamp.

The tile Memory (`"kind": "memory"` in a `widget.json`) shows those notes as a picture, for the board's owner alone. It holds nothing itself, no page of its own and no data: the page draws it (`shell/src/components/Memory.tsx`) from the same answers, keeps them in its memory while the tile is in view and nowhere else, reads again only the notes that a change or a run may have touched (the hub answers 240 such questions a minute), and works out where each page stands by a rule (`shell/src/memory-map.ts`), so the same notes always give the same picture. A tile on the board that notes come from or name is in the picture as well, as long as it is there: with the end of a share its dot goes, and the links to it. How far each kind of tile may go is said in one place (`rules/tile-kinds.ts`), which the hub, the runner, `bin/board check` and the page read: this kind reaches its owner only, so every share, page, public link, offer, folder's share, app and wall screen refuses it or leaves it out. A board has one; the page asks for it (`POST /api/notes/tile`) and the runner writes its `widget.json`.

A person can show single notes to others. Who sees which is decided in one place (`hub/src/entry-shares.ts`), from two things apart from the notes themselves: a right in `hub.sqlite` (`entry_shares`: owner, entry, person, the hash of the words, since when), and a copy of exactly those words in the owner's `data.sqlite`, so that they can be read while the owner's workspace sleeps. An entry is a page's title, kind and first words, or one fact of it. Nothing in the notes says who sees them, and nothing an assistant writes makes a right: the page sends what the person ticked together with the hash of the page they had before them (`POST /api/notes/show`), and the hub asks the workspace for that page (trigger `notes-entries`) and copies it only if it is still that one. When the person corrects such a note on the page, the change's answer holds the entry as it was and as it is, and the copy follows; what an assistant changed is found by its hash, and the page asks. After each run, and when a workspace is back, the hub asks whether what is shown is still there, and takes away what is not. The other person reads the copies (`GET /api/shown-notes`), each fact and each link only if they have a right to it. What they link to it is a line in their own notes, `[[@jonas/p-7f3a91|why]]`, and the picture draws both graphs together in their browser (`withOthers` in `shell/src/memory-map.ts`). [What the operator guide says](operator-guide.md#notes-shown-to-others).

### A refresh script

The runner starts a tile's `refresh.mjs` on the schedule in its `widget.json` (`runner/src/scheduler.ts`), as the user `script`, with only the secrets that tile declares. The script fetches what it needs and writes the tile's data through `bin/board`, which talks to the runner's socket (`runner/src/board-socket.ts`); the runner passes the write on to the hub with the workspace token, which never leaves it, and the hub sends the new data to every page that may see the tile. No AI model is involved.

The runner also counts how often in a row a script failed and since when (`failing` in the status it sends to the hub), and takes the count back from the hub when it starts. From that and the script's error the notices say what is probably the matter and what helps first (`hub/src/shared/refresh-trouble.ts`), and after a few failures offer a request to the builder, which only the person sends.

A person can write such a script themselves, on the page and without an AI: a tile of `"kind": "script"`, which shows the end of what its last run printed and has no page and no data of its own. What may be in one, and how it lies in the tile's folder, is in one place (`rules/tile-script.ts`). The page sends it to the hub (`hub/src/scripts-api.ts`), which checks it, hands it to the workspace and keeps nothing of it; the runner writes it as one commit (`runner/src/script-tile.ts`), and from then on it is a refresh script like any other. What it printed comes with the status of its runs, without the values of its secrets. Such a tile is for its owner alone.

### A rule of what must fit

The assistant turns a person's sentence into a rule (`bin/board rule add`), a small piece of data that `rules/fits.ts` reads; the hub checks it once and the page shows the sentence, what the rule reads in the page's own words, and what it finds. After the person's "Watch this" the hub (`hub/src/fits.ts`) hears every write of a tile's data on its own event bus and checks the rules that read that tile a few seconds later, so no agent and no workspace runs. A line in Today comes from the rule as other lines come from a tile (`GET /api/board`, `nowLines`), and a rule that cannot be checked any more has no line and a notice instead. A rule is about the entries of a list; with `every` it is about days as well, each of which must have one, so that a day nobody has entered is found too.
