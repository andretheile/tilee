# 4. Solution strategy

**A small server and a very large one run the same program.** One hub keeps everything people see. It is one program made of a few deep parts, not a set of services. What is dangerous or hungry, agents and scripts, runs outside it in workspaces: one container for each person, which can stand on any machine. Between the two there is one direction: a workspace calls the hub, and the hub never calls a workspace.

```mermaid
flowchart TB
    subgraph People["In people's browsers"]
        Page["The page"]
        Tiles["Tiles, each in a sandbox<br/>on another origin"]
    end
    subgraph Hub["The hub: what people see and who may see it"]
        Web["Connections in"] --- Areas["Areas: boards, chat, the day, sharing, …"] --- Store["What is stored"]
    end
    subgraph Workspaces["Workspaces: where other people's code runs"]
        Runner["Runner"] --- Agents["Agents, scripts, jobs,<br/>each a Unix user of its own"]
    end
    Page --- Tiles
    Page -->|asks, listens| Web
    Runner -->|"calls, listens, uploads"| Web
```

## How each goal is reached

| Goal | What we do | More |
|---|---|---|
| **Safe with strangers' code and words** | Tiles have an origin of their own and no network. Agents and scripts never run on the hub. Every token opens one thing. Who may see a tile is one rule in one place, and only a person in the page can change it | [Trust](08-concepts.md#where-trust-ends), decisions [5](09-decisions.md#5-agents-and-scripts-never-run-on-the-hub), [6](09-decisions.md#6-a-tile-runs-on-an-origin-of-its-own) |
| **Nothing lost, nothing half** | A change is one step on the thread that has the file, and is told to others only once it is kept. Folders are replaced whole | [Order](08-concepts.md#order), decision [9](09-decisions.md#9-what-is-stored-is-changed-by-a-function-on-the-thread-that-has-the-file) |
| **Easy to run small** | SQLite files and one program. Everything else, such as mail or search by meaning, is a part one can leave out | [Deployment](07-deployment-view.md), decisions [7](09-decisions.md#7-sqlite-one-file-for-each-account-and-one-for-what-is-between-them), [8](09-decisions.md#8-no-redis) |
| **Room for very many** | A file for each account, timers that read only what is due, one writing of an event for all who hear it, workspaces that sleep and that can move to other machines | [Many accounts](08-concepts.md#many-accounts), decisions [1](09-decisions.md#1-one-code-for-the-small-server-and-the-very-large-one), [4](09-decisions.md#4-one-program-and-workspaces-apart-from-it) |
| **Easy to change** | Few deep modules in Rust. An area knows those below it and tells those above it only that something happened. Tests ask from outside | [Modules](08-concepts.md#few-and-deep-modules), decisions [2](09-decisions.md#2-the-backend-is-written-in-rust), [3](09-decisions.md#3-a-new-hub-beside-the-old-one-and-one-change-over), [14](09-decisions.md#14-tests-from-outside-are-the-measure) |

## What it is made of

- **Rust** for the hub, the runner and the provisioner: `tokio` and `axum` for connections, SQLite through `rusqlite`.
- **TypeScript and React** for the page, JavaScript for what runs inside a tile.
- **Docker** for workspaces, **Git** for a board's history, **PostgreSQL** inside a workspace for whoever builds larger things.
- **Caddy or Traefik** in front, for certificates.
