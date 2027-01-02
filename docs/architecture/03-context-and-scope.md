# 3. Context and scope

## Who uses it, and what it works with

```mermaid
flowchart LR
    Owner(["Owner of a board"])
    Guest(["People a tile is shared with"])
    Visitor(["Visitors without an account"])
    Admin(["Operator and administrator"])
    Tilee["<b>Tilee</b><br/>boards, tiles and their data,<br/>agents and scripts at work"]
    Vendors["Vendors of AI agents"]
    Models["Programs with an open model,<br/>makers of paid models"]
    Sources["Web pages and services<br/>that tiles read"]
    Reach["Mail, Telegram,<br/>push services"]
    Apps["AI apps a person let in"]
    Galleries["Galleries of tiles"]
    Pipelines["Pipelines of other repositories"]
    Servers["Other Tilee servers"]
    Watch["Monitoring programs<br/>of the operator's"]

    Owner --> Tilee
    Guest --> Tilee
    Visitor --> Tilee
    Admin --> Tilee
    Apps --> Tilee
    Pipelines --> Tilee
    Watch --> Tilee
    Tilee <--> Servers
    Tilee --> Vendors
    Tilee --> Models
    Tilee --> Sources
    Tilee --> Reach
    Tilee --> Galleries
```

| Neighbour | Gives to Tilee | Gets from Tilee |
|---|---|---|
| **Owner of a board** | What they want built, what is in their tiles, whom they share with, their yes to what agents propose | Their board, their day, answers, messages when they are away |
| **People a tile is shared with** | Changes, where the owner allows them; answers to a question | That tile and its data, live, and nothing else of the board |
| **Visitors without an account** | Nothing that is kept | Public tiles and pages, the gallery to try |
| **Operator and administrator** | Settings, limits, their own legal texts | A running server, backups, numbers |
| **Vendors of AI agents** | An answer to each step of an agent, a sign-in | What the person's agent sends them. They are reached from the person's workspace, never by the hub |
| **Programs with an open model**, such as llama.cpp or Ollama, beside the hub or on a computer at home | The answers of the server's own AI | What its runs and the plain chat ask |
| **Makers of paid models**, through OpenRouter | The same, and what each answer cost | The same, under the operator's key |
| **Web pages and services** | Weather, calendars, prices | Requests of a tile's script, from the workspace or from a connector at home |
| **Mail, Telegram, push services** | Messages of a paired chat (Telegram) | What a person asked to be told outside the board |
| **AI apps a person let in**, such as Claude | Reads and writes through MCP | What that person allowed, and at most what their assistant may |
| **Galleries** | Ideas and ready-made tiles, checked before they are kept | A proposal, when somebody offers a tile |
| **Pipelines of other repositories** | A tile, its data or a site they built ([publishing](../publishing.md)) | Whether it was taken, and why not |
| **Other Tilee servers** | Tiles shared with people here | Tiles shared with people there ([between servers](../between-servers.md)) |
| **Monitoring programs** | Nothing | Counts, and [events](../events.md) that hold no text |

## Over which way

```mermaid
flowchart LR
    Browser["Browser"] -->|"HTTPS: page, API, event stream"| Proxy["Proxy<br/>(Caddy, Traefik or a tunnel)"]
    Browser -->|"HTTPS: tiles, on a host of their own"| Proxy
    App["AI app's vendor"] -->|"HTTPS: /api/mcp, /api/oauth"| Proxy
    CI["Pipeline"] -->|"HTTPS: /api/publish"| Proxy
    Other["Other Tilee server"] <-->|"HTTPS: signed messages"| Proxy
    Home["Workspace, connector or<br/>an open model (tilee-ai)<br/>on a computer at home"] -->|HTTPS| Proxy
    Proxy -->|":4400 page and API<br/>:4401 tiles"| Hub["<b>Hub</b>"]
    Workspace["Workspaces"] -->|"http://hub:4400,<br/>a network for each"| Hub
    Provisioner["Provisioner"] -->|Unix socket| Hub
    Provisioner --> Docker["Docker"]
    Prometheus["Monitoring program"] -->|"internal network, with a token"| Hub
    Hub -->|internal network| Embed["Embedding service,<br/>speech, open model"]
    Hub -->|SMTP| Mail["Mail relay"]
    Hub -->|HTTPS| Out["Telegram, push services, galleries,<br/>code hosts, identity providers,<br/>OpenRouter for paid models"]
    Workspace -->|HTTPS| Net["Agents' vendors,<br/>what scripts fetch"]
```

| Way | What goes over it | Who may |
|---|---|---|
| `https://<board>` | The page, the API, and one stream of events for each open page (`GET /api/events`) | A session cookie; without one only what is public |
| `https://<tiles>` | Tiles' documents, their pictures and libraries, published sites. A second host, best on another domain | Whoever has the address, which the hub signed or sealed |
| The page and a tile | `postMessage`, through `window.board`. A tile talks to nothing else | The page answers only frames it made |
| A workspace and the hub | HTTP to `hub:4400` on the workspace's own network, or HTTPS from elsewhere. A stream brings requests from the hub (`GET /api/workspace/triggers`), and everything else the runner sends | A workspace token, for one account |
| A connector at home | The same, on paths of its own | A connector's token, for the tiles its person allowed |
| A run and the server's own models | Chat completions in OpenAI's form, streamed (`POST /api/model/v1/chat/completions`). Only where the server has one | The key of a run that is going |
| A computer at home that has one of the server's models | JSON, on requests that the computer makes and the hub answers once somebody asks something (`/api/model/computer/…`) | Its token, which it got for a code that works once |
| `/api/mcp`, `/api/oauth/…` | Tool calls of an app, and its sign-in through a page where the person agrees. Only with `MCP=on` | A token that works there alone |
| `PUT /api/publish/…` | A tile, its data, a site | A source's token, for exactly the names it was made for |
| `/api/servers/inbox` | JSON, signed by the server's key ([RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html)). Only with `SERVERS=on` | A server that may take part |
| The provisioner's socket | Jobs from the hub (make, start, stop, remove a workspace) and their outcome | The provisioner's token, on a socket only the two share |
| The link between machines | Connections of a further machine's provisioner and workspaces, over TLS 1.3 | The one key that each end knows of the other |
| `/metrics`, `/events` | Numbers for Prometheus, events for a monitoring program | A token for each, on an internal network |

**What the hub calls by itself.** The embedding service, the speech service, the program that has the server's open model, the mail relay, Telegram and the identity providers are named by the operator and may be private. All other addresses come from somebody else or could have been changed by them: galleries, the two code hosts that tiles may load libraries from (`cdn.jsdelivr.net`, `cdnjs.cloudflare.com`), push services, an app's description, other servers. Those are reached over HTTPS and at public addresses only.

**When a tile's script fails**, its workspace's runner opens a connection to `cdn.jsdelivr.net` and `github.com` and sends nothing, to see whether there is an internet ([section 6](06-runtime-view.md#3-a-script-fetches-what-a-tile-shows)).

## What is not part of Tilee

- **An AI model.** Every person brings their own agent and pays its vendor, or the server has models of its own: open ones, beside the hub or on computers at home, which other people's programs run, and paid ones of their makers ([decision 21](09-decisions.md#21-a-servers-own-model-is-asked-through-the-hub)).
- **A dashboard, an alarm, or rules against misuse** for a large server. Tilee gives out numbers and events, and the operator's own program does the rest.
- **TLS and certificates.** The proxy has them.
- **Protection from the operator.** Whoever runs a server can read what is on it.
