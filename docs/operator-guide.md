# What a server keeps apart

For whoever runs a Tilee server and has to know what each part can reach: the hub, the people on it, and above all the agents in the workspaces. It explains how things are kept apart and says plainly what stays open.

What to do (setting up, settings, commands, updates, backups) is in [`docker/README.md`](../docker/README.md); this document only explains. The parts and how they talk to each other are in [`architecture.md`](architecture.md).

A "widget" in files and code is what the page calls a tile.

## Who can see what on a server

- **Whoever has root on the server, or may use its Docker,** reads everything: every account, every board and its data, every workspace's volumes with the agents' sign-ins and the secrets for tiles' scripts. Nothing in the product changes that. People should use a server whose operator they trust.
- **An administrator** (a handle in `ADMINS`) sees in the page what the hub's database says of the people, not their boards: in Settings, Admin, Accounts, every account on the server with its e-mail address, its kind and a page account's managers, how it came (an invitation and whose, registration), its workspace with "Try again" when it could not be made, and when it was last seen; under that list the workspaces of deleted accounts that wait to be removed, and who has not accepted the terms; in Settings, Admin, New accounts, the registration (read only: `REGISTRATION`), the places and the invitations with their notes. From Accounts an administrator deletes any account not named in `ADMINS`, as `delete-account` does ([`docker/README.md`, "Deleting an account"](../docker/README.md#deleting-an-account)), with their own password and the handle typed again. Accounts is refused to a session that acts for a page account: that session is the page account's.
- **The hub's data** (the volume `board-hub-data`, `/data` in the container) holds `hub.sqlite` (accounts, lists and shares, chat, routines, the library, tokens as hashes), `secret` (the key behind the signed and sealed addresses of tiles), and per account `users/<handle>/` with `data.sqlite` (the tiles' data and the Now zone), the board's files and pictures. Public links are stored as they are, so that a person can copy theirs again: a copy of `hub.sqlite` opens every public link. A mail waiting to be sent sits in `hub.sqlite` for at most 5 minutes, with its address and text.
- **A workspace's home volume** (`board-ws-<handle>-home`) holds each agent CLI's sign-in and the secrets for the tiles' scripts. It is never in a backup made by `scripts/backup`.
- **A backup** holds everyone's tile data, history and databases: treat it like the server.
- **The logs** of the hub, the runner and the provisioner hold no password, token, code, secret value or what people wrote; a mail address appears only as a keyed hash.

## The hub

The hub never runs an agent and never runs git. It holds no agent's sign-in and no secret's value: the page encrypts a pasted sign-in code or a secret for the workspace, and the hub passes on bytes it cannot read.

### Keys and tokens

| Key | Who holds it | What it opens | How it is kept |
|---|---|---|---|
| Session (`__Host-board_session` on https, `board_session` on http) | A signed-in browser | The person's account, from the page's own origin only; 30 days from the last use | As a SHA-256 in `hub.sqlite` |
| Workspace token (`bw_…`) | The runner, in a file only the user `runner` reads | One account's board, its data, the Now zone, routines and the runner's own paths; never history restore or the account's settings | As a SHA-256; `workspace-token` in the admin CLI replaces it, and the runner connected with the old one is cut off at once |
| Run token (`br_…`) | One agent run, through the runner | Only while that run runs, and none of the runner's own paths. The assistant's in a chat changes the data its person may change: the person's shared tiles, and a tile another person shares with them to edit (recorded as the person). A routine's writes a shared tile only where the person let it, a builder's never another person's tile. None changes who sees anything or allows a routine | As a SHA-256; it stops the moment its run ends |
| Source token (`bs_…`) | Another repository's pipeline ([`publishing.md`](publishing.md)) | Publishing exactly the tiles and sites it names into one account; it reads nothing | As a SHA-256 |
| Provisioner token (`bp_…`) | The provisioner, in its own volume | The provisioner's socket and nothing else | As a SHA-256 |
| An app's access token (`bma_…`) | An AI app a person let in ([Apps with access](#apps-with-access)), at its vendor | The board's MCP endpoint, `/api/mcp`, and nothing else (on every other path that needs a sign-in it answers 403; the public paths and those of signing in ignore the header, and it gives nothing there), with the rights the person chose and never more than an assistant chat run's; 1 hour, at most 8 live per grant | As a SHA-256; it ends with its grant |
| An app's refresh token (`bmr_…`) | The same app | A new access token at `/api/oauth/token`; 90 days from its last use. For an app without a secret each use gives a new one, and the old one used again after 60 seconds ends the grant; for an app with a secret it stays the same and its time is extended | As a SHA-256; it ends with its grant |
| Authorization code (`bmc_…`) | The app, for a moment, on its way back from the consent page | One access and refresh token, with the PKCE verifier (S256 only); 120 seconds, one use, and a second use ends the grant it made | As a SHA-256 |
| An app's client secret (`bmk_…`) | An app that registered as a confidential client, such as Gemini | Its own requests at the token and revocation endpoints; shown once, at registration | As a SHA-256; it goes with its client |
| `secret` in the hub's data | The hub | Signs and seals the addresses of tile documents and pictures; a new one makes open tiles reload once | A file in `/data` |
| Mail relay password, Telegram bot token, metrics token, identity providers' client secrets | The hub, from files mounted read-only | What their names say | Never in `.env`, an environment, a log or the hub's data ([`docker/README.md`, "Optional parts"](../docker/README.md#optional-parts)) |

Passwords are stored with scrypt and a salt of their own; invitation, reset and mail codes only as hashes. Only a person in the page, with a session, can share a tile, change who sees it, allow a routine an agent proposed, allow a site for an embed tile, or make a workspace token of their own, or let an app in: no workspace, run or app token can.

### Signing in

Sign-in cannot stall the hub or lock anyone out: only a few passwords are checked at once, and attempts are limited per client address and per handle and address, never per handle from every address, so that nobody can lock a known handle. The limits count the address a connection comes from, and believe `X-Forwarded-For` only from `TRUSTED_PROXIES`; that is why the proxy's address must be exact ([`docker/README.md`, "Caddy's address"](../docker/README.md#caddys-address)). An IPv6 client counts by its /64.

A state-changing request with the session cookie must carry the page's own `Origin`. With https, the cookie's `__Host-` name keeps a site on a sibling subdomain from planting a session. Passkeys (`PASSKEYS=on`) belong to the address they were made for. Sign-in through an identity provider (`OIDC_FILE`) ties an account to the provider's issuer and subject, never to an address; the hub checks the ID token itself (RS256, PS256, ES256 or EdDSA, issuer, audience, nonce, expiry), and the redirect address to register is `https://BOARD_HOST/api/signin/oidc/<id>/callback` ([`docker/README.md`, "Sign-in with an identity provider"](../docker/README.md#sign-in-with-an-identity-provider)). It needs `PUBLIC_ORIGIN` on https. A sign-in through a provider is a full second way into an account, so whoever takes over the person's account at the provider has it here too; a provider's `id` and `issuer` are permanent once people signed in with it. An account without a password confirms through its provider where others give their password, and what that proves depends on the provider: Google does not have the person sign in again, so there it stops someone with a stolen session of this server, not someone at the person's open browser.

### Tiles and their origin

Tiles are code that an agent wrote, or that someone else wrote, so they never run on the page's origin. Each runs in a sandboxed frame (`allow-scripts allow-forms`) from the second origin (`WIDGET_ORIGIN`), with a policy that refuses `fetch`, XHR, WebSockets, remote images and fonts, and browser storage. Its document is served only at an address the hub signed (valid 12 hours); a tile shared with someone else has an address the hub sealed (AES-256-GCM), so that the tile cannot learn who is looking. The tiles' origin answers 403 to any request to show a document as a page or tab, and sends a `Permissions-Policy` that denies camera, microphone, location, payment, USB, clipboard reading and screen capture.

What a tile can still do:

- name scripts at the two code hosts, `cdn.jsdelivr.net` and `cdnjs.cloudflare.com`. The hub fetches such a script once, keeps it and serves it from the tiles' origin, so opening a board contacts no code host; the hub's container needs to reach them, and fetches only what a stored tile names, within fixed bounds. With `TILE_LIBRARIES=direct` the browser of everyone who opens a tile asks the code hosts itself, and they learn its address and the tiles' origin: use it only for a server that cannot reach them, and say so in the privacy notice;
- send out what it holds, its own data and what a person types into it, to any address through the browser's WebRTC, without a click: no policy of today's browsers refuses that;
- draw anything inside its own tile, including something that looks like a form; the owner's name and handle in the tile's bar say whose tile it is.

So a tile written by someone else is their code, and what a person puts into it can reach them; the page says so before anyone takes one. A taken tile keeps where it came from and the hash of its files in its `widget.json` (`from`); when its entry, starter or idea has a newer version, the gallery's card and the tile's menu offer an update, and the page says what changes (its page, each script that comes, changes or goes with the script to read when it is another person's, secrets, the hosts its scripts contact, a project of packages, a newer form of its data, changes made on the board since the take) before the person says yes. The hub judges the update as it judges a take, and the runner replaces the tile's taken files in one commit, keeping its name, place, data, secrets and shares. Nothing is updated by itself, and a board that lives on the hub is not updated. An embed tile shows another website once its owner allowed that site (only the person can, never an agent), and that site sees the address of everyone who views the tile.

### Sharing and pages

Every read of someone else's tile goes through one check in the hub (`hub/src/shares.ts` with `hub/src/sharing.ts`): the viewer must be on one of the owner's lists in the tile's audience, or the tile is shared with everyone on the server, or it has a public link, or it is on the owner's public page (`PAGES=on`), and the tile must be in the owner's latest commit. Anything else answers like a tile that does not exist. Viewers see the committed version and its data, never the owner's drafts, history or other tiles, and they get a tile's manifest without its refresh script. Stopping a share stops access from then on; what someone saw before, they may have kept.

### Apps with access

With `MCP=on` ([`docker/README.md`, "Apps with access"](../docker/README.md#apps-with-access)) the hub is a remote MCP server at `https://BOARD_HOST/api/mcp` and the OAuth authorization server of that endpoint, with no other party: an AI app a person uses, such as Claude or ChatGPT, can then read and change their board. Only in server mode.

**What an app's access is.** A person lets an app in on a page of the board (`/oauth/authorize`), with their password again (an account without one confirms through its provider), for up to three rights: read (`board:read`, always), change (`board:write`), and message their assistant (`board:assistant`). The page names the app, says whether its name is confirmed by a metadata document at the app's own https address or only given by the app when it registered, and says where the person is sent back. The app gets tokens kept at its vendor. With them it reaches the board's MCP endpoint and nothing else. A token is stored as a hash, works only at `/api/mcp`, and ends with the grant. A person has at most 10 grants; letting the same app in again replaces its earlier grant, with its tokens, and adds none. The same app is the same client id: an app that registers anew with a secret each time is a new client each time, and a separate entry in Settings. Grants are for a person's own account: a session that acts for a page account cannot make one.

**What an app may do, at most.** What the person's assistant may do in a chat: read and replace the data of the person's own tiles; read tiles others share with them, and change those shared to edit; read and set Today; list routines and propose one. It never approves a routine, shares or unshares, reads or sets a secret, a sign-in or a push address, reaches the builder, or changes a tile's code. One list decides this (`hub/src/mcp-rights.ts`), and it cannot be wider than an assistant run's. A write replaces a tile's whole data and must name the version the app read. A message to the assistant is refused when it starts with `/`, at most 20 go through in an hour per account, it goes to the board's assistant conversation only (not a tile's chat), and the board marks it with the app's name.

**While the board's own runs are going.** The hub cannot tell a vendor's app from one of the board's own agent runs signed in to the same vendor account: a Claude Code or Codex run in the workspace keeps what the person added to their account at the vendor, the board among them. So while a run or a "Check" of the person's own account is going, an app's call must also be one that each such run may make, and a write to a shared own tile must pass what each such run may write; a message to the assistant is refused while any such run is going. While a run or a "Check" of a page account the person manages is going (its workspace is usually signed in with the same vendor account, and a page account's run may do nothing on its manager's board), every call of the person's apps is held, reading ones too: the apps pause until it has ended. Runs of other accounts are not looked at, and a run the hub ended as stale counts as ended. A call refused for this says so, and works again when the run has ended. Claude Code's runs also get a deny list for the hub's MCP address on every run, by its URL.

**What ends a grant.** The person in Settings, Apps with access; the app's revocation; 90 days without a refresh; a refresh token used again; a new password or a password reset; the account's deletion. A suspended account's tokens answer 401 and work again when it is unsuspended. An export, a workspace archive and moving a workspace do not carry grants.

| Threat | What holds it | What stays open |
|---|---|---|
| Text in a tile, a shared tile, a Today line or an assistant's answer steers the vendor's model, which also holds the person's mail and calendar | The text block of each result marks the board's data as data with a fresh marker per answer, and the structured copy (`structuredContent`) is the same payload without markers; the server's instructions say so; honest tool hints (read-only or destructive) for the vendor's own approval prompts; read-only grants; writes need the version just read; routines are proposals only | A steered model can still pass on what it read through another of its connectors, or write what the grant allows. The hub cannot see or limit what a vendor's app does with what it read |
| The app messages the assistant, which reaches more than the tools do (files, database, mailbox, the web as set, memory) | Its own right (`board:assistant`); the message is marked on the board with the app's name and told to the assistant as coming through an app; no `/` commands; 20 an hour | A message through an app has the weight of the person's own words |
| One of the board's own agent runs reaches the board through the person's vendor account, where it is added as an app, to exceed its run token (a routine writing a shared tile; a run messaging the assistant, in a loop) | The rule above, at the hub, whatever the agent or vendor, for the runs and "Check"s of the person's own account and of the page accounts they manage; for Claude Code also the deny list by URL on each run | The moment between a run's end and its CLI's last call; a run the hub ended as stale after 5 minutes whose CLI may still be alive; a run of another account, signed in to the same vendor account, that the person does not manage; a "Check" run of Claude Code does not get the deny list; Codex and the other CLIs have only the hub's rule. The Claude Code layer follows its documentation and was not tried with a real signed-in run |
| Consent phishing: a link that makes a person let in an attacker's app, or attach their board to the attacker's vendor account | Return addresses are the operator's list (`MCP_REDIRECT_HOSTS`); an exact match with a registered one; the page names the app, whether its name is confirmed, and where it returns to; the password again; `frame-ancestors 'none'`; `iss` on every answer | The vendor's own binding of `state` to its user's session is the vendor's |
| The open registration endpoint | The return-address list; a public registration with the same metadata makes no new row; caps (1,000 clients; when they are full, the oldest used that no grant and no live code names go first), 30 registrations an hour per client address, and no limit for the hub as a whole, so that a stranger cannot stop others' apps from registering; expiry of clients without grants; nothing it names is fetched; 16 KB | Up to 1,000 rows of junk that expire. A rush from many addresses can push out apps that registered and were not yet let in: a person's consent for such an app then fails once, and works at the app's next try, when it registers again |
| The hub fetches a stranger's URL (an app's metadata document) | Only for a signed-in person opening the consent page; https; public addresses only, pinned to the checked address; no redirect; 5 seconds; 16 KB; kept an hour; 20 views a minute per account | — |
| A stolen code | PKCE with S256 only; 120 seconds; one use; a second use ends the grant | — |
| A stolen refresh token | An app without a secret: rotation, and a reuse after 60 seconds ends the grant. An app with a secret: the secret | An app with a secret whose secret and refresh token both leak; two refreshes of one token within the 60 seconds' grace both get a pair, and both go on working |
| A token used elsewhere | Opaque, bound to the one resource; refused on every other path; `resource` checked when sent | — |
| CSRF, DNS rebinding | The consent POST needs the session and the page's `Origin`; the public endpoints refuse a foreign `Origin` and any host but the board's; no CORS | MCP clients that run in a browser do not work |
| A run hands text to another person through the new public paths | They are public paths, where every workspace and run token is refused | — |
| Data leaves the server | Opt-in by the operator (`MCP`) and by each person | Tile data, Today, routines and the assistant's answers go to the vendor the person chose, and so does the data of tiles **others shared with that person**, with the names and handles of other people (who changed a tile, who shares a tile). The privacy notice should say so |

No vendor's app has been tried against it: what holds for Claude, ChatGPT and Gemini is what their documentation says, checked by tests that play each one's flow without a browser ([`docker/README.md`, "Apps with access"](../docker/README.md#apps-with-access)).

## Inside a workspace

A workspace container is one person's. Its main defence is that every role in it runs as a Unix user of its own, so that text in a mail or on a web page that steers an agent reaches only what that agent's user reaches.

### Who runs as whom

| User (uid) | Runs | Reaches |
|---|---|---|
| `runner` (1001) | The runner, as the container's first process | The workspace token, the secrets, its own state; the repo through the group `repo` |
| `claude` (1002), `codex` (1003), `agy` (1005), `copilot` (1011), `opencode` (1012), `grok` (1013) | That agent CLI's process: runs, sign-ins, sign-outs, status checks | Its own home with its sign-in and settings; the repo and `memory/`; the internet |
| `work` (1006) | git for the runner; a builder run's commands (and Codex's tools in a builder run) | The repo, which it owns; the internet; the database as `board_rw`; the file space |
| `quiet` (1007) | An assistant or routine run's commands (and Codex's tools in such a run) | The repo read-only, `memory/`; the database as `board_assistant`; the file space read-only; **no network at all** (a packet filter rule, `table inet board-quiet`, rejects everything it sends) |
| `script` (1008) | Tiles' refresh and connect scripts, one after another | The repo read-only, without `memory/` and `.git/`; the internet; the secrets its tile declares; the database as `board_rw`; the file space |
| `job` (1010) | A tile's jobs, one at a time | What `script` reaches, with the secrets its job declares |
| `imap` (1014) | The mail helper (`runner/exec/board-mail`), for one call of an assistant's or routine's `bin/board mail`, started only by its service | Nothing of the workspace (no home, no repo); the mailbox's password for that one call, on its standard input; the network only to TCP port 993 of a public address the runner looked up and checked (`table inet board-imap`), no name lookups |
| `db` (1009) | The workspace's database server, nothing else | Its own volume |
| `project1` to `project4` (1201 to 1204) | The code of a project the person added, and its tiles' scripts | Its own folder; the database as the owner role of the project its slot holds (`proj_<name>`); the file space; the network only through the runner's proxy, to the hosts the person agreed to |
| `projcmd1` to `projcmd4` (1221 to 1224) | One program of a project's environment (`<slot>/env/bin/`) at a time, for the runner, through the helper `runner/exec/board-command` | That project's environment, read-only; its own run folder (`/var/lib/board/project-runs/projcmd<n>`, its home and temporary folder, emptied before and after each call); the database as itself, bound to that project's schema; **no network at all** (`table inet board-commands`), no secrets, no runner socket, no file space |

How it holds: the container starts as root with exactly three capabilities (SETUID, SETGID, NET_ADMIN) and `no-new-privileges`. The start program (`runner/exec/board-start`) sets the packet filter, starts one service per user (`runner/exec/board_exec.py`) and becomes `runner`; after that no process is root, none has a capability, and no program is setuid, so the services are the only way from one user to another, and each checks who may ask it. A service ends every process of its user when the call it made ends, so nothing of a run outlives it, and every process of `work` or `quiet` is ended before and after each run. Environment variables of the container reach every user: never put a sign-in or a token there.

### What an agent can read

Every agent run, builder, assistant or routine, runs as its CLI's own user. It reads the repo and that CLI's own sign-in and settings, and nothing else of the workspace: not the workspace token, the run tokens, the secrets, another CLI's sign-in, or the runner's memory. `bin/board` talks to the runner's socket, and the runner adds the token of the run the caller belongs to.

Whether an agent can also get at its own CLI's sign-in, through the CLI, depends on three points: (1) the agent's commands run as `work` or `quiet`, never as the CLI's user; (2) the CLI's own file tools refuse its home; (3) in an assistant or routine run, the CLI's own web tools follow the person's internet level. The agents panel shows for each agent which points are built, and "Check" confirms them ([below](#check)).

| CLI | Commands apart | File tools kept from its home | Web tools by level | How |
|---|---|---|---|---|
| Claude Code | Built | Built | Built | `board-sh` is its only shell and hands every command to `work` or `quiet`; managed settings that no user can change deny its file tools all of `/home`, `/root` and `/proc`; nothing loads from the repo's settings or MCP files |
| Codex | Built | Built | Built | All its tools act in a separate process that runs as `work` or `quiet` |
| GitHub Copilot CLI | Built | Built | Built | `board-sh` as its shell; deny rules on every run |
| Antigravity CLI | Built | Built, with a race left open (below) | Built | `board-sh` as its shell; a fixed agent definition and deny rules on every run |
| OpenCode | Built | It has none | Built | `board-sh` as its shell; its file tools are never offered, and nothing of the repo configures it |
| Grok Build | Built | It has none | Built | `board-sh` as its shell, which passes on with each command only the three socket pairs Grok Build made for it; only its shell, its plan and its web search are offered (no file tool, no MCP tool, no sub-agent); a fixed `/etc/grok/requirements.toml` that no user can change and that takes no setting from the vendor's server; nothing of the repo or its home configures it |

A sign-in file that leaves the workspace can be used elsewhere until it expires or the vendor ends it. Do not use an agent whose points are not all built for routines that read other people's text, such as mail or web pages.

### What an assistant run may change

The assistant works with the person's data and never changes tiles, `board.json`, `theme.json`, `bin/`, the manuals or `.git/`. Its commands run as `quiet`, which can write only `memory/`, and the CLI's own file tools are held back by deny rules or act as `quiet`. Whatever the CLI, the runner checks after every assistant run: it restores every tracked file the run changed or deleted, moves every new file to `.board/stray-<run id>/` (which only `work` can write), takes back a commit the run made, and the chat names the files. `memory/` is never committed and never uploaded. Git, which an agent's files could configure, runs only as `work`, with hooks, filters, pagers, credential helpers and every network transport switched off for each call (`runner/src/git.ts`).

### How much internet a run has

A builder run has the internet. An assistant or routine run gets the level the person chose: `off`, `search` (the CLI's own search, no page fetched by the workspace), `sites` (search, and pages of the hosts the person listed) or `open`. The level decides only what the CLI's own web tools may do: the run's commands run as `quiet` and have no network at any level. Each CLI gives the most open level it can keep that is not more open than asked; when it cannot keep even that, the run does not start.

| Asked | Claude Code | Codex | GitHub Copilot CLI | Antigravity CLI | OpenCode | Grok Build |
|---|---|---|---|---|---|---|
| `off` | `off` | `off` | `off` | `off` | `off` | `off` |
| `search` | `search` | `search` | `search` | `search` | `off` | `search` |
| `sites` | `sites` | `search` | `sites` | `search` | `off` | `search` |
| `open` | `open` | `open` | `open` | `open` | `open` | `open` (it has no tool that opens a page) |

A CLI's search runs at its vendor, so the vendor sees the query; Codex's `search` uses the vendor's index and opens no page live. At `sites`, Claude Code's page tool goes through a hook of the image that refuses every host not listed, and GitHub Copilot CLI's through its own list. In an assistant or routine run, Claude Code's tools that reach out or hand work to something outside the run (`Monitor`, `RemoteTrigger`, `SendMessage`, `ShareOnboardingGuide`) are removed at every level. The connectors of a person's Claude account stay, with their own reach: a connector that sends mail sends mail.

### Sign-ins and secrets

- **Sign-ins** are in each CLI's home in the home volume. A sign-out runs the CLI's own sign-out (or removes the sign-in file) and removes the sign-in from the workspace; it does not end the session at the vendor, so a copy taken earlier keeps working until it expires. A person who suspects their sign-in leaked ends the sessions in their account at the vendor, then signs in again. A sign-in from an environment variable (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_API_KEY`, `XAI_API_KEY`) is not removed by a sign-out, and would reach every user of the workspace: never set one on the container.
- **Time limit and pause**: a person can choose how long an agent stays signed in (always, or 1, 4, 12 or 24 hours) and pause it. When the time is up, the runner itself signs the agent out, on its own clock, also while the hub cannot be reached.
- **Secrets** for tiles' scripts are entered in the page, travel encrypted to the runner, and are kept in `/home/runner/.board/secrets.json` (mode 0600), never in the repo, a snapshot, the hub or a backup. A script gets only the secrets its tile declares; an assistant run gets none. Losing the home volume means entering them again.
- **Notifications on devices** (`DEVICE_NOTIFICATIONS`, on by default) keep, per device a person allowed, the push service's address for it and its keys in `hub.sqlite`, never shown to the page; they go with the device, the account, or a 404/410 of the push service. Each message is encrypted for the device, and its delivery passes Apple's, Google's, Mozilla's or Microsoft's push service, which learns when and how much is sent to which device, not what: the privacy notice names them. The hub's key is `/data/vapid-key.pem`; a hub restored without it loses every device's subscription.
- **A mailbox** (`MAILBOXES=on`) is entered in the page, travels encrypted to the runner as a secret does, and is kept in `/home/runner/.board/mail.json` (mode 0600), apart from the secrets, never in the repo, a snapshot, an export, the hub or a backup; the hub keeps the server's name and when it was set. Only the commands of an assistant's or routine's run read it, through the runner and the mail helper (`imap`), and only while the run's internet is "off" or "search". The password can also delete and send mail and reset the person's other accounts: whoever controls the machine of the workspaces can take it, so the privacy notice names it before the switch is on.

### The database, the file space and jobs

Each workspace has a PostgreSQL server of its own, running as `db` and listening on a Unix socket only, with peer authentication: there is no password anywhere.

| Role | Who | May |
|---|---|---|
| `board_rw` | `work`, `script` and `job`, each logging in as itself | Everything in the schema `public` of the database `board`; read the projects' schemas and call their functions; no schemas of its own, extensions, `SECURITY DEFINER` functions or server files (a guard refuses them) |
| `proj_<name>` | A project's user (`project1` to `project4`) while its slot holds the project `<name>`, which logs in as itself and acts as this role | Everything in the project's schema `<name>` (which `db` makes for it and a backup holds), nothing outside it; its functions run with its rights and find names in its schema (`SET search_path = <name>, pg_temp`), whoever calls them; a guard takes back whatever would reach further |
| `board_assistant` | `quiet` | Read, and write only the tables the person opened to the assistant |
| `board_ro` | `runner` (tiles' queries and the page's view) | Read |
| `projcmd1` to `projcmd4` | The projects' command users, each logging in as itself | Only what the runner binds it to, the schema of the project its slot holds (none while the slot is empty): read its tables and views, write the rows of its base tables, use its sequences and call its functions; nothing outside it, no table, view or schema of its own, no temporary table; a guard takes back whatever would reach further. Two connections; a statement or an idle transaction ends after 30 seconds |
| `backup` | Only the Unix user `db`, for `scripts/backup` and `scripts/restore-database` | Acts as `board_rw`, without time limits |
| `restore` | Only the Unix user `db`, for `scripts/restore-database` | Nothing at rest: it is a member of no role. For the putting back of one project's schema the script lends it that project's owner role (`board.lend_restore`), so that it can act as `proj_<name>` and as nothing else, and takes the loan back afterwards; every start of the database takes it back too |
| `db` | The server, and an administrator with `scripts/ws <handle> --as db psql` | Administer. Never used for a workspace's content: a function, view or trigger the workspace made would run with `db`'s rights. Look at the tables as `work` or `quiet` instead |

The agent CLIs' users cannot connect at all. A watchdog cancels a read after 30 seconds and a write after 10 minutes, and when a run, script or job ends, its user's sessions are ended too. The server's memory is small (64 MB of shared buffers, 20 connections).

- **A restore** (`scripts/restore-database <handle> <dump>`) puts a dump in place of what the workspace made in its database. It removes the schema `public` and every project's schema as `db` (all of it, or nothing), has the set-up make each project's schema anew with its owner role, puts back each project's schema by a `pg_restore` of its own as `restore` acting as that project's owner role, then the schema `public` and the large objects as `backup` acting as `board_rw`, and lets the set-up put the rights right again. Whatever a dump makes run while it is put back (a function behind a check, an index or a generated column) runs with the rights of the schema's owner, never as `db`; an entry of a project's schema that names something outside it, or tries to become another role, fails and is named object by object with the database's message. A dump's owners and rights are not used: a schema under a project's name comes back as that project's, also from a dump taken before projects had owner roles.
- **The file space** `/files` is written by `work`, `script` and `job` and read by `quiet` and the CLIs; the hub and the tiles never see it, and it is in no git repository. Files attached to a chat message land in `/files/uploads/<date>/`. Kept originals (`/files/kept/`) belong to the runner and cannot be changed or removed by anyone in the workspace; only the person removes them, in the page.
- **The allowance** (`BOARD_WS_ALLOWANCE`, 8 GB) is one limit for the file space and the database together, kept by the runner: over it, no job and no script that declares files starts. It is not a limit of the file system, and a job or script can also fill the container's own `/tmp`, which no allowance counts.
- **Jobs** run as `job`, one at a time, for at most the time they declare (12 hours at most). Only the person starts one, in the page.
- **Python packages** a tile needs come from the internet when the builder installs them, into `.board/venvs/<tile>`, and run with the rights of that tile's scripts and jobs. Nothing checks them.

### Projects

A person can have the builder bring in a program they already use, as a repository at a fixed commit or as packages from PyPI named by a lock (every package at its exact version with the sha256 of its files, installed as ready-made wheels only). The person names the repository, or the package's page on PyPI, in their own message and agrees in the page; the hub keeps that record, and the runner follows it. A project's code runs as one of the users `project1` to `project4`, which no other user can write to and no CLI user can read, with the secrets its tiles declare, and it reaches the network only through the runner's proxy, on port 443, to the public hosts the person agreed to. A repository that is not public is read with a secret the person agreed to for exactly that host. The builder's and the assistant's commands read a project's files as text and never as instructions. Updating a project waits for the person's yes in the page.

### A project's database from another machine

A person who ran a project's program on a machine of their own (with its own PostgreSQL) can bring its data into the project's schema of their workspace. The person on the old machine does this:

1. Update the program there to the version the workspace's project has, or older. The workspace's package must be the same version as the old machine's or newer: its next refresh migrates the schema forward, never back.
2. Stop the program, so that nothing writes while the copy is taken.
3. Make a copy of the database and, in the copy, rename the schema that holds the program's tables (usually `public`) to the project's name, for example `coach`: `createdb -T mydata mydata_copy`, then `psql -d mydata_copy -c 'alter schema public rename to coach'`. The program's own database stays as it was.
4. Dump only that schema, without owners or rights: `pg_dump -Fc -n coach --no-owner --no-privileges -d mydata_copy > coach.dump`. Then remove the copy (`dropdb mydata_copy`).
5. Hand `coach.dump` to the administrator of the server, the way you hand over a private file.

The administrator then runs, while the project's tile is idle:

```sh
scripts/restore-database ann coach.dump --project coach   # says what it replaces, asks for the handle
```

It takes only the schema `coach` of the dump and refuses a dump that has none. It says what it replaces (the project's schema as it is, and any view of the builder's over its tables, which goes with it), asks for the handle, and dumps the project's schema as it is to `~/board-removed/` first. Then it ends the sessions of the project's runs, sets the schema aside, has the set-up make it anew, puts the dump's schema back in one transaction as `restore` acting as the project's owner role, puts the rights right, and takes the loan back. When anything of it fails, nothing is changed: the schema set aside comes back as it was, and the script says why. When a run of the project made something in the schema meanwhile, it says so and asks you to run it again while the tile is idle. The project's next refresh migrates the schema to the package's version.

### "Check"

In Settings, Agent sign-in, per signed-in agent. The runner runs two short runs with a fixed instruction, one builder and one assistant run, and looks for itself where it can: whether commands run as `work` and `quiet`, whether the CLI's file tools and commands are refused its sign-in (through links too), whether an assistant's commands reach the network, and whether the CLI's own web tools keep the internet level. The report holds only the runner's own words. A check uses the person's allowance for two short runs, and at `search` and `sites` one search. A new version of a CLI sets its points back to "not confirmed yet".

### Looking at a running workspace

```sh
docker exec board-ws-ann ps -eo user,pid,ppid,args                 # runner is pid 1; each CLI under its own user
docker exec board-ws-ann sh -c 'grep -H CapEff /proc/[0-9]*/status'  # all zero, except your own docker exec
docker exec board-ws-ann /usr/sbin/nft list table inet board-quiet # the rule for quiet, with its counter
docker exec board-ws-ann /usr/sbin/nft list table inet board-commands # the rules for projcmd1 to projcmd4
scripts/ws ann --as quiet curl -m 5 http://hub:4400/api/health     # fails: quiet has no network
scripts/ws ann --as claude cat /home/runner/.board/workspace-token # Permission denied
scripts/ws ann --as claude /bin/bash                               # Permission denied: the real shells are closed to the CLIs
docker exec board-ws-ann cat /etc/claude-code/managed-settings.json   # Claude Code's deny rules
docker logs board-ws-ann | grep -E 'run\.start|exec\.refused|socket\.refused|check\.result'
```

`run.start` names who runs a run's commands and the protections in effect; `exec.refused` and `socket.refused` show a request that was refused; `check.result` the last "Check". `scripts/ws ann --as root` is root with the container's three capabilities: it can become any user (`setpriv`) but cannot read a user's files as root.

Where a chat run's start time goes: the hub's `chat.dispatched` (`ms` since the message or routine was accepted), then in the workspace's log `trigger.received`, `run.check-begun` (assistant runs, `took` the check before the run), `run.start`, and, each with `ms` since `trigger.received` like `run.check-begun`, `run.prepared` (`took` since `run.start`), `run.spawned`, `run.first-output`, `run.first-text` (absent when the run gave no answer text) and `run.first-sent`. `docker logs board-ws-ann | grep -E 'trigger\.received|run\.'` shows them.

## Networks

- **Each workspace** has a Docker network of its own, which only the hub joins, as `hub`. A workspace reaches the hub and the internet, and no other workspace. It also reaches every address the host answers on: [`docker/README.md`, "Warning: workspaces can reach the host"](../docker/README.md#warning-workspaces-can-reach-the-host) says what to do.
- **The hub** is on every workspace's network and on `board-hub-net` with the proxy. It believes a forwarded client address only from the proxy's exact address, so that no workspace can choose the address it is counted under.
- **The optional services** (`board-embed`, the metrics listener on `board-metrics`) are on internal networks with no way out, which only the hub and the service join; no workspace is ever joined to them, and none publishes a port.
- **The provisioner** has no network. It holds the Docker socket, so whoever controls it is root on the server; [`docker/README.md`, "What it can and cannot do"](../docker/README.md#what-it-can-and-cannot-do) says what a hub in someone else's hands could make it do.

## What stays open

- **A steered agent acts with its run's rights.** The separation decides what those rights are, not whether the agent is talked into using them: a steered builder run can change or delete everything in the repo, the database and the file space (but the kept originals), and an assistant run can read everything and write the tables the person opened to it. Workspaces are kept apart by their containers, not by PostgreSQL's rules. A routine an agent proposes waits for the person's yes.
- **The CLI process holds its sign-in and reaches the network**: a flaw in the CLI is a way to both. Programs a CLI starts by itself rather than through its shell (its own status, sign-in and sign-out) run as the CLI's user.
- **Grok Build** starts its own background service through `/bin/sh`, so `/bin/sh` is the one real shell its user may run (bash stays closed to it). The commands of its shell tool go through `board-sh`; its other ways to start a program through `/bin/sh` do not: hooks, the header helpers of MCP servers and of its telemetry, credential and API-key helpers, and a second command tool in its runtime (`includeMiniSweAgentBashTool`, which no setting names and which was never seen offered; "Check" would show it as a tool it should not offer). What keeps these off is settings, not a closed shell: root's `/etc/grok/requirements.toml` (no MCP servers, only the hooks of root's files, of which there are none, Cursor's hook entries off, and nothing the vendor's server sends down: no managed configuration, campaigns or experiments), the runner's flags and variables, the home program that clears its home before every run, the refusal of a repo with its own settings, and its folder trust. What a real account's server side may still deliver was never seen. By default no working folder or variable carries over from one of its commands to the next, and each command's output ends with a line of its own ("dump_bash_state: command not found"); a command that defines its own `dump_bash_state` makes both carry over to the next command of the conversation (kept in the conversation's store in grok's home, so possibly also after it is resumed), which gains nothing: every command of a run is the same user's. It also reads Claude Code's `/etc/claude-code/managed-settings.json` (its report then says hooks outside managed policy are off), which the separation does not rely on; and git as `grok` refuses `/workspace`, a folder of another user, one more reason nothing of the repo is loaded.
- **Antigravity CLI** checks a path and then opens it by name: a steered run that swaps a link in the repo between the two may, with many tries, read its sign-in through its own file tool.
- **Claude Code** with a Team or Enterprise account whose organization delivers managed settings takes those in place of the image's file, and the image's deny rules then do not apply; "Check" shows it as a failed point.
- **Files in `quiet`'s and `work`'s homes** outlive a run, so one assistant run's command can leave a file that the next assistant run's commands read (still as `quiet`, still without network).
- **`board_ro` can send `NOTIFY`**, and any role can change its own session defaults or give itself a password; neither changes what the role may do, and the defaults are set again after each run.
- **`script` or `job` can move `/files/uploads` aside** and put a folder of its own there; the next upload then refuses that folder and says so.
- **A tile's Python packages and a project's code** run with the rights of its scripts: the secrets they declare, the database, the file space.
- **Tiles** can send what they hold through WebRTC, and with `TILE_LIBRARIES=direct` make their viewers' browsers contact the two code hosts ([above](#tiles-and-their-origin)).
- **Apps with access** ([above](#apps-with-access)): a steered vendor model can pass on what it read through its other connectors, or write what the grant allows, and the hub cannot see what a vendor does with what it read; a message through an app has the weight of the person's own words; the data of tiles others shared with a person goes to that person's app's vendor, and so do the names and handles of other people (who changed a tile, who shares a tile); Codex, the other CLIs and a "Check" of Claude Code have only the hub's rule against a run that reaches the board through the person's vendor account, and Claude Code's deny list was not tried with a signed-in run; that rule looks at the runs of the person's own account and of the page accounts they manage only, so a run of another account signed in to the same vendor account that the person does not manage is not held, and neither is a run the hub ended as stale after 5 minutes whose CLI may still be alive; two refreshes of one refresh token within the 60 seconds' grace both get a new pair, and both go on working, until the grant ends; an app with a secret whose secret and refresh token both leak keeps its access until the grant ends; the open registration endpoint can hold up to 1,000 clients that expire. No vendor's app has been tried with it.
- **A workspace on its person's own computer** is that person's machine: whoever runs it sees the chats with the agents, the attached files and the codes of the agents' sign-ins. The hub cannot know whose machine it is.
- **Open registration** still lacks a cost for asking for a code (a proof of work or a challenge before an address gets mail), a fair share between accounts of the room for workspace uploads on their way, and an end for managed workspaces and accounts that nobody uses. On a server that strangers can reach, these are for its administrator to watch, within the limits the server is given (`MAX_PEOPLE`, `MAX_WORKSPACES`, `MAX_SIGNUPS_PER_DAY`).
