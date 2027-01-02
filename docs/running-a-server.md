# Running a server

For whoever runs a Tilee hub on their own server: setting it up, keeping it running, updating it and backing it up. Run every command from the root of this repository on the server.

This guide says what to do. [`docs/operator-guide.md`](operator-guide.md) explains what the hub and the workspaces keep apart, what an agent in a workspace can and cannot reach, and what stays open; read it before you let other people onto your server. [`docs/architecture/`](architecture/README.md) describes the parts.

## What runs on a server

| Container | What it is | Its volumes and networks |
|---|---|---|
| `board-hub` | The hub: accounts, boards, tile data, the page (port 4400) and the tiles' origin (port 4401) | `board-hub-data` (all its data), `board-provision`; network `board-hub-net`, and every workspace's network |
| `board-caddy` | Caddy, the TLS proxy (only with `compose/proxy.yaml`) | `board-caddy-data`, `board-caddy-config`; `board-hub-net` |
| `board-tailscale` | Tailscale's program, which brings visitors to the hub through a tunnel (only with `compose/tailscale.yaml`) | `board-tailscale`; `board-hub-net` |
| `board-ws-<handle>` | One person's workspace: the runner, the agent CLIs, the database | `board-ws-<handle>-repo` (the board's files and history), `-home` (the agents' sign-ins, the secrets), `-db` (the database), `-files` (the file space); network `board-ws-<handle>` |
| `board-provisioner` | Makes workspaces for the hub (optional, [The provisioner](#the-provisioner)) | `board-provisioner-state`, `board-provisioner-token`, `board-provision` |
| `board-link` | The hub's end of the link to other machines that run workspaces (optional, [Workspaces on other machines](#workspaces-on-other-machines)) | `board-link-state` (its key and the machines it lets in), `board-provision`; network `board-link` |
| `board-embed` | Search by meaning (optional, [Finding widgets by meaning](#finding-widgets-by-meaning)) | network `board-embed` |
| `board-speech` | Speaking to the assistant and the builder (optional, [Speaking to Tilee](#speaking-to-tilee)) | network `board-speech` |
| `board-model` | An open model for the AI in the workspaces (optional, [The server's own AI](#the-servers-own-ai)) | the folder with the model's file, read-only; network `board-model` |

A "widget" in commands, files and logs is what the page calls a tile. The admin CLI runs inside the hub's container: `docker exec board-hub tilee-hub admin <command>` ([The admin CLI](#the-admin-cli)).

## The ready server

One command sets up a whole Tilee: on a computer at home that stays on, or on a rented server. It needs Docker and nothing else, no copy of this repository, no account at tilee.app and no domain:

```sh
docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server
```

In English or German it asks whether you want boards or [just the chat](#just-the-chat), where the computer stands, how people get to it and what your username is. Then it fetches the images of its release, checks their signature ([Official builds](#official-builds)), starts everything, and looks whether it can be reached. A new address of Tailscale's takes 10 to 20 minutes for that, and it says so and how far it is. As soon as the address works, it shows your own invitation as a link and as a picture for a phone's camera. The workspace of everyone who accepts an invitation is made by itself. It needs what [How much a server needs](#how-much-a-server-needs) says, but nothing is built, so 2 GB of memory do for one person. Docker's own guide says [how to install it](https://docs.docker.com/engine/install/); Docker Desktop works too, for trying it out or on a computer that stays on. On a system with SELinux, add `--security-opt label=disable`.

### Tilee Server, without a terminal

The same for a computer at home: a program to download for macOS, Windows and Linux, on the page `/selfhost` of a server that is open to everyone (such as tilee.app) and on [the page of each release](https://github.com/andretheile/tilee/releases/latest). It opens a window, on Linux a page in the browser: "Set up Tilee", with the questions above to click, in stages from Docker to your own account. What it can find out it does not ask: the computer's address at home, or whether it stands at home. Before the sign-in at Tailscale, three pictures show what that is for, and the steps there are named.

What it shows is a page on an address of that computer alone (`127.0.0.1`), and only the window or browser that the program opened gets in. On Linux, where every account of a computer sees which address a browser was started with, it answers nobody but your own account. Closed in the middle, the set-up goes on: the window is only put aside, comes back when the program needs an answer, and Tilee Server opened again shows it where it is. The window has the browser engine that the system brings. A Windows 10 without [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) shows the page in the browser too.

**Its tabs.** Once your Tilee is set up, the same window looks after it:

| Tab | What is there |
|---|---|
| **Set up** | The steps with what you chose, and beside the current one a tile that explains it. Here you change how people open Tilee and which AI it has, and add boards to [just the chat](#just-the-chat) |
| **Overview** | Whether it runs, its address with a picture for a phone's camera, and what is for you to do: a new version, a way in that ends, a backup that is missing, too little room. Check everything, update, restart, stop and start it |
| **People** | Who has an account and whose workspace is active. Invite somebody, make a link for a new password, enter an AI key for somebody, suspend and unsuspend them |
| **AI** | The [server's own AI](#the-servers-own-ai), and this computer as one |
| **Backups** | Those in your folder, and a button for a new one. [Copies in another place](#copies-in-another-place): where they go, when the last one did, and what is wrong if not |
| **Logs** | What the server, the tunnel, each workspace and the setting up write, as it is written; only the problems, if you like, and to copy for somebody who helps you |
| **Settings** | Its name, its admins, how many people have room and how much memory their workspaces get, passkeys, AI apps, mailboxes, public pages, and other Tilee servers. "Remove Tilee completely" is there too |

What has a page on the board already, such as open invitations or a paid model for everybody, is a link to it. The first time that a newer version of Tilee Server meets a server from before 0.6.16, it fetches the newest setup, which can say all of this; without a connection to the internet it has a menu instead.

**Finding it again.** On a Mac it is among your applications. On Windows, a copy of it stays in the Start menu once your Tilee is set up, so the download can go.

| | The file | What it does where there is no Docker |
|---|---|---|
| **macOS**, one of the last three versions, 8 GB of memory | `Tilee-Server-Mac.dmg`, for Apple's and Intel's processors | Fetches Docker Desktop from docker.com, checks that Docker, Inc. signed it, and installs it after your yes |
| **Windows** 10 or 11, 64 bits, 8 GB of memory | `Tilee-Server-Windows.exe` | The same, and WSL 2, the part of Windows that Docker needs. That takes a restart, after which it goes on by itself |
| **Debian, Ubuntu** and what is made of them | `Tilee-Server-Linux-amd64.deb`, `Tilee-Server-Linux-arm64.deb` | Installs Docker Engine with [Docker's own script](https://get.docker.com), and lets you use Docker |

Docker Desktop is free for private use, for learning and for small companies; its terms are Docker's, and nobody needs an account there. Where Tilee Server installs it, it starts with the computer and keeps its own window, tour and sign-in to itself. A Docker Desktop that was there before stays as you set it. Where it opens its window each time, or does not start by itself, the overview says so, and “Keep Docker in the background” changes both: from then on it starts when you sign in to the computer, with its window closed. Nothing stops for that. Let the computer not go to sleep, or nobody gets in meanwhile.

**The first time, the system refuses.** Neither Apple nor Microsoft knows the program: that takes a certificate, which costs money every year. On macOS, open the System Settings after the first try, go to Privacy & Security, scroll down to Security and press "Open Anyway". On Windows, press "More info" in the blue window, then "Run anyway". Whether a file is the one that this repository's release built, GitHub's program tells you: `gh attestation verify Tilee-Server-Windows.exe --repo andretheile/tilee`.

**From a terminal, on Debian and Ubuntu.** `sudo apt install ./Tilee-Server-Linux-amd64.deb` installs the file with what it needs. `sudo dpkg -i` fetches nothing: on a slim system it stops and names what is missing. Without `pkexec` Tilee Server opens all the same. It needs that only to ask for your password, and says so where it does.

**Backups** go into the folder "Tilee Backups" in your own folder, as one file each.

**This computer as the AI.** On a computer that is strong enough it offers one question more: whether an open model on it is to be the [server's own AI](#the-servers-own-ai). It names the best one that fits its graphics card, with the size of the download, and starts it. Nobody needs a key or a subscription then, and nobody is asked for one. The tab "AI" does it later, takes another model, or takes it away.

**Taking it away.** "Remove Tilee completely" in the settings deletes everything of it on this computer, after a backup if you like: boards, accounts, the images, the open model with the entry by which that starts, and on Windows Tilee Server's own entry in the Start menu. Docker stays, and so does the computer's entry at Tailscale, which you delete there.

**Another Docker than Docker's.** It takes the `docker` it finds, OrbStack's or Colima's too. `TILEE_DOCKER=<path>` names one in an unusual place, and `tilee-server --no-browser` prints the page's address in place of opening it. `TILEE_AI=<path>` names another `tilee-ai` than the release's, and `TILEE_SERVER_IMAGE=<image>` another image of the ready server, whose signature is not checked then.

### Just the chat

The first question is whether your Tilee has boards. Without them it is [the plain chat](#the-servers-own-ai) and nothing else: people sign in and talk with an AI, in conversations that only they see, and the settings have their account, the accounts of the others, and the AI. It can go on a phone's home screen as an app.

It needs much less of the computer. Nobody has a workspace, for each of which a Tilee with boards plans 1.5 GB of memory while it is awake, and the images for that are not even fetched. What it does need is an AI of the server's own: a computer with a graphics card, or a paid model of a provider with your key. Until there is one, the chat shows whoever runs the server where to choose it.

**Boards later.** "Add boards" does it: in Tilee Server in the tab "Set up", and in the menu of the command, or `set BOARDS=on`. It fetches what boards need and starts the server with it. Accounts, conversations and links stay. Everybody gets a board and a workspace when they open their board for the first time; whoever goes on with the chat alone never takes a place for one. Boards cannot be taken away again like this, as people have tiles and files there.

From a copy of the repository it is `BOARDS=off` in `.env`, without `PROVISIONER_SOCKET` ([The hub's settings](#the-hubs-settings)).

### How people get to it

| | What you need | What it means |
|---|---|---|
| **At home, through Tailscale's tunnel** (recommended there) | A free account at Tailscale, for you alone | `https://tilee.<your tailnet>.ts.net`, from everywhere, also behind DS-Lite. Nothing changes on the router. The encryption ends on your machine. Details: [Through Tailscale](#through-tailscale) |
| **At home, through your own router** | Ports 80, 443 and 8443 forwarded to the machine, an IPv4 address of your own, and a name that follows your connection (MyFRITZ!, DynDNS) | No other company in between. Details: [With only one name](#with-only-one-name) |
| **At home, only in the home network, encrypted** | Two minutes on each device, for Tilee's certificate | It works without internet, and browsers allow everything that they allow elsewhere. Nobody gets in from outside. Details: [At home, encrypted](#at-home-encrypted) |
| **At home, only in the home network, not encrypted** | Nothing | Not encrypted, so browsers refuse some things: nobody signs in to an AI on the page, and there is no microphone, no notifications and no passkey. For trying it out. With `localhost` as the address, all of it works on that one machine. Where your router has a name for this machine, such as `ann-pc.fritz.box`, Tilee Server offers it beside the address: the name stays when the router gives the machine another address. |
| **A rented server with a name** | A name with an entry (A) that leads to the server; a second one for the tiles if you like | The usual way. Details: [DNS](#dns) |
| **A rented server without a name** | Nothing | `https://<its address>`, encrypted too. Details: [Without a name](#without-a-name) |

People need no app and no account anywhere but here, whichever way you choose. To change it later, start the same command again and choose "Change how people get to it": boards and accounts stay, the address changes, so links from before lead nowhere and everybody signs in once more. When the new way does not come up, the old one comes back.

### Looking after it

Without a command it shows a menu, once Tilee runs. As long as whoever set it up has no account, making that is its first entry, also when the first link was lost. The same with a command at the end of the line, such as `… ghcr.io/andretheile/tilee-server invite`:

| Command | What it does |
|---|---|
| `check` | Says whether everything runs and whether people get in, and what to do if not. Its exit code is 0 when all is well |
| `invite [<handle>]` | An invitation, as a link and as a picture. With a handle, a link that was made for it before ends, so this also helps when that was lost. An administrator makes them on the page too (Settings, Admin, New accounts) |
| `own` | A link for the first account, the one of whoever set it up, also when the first one was lost |
| `password <handle>` | A link with which this person sets a new password |
| `suspend <handle>`, `unsuspend <handle>` | Locks this person out, and lets them in again. Nothing is deleted. Whoever runs the server cannot be suspended |
| `ai <handle>` | Gives this person's OpenCode the key of an AI provider, which they can also enter on the page (below) |
| `set <NAME>=<value> …` | Changes settings and starts the server with them: `BOARDS` ([Just the chat](#just-the-chat)), `APP_NAME`, `ADMINS`, `MAX_WORKSPACES`, `PROVISION_MEMORY_BUDGET` and some more, which it names when you give none |
| `stop`, `start`, `restart` | Stops all of it until you start it again, also over a restart of the machine; workspaces that were awake are so again afterwards |
| `update` | The newest release, once its signature is good, after a backup, of which the last one is kept. A new version that does not start makes room for the one before, with all its data. A workspace in use is left as it is and named |
| `backup [<folder>]` | A backup with everyone's files into that folder of the machine, best on another disk ([Backups](#backups)) |
| `restore [<folder>]` | Brings a backup back: the one in that folder, or one you choose of those on this machine and of the copies in another place. It backs up what is there now first, so you can undo it in the same way ([Restoring](#restoring)) |
| `copies [now]` | Every night an encrypted copy of a backup in another place: a disk, a Nextcloud, storage with an access key, or anything else that rclone knows. It asks for the place the first time; later it makes one now, shows the key, downloads one, or ends it ([Copies in another place](#copies-in-another-place)) |
| `setup` | The questions again |
| `address` | In the home network alone: Tilee opens at the address that this machine has now, when the router gave it another one |
| `remove` | Deletes all of it, for good ([Removing it](#removing-it)) |
| `shell [<command>]` | A shell in the server's folder, where everything in this guide works as in a copy of the repository: `.env` is there to change (with `nano`), and `scripts/up --no-build` starts the server with it |

**The AI.** With a PC with a graphics card or a Mac at home, the server needs nobody's subscription or key: Tilee Server sets that up on the computer it runs on, and any other one is connected in Settings, Admin, Server AI. It is then [the server's own AI](#the-servers-own-ai) for whom you choose, on their boards and in a chat of its own at `/chat`. Beside that the ready server's workspaces have [OpenCode](https://opencode.ai), whose licence lets anyone pass it on; it works with the key of one of many providers, which each person enters on the page. The other vendors' programs (Claude Code, Codex, GitHub Copilot CLI, Grok Build and the Antigravity CLI) are not in the image, but each person can install them for their own workspace, in Settings, Your AI ([Programs that people install themselves](#programs-that-people-install-themselves)).

**What it is.** The container runs only while you talk to it. It holds the release's compose files and scripts, puts them with `.env` into the Docker volume `tilee`, and runs them from there. With the Docker socket it is as mighty as root on the machine, like everybody who may use Docker. It changes nothing outside Docker, but writes a backup into a folder that you name. Once you have chosen a place for copies, a second container stays, `board-copies`: it makes them at night, and has the Docker socket too, but no network.

**When an update fails.** Just before it starts the new version, the server stops for a few seconds and keeps the images, the files, `.env` and its own data as they are then (`scripts/server-data`). When the new version does not start, all of these come back and the version before runs again, by itself. The same happens when it starts but something does not work: the new version reads what is stored of every account and loads the page and the board of an administrator, signed in for that moment (`tilee-hub admin try-itself`, which you can run at any time). What did not work before the update either is no reason to go back. What the new version said is shown and in `server.log`. Lost is only what somebody did in the seconds that the new version answered already, if it did. The workspaces are not touched before it runs. An update that the power broke off is done again with `update`. If the new version then does not start, the server does not go back by itself, as nobody knows what was done with it meanwhile; `restore` brings back the backup from just before the update ([Restoring](#restoring)).

**Not in it.** [Finding widgets by meaning](#finding-widgets-by-meaning), [Speaking to Tilee](#speaking-to-tilee) and [Workspaces on other machines](#workspaces-on-other-machines) need images that are not published, so they need a copy of this repository. The same goes for a server where another web server has ports 80 and 443 already ([Behind an existing Traefik](#behind-an-existing-traefik)). Mail, Telegram and the other optional parts work from its `shell`: their files go beside `.env`.

**At home, mind your own network.** What runs in a workspace, an agent included, can call the other machines in your home network, a router's page or a NAS for one: [Warning: workspaces can reach the host](#warning-workspaces-can-reach-the-host) says how to keep it out.

### Removing it

"Remove Tilee completely" in the menu, or the command `remove`, deletes it all from the machine, for good: the server, everybody's boards, files, chats and tiles, their workspaces, Tilee's images, and the open model where the same computer is the AI. It offers a backup first, says what goes, and starts only when you type DELETE. Docker stays, with everything else in it, and so do the folder "Tilee Backups" and the copies in another place. It shows the key of those once more, as that goes too. What it cannot do itself it names at the end: the machine in Tailscale's list, ports that you opened, the program that you downloaded.

`shell docker compose down` only stops the server and deletes nothing.

## Deploying to a server

By hand, from a copy of this repository. [The ready server](#the-ready-server) does the same with a few questions.

You need a 64-bit Linux server, x86-64 or arm64 ([How much a server needs](#how-much-a-server-needs) says how much memory and disk), with Docker Engine 26 or later (a workspace mounts a sub-path of a volume) and Docker Compose 2.26 or later, ports 80 and 443 open to the internet, and SSH for yourself. TLS comes from one of these, chosen with `COMPOSE_FILE` in `.env` (`.env.example` has the lines):

- **Caddy** (`compose/proxy.yaml`), when nothing else on the server uses ports 80 and 443. Caddy binds them and gets its own certificates. See [First start with Caddy](#first-start-with-caddy).
- **An existing Traefik** (`compose/traefik.yaml`), when Traefik already owns ports 80 and 443. See [Behind an existing Traefik](#behind-an-existing-traefik).
- **Tailscale** (`compose/tailscale.yaml`), when nobody can call the machine from the internet. See [Through Tailscale](#through-tailscale).

Start and update the hub with `scripts/up`, always. It builds and starts the hub (with Caddy and the optional parts that `COMPOSE_FILE` names), waits until the hub is healthy, connects it to every workspace's network again (`scripts/connect-hub`), and starts or stops the provisioner as `.env` says. A plain `docker compose up` makes a new hub container that no workspace can reach. `scripts/up --no-build` starts the images as they are.

### How much a server needs

The table is in the project's README, [What it needs](../README.md#what-it-needs). What it rests on:

- **Memory.** [Just the chat](#just-the-chat) needs little beside the hub itself. With boards, count about 1.5 GB for each workspace that is awake at the same time. What a workspace is given is a limit, not what it uses: the provisioner gives each 1.5 GB (`PROVISION_MEMORY`) and starts no more than fit in its budget (`PROVISION_MEMORY_BUDGET`, 12 GB), and `scripts/add-workspace` gives 2 GB (`BOARD_WS_MEMORY`). For ten people, 16 GB assume that workspaces sleep when unused ([Workspaces that sleep](#workspaces-that-sleep)). A workspace on one's own computer runs in 2 GB with `BOARD_WS_MEMORY=1g` and one agent. Docker must be able to limit a container's memory ([When Docker cannot limit memory](#when-docker-cannot-limit-memory)).
- **Measured on x86-64:** an idle hub about 45 MB, the provisioner about 30 MB, search by meaning (optional) about 240 MB, speaking to Tilee (optional) about 780 MB, a workspace about 180 MB while idle and about 660 MB after agent runs.
- **Building the hub.** `scripts/up` builds it on the server, unless you take [a published image](#official-builds). A compiler takes up to 1 GB, and the build starts only as many at once as there are GB of memory free: with two processors it took 1.8 GB for 12 minutes. That is the first time. After an update it compiles only Tilee's own part, as long as the libraries it uses are the same and Docker still has the layer with them.
- **Disk.** The workspace image with every agent program takes about 3.4 GB, and more while it builds; without agent programs (`WITH_AGENTS=0`) it is much smaller; ready-made tiles and the scripts that people write themselves run there all the same. Beside it, each workspace may fill its allowance, 8 GB by default.
- **Network.** Ports 80 and 443 reachable from the people who use it, and from Let's Encrypt for Caddy's certificates. Outgoing HTTPS for certificates, the tiles' script libraries and the galleries of tile ideas, and your mail server if you set up mail. A workspace opens no port. It needs outgoing HTTPS to its hub, its agent's vendor, package registries and whatever its tiles' scripts fetch.
- **Kernel.** A tile that reads a kind of file by itself, such as a duty roster, needs Landlock: Linux 5.13 or later, with `landlock` named in `cat /sys/kernel/security/lsm`. Without it such a tile reads no file and the page offers the assistant instead. The browser in which a builder looks at its tile needs Landlock too. Everything else works.

### DNS

- Two host names, each with an A record (and AAAA with IPv6) pointing at the server, or proxied by Cloudflare: `BOARD_HOST` for the board, `WIDGET_HOST` for the tiles. With only one, or none: [With only one name](#with-only-one-name), [Without a name](#without-a-name).
- Best put the tiles' host name on a different registrable domain from the board, such as `board.example.org` and `example-widgets.net`: browsers then treat tiles as a different site, not only a different origin. A sibling such as `widgets.example.org` works too, with less separation.
- Caddy asks for certificates once both names point at the server; until then it keeps trying, and `docker logs board-caddy` says why.

### First start with Caddy

Get this repository onto the server, then:

```sh
cp .env.example .env        # set BOARD_HOST and WIDGET_HOST, and ACME_EMAIL if the certificate authority shall have a contact
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/up                  # the hub and Caddy
curl https://board.example.org/api/health      # {"ok":true}
```

`compose/proxy.yaml` puts Caddy on ports 80 and 443 with automatic certificates, gives the hub its two `https://` origins and `TRUSTED_PROXIES`, and publishes no port of the hub.

### With only one name

A DynDNS or MyFRITZ! name is one name, without others below it. Then the board is at `https://<name>` and the tiles at `https://<name>:8443`:

```sh
# .env
COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/one-name.yaml
BOARD_HOST=home.example.org
WIDGET_HOST=home.example.org:8443
```

Three ports have to reach the server: 80 and 443, and 8443 for the tiles. When the page opens and the tiles stay empty, 8443 is closed, at your router or in the network of whoever looks: some companies let only 80 and 443 out.

Another port is another origin, so a tile's scripts reach neither the page nor what the browser keeps for it, as with two names. It is less apart than a second domain: a browser counts both as one site and may run them in one process. What the hub sets as a cookie at the page is sent to port 8443 too, where nothing reads it. For people you know, that is enough; for strangers' tiles, take two domains ([DNS](#dns)).

### Without a name

A server with a public address needs no name. Let's Encrypt gives certificates for an IPv4 address too:

```sh
# .env
COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/address.yaml
BOARD_HOST=203.0.113.10
WIDGET_HOST=203.0.113.10:8443
```

Such a certificate holds for about six days, and Caddy gets the next one well before, so port 80 or 443 has to stay reachable from everywhere. What does not work without a name: passkeys and [sharing with other servers](#sharing-with-other-servers), and some programs that look at links do not take a bare address. The rest of [With only one name](#with-only-one-name) holds here too. When you get a name later, set it in `.env` and run `scripts/up`; people then sign in once more at the new address.

### At home, encrypted

For a server that is used only at home, also with the internet cut off. No public authority signs for a name in a home network, so the server has an authority of its own, and each device is told once to trust it. The setup does all of this; by hand it is:

```sh
# .env: the name that your router has for the server, or its address, such as 192.168.1.20
COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/own-authority.yaml
BOARD_HOST=server.fritz.box
WIDGET_HOST=server.fritz.box:8443
```

`scripts/up` then makes the authority once, in the folder `own-authority/`, and keeps it from then on. Take the name if your router has one: it stays when the router gives the server another address. A new address keeps the authority too. A new name needs a new one, and every device has to trust that.

**Each device, once.** Open `http://<name>` on it. The page there has the certificate and shows how the device comes to trust it, for iPhone, iPad, Android, Windows, Mac and Linux. As soon as that is done, Tilee opens by itself at `https://<name>`. Invitations lead there first as well, and take whoever has done it already straight on. What an invitation opens stands behind the `#` of its link, which no browser sends, so it never crosses the network in the clear.

**What a device trusts by that.** Only this server. The certificate says for which name it is good, and devices refuse it for any other; one for an address is good for addresses in private networks. The key that could sign for more is thrown away when the authority is made. Do load the certificate in your own network only, as the page with it isn't encrypted and somebody in a foreign one could put another in its place. `scripts/own-authority <name> --anew` makes a new authority, for when somebody may have read the folder.

**What it can't do.** Other servers and the apps of AI vendors can't reach a server at home, so [sharing with other servers](#sharing-with-other-servers) and apps with access to a board (`MCP`) stay off. Passkeys need a name and don't work with an address. Notifications come through the services of the browsers' makers, so they need the internet. A connector and a workspace on another computer don't know the authority yet; a computer that has [the server's own AI](#the-servers-own-ai) does, by its code.

The ports 80, 443 and 8443 have to be free on the server, and open in its firewall for the home network. The hub learns of the authority by `OWN_AUTHORITY_FILE`, which that compose file sets.

**No answer from a Windows with Docker Desktop.** Where its WSL is set to mirrored networking (`networkingMode=mirrored` in `.wslconfig`), WSL has a firewall of its own, which keeps other devices out although Windows lets Docker Desktop through. An administrator opens the ports there in PowerShell. Where Tilee isn't encrypted at home, they are 4400 and 4401 instead.

```powershell
New-NetFirewallHyperVRule -Name Tilee -DisplayName Tilee -Direction Inbound -Action Allow -Protocol TCP -LocalPorts 80,443,8443 -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'
```

### Through Tailscale

For a machine that nobody can call from the internet: at home, behind DS-Lite or a router you do not want to change. Tailscale's program, in its own container, calls Tailscale's servers, and they pass on to it what arrives for the machine's name (their name for that is [Funnel](https://tailscale.com/kb/1223/funnel)). Whoever opens the board needs neither an account nor a program. [The ready server](#the-ready-server) does all of the following by itself; by hand:

```sh
# .env: a name to begin with, until Tailscale has said the right one
COMPOSE_FILE=compose.yaml:compose/tailscale.yaml
BOARD_HOST=not-yet.invalid
WIDGET_HOST=not-yet.invalid:8443
```

```sh
docker compose up --detach --no-deps tailscale
docker exec -it board-tailscale tailscale up --accept-dns=false --hostname=tilee       # shows a link: sign in there
docker exec -it board-tailscale tailscale funnel --bg --yes --https=443 http://hub:4400     # may show a link: allow it
docker exec -it board-tailscale tailscale funnel --bg --yes --https=8443 http://hub:4401
docker exec board-tailscale tailscale funnel status       # says the name: put it into .env in both places
scripts/up
```

- **Switch off the key's expiry**, or the way in ends after half a year: in [the list of your machines](https://login.tailscale.com/admin/machines), the three dots beside the machine, "Disable key expiry".
- **What Tailscale sees.** The certificate and its key are on your machine, where the encryption ends: Tailscale passes on what it cannot read, and sees who calls when. The machine's name stands in the public logs of certificates, as every name with a certificate does. Its program sends technical logs of its own to Tailscale. The address is theirs: it ends with your account or their offer.
- The container has no right on the machine and no port. Its address is `CADDY_ADDRESS`, as Caddy's would be ([Caddy's address](#caddys-address)), and it overwrites whatever a visitor writes into `X-Forwarded-For`.

### Caddy's address

The hub limits sign-in attempts per client address. Behind a proxy it learns the client's address from `X-Forwarded-For`, and it believes that header only from the addresses in `TRUSTED_PROXIES`: workspaces call the hub directly at `hub:4400`, and an agent in one must not be able to choose a new address for every password guess. So the proxy's address is one fixed address, never a range.

`compose/proxy.yaml` gives the hub's network `board-hub-net` a fixed subnet, `HUB_NETWORK_SUBNET` (default `192.168.240.0/24`, in the part of Docker's address pool it hands out last), and Caddy a fixed address in it, `CADDY_ADDRESS` (default `192.168.240.250`), which is also the hub's `TRUSTED_PROXIES`.

If `scripts/up` stops with `Pool overlaps with other one on this address space`, another network on the server uses part of that subnet. List the subnets in use:

```sh
docker network inspect -f '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' $(docker network ls -q)
```

Pick a free private range that the server's own networks (`ip route`) do not use either, and set both in `.env`, the address inside the subnet and away from its first addresses, which Docker gives out itself:

```sh
HUB_NETWORK_SUBNET=10.213.240.0/24
CADDY_ADDRESS=10.213.240.250
```

A new subnet for an existing installation means making the network anew, which works only while no container is attached to it: `docker compose down`, then `scripts/up`. The volumes stay, and `scripts/up` connects the hub to the workspaces again. A new `CADDY_ADDRESS` alone needs only `scripts/up`.

### Behind an existing Traefik

`compose/traefik.yaml` replaces `compose/proxy.yaml` on a server where Traefik already listens on ports 80 and 443. There is no Caddy. The hub joins the Docker network Traefik watches, publishes no port, and carries labels for Traefik's Docker provider (tested with Traefik 2.11 and 3.8): one router per host name on Traefik's HTTPS entry point, `BOARD_HOST` to the hub's port 4400 and `WIDGET_HOST` to 4401, with TLS and a `Strict-Transport-Security` header. Traefik itself is expected to redirect plain http to https. Traefik keeps the original `Host` header and passes event streams on as they are written: add no buffering middleware to these routers. Add no `compress` middleware to the board's router either: it would compress the answers of `/api/` and the page's HTML, which can hold a secret beside text someone else chose and which the hub never compresses. The hub compresses the page's build and tile documents itself (zstd, Brotli, gzip); a tile document of more than 64 KB goes out as it is until the hub's worker has compressed it.

The routers name no certificate resolver, so Traefik serves its default certificate. That is right behind Cloudflare's proxy, which shows visitors the public certificate and through which a TLS-ALPN challenge cannot pass anyway. Where Traefik gets certificates itself, add `compose/traefik.acme.yaml` (`COMPOSE_FILE=compose.yaml:compose/traefik.yaml:compose/traefik.acme.yaml`) and set `TRAEFIK_CERTRESOLVER` to the resolver's name in Traefik's own configuration (`letsencrypt` when not set).

First start:

```sh
cp .env.example .env
docker network ls                   # the network Traefik watches, such as proxy
docker network inspect -f '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{println}}{{end}}' proxy
```

In `.env`, comment out the Caddy `COMPOSE_FILE` line and uncomment a Traefik one. Set `BOARD_HOST`, `WIDGET_HOST`, `TRAEFIK_NETWORK` (such as `proxy`) and `TRAEFIK_ADDRESS`: Traefik's address from the list above, without the prefix length (`172.18.0.5`, not `172.18.0.5/16`); read [Traefik's address](#traefiks-address) first. Set `TRAEFIK_ENTRYPOINT` only when the entry point is not called `websecure`. `ACME_EMAIL`, `HUB_NETWORK_SUBNET` and `CADDY_ADDRESS` are not read in this variant.

```sh
docker compose config --quiet       # names any setting that is missing
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/up                          # the hub only; Traefik finds it by its labels
curl https://board.example.org/api/health      # {"ok":true}
```

If `curl` gets a 404 from Traefik, its log names the reason (`docker logs <traefik container> 2>&1 | grep board`), such as an unknown entry point or resolver.

Never attach a workspace to Traefik's network: there it would reach every other service on that network. `scripts/add-workspace` gives each workspace a network of its own, which only the hub joins.

#### Traefik's address

The hub believes `X-Forwarded-For` only from `TRUSTED_PROXIES`, which this variant sets to `TRAEFIK_ADDRESS` (the reason is in [Caddy's address](#caddys-address)). It must be Traefik's own address on `TRAEFIK_NETWORK`, never a range that covers a workspace's network.

Docker may give Traefik a new address whenever its container is made again, for example by a Traefik update. A stale `TRAEFIK_ADDRESS` makes nothing forgeable, but the hub then counts every visitor under Traefik's address: all of them together get 30 sign-in attempts in 15 minutes, and five wrong passwords for a handle lock that handle for everyone for 15 minutes. After any change to Traefik's container, run the `docker network inspect` above again. Two ways to make the address stable:

1. **A fixed address for Traefik** (preferred). In Traefik's own Compose file, give it an `ipv4_address` on that network, near the top of the subnet, and set `TRAEFIK_ADDRESS` to it. Docker takes a fixed address only on a network made with an explicit subnet (`docker network create --subnet ...`); making the network again detaches every service on it for a moment.
2. **Trust the network's subnet**: `TRAEFIK_ADDRESS` set to what `docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' proxy` prints, such as `172.18.0.0/16`. Only when every container on that network is a service you trust, because each of them could then choose the address it is counted under. Workspaces never join it.

After a change, `scripts/up` makes the hub again with the new value.

#### Behind Cloudflare

With Cloudflare's proxy in front of Traefik, Traefik puts the Cloudflare edge it talked to into `X-Forwarded-For`, so the hub would count all visitors under a few edge addresses, and anyone's 30 attempts would block sign-in for everybody. Set two things in `.env`:

- `CLIENT_ADDRESS_HEADER=CF-Connecting-IP`: the hub counts a request from Traefik under the visitor's address that Cloudflare puts in that header (when it holds exactly one address).
- `TRAEFIK_SOURCE_RANGE`: Cloudflare's IPv4 and IPv6 ranges from https://www.cloudflare.com/ips/, separated by commas. Traefik then answers 403 to every request for `BOARD_HOST` and `WIDGET_HOST` that does not come from Cloudflare. The range is matched against the address Traefik's connection comes from. Unset or empty, it allows everyone (`0.0.0.0/0,::/0`).

Never set the header without the range: anyone who reaches port 443 directly could write any address into it and get a fresh limit for every guess. (The other way is a proxy in front that overwrites the header itself on every request.) Check the ranges when you update. On Traefik 3, rename `ipwhitelist` to `ipallowlist` in the `board-source-range` label of `compose/traefik.yaml`. The hub counts an IPv6 visitor by its /64.

**Cloudflare's compression.** Cloudflare compresses text on its way to the browser, including the answers of `/api/` and the page's HTML, which the hub never compresses: an answer that holds a secret beside text someone else chose can give the secret away by its compressed size. Switch it off for the board's host with a Compression Rule (Rules, Compression Rules): when `http.host eq "<BOARD_HOST>" and not starts_with(http.request.uri.path, "/assets/")`, then "Disable compression". The tiles' host may stay as it is.

### Without the buildx plugin

`scripts/up` builds the hub with `docker compose up --build`. On a server without the buildx plugin (`docker buildx version` fails), build the images with Docker's classic builder and start without building, for the first start and every update:

```sh
docker build -f docker/hub.Dockerfile -t board-hub:latest .
docker build -f docker/workspace.Dockerfile -t board-workspace .
docker build -f docker/embed.Dockerfile -t board-embed:latest .   # with compose/embed.yaml only
docker build -f docker/speech.Dockerfile -t board-speech:latest . # with compose/speech.yaml only
docker build -f docker/link.Dockerfile -t board-link .            # with compose/link.yaml only
scripts/up --no-build
```

Both builders read the root `.dockerignore`. No Dockerfile here needs BuildKit, and `e2e/scripts/dockerfiles.test.ts` fails when one starts to.

### On a Raspberry Pi

A Raspberry Pi 4 or 5 with the 64-bit Raspberry Pi OS is expected to work, as a hub, as a hub with workspaces (memory permitting: [What it needs](../README.md#what-it-needs)) or for your own workspace: every image here is written for arm64 too (multi-platform base images, every download pinned for each architecture), and GitHub's checks build the workspace image without agent programs on arm64. **It has not been tried.** Four things differ from a server:

- **Docker**: on the 64-bit system with [Docker's instructions for Debian](https://docs.docker.com/engine/install/debian/). Docker's page for Raspberry Pi OS is for the 32-bit system, on which Tilee does not run.
- **Memory limits are off.** Raspberry Pi's kernels start with the memory controller switched off (`cgroup_disable=memory` on the kernel's command line), and Docker then starts every container without its memory limit. Add `cgroup_enable=memory` at the end of the one line of `/boot/firmware/cmdline.txt` (after what is there: the kernel takes the settings in their order), and reboot. Then `cat /sys/fs/cgroup/cgroup.subtree_control` names `memory`, and `docker info` no longer shows `WARNING: No memory limit support`. Until then: [When Docker cannot limit memory](#when-docker-cannot-limit-memory).
- **An SSD, not the SD card**, for Docker's data (`/var/lib/docker`, where the images, the volumes and every workspace's database are): boot from the SSD, or move Docker's data folder onto it.
- **The Pi 5's kernel has 16K pages.** The Pi 5 starts `kernel_2712.img`, built with `CONFIG_ARM64_16K_PAGES=y`. If an agent program aborts there, put `kernel=kernel8.img` in `/boot/firmware/config.txt` and reboot: the Pi 5 then runs the common 64-bit kernel of the Pi 4, which keeps the kernel's default of 4K pages.

If you try it, an issue that says how it went (the model, the system, what worked) helps others.

### Warning: workspaces can reach the host

Allow only SSH, 80 and 443 inbound on the server's firewall. That does not cover the workspaces: a workspace reaches the internet through its Docker network, and with it every address the host answers on, including the host's address on that network (its gateway, such as `172.21.0.1`). Any service on the host that listens on all addresses (`0.0.0.0`), such as a database, an admin panel or a metrics endpoint, is reachable from every workspace, and so from any agent that a web page or a mail has talked into trying.

Only link-local addresses, a cloud's own services for its servers (`169.254.169.254` and the like) and `100.64.0.0/10` are closed inside every workspace ([How it holds](operator-guide.md#inside-a-workspace)).

What to do, in order of preference:

1. Bind host services to `127.0.0.1`: a workspace cannot reach the host's loopback address. The hub's own ports, when published at all, are published on `127.0.0.1` (`BIND_ADDRESS`).
2. Add firewall rules. Docker's `DOCKER-USER` chain sees only traffic forwarded through the host (to the LAN, other servers, the cloud's metadata address). Traffic to the host itself goes through `INPUT`.

An example for the workspaces' range, which every workspace's network lies in (`10.84.0.0/16` unless `BOARD_WS_SUBNETS` says otherwise; [The workspaces' networks](#the-workspaces-networks)). Check it on your server, and watch for DNS problems in the workspaces afterwards:

```sh
RANGE=10.84.0.0/16
SUBNET=$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' board-ws-ann)

# The host itself: drop everything from the workspaces.
iptables -I INPUT -s "$RANGE" -j DROP

# Private networks and, once more, the metadata address, but keep each workspace's own network (the hub).
iptables -I DOCKER-USER -s "$RANGE" -d 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16 -j DROP
iptables -I DOCKER-USER -s "$SUBNET" -d "$SUBNET" -j ACCEPT      # once per workspace
```

`-I` inserts at the top, so an `ACCEPT` added after the `DROP` is checked first. The `ACCEPT` rule is one per workspace, with that workspace's own subnet on both sides: with the range on both sides it would let one workspace reach another. The rules are lost on reboot unless you save them (`iptables-save`, or your distribution's firewall service).

On Docker Desktop, `host.docker.internal` also reaches the machine's own `127.0.0.1`: do not run workspaces there next to anything sensitive.

### The first account and its workspace

```sh
docker exec board-hub tilee-hub admin invite --handle ann   # send Ann the printed link
scripts/add-workspace ann                                          # once Ann has set her password
```

Ann then connects her agent in the page (Settings, Your AI) or you open a terminal for her ([Signing in to an agent](#signing-in-to-an-agent)). With the provisioner switched on, the workspace of every accepted invitation is made without you ([The provisioner](#the-provisioner)).

## The hub's settings

Each of these goes in `.env`, is optional, and reaches the hub through `compose.yaml`; left out or empty, the hub uses its default. After a change, `scripts/up` makes the hub again with it. A wrong value stops the hub's start with a message that names the setting.

| Setting | What it does | When not set |
|---|---|---|
| `APP_NAME` | The product's name on the pages. It is also the name under the icon when someone adds the board to a phone's home screen | `Tilee` |
| `BOARDS` | `off`: the server is the plain chat alone ([Just the chat](#just-the-chat)). Every address of a board leads to `/chat`, new accounts get no workspace, and an invitation takes no place of `MAX_WORKSPACES`. Nothing is deleted by it: boards that were there are only out of reach until it is on again | `on` |
| `REGISTRATION` | How new accounts come about. `invite`: by invitations. `open`: anyone can sign up with a mail address and its code; the hub starts with it only when mail and a privacy notice are set up ([Mail](#mail)) and `WORKSPACE_MODE` is not `provisioned`; such a hub also shows its gallery to visitors without an account at `/gallery` (the starters and the ideas of the galleries it follows, each with its preview and made-up data, never a tile its people offered each other), and its sign-in page links to it; without an imprint ([The imprint](#the-imprint)) or terms of use ([The terms of use](#the-terms-of-use)) it starts and says so in its log. `closed`: nobody can make or accept an invitation; existing accounts still sign in. An open server still lacks a cost for asking for a code, a fair share between accounts of the room for workspace uploads on their way, and an end for managed workspaces and accounts that nobody uses. On a server that strangers can reach, these are for its administrator to watch; `MAX_PEOPLE`, `MAX_WORKSPACES` and `MAX_SIGNUPS_PER_DAY` below bound what an open server takes on | `invite` |
| `WORKSPACE_MODE` | How workspaces come about. `provisioned`: the server makes them, with the provisioner or by your hand. `byo`: a new account starts with a board kept by the hub, and its person may connect a workspace of their own ([A workspace on your own computer](#a-workspace-on-your-own-computer)). `hybrid`: as `byo`, and a person may also ask for a workspace on the server while `MAX_WORKSPACES` has room; invitations make accounts with a workspace on the server | `provisioned` |
| `ADMINS` | Handles of administrators, separated by commas: they make, list and withdraw invitations in the page (Settings, Admin, New accounts); in Settings, Admin, Accounts, they see every account on the server with its e-mail address, try again to make a workspace that failed, see the workspaces of deleted accounts that wait to be removed, and delete one ([Deleting an account](#deleting-an-account)). The page cannot change this list, and does not delete an account named in it | nobody: invitations come from the admin CLI only |
| `MAX_WORKSPACES` | How many workspaces this server runs. A workspace on the server, an account made by an invitation and an open invitation each take a place; with none left, no invitation and no such workspace can be made | `8` |
| `MAX_ACCOUNTS` | How many accounts the server holds, persons and page accounts together (1 to 100000) | `1000` |
| `MAX_PEOPLE` | How many people the server holds: persons' accounts, page accounts not counted (1 to 100000, at most `MAX_ACCOUNTS`, which still counts every account). A new person needs room under both | no such limit: `MAX_ACCOUNTS` alone |
| `MAX_SIGNUPS_PER_DAY` | How many codes open sign-ups may ask for in 24 hours, from everyone together (0 to 1000); besides, at most a twenty-fifth of them, and 5 in any case, from one client address (an IPv6 /64; behind one there may be a whole office), at most a fifth from one IPv6 /48, and no second code to one address within 10 minutes. `MAIL_PER_HOUR` ([Mail](#mail)) limits them by the hour too | `100` |
| `ACCOUNTS_LEFT_SHOWN` | `on`: with `REGISTRATION=open`, the sign-in page and the first screen of the sign-up say how many people's accounts are left (of `MAX_PEOPLE`, and of `MAX_ACCOUNTS`; "99 boards are left on this server"), and with none left, that none is. This tells anyone how many accounts the server has. `off`: no number. Without open registration it does nothing | `on` |
| `MAX_PAGE_ACCOUNTS` | How many page accounts (an account for a thing, such as a club) one person may manage | `5` |
| `PAGES` | `on`: every account may switch on a public page of its own at `https://BOARD_HOST/<handle>` and choose per tile what is on it. Nothing becomes public by this switch alone. `off` again: no page exists, and what accounts chose is kept for when it comes back | `off` |
| `EXPLORE` | `on`: `/explore` lists the pages whose owners chose to be listed; needs `PAGES=on` | `off` |
| `SEARCH_ENGINES` | `on`: with `REGISTRATION=open`, search engines may show the pages a visitor sees without an account: the sign-in page, `/gallery` and the help. `/sitemap.xml` lists them, and `/robots.txt` names that list. A link to one of them then has a title, a description and a picture in a chat. Boards, public links and your privacy notice, imprint and terms are never shown; a person's page is, as before, only if its owner says so. Switch it on for one server, not for a stage beside it with the same pages. Without open registration it does nothing | `off` |
| `PASSKEYS` | `on`: every person may add passkeys beside the password and sign in with one. A passkey belongs to the address it was made for: switch this on once `BOARD_HOST` is final (the hub refuses to start with it on an IP address or on plain http other than `localhost`). A password reset removes an account's passkeys | `off` |
| `PASSKEY_ALGORITHMS` | The signature algorithms a passkey may use, in order of preference, from `ES256`, `EdDSA`, `RS256` (for an old security key that has nothing else, 2048 to 4096 bits), `ML-DSA-44`, `ML-DSA-65`, `ML-DSA-87` (which hold against quantum computers). An algorithm taken out stops the passkeys that use it; their people are told at their next password sign-in | `ES256,EdDSA` |
| `MAILBOXES` | `on`: every person with a workspace may connect one mailbox (IMAP over TLS, port 993) in Settings, Mailbox, for their assistant and its routines to read their mail. The page seals the user name and the app password for the person's runner; the hub relays bytes it cannot read and keeps only the server's name and when it was set. Mail is read in the person's workspace, by a helper of its own, and never by the hub. A mailbox password is not read-only: whoever holds it can also delete and send mail and reset the person's other accounts at the provider, so you, as the operator of the machine the workspaces run on, hold something serious. Your privacy notice must name it before you switch this on ([`docs/operator-guide.md`](operator-guide.md)). `off` again: the page shows nothing of mail, and what people connected stays in their workspaces until they remove it there or their account goes | `off` |
| `MCP` | `on`: every person may let an AI app of their own (Claude, ChatGPT, Gemini) use their board ([Apps with access](#apps-with-access)) through the hub's MCP endpoint, `https://BOARD_HOST/api/mcp`, after a sign-in at this server where they choose what the app may do: read, change, and message their assistant, never more than their assistant may in a chat. The hub is the authorization server of that endpoint; an app's tokens work there and nowhere else, and a person removes an app's access in Settings, Apps with access. Needs `BOARD_HOST` on https (the hub refuses to start with it on plain http other than `localhost`, `127.0.0.1` or `[::1]`, which are for a trial on one's own computer). Tile data, Today, routines and the assistant's answers, those of tiles others share with that person included, and the names and handles of other people (who changed a tile, who shares a tile), then go to that app's vendor: your privacy notice must name it. `off` again: the endpoint and the sign-in are gone, and the apps people let in stop working | `off` |
| `SERVERS` | `on`: people may share a tile with somebody on another Tilee server, who can then look at it, and are offered tiles from there ([Sharing with other servers](#sharing-with-other-servers)). Needs `PUBLIC_ORIGIN` on https with a name, which a proxy variant always gives | `off` |
| `MCP_REDIRECT_HOSTS` | Where an app's sign-in may send a person back: host names, matched exactly, on https, or host names with a path (`oauth-redirect.googleusercontent.com/r/<project>`), below which the address must lie, separated by commas; `loopback` adds apps on the person's own computer (such as Claude Code), `*` any https host. Gemini needs its entry added by you ([Apps with access](#apps-with-access)). An app that asks to return elsewhere is refused, and the hub's log names its host (`oauth.redirect-host-refused`), so that you can add it. Read only while `MCP` is on | `claude.ai,claude.com,chatgpt.com` |
| `DEVICE_NOTIFICATIONS` | `off`: no notifications on people's own devices ([Notifications on devices](#notifications-on-devices)); Settings then shows nothing of them, and the page never asks a browser for permission. They also exist only while `BOARD_HOST` is https (a browser gives no push elsewhere). Delivery passes Apple's, Google's, Mozilla's and Microsoft's push services: your privacy notice must name them | `on` |
| `DATA_LIMIT_MB` | How much tile data each account may keep on the hub, in MB. A write beyond it is refused with a message that says how to make room. The kept last answers of tiles' queries have a budget of their own and do not count | `200` |
| `UPLOADS_LIMIT_MB` | What one account's workspace may keep on the hub of its board files, sites and history and the files and pictures it gave its person, in MB | `100` |
| `GIVEN_FILES_ARRIVING_MB` | How many MB of files from workspaces to their persons may be on their way into the hub at once, from all accounts together; one account has at most 2 on their way, and at most a quarter of this or one file of 20 MB | `64` |
| `GIVEN_FILES_MB_PER_DAY` | How many MB of such files one account may give in a day | `1024` |
| `PUBLISH_ARRIVING_MB` | How many MB of publishes from other repositories ([`docs/publishing.md`](publishing.md)) may be on their way into the hub at once, from all accounts together; one account's at most a quarter | `64` |
| `PUBLISH_MB_PER_DAY` | How many MB of published tiles and sites one account takes in a day | `100` |
| `MODEL_NAME`, `MODEL_URL`, `MODEL_CONTEXT`, `MODEL_AT_ONCE`, `MODEL_BESIDE` | An open model that this server has for the AI in its workspaces: its name, where the program is that has it, how much it reads at once, how many answers it gives at once and how many short ones beside them ([The server's own AI](#the-servers-own-ai)) | no such model |
| `GALLERIES` | The galleries of shared tile ideas the hub follows ([Galleries of tile ideas](#galleries-of-tile-ideas)): `product` and https addresses of other galleries, separated by commas, at most 8; `none` for none, and then no idea of any gallery is shown, the build's copy's included | `product` |
| `PRODUCT_GALLERY_URL` | Where the product's own gallery is published (https), so that the hub gets ideas newer than the copy its build carries | none: the build's copy alone |
| `TILE_LIBRARIES` | Where the scripts a tile names at `cdn.jsdelivr.net` and `cdnjs.cloudflare.com` come from. `hub`: the hub fetches each one a tile here names, keeps it and serves it from the widget origin, so no viewer's browser asks the code hosts; the hub's container needs to reach them for all but Chart.js, which it brings along. `direct`: every viewer's browser asks the code hosts, and they learn its address; a privacy notice must then say so ([`docs/operator-guide.md`](operator-guide.md)); only for a server that cannot reach them. A proxy in front and taking a file down: [Tiles' libraries](#tiles-libraries) | `hub` |
| `SNAPSHOT_CACHE_MB` | How much memory the boards the hub holds may take, in MB; a board that does not fit is read from disk again when asked for | `128` |
| `SLEEP_AFTER` | Minutes a workspace has nothing to do before its container stops; it starts again when something needs it ([Workspaces that sleep](#workspaces-that-sleep)). Needs the provisioner with `PROVISION_SLEEP=on`. `0` switches sleeping off and wakes what sleeps | `30` |
| `SLEEP_REFRESH_EVERY` | A refresh script with `"whileAsleep": true` wakes a sleeping workspace at most this often, in minutes. A tile's refresh window is not held to it: the workspace wakes when the window opens and stays awake through it, within fixed bounds that need no setting ([Workspaces that sleep](#workspaces-that-sleep)) | `60` |
| `PROVISIONER_SOCKET` | Switches the provisioner on: the hub also listens on this socket for it ([The provisioner](#the-provisioner)). On a server exactly `/run/board-provision/hub.sock` | none: workspaces are made with `scripts/add-workspace` |
| `BUILD_SOURCE` | Only for a hub built from code you changed: the https address of your repository. It is built into the image at the next `scripts/up`, and the hub then says to other servers that it is a changed build ([Official builds](#official-builds)) | none |
| `HUB_IMAGE` | The published image the hub runs, with its checksum, for the hub to name to other servers. `scripts/up` sets it itself, whatever `.env` says | set by `scripts/up` |
| `METRICS_PORT`, `METRICS_HOST` | The hub's listener for Prometheus, its port and its IP address ([Metrics for Prometheus](#metrics-for-prometheus)). Any address but a loopback one needs the token file, or the hub does not start | none; `127.0.0.1` |
| `PUBLIC_ORIGIN`, `WIDGET_ORIGIN` | Where browsers reach the board and the tiles, only without a proxy variant; with one, always `https://BOARD_HOST` and `https://WIDGET_HOST` | `http://localhost:4400`, `http://localhost:4401` |
| `BIND_ADDRESS` | The host address the hub's ports are published on, only without a proxy variant. `compose/ipv6.yaml` publishes them on `BIND_ADDRESS_IPV6` as well | `127.0.0.1` |
| `BIND_ADDRESS_IPV6` | The host's IPv6 address for the same ports, only with `compose/ipv6.yaml`: `::` is every one, for a home network, and `::1` this machine alone | `::` |
| `TRUSTED_PROXIES` | Your own reverse proxy's address, only without a proxy variant (Caddy and Traefik set it themselves): the only address whose `X-Forwarded-For` the hub believes. Never a range that covers a workspace's network | none: believed from nobody |
| `CLIENT_ADDRESS_HEADER` | Behind a CDN, the header with the visitor's own address (`CF-Connecting-IP`), believed from `TRUSTED_PROXIES` only; with Traefik only together with `TRAEFIK_SOURCE_RANGE` ([Behind Cloudflare](#behind-cloudflare)); never read with Caddy | none |

Fixed for the container and not in `.env`: `MODE=server`, `HOST=0.0.0.0`, `DATA_DIR=/data`, `ALLOWED_HOSTS=hub:4400` (in `compose.yaml`), and `PORT=4400`, `WIDGET_PORT=4401` and where the page and the gallery are (in the image). Where your relay, identity provider or another server has a certificate of your own authority, mount its certificate (PEM) into the hub with a compose file of yours that also sets `EXTRA_CA_FILE` to it: the hub then believes it beside the public ones. The settings of the optional parts are in their sections below; the settings for workspaces made by hand (`BOARD_WS_…`) are in [Workspaces](#workspaces). `e2e/scripts/settings.test.ts` fails when the hub reads a setting that the compose files do not pass, or the other way round.

### Before many people come

With `REGISTRATION=open`, a link to your server in a place that many read brings hundreds of people within an hour. The hub takes that: on 4 processors, 80 new visitors a second kept nobody waiting (`rush` in [`eval/STRESS.md`](../eval/STRESS.md)). What turns people away are the limits, which are low until you set them, and they belong together:

| What a person does | What limits it | What to set |
|---|---|---|
| Asks for the code that a sign-up needs | A quarter of `MAIL_PER_HOUR` (15 an hour when not set) and `MAX_SIGNUPS_PER_DAY` | `MAIL_PER_HOUR` to four times as many as may sign up in an hour, as far as your mail service sends that many: ask it for its limit first |
| Makes the account | `MAX_PEOPLE`, `MAX_ACCOUNTS` | An account whose board is on the hub costs little, so this can be high |
| Asks for a workspace on your server | `MAX_WORKSPACES`, then `PROVISION_MAX_WORKSPACES` and `PROVISION_CREATES_PER_DAY` | `MAX_WORKSPACES` to as many as you want to run for good, and the other two no lower. With no place left, people keep their board on the hub and can connect a workspace of their own |
| Uses it | `PROVISION_MEMORY_BUDGET` | No more than the machine has beside everything else that runs on it. Beyond the budget, people wait; beyond the machine's memory, the kernel ends programs, and the hub may be one of them |

Behind a proxy, look first that the hub sees each visitor's own address ([Behind Cloudflare](#behind-cloudflare)): if all seem to come from one, a twenty-fifth of `MAX_SIGNUPS_PER_DAY` can sign up in a day, or 5. While they come, `docker logs board-hub 2>&1 | grep -E 'hour-full|signups-full'` shows whether the limits turn anyone away.

### Tiles' libraries

With `TILE_LIBRARIES=hub` the widget host answers `/npm/`, `/gh/` and `/ajax/libs/` with the scripts the hub keeps for tiles. Each answer there is one exact version that never changes, sent as `public, max-age=31536000, immutable`, and every refusal there is `no-store`: a proxy or CDN in front may keep these three prefixes of `WIDGET_HOST`, which spares the hub. Cloudflare keeps by default only files whose extension it knows (not `/npm/d3@7.9.0/+esm`); a Cache Rule that makes the three prefixes eligible for cache keeps them all.

**A notice about a mirrored file.** When you are told that a script the hub serves there is unlawful or harmful, take it down with `docker exec board-hub tilee-hub admin mirror block <path>`, the path as it stands after the widget host (`/npm/<package>@<version>/<file>`, `/gh/…`, `/ajax/libs/…`). This is the immediate tool: its bytes leave the disk at once, the widget host answers 404 for it from the next request, the hub never fetches it again while it is blocked, and keeps the same bytes under no other path either (one that has them is blocked with it, and one fetched later with them is not kept), and every tile that names it says on its board that the server's operator took it down. A proxy in front that kept it serves it on until you purge it there, and a browser that has it keeps it. `mirror list` shows what is blocked, what the hub keeps and fetched today against its bounds, and the accounts that hold the most (their tiles and their previews) and fetched the most; `mirror unblock <path>` lifts a block, with the paths blocked for having its bytes. The widget host serves any file the hub keeps and has not blocked, whoever names it. Suspending an account (`suspend <handle>`), or the start of its deletion, makes the hub drop what only that account names within seconds, at the round of its collector that the suspension starts; until then such a file is still served.

## Optional parts

Each part is switched on by adding its compose file to `COMPOSE_FILE` in `.env` (`.env.example` lists them) and running `scripts/up`, and switched off by taking it out again; each section says what else to do.

### Mail

With mail, the hub sends codes that prove a mail address, and a few mails about an account: a new account can register with its address, people sign in with their address or their handle, a forgotten password is set again with a code, and an account without an address can add one. A code only proves that an address is the person's; it never signs anyone in. Every mail is plain text from `MAIL_FROM`, without a reply address and without a link that signs anyone in. Without mail, an invitation asks for a name, a handle and a password, everyone signs in with a handle, and a new password comes from `reset-password`.

**What you need.** A relay that takes SMTP submission with a login (a transactional mail service, or the SMTP server of a mail host): its host name, its port (587 with STARTTLS or 465 with TLS), a login, and a sender address on a domain you control, such as `no-reply@example.org`. The hub never sends in plain text and checks the relay's certificate against the public authorities and the one in `EXTRA_CA_FILE`; a self-signed one is refused.

**The DNS records of the sending domain.** The relay names them when you add the domain there; at Cloudflare, add each as "DNS only":

- its proof that the domain is yours (a TXT record);
- DKIM: the relay's keys, as CNAME or TXT records under `_domainkey`;
- SPF: one TXT record on the domain that starts `v=spf1` and has the relay's `include:` (or a return-path CNAME, if the relay uses its own bounce domain). If the domain has an SPF record already, add the `include:` to it: there must never be two;
- DMARC: a TXT record `_dmarc` with `v=DMARC1; p=none`; raise it to `p=quarantine` after a few weeks without trouble.

No MX record is needed for a sender that receives nothing. Wait until the relay shows the domain as verified.

**The password file.** The relay's password is never in `.env` or in an environment. Put it into the file `smtp-password` next to `compose.yaml` yourself, over SSH, so that it never shows on a screen:

```sh
( umask 077; read -rsp 'SMTP password: ' p; echo; printf '%s' "$p" > smtp-password )
sudo chown 1000 smtp-password      # the hub's user in its container; skip if `id -u` prints 1000
ls -l smtp-password                # -rw------- 1 1000 …
```

It is mounted read-only into the hub at `/run/secrets/smtp-password` (`SMTP_PASSWORD_FILE`, set by `compose/mail.yaml`). The hub reads it at its start and at every connection to the relay, so a new password needs no restart. While the file is missing, Compose refuses to start the hub; when the hub's user cannot read it, the hub refuses to start and its log names the file. `.gitignore` and `.dockerignore` keep it out of git and out of every image.

**The privacy notice.** Put it into `privacy.md` next to `compose.yaml` (Markdown, at most 256 KB) and add `compose/privacy.yaml` to `COMPOSE_FILE`, which sets `PRIVACY_FILE`. The hub shows it at `/privacy`, linked at the foot of every page and in the account's menu on the board, beside the imprint ([The imprint](#the-imprint)), and from every page that asks for an address. It reads it at its start: after a change, `scripts/up --no-build`. Without it there is no link, and the hub's log says so at every start while mail is set up. `REGISTRATION=open` needs it. A file the hub's user cannot read, or one of more than 256 KB, stops the start, and the log names the file.

What it must say is yours to check. Of what people do with each other, this is easy to forget: the notes of their assistant that a person shows to others are kept on the server, as copies in that person's data ([`docs/operator-guide.md`](operator-guide.md#notes-shown-to-others)), while every other note stays in the person's workspace and only passes through when they look. They can be about people who have no account here.

**Switching it on.** Add the settings to `.env` and the files to `COMPOSE_FILE`, then make the hub again:

```sh
# .env:
#   COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/mail.yaml:compose/privacy.yaml
#   MAIL_FROM="Tilee <no-reply@example.org>"
#   SMTP_HOST=smtp.example.org
#   SMTP_USER=…
#   ADMIN_MAIL=you@example.org
scripts/up --no-build
```

| Setting (read only with `compose/mail.yaml`) | What it does | When not set |
|---|---|---|
| `MAIL_FROM` | The sender, as `Name <address>`: `Tilee <no-reply@example.org>` | required |
| `SMTP_HOST` | The relay's host name | required |
| `SMTP_USER` | The relay's login | required |
| `SMTP_TLS` | `starttls` or `tls`; plain connections are never used | `starttls` |
| `SMTP_PORT` | The relay's port | `587` with `starttls`, `465` with `tls` |
| `MAIL_PER_HOUR` | Mails per hour in all, codes and notices together. Codes for a new password and those for open sign-ups, which anyone can ask for, and the channels' mails take at most a quarter each, so that `60` lets 15 people an hour sign up. Whoever comes when a quarter is used up is told in how many minutes there is room again ([Before many people come](#before-many-people-come)) | `60` |
| `ADMIN_MAIL` | Where reports to the administrators go, such as a workspace that could not be made | none: no reports |

Mail is set up when `MAIL_FROM`, `SMTP_HOST`, `SMTP_USER` and `SMTP_PASSWORD_FILE` are all set; with only some of them the hub refuses to start.

**Trying it**, before anyone registers:

```sh
docker exec board-hub tilee-hub admin mail-test you@example.org
docker exec board-hub tilee-hub admin mail-status
```

`mail-test` sends one mail straight from the command and prints the relay's whole answer, or the step that failed and what the relay said; it registers nobody. `mail-status` shows the hub's last check of the relay, whether mail counts as down, and its last 20 sends with their kind, outcome and the relay's reply code, never an address. Then open an invitation link in a private window and register once yourself.

**What the log shows.** `docker logs board-hub 2>&1 | grep -E '^(mail|codes)\.'`:

- at every start `mail.ready <host>:<port> <tls>` or `mail.unreachable … : <step> <code>`, and `mail.no-privacy-notice` while there is none. Mail counts as down only while the relay cannot be reached or refuses the hub's login (`mail.down …`); the hub checks again when a send fails before its message, and every 5 minutes while mail is down. A relay that refuses one message or one recipient takes nothing down;
- `mail.hour-full for=sign-ups MAIL_PER_HOUR=…` when the mails of the hour, or a quarter of them, are used up and somebody was turned away: raise the setting if they were people;
- `codes.started <purpose> ref=<8 hex>`, `codes.resent`, `codes.wrong … left=<n>`, `codes.verified`, `codes.expired … by=time|tries`;
- `mail.code ref=… ok`, or `mail.code ref=… failed: <step> <code> try=<n>`; `mail.refused code reply=<step> <code> try=<n>` when the relay refused the message itself. A code asked for an address without an account sends no mail but takes its turn at the relay all the same and is logged alike, so that the log does not tell which addresses have an account;
- `mail.sent <kind> ref=… reply=250 …`, `mail.failed <kind> ref=… reply=<step and code> try=<n>`, and `mail.dropped` for a mail not sent within 5 minutes.

`ref` is the start of a keyed hash of the address: the same address always has the same one, and nobody can read the address from it without the hub's secret. The log never holds an address, a code, a mail's text or the relay's password.

**An account's address.** The page cannot remove an address; `remove-address <handle>` in the admin CLI does, and the account then signs in with its handle and gets a new password from `reset-password`.

**Switching it off.** Take `compose/mail.yaml` (and `compose/privacy.yaml`) out of `COMPOSE_FILE` and run `scripts/up --no-build`. Invitations ask for a name, a handle and a password again; stored addresses stay, and their accounts still sign in with them.

### The imprint

In some countries the law asks whoever offers a service on the web to say who they are, within reach of every page (in Germany: the "Impressum"). The hub can show such a text of yours, the imprint, beside the privacy notice. It needs no mail. The product carries no imprint of its own: what the law of your country asks an imprint to hold, and whether your server needs one, is yours to check.

**Switching it on.** Put the text into `imprint.md` next to `compose.yaml` (Markdown, at most 256 KB, in your words and in one language) and add `compose/imprint.yaml` to `COMPOSE_FILE`, which mounts it read-only at `/run/board/imprint.md` and sets `IMPRINT_FILE` to it:

```sh
# .env:
#   COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/mail.yaml:compose/privacy.yaml:compose/imprint.yaml
scripts/up --no-build
```

A short example, with placeholders to replace:

```markdown
# Imprint

Your name
Street and number
Postcode and town
Country

E-mail: you@example.org
```

Each line of the file stays a line. The hub shows the text as written at `/imprint` and `/impressum` (the same page), through the page's renderer for text it does not trust: markup in it is shown as text, a link opens in a tab of its own. Anyone can read it, signed in or not. Every page links it by its name in the page's language ("Imprint", "Impressum"), at its foot, and the board in the account's menu; so does the privacy notice where there is one. A tile and a site get no link from the hub: what must stand on an account's site is its person's to put there.

| Setting (read only with `compose/imprint.yaml`) | What it does | When not set |
|---|---|---|
| `IMPRINT_FILE` | The imprint's file, set by `compose/imprint.yaml` to `/run/board/imprint.md`; never set it in `.env` | none: no imprint and no link |

**What the hub says at its start.** The hub reads the file once, when it starts: after a change, `scripts/up --no-build`. Its start lists `Imprint    /run/board/imprint.md`. While the file is missing, Compose refuses to start the hub; a file the hub's user cannot read (`IMPRINT_FILE … cannot be read by the hub's user (EACCES)`) or one of more than 256 KB (`IMPRINT_FILE … has more than 256 KB`) stops the start, and the log names the file. A server on which anyone may register (`REGISTRATION=open`) and that has no imprint starts, and logs `imprint.none` at every start. The addresses `/imprint` and `/impressum` are the imprint's: no new account can take either as its handle, and an account made before that keeps its handle, has no page there, gets no workspace from the provisioner (as with the other reserved handles, [Its settings](#its-settings): make that one with `scripts/add-workspace`), and is named at every start by `imprint.handle: the account "<handle>" …`.

**Switching it off.** Take `compose/imprint.yaml` out of `COMPOSE_FILE` and run `scripts/up --no-build`; `/imprint` then says that this server has no imprint, and no page links one.

### The terms of use

The hub can show terms of use of yours, which whoever makes an account here accepts. The product ships no text of its own: what your terms say, and whether your server needs them, is yours to write and to check.

**Switching them on.** Put the text into `terms.md` next to `compose.yaml` (Markdown, at most 256 KB, in your words and in one language) and add `compose/terms.yaml` to `COMPOSE_FILE`, which mounts it read-only at `/run/board/terms.md` and sets `TERMS_FILE` to it; then `scripts/up --no-build`. The hub shows it as written at `/terms` and `/nutzungsbedingungen`, as it shows the imprint, and every page links it beside the imprint and the privacy notice ("Terms of use", "Nutzungsbedingungen"). Every way a person makes an account in the page (an open sign-up, an invitation with or without mail) then has a box, not ticked, beside "I accept the terms of use"; without it the hub makes no account. Your own ways (the admin CLI) and page accounts ask for nothing.

**What is kept.** With each account, when its person accepted and which text: the SHA-256 of the file's bytes as they were then. It goes when the account goes, and is in no log.

**When the text changes.** The hub reads the file once, when it starts: after a change, `scripts/up --no-build`. From then on everyone who has not accepted the new text (and everyone whose account is older than the terms) is told on their board, with the link and "Accept", until they accept; nothing of their board waits for it. Settings, Admin, "Accounts", lists who has not accepted the current text; what you do about them is yours to decide.

| Setting (read only with `compose/terms.yaml`) | What it does | When not set |
|---|---|---|
| `TERMS_FILE` | The terms' file, set by `compose/terms.yaml` to `/run/board/terms.md`; never set it in `.env` | none: no terms, no link and no box |

**What the hub says at its start.** It lists `Terms      /run/board/terms.md`. A file the hub's user cannot read, or one of more than 256 KB, stops the start, as for the imprint. A server on which anyone may register (`REGISTRATION=open`) and that has no terms starts, and logs `terms.none` at every start. The addresses `/terms` and `/nutzungsbedingungen` are the terms': no new account can take either as its handle, and an account made before that keeps its handle and is named at every start by `terms.handle: the account "<handle>" …`.

### Telegram

With a Telegram bot, each person can be told things on their phone and write to their assistant from there. In Settings, Notifications, a person pairs a chat with the bot by sending it a code; from then on what they write to the bot goes to their assistant, and the answer comes back to that chat and stands on the board. A question that someone asks them about a shared tile comes there too, with a button for each answer, unless they switch that off in the same place. Mail works the same way for an account with a confirmed address once [Mail](#mail) is set up; it needs nothing more.

The server has one bot, made by you and shared by every account. Everything a person and their assistant write there passes through Telegram's servers, and Settings says so before anyone pairs. The hub asks Telegram for new messages itself (outbound only, to `api.telegram.org`) and never gives Telegram an address of this server.

**Making the bot.** In Telegram, open a chat with `@BotFather`, send `/newbot`, and give it a name and a user name ending in `bot` (such as `example_board_bot`). BotFather answers with the bot's token. Set no webhook; the hub answers private chats only.

**Topics.** With forum topic mode on for the bot (the Bot API's method `setMySettings` with `has_topics_enabled` set to true, called with the bot's token), a tile chat can have a topic of its own in its person's chat with the bot, and what they write there goes to that tile chat; without it, Telegram reaches the board's assistant only. The hub makes no topic unasked: when a person opens a tile chat on the board, the bot asks them in General, with a button for yes and one for no, and makes the topic after the yes. After a no, what the tile chat tells them comes to General below its title, and the message keeps a button that makes the topic after all. It asks again when the person deleted a topic, and when they pair another chat, where the topics they said yes to are made anew. The hub notices the switch within ten minutes without a restart (`telegram.topics on` in the log) and then asks about the tile chats opened before, several in one message. A removed tile chat's topic is renamed with "(removed)" after its title and stays in the person's chat; Telegram closes topics of forum groups only, and deleting it would delete what the person wrote there.

**The token file.** The token speaks for the bot, so it is never in `.env`, an environment, a log, the hub's data or its backup. Put it into the file `telegram-token` next to `compose.yaml` yourself, over SSH:

```sh
( umask 077; read -rsp 'Bot token: ' p; echo; printf '%s' "$p" > telegram-token )
sudo chown 1000 telegram-token     # the hub's user in its container; skip if `id -u` prints 1000
ls -l telegram-token               # -rw------- 1 1000 …
```

It is mounted read-only into the hub at `/run/secrets/telegram-token` (`TELEGRAM_TOKEN_FILE`, set by `compose/telegram.yaml`). The hub reads it at its start and at every request to Telegram, so a new token (BotFather's `/revoke`) needs no restart. While the file is missing, Compose refuses to start the hub; when the hub's user cannot read it, or it holds no token, the hub refuses to start and its log names the file, never its content. A token in the environment (`TELEGRAM_TOKEN`, `TELEGRAM_BOT_TOKEN`) also stops the start. `TELEGRAM_API_URL` is for the tests; a server never sets it.

**Switching it on.** Add `compose/telegram.yaml` to `COMPOSE_FILE` and run `scripts/up --no-build`.

**What the log shows.** `docker logs board-hub 2>&1 | grep -E '^telegram\.'`: `telegram.ready @<bot>` once the hub reached Telegram; `telegram.poll-failed <kind> <status> …` when Telegram cannot be reached or refuses (`refused 401` is a wrong token, after which the hub waits 5 minutes between tries; `refused 409` means something else polls this bot or a webhook is set: remove it with BotFather or `deleteWebhook`); `telegram.paired @<handle>`, `telegram.unpaired @<handle>`, `telegram.not-sent @<handle>: <reason>`. It never holds a token, a chat's number, a code or what anyone wrote. A message the hub could not send is shown on the person's board, with why.

**Switching it off.** Take `compose/telegram.yaml` out of `COMPOSE_FILE` and run `scripts/up --no-build`. Settings then shows no Telegram; the pairings stay stored; nothing is polled or sent until the file is back. To end the bot itself, `/deletebot` with BotFather.

### Notifications on devices

Each person can allow notifications on their own phones and computers, in Settings, Notifications, with "Turn on"; on an iPhone or iPad the board has to be added to the home screen and opened from there first. What goes there is what goes to Telegram: the results of the routines they choose, what the assistant tells them if they switch that on, the Today lines of the tiles they switch on, and questions from people they share tiles with (a switch of its own, on with their first device), each as a notification with the tile's name and the first line, at most 40 a day per account. Every notification carries the number of what waits for the person in the bell, which the phone shows on the board's icon where it can. With the person's switch "When something waits for me" (on with their first device), their devices are also told when something else that is new in the bell's group Waiting still waits two minutes after the hub first saw it, one notification for what began together; the hub works this out only for accounts with a device and one of the two switches on, at each change of their notices and in a slow look every 10 minutes for what begins by time alone. Nothing comes back from a device.

It is on by default and needs nothing from you but https: the hub makes its own key pair (VAPID, P-256) at its first start and keeps it in its data, as `/data/vapid-key.pem` (readable by the hub alone), so the backup of the hub's data holds it ([Backups](#backups)). **A hub restored without that file makes a new key, and every device's subscription is then lost**: nothing reaches them, and each person has to allow notifications on each device again. Keep the file with the rest of `/data`.

The hub posts each message, encrypted for the device (RFC 8291), to the push service the device's browser named, and to no other address: Apple's (`*.push.apple.com`), Google's (`fcm.googleapis.com`), Mozilla's (`*.push.services.mozilla.com`) or Microsoft's (`*.notify.windows.com`), on public addresses only. The hub's container needs to reach them on port 443. A push service learns when and how much is sent to which device, the hub's address and its public key, and keeps a message up to a day for a device that is offline; it cannot read what the message says. **Your privacy notice must name that delivery goes through Apple's, Google's, Mozilla's and Microsoft's push services**, which learn when and how much is sent to which device, not what. What a notification says shows on the person's lock screen unless they hide previews there; Settings says before anyone allows it that the message passes their phone's or browser's maker's push service in encrypted form.

**What the log shows.** `docker logs board-hub 2>&1 | grep -E '^device\.'`: `device.allowed @<handle>`, `device.removed @<handle>`, `device.gone @<handle>: its push service answered 410` (the person removed the app or the browser ended the subscription; the device leaves the list and its board says so), `device.not-sent @<handle>: …`. Never a device's address, its keys or what a message said.

**Switching it off.** Set `DEVICE_NOTIFICATIONS=off` in `.env` and run `scripts/up --no-build`. Settings then shows no such block, the page never asks for permission, the routes are gone and nothing is sent; the devices people allowed stay stored for when it comes back, and so does the key.

### Sign-in with an identity provider

People can sign in with an account they have elsewhere, such as Google, Microsoft (a single-tenant issuer), Keycloak, Authentik or Entra ID: any provider of OpenID Connect with a discovery document and ID tokens. It is a further way into an account beside the password: a person signs in with their password, adds "Continue with <provider>" in Settings (asked for the password again), and from then on signs in with either. Someone without an account can also make one with a provider, and no password: with `REGISTRATION=open` on the sign-up page, with `REGISTRATION=invite` from an invitation's page (never with `closed`). Such an account confirms through its provider where others are asked for their password again, and can set a password later by a mail code where it has an address. An account is tied to the provider's identity for the person (its issuer and subject) and to nothing else, never to an address. A new password, by a mail code or a reset link, removes an account's sign-ins through providers, as it removes its passkeys, and the mail says so. Not offered: GitHub (no ID token), Apple, a multi-tenant Microsoft issuer, signing out at the provider.

**What a provider can do here.** A sign-in through a provider is a full second way into an account, as good as the password: whoever takes over the person's account at the provider has their account on this server too. Offer only providers you would trust with that.

**Confirming without a password.** An account without a password confirms through its provider where others give their password again (a workspace token, a connector, a new address, a passkey, another sign-in, deleting an account). The hub asks the provider to have the person sign in again now (`prompt=login`, `max_age=0`); what that proves depends on the provider. One that honours it has the person type their password there again, and when its token says when the person last signed in (`auth_time`), the hub refuses a sign-in older than the confirmation. Google does neither: there a confirmation passes while the person's Google session lives in that browser. It stops someone who took a session of this server elsewhere (a confirmation counts only in the browser that made it, and only for the place it was made for), not someone at the person's open browser.

**At the provider.** Register this server as a web application (a confidential client) and give it the redirect address

```
https://BOARD_HOST/api/signin/oidc/<id>/callback
```

with the `id` you give the provider in the file below. It asks for the scopes `openid email`, sends `client_secret_basic` and PKCE (S256). The provider then learns that someone signed in to this server and when; the hub keeps which provider and the provider's id for the person, nothing else. Name the providers in your privacy notice.

**The file.** It holds the client secrets, so it is never in `.env`, an environment, a log or the hub's data. Put it into `oidc.json` next to `compose.yaml`, readable by the hub's user only (`chmod 600`, `sudo chown 1000 oidc.json`):

```json
{
  "providers": [
    {
      "id": "example",
      "name": "Example ID",
      "issuer": "https://id.example.org",
      "clientId": "board-example-org",
      "clientSecret": "made-up-secret-from-the-provider",
      "mailProven": false
    }
  ]
}
```

- `id`: 1 to 20 lowercase letters, digits and hyphens, starting with a letter or digit; in the redirect address and in the database. Unique in the file; at most 8 providers. Permanent once people signed in with it: a changed `id` strands their sign-ins.
- `name`: what the sign-in button says after "Continue with", 1 to 40 characters.
- `issuer`: exactly as the provider names itself in its discovery document (`<issuer>/.well-known/openid-configuration`), an https address without a query or a fragment; a trailing slash matters. Each issuer once. Permanent once people signed in with it, as the `id` is: an account is tied to the issuer and the person's subject there, so a changed issuer strands their sign-ins.
- `clientId`, `clientSecret`: what the provider gave for this server.
- `mailProven` (optional, `false` when left out): your word that an address this provider reports with `email_verified: true` is the person's. It matters only for signing up with a provider at an open sign-up: then that address becomes the new account's confirmed one without a code mail. Set it only for a provider that proves addresses (Google does; a provider where people type any address does not). An account is never found by an address.

Anything else in the file, a field it does not know, or a file that cannot be read or parsed stops the hub's start with a sentence that names the fix, never a secret.

**Switching it on.** It needs `PUBLIC_ORIGIN` on https: on plain http the cookies of a sign-in cannot be kept from other hosts, and the hub does not start (plain http only on `localhost` or `127.0.0.1`, for a trial on one's own computer). Add `compose/oidc.yaml` to `COMPOSE_FILE`, which mounts the file read-only at `/run/secrets/oidc.json` and sets `OIDC_FILE` to it, and run `scripts/up --no-build`. The hub reads the file at its start: after a change, `scripts/up --no-build` again. A provider taken out of the file, or whose `id` or `issuer` changed, keeps its people's sign-ins stored; Settings lists them as not available, and they do not sign in. People whose account has no password then cannot get in at all until the provider is back as it was, or you give them a link from `reset-password <handle>` (or they set a password by a mail code where the account has an address); the log says how many at each start.

| Setting (read only with `compose/oidc.yaml`) | What it does | When not set |
|---|---|---|
| `OIDC_FILE` | The providers' file, set by `compose/oidc.yaml` to `/run/secrets/oidc.json`; never set it in `.env` | none: no provider, and the sign-in page offers none |

**What the log shows.** A provider that cannot be reached does not stop the hub: its discovery document is fetched at the first sign-in and kept a day, then fetched again; while that fails, the kept one stays in use. The same for its keys, kept an hour. `oidc.ready provider=<id>` and `oidc.unreachable provider=<id> reason=<reason>` once per change; `oidc.refused provider=<id> reason=<reason>` when a provider's answer was refused (`discovery_issuer`: the issuer in the file differs from the document's; `aud`: a wrong client id; `alg`: an algorithm other than RS256, PS256, ES256 and EdDSA; `token_answer`: the token endpoint refused a code, as it does for a made-up or used one, which anybody can send). `oidc.stranded accounts=<n>` at start: so many accounts without a password have no sign-in that is available (see above). It never holds a secret, a code, a token or anything the provider said of a person.

### Apps with access

A person can let an AI app of their own, such as Claude or ChatGPT, use their board: the app calls the hub's MCP endpoint, `https://BOARD_HOST/api/mcp`, from its vendor's servers, after the person signed in at this server and chose what it may do: read their tiles (always), change their tiles' data and Today and propose routines, and message their assistant. Never more than their assistant may in a chat, and never sharing, secrets, sign-ins or a tile's code. The hub is the authorization server of that endpoint itself (OAuth 2.1 with PKCE; an app identifies itself by a metadata document at its own https address, or by registering), and no other party is involved. What each part keeps apart, and what stays open, is in [`docs/operator-guide.md`, "Apps with access"](operator-guide.md#apps-with-access). Only in server mode.

**Switching it on.** Set `MCP=on` in `.env` and run `scripts/up --no-build`. It needs `PUBLIC_ORIGIN` on https, which a proxy variant always gives (`https://BOARD_HOST`): an app's vendor reaches the board from the internet and keeps its tokens there. On plain http the hub refuses to start, but for `localhost`, `127.0.0.1` and `[::1]`, for a trial on one's own computer, which no vendor's servers can reach. Each person then finds Settings, Apps with access, with the address to give their app and a button that copies it, the apps they let in, and "Remove access" for each; a session that acts for a page account does not. Both settings are in [The hub's settings](#the-hubs-settings).

**Where an app may send a person back.** `MCP_REDIRECT_HOSTS` lists the hosts an app's sign-in may return to, matched exactly, on https; the default, `claude.ai,claude.com,chatgpt.com`, covers Claude and ChatGPT. An entry may carry a path, `host/path`: then an address on that host must have that path or lie below it, in whole segments (`/r/abc` admits `/r/abc` and `/r/abc/x`, not `/r/abcd`, and no dot segment steps out of it). `loopback` adds apps on the person's own computer (any port on `localhost`, `127.0.0.1` or `[::1]`), `*` any https host. An app that asks for another address is refused, and the log says which (`oauth.redirect-host-refused host=<host>`, with `path=<path>` on a host you listed with paths only): add an entry only for an app you know. Every entry you add is one more place a link could send a person's consent to.

**Gemini** returns to Google's relay host, `oauth-redirect.googleusercontent.com`, which passes the code on to whichever Google project the address's path names (`/r/<project>`). That host is not in the default, so Gemini needs its entry added by you, best with the path of the project Gemini's registration names, such as `oauth-redirect.googleusercontent.com/r/<project>` (one entry for each of its return addresses; the log names a refused one with its path). The bare host admits every address on it, so any Google project, anybody's, could register here and get a person's consent sent to it, while the consent page shows only that host. Nobody has tried Gemini with this hub yet.

**Behind a CDN or WAF.** Caddy and Traefik as set up here need no change. A CDN or WAF in front must let the vendors' servers reach `/api/mcp`, `/api/oauth/*` and `/.well-known/oauth-*` (Anthropic's calls come from `160.79.104.0/21` and `153.61.216.0/21`, by [its own list](https://platform.claude.com/docs/en/api/ip-addresses)): a bot challenge on those paths breaks the sign-in and every call. A tool call that waits for the assistant holds its request open for at most 55 seconds, under Cloudflare's cut of an idle request at 100 seconds. A workspace that sleeps is woken inside that time; when it is not awake by then, the call answers `workspace_waking`, nothing is kept of the message, and the app tries again.

**Your privacy notice.** With `MCP=on`, what an app reads goes to its vendor, whom the person chose: tile data, Today, routines and the assistant's answers, and the data of tiles **others shared with that person**, with the names and handles of other people (who changed a tile, who shares a tile). Say so in your privacy notice, and that the hub cannot see or limit what a vendor does with it.

**Per app.** Claude has been connected to a running hub and got its tools (December 2026); the other real apps have not been tried. The rest of each row is what the vendor's documentation said on 2026-12-19, and the hub's tests play the flows of Claude, ChatGPT and Gemini without a browser.

| App | How a person adds it | Its limits | With this hub |
|---|---|---|---|
| Claude | As a custom connector (Claude's word for it; on this board a connector is the box at home), with the address `https://BOARD_HOST/api/mcp`, on claude.ai on the web or in the desktop app, on every plan; then it is there in Claude's phone apps too | About 150,000 characters per tool result and 240 seconds per call | Connects: a metadata document or a registration without a secret, return address `https://claude.ai/api/mcp/auth_callback` |
| ChatGPT | On chatgpt.com on the web only, with the same address | Changes only on Business, Enterprise and Edu; with Pro it reads only | Expected to work: its metadata document `https://chatgpt.com/oauth/client.json`, return address `https://chatgpt.com/connector_platform_oauth_redirect` |
| Gemini | As a custom Connected App, with the same address | Today only for personal Google accounts in the US, in English | Untested, and only once you add its entry to `MCP_REDIRECT_HOSTS` (above). Expected to work then, with one open point: Google's documentation does not say whether Gemini registers with a secret. With one, its refresh token stays the same, as Google needs; without one, the hub would rotate it, and Google's link would break at the second refresh |
| Grok | As a custom connector at grok.com/connectors | How its sign-in works is not documented | Untested. Its return host is not in the default: when the log names it, add it to `MCP_REDIRECT_HOSTS` |
| GitHub Copilot | Not in its chat on github.com, which takes no server of one's own. Its CLI and its editors' extensions take one, returning to the person's own computer or `vscode.dev` | — | Not a target: it works only once you add `loopback` or `vscode.dev`, and was never tried |
| Claude Code, added by a person on their own computer | With the same address | — | Only with `loopback` in `MCP_REDIRECT_HOSTS`. The board's own Claude Code runs in a workspace deny the hub's address, so a board added to the person's Claude account is not among their tools |

The app opens the board's consent page, `https://BOARD_HOST/oauth/authorize`, where the person signs in if they are not, gives their password again (an account without one confirms through its provider), and chooses the rights.

**What is tested, and what is not.** The hub's tests cover the documents, registration, the consent page and its refusals, tokens, refresh and revocation, the endpoint in both generations of the MCP protocol, every tool, and the rights, with a stand-in for each of the three vendors' flows; a browser test covers the consent page and Settings. Not covered by a test: any real vendor's app, any CDN or WAF in front, and Claude Code's deny list with a signed-in account. A "Check" run, Codex and the other CLIs have only the hub's own rule against one of the board's own runs that reaches the board through the person's vendor account, where it is added as an app ([`docs/operator-guide.md`](operator-guide.md#apps-with-access)).

**What the log shows.** `oauth.redirect-host-refused host=<host>` for a return host not in the list; `oauth.reuse grant=<id>` when a used refresh token came again and the grant ended. Never a token, a code or a secret.

**Switching it off.** Set `MCP=off` (or take it out) and run `scripts/up --no-build`. The endpoint, the documents and the consent page are gone, and the apps people let in stop working.

### Sharing with other servers

A person can share a tile with somebody on another Tilee server, by their full address such as `mira@mira.example`. That person can look at it on their own board and change nothing, and either side ends it with one press. What the servers say to each other, how they know each other and who may take part is in [Between servers](between-servers.md).

**Switching it on.** Set `SERVERS=on` in `.env` and run `scripts/up --no-build`. It needs `PUBLIC_ORIGIN` on https with a name, which a proxy variant always gives, and other servers must reach it from the internet: a board that only your home network or a VPN reaches can neither offer a tile nor take one. The people on the server then type a full address where they type a handle, and find what others offer them under "Shared with me".

**Before you do**, settle on the server's name. `BOARD_HOST` is the name by which other servers know this one and its people: after a change of name it is another server to them, and what was shared under the old name no longer reaches them.

**What it opens.** Two addresses at `BOARD_HOST`, which every proxy variant here passes on as it is: `/.well-known/tilee-server` and `/api/servers/inbox`. A CDN or WAF in front must let both through without a challenge, and must change neither the body nor the headers `Content-Digest`, `Signature-Input` and `Signature`. The hub itself goes to the other servers on https, and once a day to GitHub for the list of official releases.

**Official or unproven.** A server with an image from a release counts as official to the others for a year after that release; one that built its image itself is marked "unproven" there, and both can share. A hub built from code you changed says so (`BUILD_SOURCE`) and cannot take part ([Official builds](#official-builds)). It works as before for its own people, and tells them so when they want to share with somebody elsewhere.

**Your privacy notice.** What a person shares this way is copied to the other server, together with their name and full address, and whoever runs that server can read it. Say so, and that ending a share does not take back what was seen.

**Looking after it**, with the admin CLI:

```sh
docker exec board-hub tilee-hub admin servers                       # who is known, and how each stands
docker exec board-hub tilee-hub admin servers block bad.example     # every share with it ends, and it is not heard
docker exec board-hub tilee-hub admin servers trust mira.example    # take the new key it shows, after asking its operator
```

A server that shows another key than before is in doubt, and nothing is exchanged with it. Often its operator lost the old key; it can also be somebody else at the same name. Ask them, not through Tilee, for the key's id that `servers` shows on their side, compare it, and only then say `trust`.

**The key** of this server is `server-key` in the hub's data, and `scripts/backup` has it. Without it, every server that knows this one would be in doubt about it. If somebody else may have it, `servers new-key` makes another that the old one vouches for: restart the hub after it (`docker restart board-hub`), and make a backup, since an older one brings the old key back.

**What the log shows.** `docker logs board-hub 2>&1 | grep '^servers\.'`: messages that could not be sent or read, never what was in them.

**Switching it off.** Set `SERVERS=off` (or take it out) and run `scripts/up --no-build`. Both addresses are gone, tiles from other servers leave the boards, and other servers show theirs for up to seven days more. Nothing is deleted, and everything goes on when you switch it on again. To end the shares for good, block the servers first, wait a minute until they have been told, and then switch it off.

### Finding widgets by meaning

Before the builder makes a new tile, it asks whether one of the person's own tiles or the gallery's already does it (`bin/board library search`). On its own the hub answers by words. With the embedding service it answers by meaning: a small model on this server, Google's EmbeddingGemma 2 (Apache 2.0, text only), turns every published tile and every request into a vector, and the hub compares them. What only has the words of a request comes after what means the same, because a single word often means too little to come close to a tile. The gallery's search field finds tiles the same way for whoever is signed in. Nothing leaves the server for this.

**Switching it on.**

```sh
# .env: COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/embed.yaml
docker build -f docker/embed.Dockerfile -t board-embed:latest .    # once, and after a change of docker/embed/ or crates/embed/
scripts/up --no-build
```

The build downloads the model's files from Hugging Face (about 350 MB, no account), checks each against its SHA-256 in `docker/embed/model.json`, and fails when the model's vectors for a fixed example differ from the reference. The running container fetches nothing. `docker logs board-embed` says `ready` a few seconds after the start; until then, searches are by words alone. The hub then embeds every published tile of every account in the background (about a second per tile) and every new or changed tile after each commit; an account's searches are by words alone until all its tiles are embedded. `docker logs board-hub | grep index.` shows retries when the service does not answer; they never delay or break an upload.

**What it costs**, measured on 2 processors of an AMD EPYC with AVX2: the image takes about 445 MB on disk. The service holds about 240 MB of memory, and for a batch of long texts, with what the system keeps of its files, up to about 1 GB. A search takes about 40 ms, a part of a tile as the hub sends it about 1 second. `docker logs board-embed` shows the time of each request on your server.

| Setting (read only with `compose/embed.yaml`) | What it does | When not set |
|---|---|---|
| `EMBED_MEMORY` | The service's memory limit, as Docker writes it | `3g` |
| `EMBED_CPUS` | How many processors it may use (`2`, `1.5`); a search takes longer with fewer | `2` |
| `EMBED_BACKEND` | `model`. `hash` (vectors from the words, without the model) is for the tests; the hub embeds everything again after a switch | `model` |

The hub's `EMBED_URL` is set by `compose/embed.yaml` (`http://board-embed:8080`) and never written into `.env`; without it the hub searches by words.

**What is reachable.** The service runs as its own user with a read-only root file system, no capabilities and `no-new-privileges`, publishes no port, and its log holds counts and times, never a text. Its network `board-embed` is internal (no way out of the server) and holds only the hub and the service.

**Switching it off.** Take `compose/embed.yaml` out of `COMPOSE_FILE`, run `scripts/up --no-build`, then `docker rm -f board-embed && docker network rm board-embed`, and if you like `docker image rm board-embed:latest`. The hub keeps the vectors it made (about 3 KB per part of a tile in `hub.sqlite`) and uses them again when the service comes back with the same model.

### Speaking to Tilee

With the speech service a chat has a microphone beside its field: somebody speaks to the assistant or the builder, a pause sends what they said, and the answer is read to them. What they say becomes words on this server, by a small model, Moondream's Parakeet Ultra (CC BY 4.0), which knows 25 European languages and hears by itself which one is spoken. It works with every AI, because the AI gets the words like any typed message.

**Where the voice goes.** From the page to the hub and from there to the service, phrase by phrase, and nowhere else. Neither keeps the sound, and neither writes it or its words into a log. What is quiet never leaves the device. The words are then a message in the chat, which goes to the person's AI like any other. The answer is read by a voice of the device itself; a voice that a browser's maker speaks on its own servers is not used, and a device without a voice of its own reads nothing aloud.

**Switching it on.**

```sh
# .env: COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/speech.yaml
docker build -f docker/speech.Dockerfile -t board-speech:latest .    # once, and after a change of docker/speech/
scripts/up --no-build
```

The build downloads the model's files from Hugging Face (about 670 MB, no account), checks each against its SHA-256 in `docker/speech/model.json`, and fails when the model does not understand a spoken example. The running container fetches nothing. `docker logs board-speech` says `ready` a few seconds after the start; until then, and whenever the service does not answer, the chat says that the server can't hear and one types. Browsers give a page the microphone only over `https://`, or on the computer that the hub runs on.

**What it costs**, measured on 2 processors of an AMD EPYC with AVX2: the image takes about 900 MB on disk. The service holds about 780 MB of memory, of which 630 MB are the model's file, which the system may drop and read again when memory is short; while it listens to the longest phrase it is up to about 1.1 GB. A sentence of 4 seconds takes about half a second, the longest phrase (28 seconds) about 3. Of 150 recordings each of the public test set [FLEURS](https://huggingface.co/datasets/google/fleurs), it got 5.5 % of the words wrong in German and 5.4 % in English, a number written in another way than expected counted as wrong. The service listens to one phrase after the other. `docker logs board-speech` shows the time of each on your server.

| Setting (read only with `compose/speech.yaml`) | What it does | When not set |
|---|---|---|
| `SPEECH_MEMORY` | The service's memory limit, as Docker writes it | `2g` |
| `SPEECH_CPUS` | How many processors it may use (`2`, `1.5`); words take longer with fewer | `2` |
| `SPEECH_BACKEND` | `model`. `length` (says how long a sound was, without the model) is for the tests | `model` |

The hub's `SPEECH_URL` is set by `compose/speech.yaml` (`http://board-speech:8080`) and never written into `.env`; without it no chat has a microphone. An account may send 150 seconds of speech a minute.

**What is reachable.** The service runs as its own user with a read-only root file system, no capabilities and `no-new-privileges`, publishes no port, and its log holds lengths and times, never a word. Its network `board-speech` is internal (no way out of the server) and holds only the hub and the service.

**Switching it off.** Take `compose/speech.yaml` out of `COMPOSE_FILE`, run `scripts/up --no-build`, then `docker rm -f board-speech && docker network rm board-speech`, and if you like `docker image rm board-speech:latest`.

### The server's own AI

A server can have an AI of its own, with one model or several that the builder, the assistant, the routines and the plain chat work with, each for everyone on it or for the accounts you choose. On the page it is called "Server AI". Nobody needs a subscription for it and nobody signs in to it. Whoever may use one of its models is not asked which AI they use: this one answers them from the start. The page tells them where the model is and who could read along, and they connect an AI of their own beside it in Settings, Your AI, if they like. In the workspaces OpenCode works with it. A model is in one of four places, and a server can have some of each:

- **on a computer at home**, a PC with a graphics card or a Mac, which an administrator connects on the page with one line for its terminal. This needs no change to the server, and is what follows first;
- [**at the company that makes it**](#paid-models), paid with your key from OpenRouter, which an administrator adds on the page too;
- [**on the server itself**](#the-model-on-the-server-itself), when it has a graphics card;
- [**on another machine that the server reaches**](#the-model-on-another-machine-that-the-server-reaches), with a program of your choice.

**What to expect of it.** An open model that fits one graphics card is good at the assistant's job, and slow at building tiles. One with 30 billion parameters on a card with 16 GB passed all 63 runs of 21 tasks from daily use, 27 of them the builder's ([the measurements](../eval/REPORT-2026-12-30.md)). On such a card (a Radeon RX 9070 XT) the assistant took 6 to 48 seconds for a short answer, and the builder mostly 4 to 10 minutes to build a tile or to change one. The first answer after a pause takes some 30 seconds, as the model is loaded and the conversation read again. Without a graphics card it works, but nobody would want to wait for it: a model with 4 billion parameters took five minutes for one short answer on 4 processors, as an agent is told some 15,000 tokens before the first word of a person.

**A computer at home.** In Settings, Admin, Server AI, choose "Add a model" and "Connect a computer". The page then shows one line, for Windows or for a Mac and Linux. Paste it into a terminal of that computer. It fetches a small program, `tilee-ai`, which

1. looks at the graphics card and picks the best model of its list that fits (`tilee-ai models` shows the list; `--model <name>` takes another one);
2. fetches [llama.cpp](https://github.com/ggml-org/llama.cpp) and the model, 3 to 16 GB, checks both against the checksums it was built with, and goes on where it was when the network breaks off;
3. starts the model, connects to the server, and asks whether it is to start by itself whenever you sign in to that computer. If so, it goes on without that window from then on: in the background on a Mac and on Linux, in a small window of its own on Windows. Started by hand again, it comes back into the terminal and shows what it does.

The page shows how far it is. Then the model is there for whoever connected it, and for the accounts or for everyone that an administrator lets use it. Each computer gives one model, and you connect as many computers as you like.

**A model that the computer has already.** With "It has one already" the line ends with `--mine`, and `tilee-ai` fetches nothing. It looks for [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) with its server switched on, [vLLM](https://docs.vllm.ai) and llama.cpp's server at the addresses that they have when nobody chose others (ports 11434, 1234, 8000 and 8080 of that computer), asks which of their models is to answer (`--model <name>` says it beforehand), and passes on what the server asks. Three things to know:

- **The model has to call tools and to read at least 32,768 tokens at once.** Most of these programs give a conversation much less unless they are told otherwise, Ollama 4,096 on a card with less than 24 GB, and leave out silently what does not fit. So `tilee-ai` asks a first question, looks how much there really is, and says how to raise it where it is too little.
- **The program stays yours.** `tilee-ai` neither starts nor stops nor changes it, and `tilee-ai remove` leaves it and its models alone. While it does not run, the server's AI is not there; once it runs again, it goes on by itself.
- **Ollama's cloud models are left out**, since what people write would go to Ollama's own computers.

| Memory of the graphics card | Of a Mac with an M chip | The model it picks |
|---|---|---|
| 24 GB | 32 GB | Muse Glimmer 1.5 30B with 4 bits |
| 16 GB | 24 GB | The same with 3 bits, which is the one measured above |
| 10 or 12 GB | 16 GB | Qwen3.5 9B |
| 8 GB | | Qwen3.5 4B |

- **It is there while that computer is awake and the program runs.** A computer that goes to sleep takes its model with it, and the program does not keep it awake: set that in the computer's own settings. A chat then says that the computer is switched off, asleep or not connected, and it goes on by itself once the computer is back.
- **When nobody has asked for 15 minutes, the graphics card is free again**, for a game for example (with `--mine`, when your own program lets go of it). The next question loads the model again first, which takes some seconds.
- **Nothing at home is opened.** The program calls the server over https and asks for questions; nobody can call it. The model that it fetched listens on that computer alone. No port, no tunnel and no fixed address is needed.
- **Whoever has that computer can read what is asked**, and could answer something else: that is every conversation with this model, with what the agent read for it. Connect a computer of somebody whom everyone who uses the model trusts. The program itself keeps none of it.
- **The code in the line** works once and for an hour. The program changes it for a key of its own, which it keeps in its folder. "Disconnect" on the page ends that key at once. With a new line the same computer connects again, for the same people if it was not disconnected before.
- **What it leaves on the computer** is one folder (`%LOCALAPPDATA%\Tilee AI`, `~/Library/Application Support/Tilee AI` or `~/.local/share/tilee-ai`; `TILEE_AI_FOLDER` names another place) and the entry by which it starts. `tilee-ai remove` deletes both.
- **For a program that sets it up** in place of a person there are `tilee-ai looks` (what the graphics card can carry, as JSON on its last line; the lines before say what it is doing) and `tilee-ai serves` (whether it runs), and `--in-background`, which connects without a question and goes on without a window. Tilee Server uses them.
- **On Linux** it needs the card's driver for Vulkan: `libvulkan1` with `mesa-vulkan-drivers` for AMD and Intel, and NVIDIA's own driver for an NVIDIA card.
- **Workspaces need OpenCode** in their image, as every image built here has it. One from before that gets it with the next [update](#updating).

#### Paid models

In Settings, Admin, Server AI, choose "Add a model" and "Paid, with a key". You type a key that you made at [openrouter.ai](https://openrouter.ai) once, choose a model, and say how many dollars each person may spend on it in a month. The list has the models that can call tools and read at least 32,768 tokens at once, with what they cost.

- **You pay for everybody.** So a paid model is there for nobody until you give it to people or to everyone. The limit counts for each account and each model, from 1 to 1,000 whole dollars, and begins anew with each month (UTC). Beside each person stands what they have spent. Whoever has used it up reads that, with the day from which the model answers again, and can go on with another one. OpenRouter lets you set a limit for the whole key as well, which holds whatever happens here.
- **What is counted** is the cost that OpenRouter names with each answer. An answer may be as long as what is left pays for, and an account has one answer of a model at a time, so nobody spends more than their limit by asking for much at once. Where an answer breaks off before its cost is known, the hub counts a cautious guess.
- **What people write goes to OpenRouter and to the company that makes the model**, or another one that runs it. The page says so to everyone who may use it. Name both in your privacy notice.
- **Their terms are between you and them.** OpenRouter allows a program of your own to serve your people, whose use you answer for, no selling of access, and adults only ([its terms](https://openrouter.ai/terms), read in December 2026). So give a paid model to no child. A company whose model you choose may have terms of its own.
- **The key** is kept encrypted, goes to `https://openrouter.ai` and nowhere else, and no page shows it again. "Use another key from OpenRouter" replaces it, and with the last paid model it is deleted.
- **The hub's container needs to reach** `openrouter.ai`. `docker logs board-hub 2>&1 | grep model.provider` says why it did not.

#### The model on the server itself

The program that has the model is llama.cpp's server, in a container of its own.

1. **Download a model**, a file in the GGUF format that can call tools, such as from Hugging Face. It has to fit the card's memory with room to spare for what the model keeps of a conversation, which differs from one model to the next: the one above needed 1 GB beside its file of 12.3 GB, at 49,152 tokens. What does not fit is worked out by the processors, which is much slower. Read its licence, and compare the checksum with the one on the file's page:

   ```sh
   mkdir -p models
   curl -fL -o models/model.gguf https://huggingface.co/<owner>/<repository>/resolve/main/<file>.gguf
   sha256sum models/model.gguf
   chmod 755 models && chmod 644 models/model.gguf    # the program runs as a user of its own
   ```

   `tilee-ai fetch --model <name>` does the same for a model of its list, with the checksum compared, and says on its last line where the file is (in the folder that `TILEE_AI_FOLDER` names).

2. **Name it in `.env`** and start:

   ```sh
   # .env:
   #   COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/model.yaml:compose/model.nvidia.yaml
   #   MODEL_FILE=model.gguf
   #   MODEL_NAME=qwen3.5:32b      # what people read on the page
   scripts/up
   ```

The last compose file is for the graphics card; leave it out to use the processors.

| Graphics card | Compose file | What the server needs |
|---|---|---|
| NVIDIA | `compose/model.nvidia.yaml` | NVIDIA's driver and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html). The image is 2.7 GB to download |
| AMD, Intel | `compose/model.vulkan.yaml` | The driver that Linux itself has, and `MODEL_CARD_GROUP` in `.env`: the number of the group that may use the card, which `getent group render \| cut -d: -f3` prints |

These two files have not been tried on such a card yet. The measurements above were made with the same program on an AMD card, outside a container. `docker logs board-model` says after each answer how many tokens a second the model read and wrote, by which you see whether the card does the work: that AMD card read about 250 and wrote about 35, 4 processors with the small model 16 and 5.

`scripts/up` does not wait for the model, which may take minutes to load. Until it is there, and whenever it does not answer, a chat with it says that the server's AI is not there at the moment; the hub and everything else work as always.

| Setting | What it does | When not set |
|---|---|---|
| `MODEL_NAME` | The name of the model on the page, which the hub also gives to the program at `MODEL_URL`: letters, digits and `. _ : -`, with at most two `/`. In the chat with it, a model with `muse` or `gpt-oss` in its name is asked to think little or much, as it cannot be asked not to; every other one is told whether to think | needed with a model |
| `MODEL_CONTEXT` | How many tokens the model reads at once, a conversation with all that was read and done in it. At least 32768; more takes more of the card's memory | `65536` |
| `MODEL_AT_ONCE` | How many answers it gives at once; the others wait. Two at once take the memory of two conversations and are each slower | `1` |
| `MODEL_BESIDE` | How many short chat questions it answers beside those, so that nobody waits for a long answer to end. The program needs a place for each. `compose/model.yaml` sets it to 1 and gives the program that place; write it into `.env` only for a model on another machine | `0` |
| `MODEL_URL` | Where the program is that has the model. `compose/model.yaml` sets it (`http://board-model:8080`); write it into `.env` only for a model on another machine | none: a computer may be connected on the page |

These are read only with `compose/model.yaml`:

| Setting | What it does | When not set |
|---|---|---|
| `MODEL_FILE` | The name of the model's file; of a model in several files, the first | needed |
| `MODEL_FOLDER` | The folder that it is in | `./models` |
| `MODEL_MEMORY` | The memory limit of the program, as Docker writes it. It keeps up to 4 GB of conversations at hand, on a card too. Without a card the model is in it as well: one with a file of 2.7 GB took 8.4 GB with 65536 tokens | `16g` |
| `MODEL_CPUS` | How many processors it may use, a whole number. Without a card, more make it faster | `2` |

**The plain chat.** Whoever may use a model of the server also has a page that only talks with it, at `/chat` behind the server's address: like other chat apps, with conversations, and without the board. Whoever may use several models chooses one for each conversation. There is nothing to set. New accounts are shown both addresses at their first visit, and the board has the chat in the account menu. A server can also be [just the chat](#just-the-chat).

**Who may use which model.** An administrator (`ADMINS`) says it for each model in Settings, Admin, Server AI: "Everyone here", or "People you choose", by name or handle. A model that you set up in `.env`, or with Tilee Server, begins with everyone, one of a computer that was connected on the page with whoever connected it, and a paid one with nobody. A change counts at once, also for a run that is going. Each person sees the models that they may use, chooses one for the builder, the assistant and the routines in Settings, Your AI, and has the first of the list until then: the one on the server, then those on computers, then the paid ones. Where a model that somebody chose is taken from them, nothing else answers in its place until they choose again, so that nobody's words go where they did not send them. For the builder and the assistant an account needs a workspace, on this server or on its person's own computer; for the plain chat it needs none.

**What a model is called.** People read a model's own name, such as "Qwen4 35B". In Settings, Admin, Server AI, an administrator can give each one another name, such as "Family AI", and everybody reads that instead, wherever they choose the model or hear of it. They choose it by that name with `/model` in the chat, too. Administrators still see which model it is, and everybody where it runs, or for a paid one the company that makes it. The name stays when the computer behind it gets another model.

**How it is shared.** A model gives one answer after the other, or as many at once as `MODEL_AT_ONCE` says. When more is asked, this is the order:

- **A short question in the plain chat does not wait for a long answer.** It is answered beside it, both a little slower for that while. Short is a conversation that takes up to a sixth of what the model reads at once: with 65536 tokens about 32,000 letters, some 15 pages. Where the long one leaves no room for it, it waits like the others.
- **What a person waits for comes before what goes on by itself.** The plain chat and the assistant go before the next step of the builder or a routine. A step that has waited for two minutes goes before whatever came after it, so that a tile is done even on a busy evening.
- **One account gets one answer of a model at a time**, and one to a short question beside it. It has at most 6 requests here at once. So whoever asks for much waits for themselves, and not everybody for them.

Whoever waits reads how many people are before them, in both chats, and never who. A computer that was connected on the page does all of this by itself, if it runs the model with `tilee-ai` or with vLLM; in Ollama, LM Studio and a llama.cpp of one's own, where nobody can say how many places there are, one answer follows the other. A paid model answers everybody at once.

#### The model on another machine that the server reaches

Any program that answers as OpenAI's chat completions do can have the model: llama.cpp's server, vLLM, Ollama. Leave `compose/model.yaml` out, and write into `.env` where it is, as the hub's container reaches it, and what that program calls the model:

```sh
# .env:
#   MODEL_URL=http://10.8.0.7:8080     # no path; the hub adds /v1/chat/completions
#   MODEL_NAME=qwen3.5:32b
#   MODEL_CONTEXT=65536                # what the program there gives one conversation
```

What people write goes over that way, and http hides none of it: use https, or a VPN such as WireGuard between the two machines, and never a port that is open to the internet. When the program asks for a key, put it into the file `model-key` next to `compose.yaml`, as [the relay's password](#mail) is put into its file (`chown 1000`, `chmod 600`), and add `compose/model-key.yaml`, which mounts it and sets the hub's `MODEL_KEY_FILE`. After a new key, `docker restart board-hub`.

#### What is reachable, and what is kept

No workspace reaches the model's program. On the server it is on the network `board-model`, which is internal (no way out of the server) and holds only the hub and the program. A run asks the hub, with a key that was made for this run and ends with it. The program runs as its own user with no capabilities and `no-new-privileges`, publishes no port, and sees its folder read-only. The hub keeps nothing of what is asked and answered and writes none of it into its log, and neither does the log of llama.cpp's server as it is set here. When something is wrong with the model, `docker logs board-hub 2>&1 | grep model.failed` says what, and `docker logs board-model` often why.

**Switching it off.** Disconnect the computer on the page, or remove the paid model there. Or take the model's compose files out of `COMPOSE_FILE` (and `MODEL_URL` out of `.env`), run `scripts/up`, then `docker rm -f board-model && docker network rm board-model`. Whoever used it chooses another AI in the settings; what they wrote and built stays.

### Metrics for Prometheus

The hub can give a [Prometheus](https://prometheus.io) its numbers: how late its own work runs and how long the storage takes, open streams, connected runners, waiting triggers, boards held in memory, its answers by status, refusals by a limit, workspaces by sleep state, and the process's memory and age, all named `tilee_…`. Counts and times only: nothing names an account, a person, a tile, a path or an address. They are what `load` in the admin CLI shows, as a time series. Each counter starts at 0 when the hub starts.

They are served on a listener of their own, never on the board's or the tiles' address. **The one supported way** to let a Prometheus container read them is `compose/metrics.yaml`: the hub joins the internal network `board-metrics` with a fixed address (`METRICS_ADDRESS`, `192.168.241.14` in `METRICS_NETWORK_SUBNET`, `192.168.241.0/28`) and listens there alone, on `METRICS_PORT` (`9464`), and every request needs the token. Never set `METRICS_HOST=0.0.0.0`: the hub's container is on every workspace's network, so the listener would be reachable from every workspace. With `METRICS_PORT` alone and without the file, the hub listens on 127.0.0.1 inside its own container, which no other container reaches. No port of it is ever published.

**The token file.** Put a token of 32 to 512 printable characters without spaces into `metrics-token` next to `compose.yaml`; your Prometheus reads the same file:

```sh
( umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > metrics-token )
sudo chown 1000 metrics-token     # the hub's user in its container; skip if `id -u` prints 1000
ls -l metrics-token               # -rw------- 1 1000 …
```

It is mounted read-only into the hub at `/run/secrets/metrics-token` (`METRICS_TOKEN_FILE`, set by `compose/metrics.yaml`). The hub reads it at its start and keeps only its SHA-256, so a new token needs `scripts/up --no-build`. While the file is missing, Compose refuses to start the hub; an unreadable or empty one stops the hub's start, and a token in the environment (`METRICS_TOKEN`) does too. A request without `Authorization: Bearer <the token>` is answered 401 with no body.

**Switching it on.**

```sh
# .env: COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/metrics.yaml
scripts/up --no-build
docker run --rm --network board-metrics curlimages/curl -s -o /dev/null -w '%{http_code}\n' http://192.168.241.14:9464/metrics   # 401
```

**Your Prometheus** joins the network from its own Compose project and sends the token from the same file:

```yaml
# Prometheus's compose file (its own project)
services:
  prometheus:
    networks: [default, board-metrics]
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - /path/to/this/repository/metrics-token:/etc/prometheus/metrics-token:ro
networks:
  board-metrics:
    external: true

# prometheus.yml
scrape_configs:
  - job_name: tilee-hub
    scrape_interval: 15s
    authorization:
      credentials_file: /etc/prometheus/metrics-token
    static_configs:
      - targets: ['192.168.241.14:9464']
```

Join nothing else to `board-metrics`: whatever is on it can try the listener. Its subnet is not checked against your server's routes: if your own network or a VPN uses `192.168.241.0/28`, set `METRICS_NETWORK_SUBNET` to a free private block (`10.250.250.0/28`) and `METRICS_ADDRESS` to an address near its top (`10.250.250.14`), then `docker compose down` and `scripts/up --no-build`.

A scrape reads only memory. The workspaces' sleep states are read from the database every 10 seconds, so they can be up to 10 seconds old.

**Switching it off.** Take `compose/metrics.yaml` out of `COMPOSE_FILE`, run `scripts/up --no-build`, and remove the network once your Prometheus has left it: `docker network rm board-metrics`.

### What happens on the server, for a monitoring program

The numbers above say how much happens; the events say what: accounts, sign-ins, shares, other servers, and runs that ended, each as a fixed word with the account under a made-up name, and never what is in a tile or a message. A program of your own can read them to draw charts, raise an alarm or notice misuse. [`compose/events.yaml`](../compose/events.yaml) switches this on beside `compose/metrics.yaml`, with a token of its own in the file `events-token` (`EVENTS_TOKEN_FILE`). **[What happens on a server](events.md)** lists every event and field, and says how to switch it on, read it and switch it off.

### A site at a host name of its own

A public site of an account (`sites/<name>/` in its workspace, with its tile on the account's page) is at `https://WIDGET_HOST/sites/<handle>/<name>/`. It can also answer at a host name of its own, such as the address of a site that used to be served elsewhere: the hub then answers that host with that site alone, at the root of the host, under the same policy, and only while the site is public; otherwise the host answers 404. Two steps, in this order:

1. **The hub's side**, which says which host shows which site:

   ```sh
   docker exec board-hub tilee-hub admin site-host ann notes notes.example.org
   docker exec board-hub tilee-hub admin site-host                        # lists them
   docker exec board-hub tilee-hub admin site-host --remove notes.example.org
   ```

   The command writes `site-hosts.json` into the hub's data; the running hub reads it again within a second. The board's and the tiles' host names are refused.

2. **The proxy's side**, which brings the host's requests to the hub's port 4401 with the original `Host` header. Behind Traefik, add `compose/sites.yaml` to `COMPOSE_FILE` and set `SITE_HOSTS_RULE` in `.env` (``Host(`notes.example.org`)``, several joined with `||`), then `scripts/up`; its router has the same source range and `Strict-Transport-Security` header as the hub's two; with `compose/traefik.acme.yaml`, uncomment the `certresolver` line in `compose/sites.yaml`. With Caddy, add a block per host to `docker/Caddyfile` and run `scripts/up`:

   ```
   notes.example.org {
   	header Strict-Transport-Security "max-age=31536000"
   	reverse_proxy hub:4401
   }
   ```

   The host's DNS record points at this server (or at Cloudflare in front of it). The site is served with `Cache-Control: no-cache`, so Cloudflare keeps no copy.

Check with `curl -sI https://notes.example.org/`: `200`, with a `Content-Security-Policy` that ends in `sandbox allow-scripts …` and names `https://notes.example.org/` as the only source.

### Galleries of tile ideas

The page's gallery shows the starters that come with the product, ideas in words, the tiles and the looks that people on this server shared, and tile ideas and looks from galleries. A gallery is a folder served over HTTPS: its `index.json`, its ideas in `tiles/<name>/`, and `looks.json` if it has looks. Every build carries a copy of the product's own gallery (`gallery/shared`; [`gallery/README.md`](../gallery/README.md) says where it comes from), so a hub that never reaches the internet has those too.

`GALLERIES` ([The hub's settings](#the-hubs-settings)) names the galleries the hub follows: `product`, and the https addresses of other galleries (the folder where their `index.json` is). An address with a name and password, a query or a fragment, one that is not https, a gallery named twice and more than 8 stop the hub's start. With `PRODUCT_GALLERY_URL` set, `product` also fetches the published product gallery, and a fetched idea of a higher version replaces the build's. The hub fetches each gallery with an address 1 minute after its start and every 6 hours, only from public addresses, following no redirect, within fixed bounds, and judges every idea and every look before it lists it. The hub's container needs to reach the internet for this.

```sh
docker exec board-hub tilee-hub admin galleries              # each gallery's last fetch, and every idea and look that failed
docker exec board-hub tilee-hub admin galleries fetch        # fetch now
docker exec board-hub tilee-hub admin galleries hide <gallery>    # or show; product, or its id as listed
docker exec board-hub tilee-hub admin library remove gi_<gallery>_<name>   # hide one idea; library restore brings it back
docker exec board-hub tilee-hub admin library remove gl_<gallery>_<name>   # hide one look; a board that wears it keeps it
```

What is hidden stays hidden across fetches and updates. People share an idea of their own from a tile they offered to the server's library: with a GitHub App of the server's own installed on the gallery's repository, the last step of "Copies for others" in the tile's Share dialog proposes it here, and an administrator sends it ([Proposing tiles to the gallery](#proposing-tiles-to-the-gallery)). A look of their own goes the same way, from "Share this look…" in the settings. Without the App, the page offers no way to the gallery for everyone, and a tile or a look goes no further than this server.

### Proposing tiles to the gallery

Most people have no account at GitHub, where the product's gallery lives. With a GitHub App of its own, installed on the gallery's repository alone, the server proposes their tiles for them: the last step of "Copies for others" in a tile's Share dialog ends in "Suggest it for everyone", which keeps the tile's folder on the server exactly as the person's offer holds it. Nothing of it leaves the server then: the server only reads at the gallery which version is there, so that this one is the next, and tells the person when theirs takes the place of a version that came another way. In Settings, Suggested for everyone, an administrator ([`ADMINS`](#the-hubs-settings)) sees each proposal with its preview and its files, sends it to the gallery or declines it with a sentence for the person, and merges a sent one. Once a pull request is merged, by the administrator or at the gallery, the server removes the branch it made for it. A send judges the tile again with the gallery's rules of now and makes one branch, one commit and one pull request through GitHub's API, as the App (`<its name>[bot]` is author and committer): the commit puts exactly the tile's files at `tiles/<name>/` and touches no other path. The pull request names the person as `Proposed by <handle> on <this server's host>`, their handle as plain text, never with an `@`, and nothing else of them; their consent says so before they propose. At most 5 proposals of an account and 200 on the server wait at once. A look is proposed, shown to the administrator and sent like a tile: its pull request adds one file, `looks/<name>.json`, which the server writes itself from the checked values, and its text lists the colours, those that a board shows in another shade, and the contrast they reach.

**The App.** An App is GitHub's own form of a technical identity; no second user account is needed. Signed in as the gallery's owner, under Settings, Developer settings, GitHub Apps, "New GitHub App":

- a name (it acts as `<name>[bot]`) and any homepage address, for example this server's;
- "Webhook": not active (untick "Active"); no callback, no setup address;
- "Repository permissions": "Contents: Read and write" and "Pull requests: Read and write", nothing else ("Metadata: Read-only" comes with them); no organisation or account permissions, no events;
- "Where can this GitHub App be installed?": "Only on this account".

After "Create GitHub App", note its "App ID" (a number), and under "Private keys" "Generate a private key": the browser downloads a `.pem` file. Then "Install App", on the gallery's owner, "Only select repositories", the gallery's repository alone.

**The key file.** The key speaks for the App, so it, the tokens the hub makes with it and the hour-long tokens GitHub gives for it are never in `.env`, an environment, a log, an answer, the hub's data or its backup, and never reach a workspace or a browser. Copy the downloaded file next to `compose.yaml` as `gallery-app-key.pem`, over SSH, and delete the download:

```sh
scp ~/Downloads/<name>.*.private-key.pem server:/path/to/this/repository/gallery-app-key.pem   # from your machine
chmod 600 gallery-app-key.pem      # on the server
sudo chown 1000 gallery-app-key.pem   # the hub's user in its container; skip if `id -u` prints 1000
ls -l gallery-app-key.pem          # -rw------- 1 1000 …
```

It is mounted read-only into the hub at `/run/secrets/gallery-app-key.pem` (`GALLERY_APP_KEY_FILE`, set by `compose/gallery.yaml`); the App's id goes into `.env` as `GALLERY_APP_ID`. With the key the hub signs a short token (a JWT, ten minutes at most), asks GitHub for the App's installation on the repository and for an installation token limited to that repository, contents and pull requests. That token lives an hour; the hub keeps it in memory only and asks for a new one five minutes before it ends, or when GitHub refuses it. It reads the key when it signs, so a new key needs no restart; it talks to `api.github.com` only, in the `Authorization` header, following no redirect. While the file is missing, Compose refuses to start the hub; without `GALLERY_APP_ID`, or when the hub's user cannot read the file, or it holds no RSA private key, the hub refuses to start and its log says which, never the key. A key or token in the environment (`GALLERY_APP_KEY`, `GALLERY_TOKEN`, `GITHUB_TOKEN`) also stops the start. `GALLERY_API_URL` is for the tests; a server never sets it. A key that leaked is deleted under "Private keys" in the App's settings after a new one is in the file.

**The repository.** The product's gallery, unless `GALLERY_PROPOSE_REPOSITORY` in `.env` names another as `<owner>/<name>`, for a server that keeps a gallery of its own.

**Switching it on.** Set `GALLERY_APP_ID` in `.env`, add `compose/gallery.yaml` to `COMPOSE_FILE` and run `scripts/up --no-build`. `docker exec board-hub tilee-hub admin galleries` then says the repository, the App's id, the name it acts under once GitHub said it, whether it works, and the proposals by state; the list in Settings, Suggested for everyone says it too. The log has `gallery.proposed`, `gallery.proposal-sent <id> pull <n>`, `gallery.proposal-not-sent <id> <kind> <status>`, `gallery.proposal-replaced <old> <new>` (a new version took the place of a proposal that had not ended), `gallery.proposal-replaced-closed <id>` or `gallery.proposal-not-closed <id> <kind>` (its pull request closed at the gallery after the new one was sent, or not), `gallery.account-failed <kind> <status>`, never a key or token.

**Switching it off.** Take `compose/gallery.yaml` out of `COMPOSE_FILE` and run `scripts/up --no-build`: the Share dialog then ends at this server's gallery, and the proposals stay stored until the file is back. Uninstall the App on GitHub, or delete its key there, when you no longer use it.

## Workspaces

A workspace is one person's container. On a server you make it with `scripts/add-workspace`, or the provisioner makes it ([The provisioner](#the-provisioner)). A person may also run theirs on their own computer ([A workspace on your own computer](#a-workspace-on-your-own-computer)). What its users can and cannot reach is in [`docs/operator-guide.md`](operator-guide.md#inside-a-workspace). Every workspace runs under Docker's default runtime, `runc`, with which the image's separations are tested: the start program's checks of its own rights, the separate users, and the packet filter by which the assistant's commands reach no network.

### Making, replacing and removing one

| Command | What it does |
|---|---|
| `scripts/add-workspace ann` | Makes Ann's workspace: its network, four volumes (repo, homes, database, file space), a workspace token, and the container with its limits. A short-lived container, `board-prep-ann`, prepares the volumes first and puts the token into the runner's own file. The container mounts two sub-folders of the volumes once more on their own, the repo's `memory/` (the assistant's notes) at `/workspace/memory` and the file space's `kept/` (the kept originals) at `/files/kept`, so that nobody in the workspace can rename, remove or replace them; preparing makes both before the container is made. Once the workspace has started, the script marks it in the hub as running with separate users ([The mark of separate users](#the-mark-of-separate-users)) |
| `scripts/add-workspace ann --recreate` | Replaces the container, for example with a new image. It stops the old one first and waits up to 30 seconds, so that its database shuts down cleanly (a job that runs then is cut off and reported as failed); a container that does not stop in time is removed all the same, and its database recovers at the next start. The volumes stay, a missing one is made, the token is renewed, the network stays. For a workspace the provisioner made, add `--managed main`, or the new container loses the provisioner's label. For every workspace at once use `scripts/update-workspaces` ([Updating](#updating)) |
| `scripts/remove-workspace ann` | Stops the container (its database shuts down cleanly), removes it and its network, and revokes the token. The volumes stay unless you add `--delete-volumes`, which asks first and dumps the database into `~/board-removed/` (`BOARD_REMOVED_DIR`) before its volume goes. The file space is deleted without a copy: run `scripts/backup <folder> --files` first if it holds anything to keep |
| `scripts/ws ann` | A shell in Ann's workspace as the user `work`, in `/workspace`: the repo and git, no sign-in. `scripts/ws ann git log --oneline` runs one command. `--as <user>` opens it as another user of the workspace ([Signing in to an agent](#signing-in-to-an-agent); `runner`, `quiet`, `script`, `job` to look at what they reach; `--as db psql` is the database as its administrator, for repairs only; `--as root` is root with the container's rights) |
| `scripts/ws ann --drop-empty-database` | Removes the database's files when it holds nothing the workspace made; refuses otherwise, and while a tile declares the database. Nothing does this by itself |
| `docker logs board-ws-ann` | The runner's log, one line per event |

Settings of `scripts/add-workspace`, from the environment:

| Setting | What it does | When not set |
|---|---|---|
| `BOARD_WS_MEMORY`, `BOARD_WS_CPUS`, `BOARD_WS_PIDS` | The container's memory (and no swap beyond it), processors (never more than the computer has) and processes | `2g`, `2`, `1024` |
| `BOARD_WS_ALLOWANCE` | The allowance for the file space and the database together (`500m`, `20g`, or bytes). The runner keeps it; it is not a limit of the file system: Docker volumes have no size of their own and share the host's disk with every container's `/tmp`. Give Docker's data folder a file system of its own to keep the host safe | `8g` |
| `BOARD_WS_SUBNETS`, `BOARD_WS_SUBNET_SIZE` | The range a new workspace's network takes its subnet from, and the size of each ([The workspaces' networks](#the-workspaces-networks)) | `10.84.0.0/16`, `28` |
| `BOARD_WORKSPACE_IMAGE` | The workspace image | `board-workspace:latest` |

Every workspace's container has the host name `workspace`, whoever made it: Docker tells the hub a container's host name, so it must never be a name a person chose. A shell of `scripts/ws` therefore says `work@workspace`; the container's name says whose it is. For the same reason new accounts cannot take the handles `hub`, `embed`, `provisioner`, `workspace`, `board` and `traefik`.

Projects that a person's builder brought into the workspace live in the container itself, not in a volume: a workspace made again fetches them again from the hub's record.

### The workspaces' networks

Every workspace has a Docker network of its own, `board-ws-<handle>`, which the hub joins as `hub`. `scripts/add-workspace` gives a new one the first free subnet of `BOARD_WS_SUBNET_SIZE` (`28`: 14 addresses, of which the network uses three) inside `BOARD_WS_SUBNETS` (`10.84.0.0/16`, room for 4,096 networks); free means that it overlaps no Docker network on the machine. The product's other networks (`board-hub-net`, `board-embed` and the like) come from Docker's own pools.

- **The range must be free on this machine.** Before it makes a network, `scripts/add-workspace` reads the machine's routes (`ip -4 route`) and refuses, with exit code 2 and the routes it found, a range that overlaps one that is not Docker's own: a workspace's network must never shadow the server's own network or a VPN. The provisioner, which has no network, cannot read the routes; `scripts/start-provisioner` (run by `scripts/up`) checks its range on the host at every start and does not start it on an overlapping one, so run `scripts/up` after adding a route or a VPN. On a Mac with Docker Desktop the check is left out, and the scripts say so. When a range is refused, choose another private range and set it both for your own runs (`BOARD_WS_SUBNETS=10.90.0.0/16 scripts/add-workspace ann`) and for the provisioner (`PROVISION_SUBNETS` in `.env`, then `scripts/up`).
- **A workspace keeps its network** through `--recreate` and `scripts/update-workspaces`. `docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' board-ws-ann` shows where it is.
- **The number of workspaces** is bounded by memory (`PROVISION_MEMORY_BUDGET`) and by the hub: its container has one network interface per workspace, and `scripts/up` connects them one after another at every start, so a hub update takes a moment longer per workspace.

### Programs that people install themselves

The published workspace image has OpenCode alone. Whether Claude Code, Codex, GitHub Copilot CLI, Grok Build or the Antigravity CLI runs in somebody's workspace is that person's decision. In Settings, Your AI, or at the first visit, the person presses "Install", and the runner of their workspace fetches the program from where its vendor has it for everybody, in the version this release was tested with. It installs only what has exactly the size and SHA-512 checksum written in `crates/runner/src/agents/programs.rs`, and changes nothing in it. Afterwards the person signs in with their own account, as with every agent.

| Program | Fetched from | To download | On the disk |
|---|---|---|---|
| Claude Code | `registry.npmjs.org` | 170 MB | 370 MB |
| Codex | `registry.npmjs.org` | 175 MB | 450 MB |
| GitHub Copilot CLI | `registry.npmjs.org` | 165 MB | 570 MB |
| Grok Build | `storage.googleapis.com` | 325 MB | 720 MB |
| Antigravity CLI | `storage.googleapis.com` | 105 MB | 280 MB |

- **Where it is.** In the workspace's container (`/opt/board/programs`), once for each person who installs it. It is not in any volume, and in no backup.
- **After an update.** `scripts/update-workspaces` replaces the container, so the runner fetches the program again by itself. That takes a minute or so, in which chats with it wait; the sign-in stays. `docker exec board-hub tilee-hub admin agents ann` says `being-installed` meanwhile.
- **What it needs.** The workspace must reach the program's host in the table over HTTPS.
- **Two unpack themselves.** Grok Build and GitHub Copilot CLI have most of themselves packed inside, and unpack it at their first start. Each does that once as its own user, and the runner takes over only what has the recorded checksum, so that nobody in the workspace can change what the program runs.
- **Taking it out.** "Sign out and remove" among the details of Settings, Your AI signs out first and then removes the program.
- **The vendors' terms** apply, to the person and to you: the page links to them before anything is fetched. Everybody signs in with an account of their own; one subscription is not for the whole family. Anthropic's page [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) says what holds for a product or service in which Claude Code runs; read it if you run a server for others.

An image that you build yourself has all of them in it, as before. `offer` for `WITH_CLAUDE`, `WITH_CODEX`, `WITH_COPILOT`, `WITH_GROK` or `WITH_ANTIGRAVITY` (`--build-arg WITH_CLAUDE=offer`, or the same name in `.env.workspace` for a workspace on your own computer) leaves that one to each person instead, and `0` leaves it out.

### Signing in to an agent

Each person signs in to their own agent through the vendor's own sign-in: the CLI prints a link or a code, and the person finishes on the vendor's site. Each CLI runs as a Unix user of its own and keeps its sign-in in that user's home, in the volume `board-ws-<handle>-home`, which survives image updates and is not in the backups `scripts/backup` makes. Two ways:

- **In the page** (Settings, Your AI, "Connect"): the runner starts the CLI's own sign-in and the page shows the link, with its host written large; for some CLIs the person pastes back the code the vendor's page shows, which the browser encrypts for the workspace so that the hub cannot read it. A link to a host that is not the vendor's is never shown. A sign-in ends by itself after 10 minutes.
- **In a terminal**, as that CLI's user, with none of the product's software between the CLI and the vendor: `scripts/ws <handle> --as <user> <command>`. Use it for CLIs without a page sign-in, for anything the page cannot do (an API key, `claude setup-token`), and when the page's sign-in fails. Always sign in as the CLI's own user: a sign-in made as another user lands in that user's home, where the CLI does not find it.

| CLI (user) | In the page | In a terminal | Notes |
|---|---|---|---|
| Claude Code (`claude`) | Link, then the pasted code | `scripts/ws ann --as claude claude auth login`; for unattended runs `claude setup-token` | The connectors of the person's Claude account (calendar, mail and the like) reach Claude Code only with the normal sign-in, not with `setup-token` or an API key; connect them, and set their tools to "always allow" for routines, at claude.ai. The person's own MCP servers do not load in a workspace |
| Codex (`codex`) | Link and a one-time code to enter at OpenAI | `scripts/ws ann --as codex codex login --device-auth` | Sign-in by device code must first be turned on in the ChatGPT account's security settings |
| GitHub Copilot CLI (`copilot`) | GitHub's device page and a code | `scripts/ws ann --as copilot copilot login --device-code` | The CLI asks whether to keep the sign-in as a plain file (the container has no keychain); the page answers yes, in a terminal answer `y`. A sign-out removes the file, which also resets the CLI's other state; it does not revoke the sign-in at GitHub (Settings, Applications) |
| Antigravity CLI (`agy`) | Google's link, then the pasted code | `scripts/ws ann --as agy agy acp --login` | Its sign-in is one file, `~/.gemini/antigravity-cli/antigravity-oauth-token`. While it is signed in, Settings and `/model` suggest the models `agy models` lists for the account (asked as `agy`, at most every 10 minutes, never while the agent is paused, its time is up or a run of it is going). A model whose name ends in a thinking level (`-low`, `-medium`, `-high`, `-xhigh`, `-max`) together with another thinking level is refused by agy; when the account's list has that model at two levels or more, the run uses the name without the ending and the chat says so |
| Grok Build (`grok`) | A link on cursor.com, without a code: Grok's sign-in goes through Cursor, and the page may say Cursor | `scripts/ws ann --as grok grok login --device-auth`, and on its menu choose "Sign in with Grok" | The image's requirements file makes the program offer that menu (`sign_in_chooser`); the page chooses Grok's row by itself. Its sign-in is one file, `~/.grok/auth.json` (its user guide; not yet seen after a real sign-in). Its runtime (about 390 MB) is in the image, `/opt/grok/runtime`, unpacked once at build and root's: nothing of it goes into the home volume, and the home program removes a `~/.grok/runtime` it finds (the program would otherwise unpack into it, and leave each earlier version's beside the next). An API key in `XAI_API_KEY` on the container is not supported: it would reach every user of the workspace |
| OpenCode (`opencode`) | On the page: the person chooses a provider and pastes their key for it, which their browser encrypts for their workspace. API keys only, no subscription | `scripts/ws ann --as opencode opencode auth login`; on [the ready server](#the-ready-server) the command `ai ann` | A model is always `provider/model`. It also works with [an open model of the server's own](#the-servers-own-ai), as an AI of its own beside this one, for which nobody signs in |

The users of Claude Code, Codex, GitHub Copilot CLI, the Antigravity CLI, Grok Build and OpenCode have no shell (Grok Build's may run `/bin/sh` alone, which it starts its background service with): name the command on the same line, as above. The runner checks each CLI's version and sign-in state at its start, after every sign-in or sign-out, and every hour, without using any of the person's allowance, and reports it to the hub; `docker exec board-hub tilee-hub admin agents ann` prints the last report.

In the page a person can also limit how long an agent stays signed in, and pause it. A sign-out removes the sign-in from the workspace but does not end the session at the vendor: [`docs/operator-guide.md`, "Sign-ins and secrets"](operator-guide.md#sign-ins-and-secrets) says what that means when a sign-in may have leaked.

### The mark of separate users

Secrets, Connect, "Check", the database, jobs and uploads are offered for a workspace on the server only when two things say it runs with separate users: your mark in the hub's database, and its runner's last report. The report alone counts for nothing, since in a workspace without separate users an agent could send it itself. `scripts/add-workspace` sets the mark once the workspace has started; `separate-users ann off` takes it away.

```sh
docker exec board-hub tilee-hub admin separate-users            # the marked workspaces
docker exec board-hub tilee-hub admin separate-users ann on     # or off; an open page follows within seconds
```

Mark by hand only a workspace you know runs with separate users: `docker exec board-ws-ann ps -eo user,args` shows `runner` as the first process and each CLI under its own user. A workspace on its person's own computer needs no mark: there its runner's own report counts, once made since the account's newest workspace token.

### A workspace on your own computer

A person with an account on a hub whose `WORKSPACE_MODE` is `byo` or `hybrid` can run their workspace on their own computer instead of the server: the same container, with the same users kept apart, started by Docker Compose from `compose.workspace.yaml`, connected to the hub by outgoing HTTPS only. Nothing else runs a workspace: the runner refuses to start outside the image, because everything it starts (an agent, a tile's script, a tile someone else made) would run as the person, with their files, keys and sign-ins in reach. It needs Docker Engine 26 or later and Docker Compose 2.26 or later (the first that mounts a sub-path of a volume), on 64-bit Linux or Docker Desktop, x86-64 or arm64 ([What it needs](../README.md#what-it-needs)).

1. **Get the token** in the page: Settings, Your AI, "Run it on your own computer". The page calls it a key, and shows it once.
2. **Get this repository**, and in its folder save the token in the file `workspace-token`, readable only by you. Never put it on a command line, where the shell's history and other users' `ps` would see it:

   ```sh
   umask 077; cat > workspace-token      # paste the token, Enter, then Ctrl-D
   ```

3. **Build and start**, with your hub's address (`https://`; plain `http://` only to a hub on this computer, such as `http://host.docker.internal:4400`):

   ```sh
   BOARD_HUB_URL=https://board.example.org docker compose -f compose.workspace.yaml up -d --build
   ```

   This builds the image here from `docker/workspace.Dockerfile` as `tilee-workspace:local` (`TILEE_WORKSPACE_IMAGE` names another); it is never pulled from a registry. Every agent CLI is built in, OpenCode too; `WITH_<CLI>=0` leaves one out, and `WITH_AGENTS=0` leaves them all out (a `WITH_<CLI>=1` beside it builds that one in): a smaller image, which builds faster and suits a workspace that only runs its tiles' scripts. With any agent comes a browser without a window, about 350 MB, in which a builder looks at the tile that it makes (`bin/board see`); `WITH_BROWSER=0` leaves it out. The settings can live in `.env.workspace` (start with `--env-file .env.workspace`; `.env.workspace.example` lists them); it holds no secret.
4. **Stop** with `docker compose -f compose.workspace.yaml stop`, start again with `… up -d`. `down` removes the containers and keeps the four volumes (the repository, the agents' homes and sign-ins, the database, the file space); `down -v` deletes them.
5. **Sign in an agent** in the page, or in a terminal, always in that CLI's home: `docker compose -f compose.workspace.yaml exec --user <the CLI's user> --workdir /home/<the CLI's user> workspace <its command>` (the users and commands are in [Signing in to an agent](#signing-in-to-an-agent)), for OpenCode `docker compose -f compose.workspace.yaml exec --user opencode --workdir /home/opencode workspace opencode auth login`. Never in `/workspace`: a CLI started there may take files of the repository for its own settings, and any builder's run can write them. A terminal without `--workdir` starts in `/`.
6. **A new token** (Settings, Your AI, "Replace key"): write it into `workspace-token` and run `up -d` again; the preparing container puts it in place before the workspace starts.
7. **Updating**: `git pull`, then `up -d --build`. Compose makes the workspace's container again when the image or its part of `compose.workspace.yaml` changed, after the preparing container has run again. The runner and the hub need not be of one release: a newer runner's agent that the hub does not know is left out, and a request an older runner does not know is refused with a sentence in the page.

How it compares with a workspace on the server (`e2e/scripts/compose.test.ts` compares the two):

| | Server (`scripts/add-workspace`) | Own computer (`compose.workspace.yaml`) |
|---|---|---|
| Preparing the volumes | `board-prep-<handle>`: no network, root with four capabilities, the token on standard input | `workspace-prep`: the same, the token from the file `workspace-token`, never in an environment |
| Rights, limits, stop | Three capabilities, given up at once; `no-new-privileges`; `BOARD_WS_*` limits; 30 seconds to stop | The same |
| Token | Only in the runner's own file in the home volume | The same |
| Ports, folders | None published; named volumes only; no Docker socket | The same |
| Network | Its own: reaches the hub and the internet, no other workspace | Its own, apart from the computer's other containers; it reaches what the computer reaches, the home network included, but no device of a private network such as Tailscale (`100.64.0.0/10`) except the hub |
| Mark of separate users | Yours ([above](#the-mark-of-separate-users)) | The runner's own report |
| Sleeping | When the provisioner made it and sleeping is on | Never: the page says it is offline while it does not run |

`tools/own-machine-check [image]`, run from the repository's root on a machine with Docker, builds the image as the compose file does, starts the project once with a made-up token and a hub address nobody answers, and prints what it made: no token in any environment, the token in the runner's file, the limits, rights, network and working folder. It refuses to run while a `workspace-token` file is there, and removes what it made.

A model on a machine of one's own (Ollama, LM Studio) is not reachable from the workspace's network as it comes. The hub can have it for all its workspaces: [The server's own AI](#the-servers-own-ai).

### A connector at home

A tile whose `widget.json` names a connector (`"runsAt": "home"`) has its refresh script run on a computer in the person's home network, such as a Raspberry Pi or a NAS, never in the workspace: there it can read a device that only the home network reaches. The connector is the workspace's image without agent programs, started from `compose.connector.yaml` (`board-start --connector`), connected to the hub by outgoing HTTPS only. It runs only the tiles the person said yes to, each at the files they saw, each as a user of its own (`home1` to `home4`) whose processes reach exactly the addresses the person gave for its places and nothing else, no name lookup and no internet either. It holds no repository, agent, database or file space.

1. **Get the token** in the page: Settings, Connectors, "New connector" (a name such as `home`, the one the tiles name in `runsAt`). It is shown once.
2. **Get this repository** on that computer, and in its folder save the token in the file `connector-token`, readable only by you, never on a command line:

   ```sh
   umask 077; cat > connector-token      # paste the token, Enter, then Ctrl-D
   ```

3. **Build and start**, with your hub's address. Every command with this file needs the address, also `logs` and `stop`, so set it once in the terminal:

   ```sh
   export BOARD_HUB_URL=https://board.example.org
   docker compose -f compose.connector.yaml up -d --build
   ```

   This builds the workspace's image here without agent programs (each `WITH_<CLI>` build argument at 0) as `tilee-connector:local` (`TILEE_CONNECTOR_IMAGE` names another); it is never pulled from a registry. A workspace on the same computer keeps its own image, `tilee-workspace:local`, with its agents.
4. **See that it is connected**: `docker compose -f compose.connector.yaml logs -f connector` shows `packet-filter` (the start program set the filter), then `connector.connected` and `connector.tiles` with the tiles it runs; the page shows the connector online. A tile the person says yes to, or one whose addresses change, ends the runner with `connector.restart` (code 75) and Docker starts the container again with the new filter, in a second or two.
5. **Stop** with `docker compose -f compose.connector.yaml stop`; `down` removes the containers and keeps the volume `connector-home` (the token, the connector's secrets and their key); `down -v` deletes it, and the secrets must then be entered again.
6. **A new token**: write it into `connector-token` and run `up -d` again. **Updating**: `git pull`, then `up -d --build`.

What it needs:

- **Docker** Engine 26 or later with Compose 2.26 or later, on 64-bit Linux, x86-64 or arm64 (on a Raspberry Pi: [On a Raspberry Pi](#on-a-raspberry-pi)).
- **NET_ADMIN and the nftables modules.** The container gets NET_ADMIN (with SETUID and SETGID; its start program gives them up), and the computer's kernel needs the modules `nf_tables`, `nf_conntrack`, `nft_ct`, `nft_reject` and `nft_reject_inet` (Raspberry Pi OS and Debian have them; `sudo modprobe nf_tables` loads one by hand). Without them the connector refuses to start, and its log names them: no tile runs without its filter.
- **Memory.** 512 MB, no swap beyond it, one processor and 256 processes (`BOARD_CONNECTOR_MEMORY`, `BOARD_CONNECTOR_CPUS`, `BOARD_CONNECTOR_PIDS`); enough for four tiles' scripts on a Pi with 1 or 2 GB. On a Raspberry Pi the memory controller must be switched on (`cgroup_enable=memory`, [On a Raspberry Pi](#on-a-raspberry-pi)): until then Compose warns as it creates the container and starts it without its limit, as for [a workspace on your own computer](#when-docker-cannot-limit-memory). That is told, not refused: it is your own computer.
- **Python packages** come as wheels only, at the exact versions the tile's `requirements.txt` names, installed as the image's user `work`, which reaches the internet but not the home ranges.

The filter, seen from outside the container (the container's own `nft` needs NET_ADMIN, which its processes gave up):

```sh
sudo nsenter -t "$(docker inspect -f '{{.State.Pid}}' tilee-connector-connector-1)" -n nft list table inet board-home
```

### Moving a workspace to another server

`scripts/export-workspace` writes one workspace as one archive file, and `scripts/import-workspace` puts such an archive down as an account's workspace. Only you run them; nothing in the page does.

```sh
scripts/export-workspace ann ann.archive                      # repo, file space, database, the account's rows of the hub
scripts/export-workspace ann ann.archive --encrypt            # the homes too, encrypted with a passphrase it asks for
scripts/export-workspace ann ann.archive --encrypt --with-logins   # the agents' sign-ins too
scripts/import-workspace ann.archive --as ann --check-only    # every check, no change
scripts/import-workspace ann.archive --as ann [--replace]     # shows what it is, asks for the handle, then imports
scripts/import-workspace --aside                              # what earlier imports kept aside
```

- **The export** stops the workspace while it reads (a sleeping one is taken as it lies) and starts it again; `--live` lets it run on, and the archive says so. Meanwhile the hub keeps the workspace from being started, stopped or updated. Without `--encrypt` the archive holds no home at all: no secret value, no token, no sign-in. With it, the archive is encrypted with `age` (`age -d` opens it without these scripts); the passphrase is asked for at the terminal, never taken from an argument, the environment or a file. Parts are put together in `~/.board-archive` (`BOARD_ARCHIVE_STAGING`).
- **The import** checks the whole archive as hostile before anything changes, shows what it is and what the target is, and asks for the target's handle every time. An archive this server made of this very account is a restore: everything comes back except a list's member whose handle is another person's account by now (one made after the member was added), and the script names each such member. Any other is a move or a copy: nothing that names other people or opens the account to others comes along, and the script lists each. What `--replace` replaces is kept aside in volumes `board-aside-<handle>-*` until the new workspace runs, and put back when it does not. For a workspace of the provisioner's add `--managed main`.
- Neither works for an account whose board the hub keeps, or whose workspace is on its person's own computer.

### When Docker cannot limit memory

Where the kernel's memory controller is off (Raspberry Pi OS's kernels, for one: [On a Raspberry Pi](#on-a-raspberry-pi)), `docker info` shows `WARNING: No memory limit support`, and Docker starts a container without its memory limit, with a warning only: `Your kernel does not support memory limit capabilities or the cgroup is not mounted. Limitation discarded.` A workspace could then take all of the machine's memory, and the provisioner's `PROVISION_MEMORY_BUDGET` would count limits that do not hold. So:

- `scripts/add-workspace` refuses, before anything changes, and with it `--recreate`, `scripts/update-workspaces` and `scripts/import-workspace`. `BOARD_WS_MEMORY=0 scripts/add-workspace <handle>` starts a workspace without a memory limit, knowingly: for your own on your own machine, never for other people's. `scripts/update-workspaces` keeps such a workspace without one (its list says `memory none`).
- `scripts/start-provisioner` does not start the provisioner, and each create of a provisioner that runs already is refused the same way; the job fails with the reason.
- A workspace on your own computer (`compose.workspace.yaml`) starts all the same, without its limit: Compose shows Docker's warning as it creates the container, and `tools/own-machine-check` says so.

Switch the memory controller on and reboot (on a Raspberry Pi as above); `docker info` then shows no such warning.

### When the database does not start

`docker logs board-ws-ann | grep -E '^db |db\.'` shows the database server's own lines and the reason. The workspace starts without its database then: tiles' queries answer `unavailable` with the reason, and `bin/board db` tells the agent. Common causes:

- `No space left on device`: the host's disk is full (volumes have no size of their own). Make room, then `docker restart board-ws-ann`.
- `there is no database volume`: the container was started without its volume. `scripts/add-workspace ann --recreate` makes and prepares it.
- `holds files but no PG_VERSION`, `invalid checkpoint record`, `could not read` a file: the volume is damaged. Keep a copy (`docker run --rm --user 0 -v board-ws-ann-db:/v:ro -v /srv/rescue:/out board-workspace:latest tar -czf /out/db.tar.gz -C /v .`), then put back the last dump ([Restoring](#restoring)).
- `was made by PostgreSQL <n>, this image has <m>`: see [A major upgrade](#a-major-upgrade).

A workspace has no database until something first needs one (a tile that declares it, the builder's `bin/board db`, or `scripts/restore-database`); until then its log says `db.state state=absent`, which is no fault.

### When a workspace does not reach the hub

The container runs, but the board shows "Your AI can't reach the server", and the administrators' notice and mail (`no_connect`) say the same. The hub waits three minutes for a new workspace and tries once more before it gives up. Two commands show what the workspace sees:

```sh
docker logs board-ws-ann | grep connect
docker exec board-ws-ann curl -sS -m 5 http://hub:4400/api/health
```

A timeout is most often a firewall on this machine. Its rules about forwarded traffic can also apply between two containers of one Docker network, and the hub and the workspace are such two ([The workspaces' networks](#the-workspaces-networks)). Look for `DROP` and `REJECT` in iptables' chains `FORWARD` and `DOCKER-USER`, and for a chain of nftables with `hook forward` and `policy drop`: `sudo iptables -S FORWARD`, `sudo iptables -S DOCKER-USER` and `sudo nft list ruleset` show them. Allow what goes from 10.84.0.0/16 to 10.84.0.0/16 there, or whatever range `BOARD_WS_SUBNETS` names.

Reloading a firewall can also delete Docker's own rules. `sudo systemctl restart docker` puts them back.

Then press "Try again" at the notice, or in the settings under "Accounts".

## The provisioner

With the provisioner, the workspace of a person who accepts an invitation is made without you: the hub asks the provisioner, a small program in its own container `board-provisioner`, which runs `scripts/add-workspace` for it. It also stops and starts workspaces that sleep. Without it you make each workspace with `scripts/add-workspace`.

It holds the Docker socket, so whoever controls it is root on this server. It is built narrow for that reason: it takes only a job's kind, a handle and a token from the hub, everything else comes from its settings and the scripts, and it has no network. Its removals stay off unless you switch them on (`PROVISION_REMOVE=on`). The hub asks for one when an account whose workspace the server made is deleted ([Deleting an account](#deleting-an-account)); while they are off, that workspace waits for you in the administrators' list instead.

### Switching it on

It needs a workspace image built from the same commit as its own, because it starts workspaces with its own copy of `scripts/`.

```sh
git pull
docker build -f docker/workspace.Dockerfile -t board-workspace .
# in .env: PROVISIONER_SOCKET=/run/board-provision/hub.sock, and any of the settings below
scripts/up
docker exec board-provisioner board-provisioner status
```

`scripts/up` starts the hub with the setting (it then also listens on that socket, in the volume `board-provision`) and then `scripts/start-provisioner`, which builds `board-provisioner:latest` from `docker/provisioner.Dockerfile`, makes the provisioner's token once, starts the container, and waits until it says `The provisioner is connected to the hub.` Without the buildx plugin, build it with `docker build -f docker/provisioner.Dockerfile -t board-provisioner .` and run `scripts/up --no-build`.

Workspaces you made by hand stay as they are: the provisioner counts them toward its ceiling and its memory budget, and never replaces or removes them. An account whose handle is one of the reserved names (`hub`, `embed`, `provisioner`, `workspace`, `board`, `traefik`) gets no workspace from the provisioner (`invalid_job`): make that one with `scripts/add-workspace`.

### How it runs

- The container `board-provisioner` (image `board-provisioner:latest`) restarts unless stopped and has 120 seconds to stop, so that a job that runs can end; while it stops, no job starts.
- No network. It reaches the hub only through the hub's socket `/run/board-provision/hub.sock` in the volume `board-provision`, which only the hub and the provisioner mount.
- The Docker socket, through its group. Every capability is dropped, `no-new-privileges` is on, the root file system is read-only; at most 512 MB of memory, 256 processes and one processor. It never pulls an image: a missing image fails the job (`image_missing`).
- Its state is in the volume `board-provisioner-state` (the day's counts, the jobs, pending deletions of volumes, adopted workspaces, the last 200 removals); never a token. When its state cannot be written (a full disk), it gives no job a place and deletes no volume until it can.
- Its token is the file `provisioner-token` in the volume `board-provisioner-token`, mounted read-only; never in an environment, an argument, a log or the state.
- Its log is at most 3 files of 10 MB; of the lines a hub can cause as often as it likes, at most 60 a minute are written.

### Its commands

All as `docker exec board-provisioner board-provisioner <command>`:

| Command | What it does |
|---|---|
| `status` | The connection to the hub; the jobs that run, wait or are held, and what each waits for; the day's counts; every workspace container, managed, made by hand or adopted; pending deletions of volumes; the last jobs, removals and deletions. When the provisioner does not answer, its stored state |
| `adopt <handle>` | Treats a workspace made by hand as managed, so that a removal may take it away. Rarely needed; it is of that container, and ends once the container is gone or replaced (adopt again after `--recreate`) |
| `release-ownership <handle>` | The other way: that workspace counts as made by hand again, and its pending deletion is cancelled |
| `keep <handle>` | Cancels the pending deletion of a removed workspace's volumes, also one under way; they stay until you delete them by hand |
| `release <job>` | Gives a held job a place as soon as one is free, past the day's limit and a pause, for that one place; never a removal while removals are off |
| `cancel <job>` | Ends a job that waits or is held, without running it; the hub is told it failed |
| `pause`, `resume` | Gives no job a place (waiting jobs are held; running ones go on), and gives places again |
| `allow-sleep <handle>`, `forbid-sleep <handle>` | Lets a workspace made by hand sleep, or keeps any workspace from sleeping ([Workspaces that sleep](#workspaces-that-sleep)) |

### Its settings

In `.env`, each optional; `scripts/start-provisioner` hands them to the container, and `scripts/up` applies a change. The provisioner checks every one at its start and does not run with a wrong one.

| Setting | What it does | When not set |
|---|---|---|
| `PROVISIONER_SOCKET` | Switches it on, for the hub and the provisioner both | off |
| `PROVISION_MACHINE` | This machine's name: the label `board.provisioned=<machine>` on what it makes, and the name of its token in the hub | `main` |
| `PROVISION_IMAGE` | The workspace image it starts; never pulled | `board-workspace:latest` |
| `PROVISION_MEMORY`, `PROVISION_CPUS`, `PROVISION_PIDS` | The limits of each workspace it makes (by hand, `scripts/add-workspace` defaults to `2g`) | `1536m`, `2`, `1024` |
| `PROVISION_ALLOWANCE` | The allowance for each workspace's file space and database | `8g` |
| `PROVISION_MAX_WORKSPACES` | How many workspace containers this machine holds, those made by hand included | `8` |
| `PROVISION_MEMORY_BUDGET` | What the memory limits of all workspace containers may come to together, those made by hand included. A new workspace that does not fit waits until another one sleeps or goes; while one waits, a workspace sleeps after 2 minutes without use, and `ADMIN_MAIL` hears of the first | `12g` |
| `PROVISION_CREATES_PER_DAY`, `PROVISION_REMOVES_PER_DAY` | No more creates or removals start within 24 hours; one beyond is held until the window allows it or you `release` it | `10`, `2` |
| `PROVISION_GRACE_DAYS` | How long the volumes of a removed workspace are kept before they are deleted | `7` |
| `PROVISION_SLEEP` | `on`: it stops and starts workspaces that sleep, only those it made or that you allowed with `allow-sleep`. `off`: every start and stop job is refused. Wake what sleeps (`wake` in the admin CLI) before you switch it off | `off` |
| `PROVISION_REMOVE` | `on`: it takes removals. `off`: every removal is refused, one already held is ended, and volumes waiting to be deleted wait | `off` |
| `PROVISION_SUBNETS`, `PROVISION_SUBNET_SIZE` | The range for new workspaces' networks, and the size of each ([The workspaces' networks](#the-workspaces-networks)); set the same as `BOARD_WS_SUBNETS` for your own runs of the script | `10.84.0.0/16`, `28` |

`PROVISION_ROUTES_CHECKED` is what `scripts/start-provisioner` tells the provisioner about its check of the routes at this start; never set it in `.env`.

### What it can and cannot do

- A create runs `scripts/add-workspace <handle> --token-stdin --managed <machine> --no-mark --no-wait --progress` with the limits above; everything it makes carries `board.provisioned=<machine>` (`PROVISION_MACHINE`). The hub sets the mark of separate users once the job ends well. A removal (only with removals on) runs `scripts/remove-workspace` on a workspace it made or you adopted: container and network go, and the four volumes are deleted `PROVISION_GRACE_DAYS` later unless you `keep` them. A create for a handle whose volumes wait to be deleted is refused (`exists_unmanaged`): a removal is an account's deletion, and only your `keep` gives them to a workspace again, after which the create can be queued anew (`provision <handle>` in the admin CLI).
- It never removes, replaces or reuses a container, network or volume that lacks its label, unless you adopted that workspace. It runs at most two jobs at once, one per handle and at most one of them a create.
- **What a compromised hub could make it do:** make workspaces up to the ceiling, at most `PROVISION_CREATES_PER_DAY` creates within any 24 hours; restart a managed workspace by a create for its handle; with sleeping on, stop and start workspaces it may ([below](#workspaces-that-sleep)); with removals on, remove at most `PROVISION_REMOVES_PER_DAY` workspaces within any 24 hours, whose volumes go after the grace days unless you `keep` them: look at `status` now and then. It cannot choose an image, a mount, a capability, a limit, a network or a command, nor start a workspace on the volumes of a removed one while they wait to be deleted.

### Workspaces that sleep

With `PROVISION_SLEEP=on` and `SLEEP_AFTER` above 0, a workspace's container stops while nothing needs it and starts again when something does. The hub decides: after `SLEEP_AFTER` minutes with no page of the account open, nothing running and nothing due, it asks the runner to get ready and then has the provisioner stop the container; a page of the account, a message, a job, a sign-in, a routine due, a refresh with `whileAsleep`, a tile's refresh window or a viewer's question the hub cannot answer from what it holds starts it again.

- A refresh window is hours of the day in which a tile's script runs every few minutes, for something that comes once a day at an unknown time (`"window": { "from": "05:00", "until": "10:00", "every": "5m" }` in its `refresh`, in the account's time zone). The workspace wakes when the window opens and stays awake until it closes or the script ends it for the day; staying awake costs its memory for those hours, where waking for each run would cost a start and a stop every few minutes, more than the provisioner's 6 stops an hour. The bounds are the same on every server, so that a tile works alike wherever it is taken: a window runs every 5 to 15 minutes, lasts at most 6 hours, and the windows of one workspace cover at most 8 hours of the day together; the hub's check refuses more. `hub admin sleep` says no while a window is open.

- A stop is `docker stop` with the container's own time to stop, so that its database shuts down cleanly; container, network and volumes stay. It is refused for a container that started less than 2 minutes ago and beyond 6 stops of one workspace an hour.
- A start is `docker start` of that container as it is. It is refused when the memory limits of the running workspaces would pass `PROVISION_MEMORY_BUDGET`; the hub then stops the workspace that has been without an open page the longest, and starts the other after it.
- Both act only on a workspace the provisioner made, or one you allowed with `board-provisioner allow-sleep <handle>`; `forbid-sleep <handle>` keeps a workspace running. The allowance belongs to the handle and holds across `--recreate`.
- A workspace on its person's own computer never sleeps.

```sh
docker exec board-hub tilee-hub admin workspaces          # each workspace's state, since when, why it last woke
docker exec board-hub tilee-hub admin sleep ann           # now, when nothing runs; --anyway for an account that switched sleeping off
docker exec board-hub tilee-hub admin wake ann            # waits up to 90 seconds for the runner
```

`status` of the provisioner says whether sleeping is on, which workspaces may sleep, and the last starts and stops; its log says `workspace.stopped` and `workspace.started`.

### Its log

`docker logs board-provisioner`, one line per event: `job.received`, `job.held`, `job.accepted`, `job.started`, `job.step`, `job.done` (with the code and the message the hub gets), `volumes.pending`, `volumes.deleted`, `volumes.kept`, `workspace.adoption-ended`, `workspace.not-looked-at` (Docker did not answer), `hub.connected`, `hub.disconnected`, `hub.token-refused`, `inventory.sent`, `state.save-failed`, `state.saved-again`, `log.limited`, `report.failed`, `report.dropped`, and `command` for each of yours. It names every job by its id, type and handle, and never a token.

### A new token, updating, switching it off

- **A new token**, for example after the hub's data came back from a backup or when its log says `hub.token-refused`: `scripts/start-provisioner --new-token`.
- **Updating**: `scripts/up` replaces its container with the image of the new commit. Build the workspace image of the same commit too and update the workspaces with `scripts/update-workspaces` ([Updating](#updating)), which keeps the provisioner's workspaces its own. A job cut off by the update is reported to the hub at the next start, and the hub tries it again.
- **Switching it off**: take `PROVISIONER_SOCKET` out of `.env` and run `scripts/up`. It removes `board-provisioner`, the hub no longer listens on the socket, and you make workspaces by hand again. The volumes `board-provisioner-state` and `board-provisioner-token` stay, and with them any pending deletion, which nothing carries out while it is off; `docker volume rm board-provisioner-state board-provisioner-token` removes them.

## Workspaces on other machines

Workspaces need far more memory than the hub, so a server that grows fills up with them first. They can then run on further machines, each with its own Docker. The hub, its data and the page stay where they are, and people notice nothing. A server with one machine needs none of this.

On each further machine two containers run: the provisioner, as on the hub's machine, and one end of the link, a small program that stands in for the hub there. It has the hub's name, `board-hub`, so the provisioner finds the hub's socket and the workspaces find `http://hub:4400` as they do beside the real one. It carries every connection, encrypted, to the link's other end, `board-link` beside the hub.

### Adding a machine

On the hub's machine, once:

1. Set `PROVISIONER_SOCKET` in `.env` ([The provisioner](#the-provisioner)), and add `compose/link.yaml` to `COMPOSE_FILE`.
2. Open port 4443 (TCP) for the other machines in the firewall. Behind Cloudflare or another proxy of web pages the page's name does not lead to this port: set `LINK_ADDRESS` to a name or address that reaches the machine itself, such as `link.example.org:4443`.
3. `scripts/up`

Then for each machine:

```sh
# on the hub's machine: prints the machine's code, once
scripts/machines add east

# on the other machine, in a copy of this repository at the same commit
docker build -f docker/workspace.Dockerfile -t board-workspace .
scripts/join-hub                       # asks for the code
```

The other machine needs what [a server for workspaces](#how-much-a-server-needs) needs, and no open port: it calls the hub. Its own `.env` holds the `PROVISION_…` settings for its workspaces ([Its settings](#its-settings)), such as `PROVISION_MAX_WORKSPACES`, `PROVISION_MEMORY_BUDGET` and `PROVISION_SLEEP`; the machine's name and the socket come from the code. `scripts/join-hub` waits until the provisioner has reached the hub, and `docker exec board-hub tilee-hub admin jobs` at the hub then lists the machine with its room.

**The code** is a secret: it holds the machine's key and its provisioner's token. Hand it over as you would a password. `scripts/machines add` for a machine that is in already makes a new one, and the earlier one stops working.

| Setting on the hub's machine | What it does | When not set |
|---|---|---|
| `LINK_ADDRESS` | Where the other machines call this hub, as `host:port` | the page's host with `LINK_PORT` |
| `LINK_PORT`, `LINK_BIND_ADDRESS` | The port the link is published on, and the address | `4443`, `0.0.0.0` |

### Which machine a workspace is on

A new workspace goes to the connected machine with the most room, by the provisioners' `PROVISION_MAX_WORKSPACES` and `PROVISION_MEMORY_BUDGET`. When that one has filled up meanwhile, the next one is asked. With `PROVISION_MAX_WORKSPACES=0` on the hub's machine, that machine makes no more. A workspace then stays on its machine: every later job of it goes there, and waits while that machine is away.

### Updating, removing, looking

- **Updating.** Update the hub's machine first, then on each other machine `git pull` and `scripts/join-hub`: it builds both images and starts them again as the same machine. The workspaces there run on and connect again within seconds. Then build the workspace image there and run `scripts/update-workspaces`, as on the hub's machine.
- **Single workspaces.** `scripts/add-workspace <handle> --recreate`, `scripts/remove-workspace` and `scripts/backup` work there too, for the workspaces on that machine. What they need from the hub they ask through the provisioner (`docker exec board-provisioner board-provisioner hub-admin <command>`), and the hub answers a machine only about the workspaces it had made there. So a new workspace comes from the hub, never from `scripts/add-workspace` on such a machine.
- **Backups.** Each machine backs up its own workspaces; the hub's data is backed up on the hub's machine.
- **Not on other machines yet:** `scripts/export-workspace` and `scripts/import-workspace`. An archive holds the account from the hub and the workspace's volumes, and the scripts need both on one machine.
- **Removing.** `scripts/machines remove east` cuts the machine off within two seconds, and its token ends. Its workspaces and their volumes stay on it, without a hub, and the hub keeps their jobs waiting. When the machine is gone for good, `docker exec board-hub tilee-hub admin forget-inventory east` ends that waiting, 15 minutes after the machine was last heard.
- **Leaving**, on the other machine: `scripts/join-hub --leave` removes the two containers and keeps the volumes and workspaces.
- **Looking.** `scripts/machines list` names the machines that are let in. `docker logs board-link` says when each one connects (`machine.connected`), and on the other machine `docker logs board-hub` says whether it reaches the hub (`hub.reached`, or `hub.away` with the reason).

What a machine that you add could do in the wrong hands is in [`docs/operator-guide.md`](operator-guide.md#networks).

## Day to day

### The admin CLI

`docker exec board-hub tilee-hub admin <command>` works on the hub's database directly, also while the hub is stopped. What a script needs (a link or a token) is the only thing on standard output; explanations go to standard error. Exit codes: 0 ok, 1 failed, 2 wrong use; `busy` and `sleep` say 3 for "in use".

| Command | What it does |
|---|---|
| `invite [--handle <handle> [--anew] [--take-listed]] [--note <text>]` | Prints a one-time invitation link, valid for 7 days; with `--handle` the person gets exactly that handle (`--anew`: also when a link for it was made before and lost, which then ends; `--take-listed`: see [Restoring](#restoring)). Needs a place left (`MAX_WORKSPACES`); refused while `REGISTRATION=closed` |
| `users [--json]` | Lists accounts, whether a workspace token exists, and when their runner was last seen; an account being deleted is marked `[being deleted]` until the hub has finished. With `--json`, one line for a program |
| `reset-password <handle>` | Prints a one-time link to set a new password, valid for 24 hours. Setting it signs the person out everywhere, removes their passkeys, and ends a workspace token the person made themselves (their board is then kept by the hub again) |
| `passkeys [<handle>]`, `remove-passkeys <handle> [<id>]` | Lists an account's passkeys (or how many each account has), and removes them all or one; with mail, the person is told |
| `remove-address <handle>` | Removes an account's mail address |
| `suspend <handle>`, `unsuspend <handle>` | A suspended account cannot sign in, its sessions end, its page, public links and sites answer as if they did not exist, and its runner is refused. Nothing is deleted; `unsuspend` brings everything back |
| `delete-account <handle> [--with-page-accounts]` | Deletes an account and everything in it, for good: a person or a page account, a suspended one too ([Deleting an account](#deleting-an-account)). Run it with `docker exec -it`: it asks for the handle again. It refuses a handle named in `ADMINS`, and a person who is the last manager of page accounts unless `--with-page-accounts` is given (it names them; they go too) |
| `page-account <handle> --manager <user> [--name <name>] [--take-listed]` | Makes a page account managed by that person, or adds a manager to one |
| `workspace-token <handle>` | Makes a new workspace token and prints it once; the earlier one, and a runner connected with it, stop at once. The account's workspace then counts as one the server runs (`scripts/add-workspace` does this for you) |
| `revoke-token <handle>` | Revokes the workspace token without making a new one |
| `end-handover <handle>` | Ends the wait for a workspace to take over the board the hub held, when it cannot end by itself; the hub's board is kept for the person for 30 days |
| `separate-users [<handle> on\|off]` | Lists, sets or removes the mark of separate users ([above](#the-mark-of-separate-users)) |
| `busy [<handle>]` | Whether a workspace is in use (an agent run, a job, a sign-in or connection in progress, a take that waits, a routine due within 2 minutes) |
| `agents <handle>` | What the runner last reported of its agents |
| `provision <handle>` | With the provisioner: makes an account's workspace again after its last try failed for good, as "Try again" in the page does |
| `model-computer` | Makes the code with which a computer has a model of the [server's own AI](#the-servers-own-ai), as the page's line has it, but for everyone here; `model-computer show` names the computers that have one |
| `models` | The models of the server's own AI, as JSON for a program: the name, where each is, whether everyone here may use it, and whether it is there |
| `provisioner-token [<machine>]` | Makes the provisioner's token (`scripts/start-provisioner` does this) |
| `jobs` | The provisioner's open jobs and the last 20 that ended |
| `forget-inventory <machine>` | Forgets the last report of a machine whose provisioner is gone for good ([Deleting an account](#deleting-an-account)); refused while it counts as connected (a report within the last 15 minutes). Its token stays |
| `workspaces`, `sleep <handle>`, `wake <handle>` | Workspaces that sleep ([above](#workspaces-that-sleep)) |
| `mail-test <address>`, `mail-status` | [Mail](#mail) |
| `library list`, `library remove <id>`, `library restore <id>` | The library: entries people offered (`le_…`), starters (`st_<name>`) and gallery ideas (`gi_<gallery>_<name>`), and the looks: those people share (`lo_…`) and those of galleries (`gl_<gallery>_<name>`). `remove` withdraws what a person offered and hides the others, for everyone; copies already taken stay |
| `mirror [list]`, `mirror block <path>`, `mirror unblock <path>` | The scripts the hub keeps for tiles: what it keeps and fetched today against its bounds, the accounts that hold and fetched the most, what is blocked; taking one file down ([Tiles' libraries](#tiles-libraries)) |
| `galleries`, `galleries fetch`, `galleries hide\|show <gallery>` | [Galleries of tile ideas](#galleries-of-tile-ideas) |
| `servers [list]`, `servers block\|unblock <server>`, `servers trust <server>`, `servers new-key` | The other Tilee servers this one knows, shutting one out, taking a server's new key, and a new key for this one ([Sharing with other servers](#sharing-with-other-servers)) |
| `event-account <handle>`, `event-account acc_…` | What an account is called in the events for a monitoring program, or whose such a name is ([What happens on a server](events.md)) |
| `site-host [<handle> <name> <host> \| --remove <host>]` | [A site at a host name of its own](#a-site-at-a-host-name-of-its-own) |
| `load` | What the running hub wrote of its load in the last 10 seconds: what is open and what waits now, what it counted since it started, and how long things took in the last 10 minutes. Exit code 1 when the hub has not written it for 30 seconds. The hub's log has its levels every hour (`load.hour`), and after a minute in which its own work or the storage waited over 250 ms, which it was (`load.slow`) |
| `gc-snapshots` | Removes the board files no board uses any more (the hub does this itself every hour; safe while it runs) and says whether boards can share files on this disk |
| `export-account`, `import-account`, `archive-target`, `hold` | Used by `scripts/export-workspace` and `scripts/import-workspace` |

There is no command for sharing: only the people themselves change who sees their tiles.

### Deleting an account

People delete their own account in the page (Settings, Your account), with their password and their handle typed again; a page account whose only manager they are goes with them, and they can delete one alone where page accounts are made. A page account's owner is its longest-standing manager, at first whoever made it: only the owner removes other managers or deletes it, any manager can leave it but the last, and when the owner leaves or is deleted the next longest-standing manager is the owner. A person's own deletion takes them off the page accounts they manage with others at once; nothing is handed to anyone and nobody is mailed of it. A person makes at most 5 page accounts in 24 hours. The admin CLI is bound by none of this: its `delete-account` deletes a page account whoever manages it, and `page-account … --manager` adds a manager. A passkey does not replace the password: a person who forgot it sets a new one first ("Forgot your password?" with mail, or `reset-password`). An administrator deletes another account in the page (Settings, Accounts, "Delete" in its row), or you do with the admin CLI:

```sh
docker exec -it board-hub tilee-hub admin delete-account ann                        # asks for the handle again
docker exec -it board-hub tilee-hub admin delete-account ann --with-page-accounts   # and the page accounts only ann manages
```

Both are the same deletion, and refuse the same, in the same words: an unknown handle, an account being deleted already, an account named in `ADMINS` (the administrator's own too: take it out of `ADMINS` and restart the hub first, then delete it), and a person who is the last manager of page accounts unless those go with them (`--with-page-accounts`; in the page, "Delete these page accounts too", which names the ones it showed, so that a change meanwhile refuses). The page shows first what goes with the account: those page accounts, a workspace the server made, and how many of its tiles are shared with others. It then asks for the administrator's own password, under the limits of a sign-in, and the handle typed again. The person gets the mail of a deletion by the person who runs the server, as with the CLI; the hub's log says `account.deleting @<handle> by admin @<administrator>`, and never an address. The list in the page shows every account newest first, with its address, so only an administrator's own session gets it; one that acts for a page account does not.

- **At once** the account is marked as being deleted: nobody signs in to it, its page, links and sites answer as if they did not exist, and its place in `MAX_ACCOUNTS` is free; a workspace the server made keeps its place in `MAX_WORKSPACES` until it is removed. The running hub then ends its agents' sign-ins in a workspace the server made (a `logout`, at most 30 seconds; nothing reaches into a workspace of the person's own computer), its tokens and its runner, asks the provisioner to remove a workspace the server made, deletes it from its database, its disk and the search index, and sends one mail to a confirmed address. Its log says `account.deleting`, an `account.step` for each step, and `account.deleted`. A hub stopped in between finishes at its next start.
- **Its handle** cannot be taken for 12 months, also not with `invite --handle` or `page-account`. The hub keeps it as a hash in its database and in `/data/retired-handles`; an address is not kept, and its person may come back with it.
- **A workspace the server made** is removed by the provisioner, and its volumes go `PROVISION_GRACE_DAYS` later. Where the provisioner does not remove it (none is connected, `PROVISION_REMOVE` is off, the workspace is not one it made or adopted, or it has not taken the removal within an hour), the workspace waits for you: the administrators' list (Settings, Admin, Accounts) shows it under "Workspaces to remove" with its command, the log says `account.workspace-waits`, and `ADMIN_MAIL` gets one mail. The person's mail said its files are removed within 7 days, so by the day the entry names: run the command it shows, `scripts/remove-workspace <handle> --delete-volumes --no-dump` (no dump of a deleted person's database is kept), then press "Removed" in the entry, which is the last place that names the handle. Press it only once the workspace and its volumes are gone: when the handle is free again, a new account of it would get the old volumes, since a workspace is made on the volumes of its name that it finds. The hub refuses "Removed" while a provisioner's last report of its machine still names the workspace, and no account takes a handle that such a report or an entry names; without a provisioner it has only your word. The refusal names the machine and when it last reported. A provisioner reports every 5 minutes while it is connected; when one is gone for good (switched off, its machine renamed or replaced) its last report would refuse "Removed" for ever: once its workspaces are gone, forget that report with `docker exec board-hub tilee-hub admin forget-inventory <machine>`, which the refusal names then. It is refused while the machine reported within the last 15 minutes, and if the provisioner comes back, its next report names its workspaces again. A workspace of the person's own computer is only disconnected; a board on the hub has no workspace.
- **What stays:** the invitation's row, marked "Account deleted" for whoever made it; the retired handle's hash; counters that name nobody; the entry until "Removed". The copy of its file space that `scripts/backup --files` keeps (`<folder>/files/board-ws-<handle>-files/`) is never replaced: delete it once the workspace is removed. In the hub's database file what the deletion deleted is overwritten, and its write-ahead log is emptied once the person's mail went (`account.checkpoint` in the log). What the person wrote into someone else's tile stays there, and what was removed from that tile since can stay among its earlier contents, without the person's name, for up to 30 days after it was replaced, or until the tile's owner deletes them. In other people's data files the deleted person's name as a writer goes, from the earlier contents too, and a file up to 8 MB is written anew without it. A larger one is not (it would hold its owner's writes too long); earlier contents, up to 16 MB for an account, count toward that size. There the name is overwritten where it stood, and only what the file freed before the hub overwrote what it frees may still hold it (`account.scrub-large` in the log). Backups and the containers' logs keep what they hold of it until they are replaced: your privacy notice ([Mail](#mail)) should say how long a deleted account stays in them, which is how long you keep the backup folders ([Backups](#backups)) and Docker keeps a container's log.

### Logs

- `docker logs board-hub`: one line per event; `docker logs board-ws-<handle>`: the runner's. Neither holds a password, a token, a code or what people wrote.
- **Each container keeps at most 30 MB of its log**, as three files of 10 MB; the oldest lines go first. The compose files and the scripts say so for each container of Tilee's, and one that was made before they did gets the limit when it is made again: the hub and its services at the next `scripts/up`, a workspace at the next `scripts/update-workspaces` that brings a new image, or at once with `scripts/add-workspace <handle> --recreate`. A Traefik of your own (`compose/traefik.yaml`) is not among them: limit its log where you start it, or for every new container in `/etc/docker/daemon.json` (`log-opts`).
- **Never edit a file under `/data/users/*/snapshots/` in place.** Board files with the same content are one file on disk (hard links into `/data/snapshots/blobs/`), so an editor that writes into one changes it for every board that has it. A file found damaged is named in the log (`snapshots.damaged @<handle> <view>`) and written again by that board's next upload.

## Updating

Back up first ([Backups](#backups)): a hub migrates its database at its first start, and an older hub refuses a database a newer one has migrated, so the way back to an older hub is that backup. Where nobody has used the newer hub yet, there is a quicker one: `scripts/server-data keep` before the update, and `scripts/server-data back` before you start the older hub again, with its images and files. Once the new one runs, `scripts/server-data forget` deletes that copy. The [ready server](#looking-after-it) does all of this by itself.

```sh
git pull
scripts/up                                                        # the hub (and Caddy, and the provisioner)
docker tag board-workspace:latest board-workspace:before          # keep the image that runs now, to go back to
docker build -f docker/workspace.Dockerfile -t board-workspace .  # when the workspace image changed
scripts/update-workspaces --dry-run                               # what it will do for each workspace
scripts/update-workspaces                                         # every workspace, one after another; volumes are kept
docker build -f docker/embed.Dockerfile -t board-embed:latest .   # with compose/embed.yaml, when docker/embed/ or crates/embed/ changed; then scripts/up --no-build
docker build -f docker/speech.Dockerfile -t board-speech:latest . # with compose/speech.yaml, when docker/speech/ changed; then scripts/up --no-build
```

**From 0.7.1 or earlier.** The optional compose files lay beside `compose.yaml` then, each as `compose.<part>.yaml`. Now they are in `compose/`. `scripts/up` still finds them by the old names in `.env`, leaves `.env` as it is, and prints the line that belongs there now. Change that line once the new version runs well: `docker compose` by itself does not find the old names, and an older release does not find the new ones. The ready server does all of this by itself.

To have the hub's health address name the commit it runs (`/api/health` answers `{"ok":true,"revision":"<commit>"}`), build it with the commit as a build argument and start it without building: `docker build -f docker/hub.Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t board-hub:latest .`, then `scripts/up --no-build`. A deployer on the server can do all of this by itself for each new commit of a branch, once the repository's workflow passed: [`docs/deployments.md`](deployments.md).

Whoever has the page open while the hub is replaced is told, once their page connects again, that the server was updated and to reload the page; a tab that comes back into view with nothing unsent reloads by itself.

`scripts/update-workspaces` goes through the workspaces in the order of their names and skips one that runs the image already. Those that sleep come after the ones that run: it wakes them through the hub, up to four at a time, and leaves one stopped for another reason alone. For each, it asks the hub whether it is busy (a busy one goes to the end), notes which agents are signed in, makes it again with `scripts/add-workspace <handle> --recreate` with the limits and allowance its container has now (and `--managed <machine>` for the provisioner's), waits until its runner is connected and has reported, and compares the sign-ins. It pauses the provisioner while it works, but not while a workspace wakes, and resumes it at the end, however it ends. It neither builds nor moves a tag: it takes `board-workspace:latest`, or `--image <image>`.

- **It stops** (exit code 5) at the first workspace that does not come back within 3 minutes, or that lost a sign-in it had, and touches no further one. Look at that workspace (`docker logs board-ws-<handle>`), then either let its person sign in again, or put it back: `scripts/update-workspaces --image board-workspace:before --only <handle>`. Then run `scripts/update-workspaces` again for the rest. An agent whose time ran out meanwhile is not a lost sign-in.
- **Busy workspaces** are tried again when the others are done, every 30 seconds for 10 minutes (`--wait <minutes>`); those still busy are named (exit code 4). Run it again later, or with `--only <handle>`.
- **More workspaces that sleep than `PROVISION_MEMORY_BUDGET` lets run at once** are updated in turn: for the next ones the hub puts to sleep what nobody uses. When all that run are in use, those without room are named (exit code 4) and keep the image before; run it again later.
- A workspace you adopted for the provisioner is a new container afterwards: adopt it again.

A workspace brings its tooling (`bin/board`, `AGENTS.md` with `manual/`, `ASSISTANT.md`, `CLAUDE.md`, `examples/`) up to date at its start: a file that is missing or still the version the runner wrote (recorded in `.board/tooling.json`) is replaced and committed as "Update the board tooling"; a file someone changed is left alone and named in the log (`tooling.kept`; delete it and restart to get the current one). `docker logs board-ws-ann | grep tooling` shows what happened. Tiles, `board.json` and `theme.json` are never touched.

### Official builds

`scripts/up` builds the hub on your server from this folder. Instead, you can run the image the project published for a release. Then you, and later other servers, can see that it is the project's own build:

```sh
git fetch --tags && git checkout v0.7.2    # the release's own scripts and compose files
scripts/official-build get                 # fetches its hub, checks the signature, names it board-hub:latest
scripts/up --no-build                      # starts it; without --no-build, scripts/up would build again
scripts/official-build show                # which build the hub runs
```

Every release has signed images. Back up first, as before every update. With `--no-build` nothing else is built either: when you use the provisioner, fetch it too (`scripts/official-build get hub provisioner`); when you use search by meaning or speaking to Tilee, build their images first (`docker build -f docker/embed.Dockerfile -t board-embed:latest .`, `docker build -f docker/speech.Dockerfile -t board-speech:latest .`).

**What is published.** `ghcr.io/andretheile/tilee-hub`, `tilee-workspace`, `tilee-provisioner` and `tilee-server` ([the ready server](#the-ready-server)), for x86-64 and arm64, under the version (`0.7.2`). The provisioner, the ready server and OpenCode in the workspace image are there since 0.6.8. OpenCode is the only agent program in it, because its licence lets anyone pass it on, and each person can [install the others](#programs-that-people-install-themselves) in their own workspace: fetch it with `scripts/official-build get hub provisioner workspace`. For workspaces that have the other vendors' agents from the start, build the image here as before.

**What is checked.** GitHub's release workflow (`.github/workflows/release.yml`) signs each image with a certificate made for that one run, which names the repository, the workflow and the version's tag; no signing key exists that could be stolen. The signature gets an entry in the public log of [Sigstore](https://www.sigstore.dev/), where anyone can see it and nobody can take it back. `scripts/official-build` asks for exactly that signer and that version, and names no image otherwise. [Tilee Server](#tilee-server-without-a-terminal) does the same with the image that it starts, before it starts it, and takes none that is older than itself. Sigstore's own program does the check, in a container without rights; the server needs to reach `ghcr.io`, `pkg-containers.githubusercontent.com` and `tuf-repo-cdn.sigstore.dev`. With GitHub's command-line program you can check the same by hand:

```sh
gh attestation verify oci://ghcr.io/andretheile/tilee-hub:0.7.2 --repo andretheile/tilee \
  --signer-workflow andretheile/tilee/.github/workflows/release.yml --source-ref refs/tags/v0.7.2
```

**What it does not prove.** The signature proves where an image comes from, not what a server runs. A hub started from an official build knows its release and the image's checksum and can name them to another server, and one built with `BUILD_SOURCE` says that it is changed; but a changed hub could name the official checksum just as well. Whoever controls the repository or GitHub itself can also publish an official build.

**The program for a computer at home** (`tilee-ai`, [The server's own AI](#the-servers-own-ai)) is on each release's page as `tilee-ai-Windows-x86_64.exe`, `tilee-ai-Darwin-arm64` and `tilee-ai-Linux-x86_64`, built by the same workflow and signed in the same way. The page of a server gives people the one of its own version. `gh attestation verify <file> --repo andretheile/tilee` checks one.

**The list of releases.** Each release's page holds `checksums.json`, the checksums of its images, and `releases.json`, the same for every release so far, newest first, with its signature beside it (`releases.json.sigstore.json`). The newest list is at `https://github.com/andretheile/tilee/releases/latest/download/releases.json`, without an account. For a while after a new release is published the address answers 404, until its images are built: keep the last list you have.

### Raising a version

The images are built from fixed versions: the base images by digest, pnpm, and in the workspace image every agent CLI. `git pull` and a rebuild bring the same versions until someone changes one here, in a commit of its own that says what was raised and why. After a change, build the image (which fails when a CLI does not report the version it should), and make one workspace again to try it before the others. For the workspace image, let the agents' programs show first that they still do what the runner expects of them: `JOURNEYS_AGENTS=board-workspace pnpm journeys agents`, on a machine for tests, has each but Claude Code pass its check and work for a person, with a stand-in for its vendor's model. `docker run --rm --entrypoint cat board-workspace /opt/board/agent-clis.txt` lists the versions and checksums of the installed programs.

| What | Where | How to find the new value |
|---|---|---|
| Base images | `DEBIAN_IMAGE` in `hub.Dockerfile`, `provisioner.Dockerfile`, `server.Dockerfile` and `embed.Dockerfile`, the same value | `docker buildx imagetools inspect debian:13.x-slim`: the first `Digest` (the multi-platform index); keep the exact tag next to it. The provisioner's Dockerfile checks the version of its bash |
| Node, for the workspace and for building the page | `NODE_IMAGE` in `hub.Dockerfile` and `workspace.Dockerfile`, the same value | `docker buildx imagetools inspect node:24.x.y-trixie-slim`, as for the base images |
| Rust | `RUST_IMAGE` in `hub.Dockerfile`, `link.Dockerfile`, `provisioner.Dockerfile`, `server.Dockerfile`, `workspace.Dockerfile` and `embed.Dockerfile`, and in the job `older-linux` of `.github/workflows/test.yml`, the same value, and `channel` in `rust-toolchain.toml`, the same version | `docker buildx imagetools inspect rust:1.x.y-slim-trixie`, as for the base images. The libraries in Rust are fixed by `Cargo.lock` |
| pnpm | `PNPM_VERSION` in `hub.Dockerfile`, and `packageManager` in `package.json` | `npm view pnpm version` |
| The Docker client of the provisioner and of the ready server, there with Compose | `DOCKER_CLI_IMAGE` in `provisioner.Dockerfile` and `server.Dockerfile`, the same value; both check its version | `docker buildx imagetools inspect docker:<version>-cli`, as for the base images |
| Tailscale's program | `image` in `compose/tailscale.yaml` | `docker buildx imagetools inspect tailscale/tailscale:v<version>`, as for the base images. Read the release's notes for `tailscale funnel` and `tailscale status --json`, which `crates/ready` uses |
| BuildKit, with which GitHub builds the published images | `driver-opts` of `docker/setup-buildx-action` in `.github/workflows/release.yml` (twice), `hub-image.yml` and `workspace-image.yml`, the same value in all four places | `docker buildx imagetools inspect moby/buildkit:buildx-stable-1`: the first `Digest`; `docker run --rm --entrypoint buildkitd moby/buildkit@<digest> --version` says the version to write before it |
| cosign, which checks an official build's signature | `COSIGN_IMAGE` in `scripts/official-build`, and `COSIGN` in `crates/installer/src/official.rs`, the same value | `docker buildx imagetools inspect ghcr.io/sigstore/cosign/cosign:v<version>`: the first `Digest`; write the version in the comment above it |
| rclone, which brings copies of the backups to another place | `RCLONE_IMAGE` in `scripts/copies` | `docker buildx imagetools inspect rclone/rclone:<version>`: the first `Digest`; write the version in the comment above it |
| Trivy, which looks for known holes | `TRIVY_IMAGE` in `.github/actions/known-holes/action.yml` | `docker buildx imagetools inspect ghcr.io/aquasecurity/trivy:<version>`: the first `Digest`; write the version in the comment above it. Take one that has been out for some weeks: its releases were replaced by harmful ones once |
| Claude Code | `CLAUDE_CODE_VERSION` | `curl -fsS https://downloads.claude.ai/claude-code/apt/stable/dists/stable/main/binary-amd64/Packages \| grep '^Version'`: the package version with its `-1`. For those who install it themselves, `crates/runner/src/agents/programs.rs` needs the size and checksum of the same version: `npm view @anthropic-ai/claude-code-linux-x64@<version> dist.integrity` and `-linux-arm64`, and the size of each `dist.tarball` (a test compares the versions) |
| Codex | `CODEX_VERSION` | `npm view @openai/codex version`, and for `crates/runner/src/agents/programs.rs` the `dist.integrity` and the size of `@openai/codex@<version>-linux-x64` and `-linux-arm64` |
| Grok Build | `GROK_VERSION`, `GROK_SHA256_AMD64`, `GROK_SHA256_ARM64` | `curl -fsSL https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/latest` for the version; the checksums are in `agent-host-<version>-linux-x86_64.sha256` and `agent-host-<version>-linux-aarch64.sha256` beside the programs there (check them against `sha256sum` of the downloads). Read `grok --help`, `grok inspect --json` and the vendor's configuration reference of the new version against `docker/grok/requirements.toml`, `crates/workspace/src/agents.rs` and `crates/runner/src/agents/grok.rs`. A raise costs one build: the new runtime is unpacked into the new image, and the old one goes with the old image; the build stops when the program no longer unpacks into `GROK_AGENT_HOST_RUNTIME_DIR` or no longer marks the folder complete with `.unpacked`. Start a run in the new image and see that nothing is unpacked again. For those who install it themselves, `crates/runner/src/agents/programs.rs` needs the size and SHA-512 of the same two programs, and the checksum of what each unpacks: `node docker/copilot/build-check.mjs tree` of the runtime's folder without `.host-*`, `.lock-*`, `.unpacked` and `node-compile-cache`, after `chmod -R a-w,a+rX`. The runner logs the one it found instead (`program.another-rest`) |
| Antigravity CLI | `ANTIGRAVITY_RELEASE`, `ANTIGRAVITY_SHA512_AMD64`, `ANTIGRAVITY_SHA512_ARM64` | `curl -fsSL <base>/manifests/linux_amd64.json` and `linux_arm64.json`, with `<base>` the `DOWNLOAD_BASE_URL` of `https://antigravity.google/cli/install.sh`: the release is the folder in `url` (such as `1.5.17-4823843970351104`), the checksum is `sha512`. `crates/runner/src/agents/programs.rs` needs the same checksum in Base64, and the sizes |
| OpenCode | `OPENCODE_VERSION`, `OPENCODE_SHA256_AMD64`, `OPENCODE_SHA256_ARM64` | `npm view @opencode/cli version`; the checksums are the SHA-256 of the packages that `npm pack @opencode/cli-linux-x64-baseline@<version>` and `npm pack @opencode/cli-linux-arm64@<version>` fetch, which npm checks against its own. Read `opencode run --help`, `opencode auth --help` and the vendor's configuration reference of the new version against `docker/opencode/`, `crates/workspace/src/opencode.rs` and `crates/runner/src/agents/opencode.rs`: its flags, its event lines, its switches and the configuration it takes are what they rely on. Then [`eval/local/`](../eval/local/README.md) says whether it does its work as well as the one before |
| GitHub Copilot CLI | `COPILOT_VERSION`, `COPILOT_SHA256_AMD64`, `COPILOT_SHA256_ARM64`, `COPILOT_TREE_SHA256_AMD64`, `COPILOT_TREE_SHA256_ARM64` | `gh release view --repo github/copilot-cli` for the version; the package checksums are the lines of `copilot-linux-x64.tar.gz` and `copilot-linux-arm64.tar.gz` in that release's `SHA256SUMS.txt`. The tree checksums are of the code the package unpacks: build once per architecture with the old values, and the build stops with the new one ("its tree's SHA-256 is …"); for an architecture you cannot build, unpack it in a container of that platform without network (`docker run --rm --platform linux/amd64 --network none`, with the package and `docker/copilot/build-check.mjs` mounted: `COPILOT_PKG_CACHE_HOME=/opt/copilot copilot --version`, remove the lock files, `chmod -R a-w,a+rX /opt/copilot`, `node build-check.mjs tree /opt/copilot`, as the Dockerfile does). For those who install it themselves, `crates/runner/src/agents/programs.rs` needs the same tree checksums, and `dist.integrity` and the size of `@github/copilot-linux-x64@<version>` and `-linux-arm64` at npm. Read `copilot help config`, `copilot help environment` and `copilot help permissions` of the new version against `crates/workspace/src/agents.rs` and `crates/runner/src/agents/copilot.rs` |
| Python environments | `PYTHON_VENV_VERSION`, `PYTHON313_VENV_VERSION` (the same as the image's `python3.13`), `PIP_WHL_VERSION`, `SETUPTOOLS_WHL_VERSION`, `PSYCOPG_VERSION` | `docker run --rm <NODE_IMAGE> sh -c 'apt-get update -qq && apt-cache policy python3-venv python3.13-venv python3.13 python3-pip-whl python3-setuptools-whl python3-psycopg'`. When Debian updates `python3.13`, the build fails until `PYTHON313_VENV_VERSION` follows it |
| The readers of spreadsheets (python-calamine, openpyxl, et-xmlfile) | `docker/python/requirements.txt`, each with its hashes | `https://pypi.org/pypi/<name>/<version>/json`: for python-calamine the two wheels for Python 3.13 on `manylinux` x86_64 and aarch64, for the others their one `py3-none-any` wheel, each with its `sha256`. `pip download --no-deps --require-hashes --only-binary=:all: --platform manylinux2014_x86_64 --python-version 3.13 --implementation cp --abi cp313 -r docker/python/requirements.txt` (and `manylinux2014_aarch64`) checks them on any machine. The build fails when a wheel does not match its hash or a package is not importable at its version. Read the release notes against `workspace-template/manual/spreadsheets.md`, whose example uses them |
| PostgreSQL | `POSTGRES_VERSION` (server, client and `libpq5`) and `POSTGRES_COMMON_VERSION` | `docker run --rm <NODE_IMAGE> sh -c 'apt-get update -qq && apt-cache policy postgresql-17 postgresql-common'`. A minor version (17.x) reads the same files: raise it, rebuild, make the workspaces again. A new major version: [A major upgrade](#a-major-upgrade) |
| nftables | `NFTABLES_VERSION`, for `nftables` and `libnftables1` | `docker run --rm <NODE_IMAGE> sh -c 'apt-get update -qq && apt-cache policy nftables'`. A Debian security update removes the old version from the archive; the build then fails until this is raised |
| age (the encryption of archives and of copies) | `AGE_VERSION`, `AGE_SHA256_AMD64`, `AGE_SHA256_ARM64` in `docker/age.sh` | The release and its files at `github.com/FiloSottile/age`; `sigsum-verify` says whether they are its maker's, with the keys and the command in that repository's `SIGSUM.md`. Then see that the old and the new `age` open each other's archives |
| The embedding service | The ONNX Runtime and its hashes in `docker/embed/requirements.txt`, and `ort` in `crates/embed/Cargo.toml`, which must know that version; `PYTHON_IMAGE` in `docker/embed.Dockerfile`, which only fetches; the model's files, revisions and checksums in `docker/embed/model.json`, and the reference vectors in `docker/embed/reference.json` | The runtime: the wheels for `manylinux` x86_64 and aarch64, Python 3.13, with their `sha256` from `https://pypi.org/pypi/onnxruntime/<version>/json`. Python: the digest of `python:3.13.x-slim-trixie`, as for the base images. The build compares the model's vectors with the reference, and `e2e/scripts/embed-service.test.ts` (with `BOARD_CONTAINER_TEST=1`) tries the finished image. A new model revision is a new `name` in `model.json`, so that the hub embeds everything again; the rule in `crates/gallery` that decides a match was measured for the current model and must be measured again |
| The speech service | `PYTHON_IMAGE` in `docker/speech.Dockerfile`; the packages and their hashes in `docker/speech/requirements.txt` and `docker/speech/split-requirements.txt`; the model's files, revision and checksums in `docker/speech/model.json` | Packages: the wheels for `manylinux` x86_64 and aarch64, Python 3.13, with their `sha256` from `https://pypi.org/pypi/<name>/<version>/json`; the rest as for the embedding service. `e2e/scripts/speech-service.test.ts` (with `BOARD_CONTAINER_TEST=1`) tries the finished image |
| llama.cpp's server, for a model of the server's own | `image` in `compose/model.yaml`, `compose/model.nvidia.yaml` and `compose/model.vulkan.yaml`, the same release in all three | `docker buildx imagetools inspect ghcr.io/ggml-org/llama.cpp:server-b<release>`, and the same for `server-cuda-b<release>` and `server-vulkan-b<release>`: the first `Digest`. Not every release has images. Then try a chat with the model |
| llama.cpp and the models of the program for a computer at home | `RELEASE` and `ARCHIVE` in `crates/ai/src/engine.rs`, the release of the row above, and the list in `crates/ai/src/models.rs` | For each of the four archives the size and `digest` that `gh api repos/ggml-org/llama.cpp/releases/tags/b<number>` gives. For a model, a file at a commit of its repository on Hugging Face: `curl -sI https://huggingface.co/<owner>/<repository>/resolve/<commit>/<file>` answers with `x-linked-size` and, as its SHA-256, `x-linked-etag`. Its need of memory is what llama.cpp says at its start with that context, and some 5 % more. Look in its chat template whether it can be told not to think (`enable_thinking`); if it only knows how much (`reasoning_effort`), add it to `ALWAYS_THINK` in `crates/model/src/spoken.rs`. The workflow "AI at home" starts the new release on Windows, macOS and Linux |

The Antigravity CLI's installer cannot be told a version, and Grok Build's is not run either: the Dockerfile does their steps itself with the version fixed and the checksum checked; when an installer changes its steps or addresses, read it again before raising that CLI. The other Debian packages (git, Python, curl, the browser in which a builder sees its tile, and the rest) are not fixed: they come from Debian 13's repository at build time, with its security updates. Whether that browser still draws a tile, how long it takes and with how much memory, says `docker/workspace/see-check.mjs`, which GitHub runs in the image for both architectures.

### A major upgrade

A new major version of PostgreSQL cannot read the files of the one before, and the image refuses them (`was made by PostgreSQL 17, this image has 18`); the workspace then runs without its database. The image has no upgrade step of its own, so a major version goes by dump and restore:

1. While the workspaces still run the old image: `scripts/backup /srv/backups/board` (each database is dumped by its own server, and a dump is readable by any later version).
2. Build the new image. Then for each workspace: `scripts/remove-workspace ann`, `docker volume rm board-ws-ann-db`, `scripts/add-workspace ann` (which makes an empty database volume), and `scripts/restore-database ann <its dump>` ([Restoring](#restoring)).

## Backups

### What a backup holds

```sh
scripts/backup /srv/backups/board            # the hub's data, every workspace's repo, a dump of every database
scripts/backup /srv/backups/board --files    # also the file spaces
scripts/backup /srv/backups/board ann bob    # only these workspaces (and the hub's data)
```

It writes a folder named after the UTC time with:

- `board-hub-data.tar.gz`: the hub's data (accounts, boards, tile data, history, everything in `/data`, also `vapid-key.pem`, the key every device's notifications are bound to ([Notifications on devices](#notifications-on-devices)), and `server-key`, the key by which other servers know this one ([Sharing with other servers](#sharing-with-other-servers)));
- one `board-ws-<handle>-repo.tar.gz` per workspace: the board's files and their git history, and the assistant's notes in `memory/`;
- one `board-ws-<handle>-db.dump` per workspace: its database, dumped by its own server (`pg_dump` of what the workspace made, consistent without a pause: the schema `public`, the schema of each of its projects with what the project keeps there, and the large objects; not the schema `board`, the extensions or the rights, which the workspace's own set-up makes). Not in it: a project's environment, which its runner builds again, and its sign-in. For a workspace that is not running, `board-ws-<handle>-db.tar.gz` with the stopped server's files, readable only by the same major version; nothing for a workspace without a database;
- `SHA256SUMS`.

With `--files` it also brings a copy of every file space up to date in `/srv/backups/board/files/board-ws-<handle>-files/`: what is new or changed is copied, and what was deleted stays in the copy (delete the copy now and then to drop it). Where a folder is a file by now, or a file a folder, the copy keeps the old one beside it as `<name>.before-<date>`.

- Each container is paused for the few seconds its volume is read. One whose program keeps ending, so that Docker starts it again and again, cannot be paused: its volumes are read as they are, the database's too, and the backup says so.
- What belongs to one workspace never keeps the others from their backup, or an update from going live: a workspace whose volume, database or file space cannot be read, or not within `BOARD_BACKUP_SECONDS` (1800 for each of them; set it higher for workspaces far above the usual 8 GB), is named with the reason, once more in the last line (`Warning: not in this backup, or not whole`), and the script ends with 0. Keep the output of a backup that runs by itself, and look for that line. The script ends with 1 when the hub's data could not be read.
- The `board-ws-*-home` volumes are never included: they hold the agents' sign-ins and the secrets for tiles' scripts. Losing one means signing in and entering secrets again. Nor are the tiles' Python environments (`.board/venvs`), which `bin/board venv` makes again.
- The target folder, each dated folder and every file are readable only by you, also when the folder existed with wider rights; a target folder you do not own is refused.
- The archives hold everyone's tile data and history: store them as carefully as the server itself. The hub's data can also hold a mail that waits to be sent, for at most 5 minutes, with its address and text (for a code mail, the code; such a code is of no use later).
- Run it daily, for example from cron (`0 3 * * * cd /path/to/this/repository && scripts/backup /srv/backups/board`), copy the folders off the server ([Copies in another place](#copies-in-another-place) does both), and keep a copy of `.env`, `smtp-password`, `telegram-token`, `gallery-app-key.pem`, `metrics-token`, `events-token` and the folder `own-authority` with them: the backup does not hold these.
- `tar` keeps the hard links between board files; a copy without them is correct and only larger. Never keep a backup made with hard links (rsnapshot, `cp -al`) on the same disk as the hub's volume: it holds a second name of every file, so the hub can never free one and the disk only grows.

### Copies in another place

A backup on the server's own disk helps after a mistake, not when the disk breaks or the server is gone. In [a ready server](#tilee-server-without-a-terminal) the menu has "Copies of the backups in another place", which asks for all of it and makes one every night. Everywhere else `scripts/copies` makes a backup, encrypts it, sends it to a place of your choice and keeps the newest few there:

```sh
scripts/copies set --folder /mnt/usb/tilee                         # a folder on another disk, or of a NAS that is mounted
scripts/copies set "Our cloud" my-bucket/tilee --keep 7 <my.conf   # any storage that rclone knows
scripts/copies key                                                 # what opens them: write it down in another place
scripts/copies now                                                 # a first one
```

For every night, from cron: `0 3 * * * cd /path/to/this/repository && scripts/copies now`. It ends with 1 and the reason when something went wrong, and `copies/state.json` holds when the last one went.

**The place** is a storage that [rclone](https://rclone.org/overview/) knows, given as the section of rclone's configuration file for it, or as what `rclone config dump` prints for that one. `set` writes a small file there, reads it and deletes it before it takes the place.

| Place | Its section |
|---|---|
| Storage with an access key (S3): Backblaze B2, Hetzner, IONOS, Cloudflare R2, Amazon, or Google Cloud Storage with an [HMAC key](https://cloud.google.com/storage/docs/authentication/hmackeys) | `[place]`, `type = s3`, `provider = Other` (`GCS` for Google, `AWS` for Amazon, `Cloudflare` for R2), `endpoint = https://…`, `region = …` where the provider names one, `access_key_id = …`, `secret_access_key = …`. The bucket has to be there, and a key for that bucket alone does |
| Nextcloud and other WebDAV | `[place]`, `type = webdav`, `vendor = nextcloud` (or `other`), `url = https://…/remote.php/dav/files/<user>`, `user = …`, `pass = …`: an app password, as `rclone obscure` prints it |
| Another computer (SFTP), Google Drive, Dropbox, OneDrive and the rest | `rclone config` on any computer asks for what it needs; then `rclone config dump` |

- **A copy is one file,** `tilee-<this server>-<date and time>.tar.age`: the backup with everyone's file spaces, and `.env` with the other files that no backup holds. It is encrypted before it leaves the machine, so whoever runs the storage cannot read it.
- **The key is made once and is only on this server.** Without it nobody opens a copy, so keep it somewhere else too, in a password manager for one. A copy also opens without these scripts: `age --decrypt --output copy.tar tilee-….tar.age` asks for the key.
- **How many stay:** `--keep`, 7 when it is left out. The older ones go only when the new one has arrived whole. Copies of another server in the same place are never touched, so a new server cannot push out those of one that is lost.
- **Mind the price of "cold" storage.** Archive and similar classes bill a file for at least 30 to 365 days even when it goes after a few, so copies that change every night cost less in the ordinary class.
- **Room:** putting one together takes about twice the size of a backup on the server's disk, for some minutes. With less it starts nothing and says so. Every night the whole copy is sent.
- **Not in a copy:** what is not in a backup either, the agents' sign-ins and the tiles' secrets.
- rclone comes as a container that gets the encrypted copy and the place's sign-in, and nothing else of the machine. If others' data is in your copies, whoever stores them works for you: name them in your privacy notice.

**Bringing one back:** `scripts/copies list` shows them, and `scripts/copies fetch <copy> <folder>` fetches one, opens it, checks it and puts it into a new folder. On a new server, `set` the same place first; a copy of the old one then asks for the old one's key. `backup/` in that folder is the `B` of the next section, `files/` the file spaces, and `settings/` has the old `.env` and, of a server [encrypted at home](#at-home-encrypted), the folder `own-authority`: put it beside the new `.env` before you start the server, and no device has to trust it anew.

### Restoring

```sh
scripts/restore /srv/backups/board                       # the newest backup in that folder; asks first (--yes for scripts)
scripts/restore /srv/backups/board/2026-11-25T030000Z    # this one
```

It has the whole server as it was when the backup was made: everybody's accounts, boards, tiles, chats, databases and files. In [a ready server](#looking-after-it) the command is `restore`, also in the menu, where you choose the backup and need to know no folder. Make a backup of what is there first (`restore` does that by itself), as all of it is replaced. Nobody reaches the server meanwhile, which took half a minute for a small one, and everybody signs in again afterwards.

- **On a new computer too.** Set up a server there, copy the backup to it and restore it: the script makes the workspaces that the backup has. So this is also the way back after a computer broke. The address and the other settings are those of the new server.
- **It comes back whole or not at all.** What is there is only moved aside, in its own volume, until the hub runs with the data of the backup and has found no fault in it (`tilee-hub admin try-itself`). Otherwise all of it is put back, and the script ends with 1. When it is broken off, by a power cut for example, run it again.
- **Not in a backup, and so not back:** the sign-ins of the agents and the secrets for tiles' scripts. They stay where the workspace is still there. On a new computer everybody connects their AI again and enters those secrets again.
- **A file space** gets every file of the backup's copy, in place of a newer one of the same name. Files that came since stay. A backup without `--files` leaves the file spaces as they are.
- **Whoever came after the backup** has no account then. Their workspace is kept, stopped, and the script names them. Invite them under the same username, with `--take-listed` as the script says, and they have their files again; `invite` of the ready server asks whether it is the same person.
- **When something of one workspace does not work,** the others go on, the script names it and ends with 4. That workspace has what it had before, as far as the backup could not be put in its place.
- **A backup of an older version** is taken forward as in an update. One of a newer version is refused.
- **With many workspaces,** each is started to restore its database, one after another, also those that slept. They fall asleep again by themselves.

What follows is for a part of it, or when you want to do it by hand, and says what comes back with the hub's data.

#### By hand

The archives are unpacked as root inside a container, so the files keep their owners; the next `scripts/add-workspace` puts a workspace's owners right again.

```sh
B=/srv/backups/board/2026-11-25T030000Z

# The hub's data, with the current records of retired handles and takedowns kept (below). The hub's
# container goes, not only stops: Docker removes no volume that a container still has, stopped or not.
docker compose rm --stop --force hub
K="$(mktemp -d)"
docker run --rm --network none --user 0 --entrypoint sh -v board-hub-data:/data:ro -v "$K":/keep board-hub:latest \
  -c 'for f in retired-handles takedowns; do if [ -f "/data/$f" ]; then cp "/data/$f" /keep/; fi; done'
docker volume rm board-hub-data && docker volume create board-hub-data
docker run --rm --network none --user 0 --entrypoint tar -v board-hub-data:/target -v "$B":/backup:ro \
  board-hub:latest -xzf /backup/board-hub-data.tar.gz -C /target
docker run --rm --network none --user 0 --entrypoint sh -v board-hub-data:/target -v "$K":/keep:ro board-hub:latest \
  -c 'for f in retired-handles takedowns; do if [ -f "/keep/$f" ]; then cp "/keep/$f" /target/ && chown 1000:1000 "/target/$f" && chmod 600 "/target/$f"; fi; done'
docker compose up --detach --wait && scripts/connect-hub
# Where the provisioner is on: the hub now knows only a token of the day of the backup.
scripts/start-provisioner --new-token

# One workspace's repo. remove-workspace keeps the volumes; add-workspace starts it again.
scripts/remove-workspace ann
docker volume rm board-ws-ann-repo && docker volume create --label board.workspace=ann board-ws-ann-repo
docker run --rm --network none --user 0 --entrypoint tar -v board-ws-ann-repo:/target -v "$B":/backup:ro \
  board-hub:latest -xzf /backup/board-ws-ann-repo.tar.gz -C /target
scripts/add-workspace ann
```

Restored hub data carries the workspace tokens of the day of the backup, so a runner with a newer token is refused: after restoring the hub, run `scripts/add-workspace <handle> --recreate` for every workspace. The provisioner's token is the same: until it has a new one, `scripts/up` ends with an error. A runner uploads its board by itself when it starts.

**What was taken away since the backup** comes back with the hub's data too, as all of it is kept in `/data` (`hub.sqlite` and the mirror's files). The hub puts right by itself the accounts deleted since and what you took down since with the admin CLI (both below), and the step above puts right the workspace tokens. Run `docker exec board-hub tilee-hub admin sign-out-everyone` after restoring by hand, before people use the board again (`scripts/restore` has done it): without it, a session that ended since (signed out, or ended by a new password, a reset or a suspension) works again when it was used in the 30 days before the backup, an app whose access was removed since (by the person, a new password or the app's revocation) gets tokens again with the refresh token it holds, and a connector's token ended by a new password works again. The command ends, for every account: every session, with the devices they allowed notifications on; every link for a new password not yet used; every app's access (each grant with its tokens, and the codes not yet redeemed); and every connector's token (the connector stays, with its tiles' yes and its secrets). Everybody then signs in again, allows notifications on their devices again, lets their apps in again in Settings, Apps with access, and makes each connector a new token in its settings. It leaves the workspaces' tokens, with which runners connect (the step above replaces those of the workspaces the server made), the run tokens of runs that go, passwords, passkeys, sign-in identities, and everything people share. The running hub follows within seconds. Run it before you give anyone a link with `reset-password`, which it ends too. What still comes back, for you or the people concerned to do again: the old password signs in again (`reset-password <handle>` gives the person a link whose new password ends their sessions, passkeys, identities, apps and connectors' tokens), and so do a passkey and a sign-in identity removed since (`remove-passkeys <handle>` removes an account's passkeys); a tile's share, a list's member, a public link, a push address and a source that publishes into an account that were removed are back, and so is a Telegram chat unlinked since. There is no command for these: tell the people concerned to look at whom their tiles are shared with, their public links, their push addresses, their sources and their Telegram link. So restore an older backup only when nothing newer is left.

**What you took down since the backup** is taken down again at the hub's start: an account suspended (`suspend`), a file blocked in the mirror (`mirror block`), an entry removed from the library or a starter, idea or project hidden (`library remove`), and a gallery hidden (`galleries hide`). The admin CLI notes each of these, and each lifting of one (`unsuspend`, `mirror unblock`, `library restore`, `galleries show`), in `/data/takedowns`, outside the database, as the latest state of each, in at most 4 MB, so that the hub always reads what it wrote (past that, the liftings go first, the oldest first, as the file never lifts anything; then the oldest takedowns, which the fewest backups bring back). At its start the hub takes down again what the file has down and the restored database has not, and the log says so (`takedown.restored`); it does so once, and a later start finds it down. What you lifted since with this version's admin CLI stays lifted. The file is written only by that CLI: a lifting made any other way (with an earlier version's CLI after going back to it, or straight in the database) is not in it, so the next start of this version takes that thing down again and says so only in its log. After such a start, look for `takedown.restored` in `docker logs board-hub` and lift again with this version's CLI what you meant to lift. When the restored database still has it down (the backup was taken while it was), the hub leaves it so and the log names the command that lifts it (`takedown.lifted-but-down`). An account is suspended again only when it was made before its suspension, and not at all when the restored database does not have it; a file of the mirror, an idea, a project and a gallery are taken down also where the restored database does not have them, as the hub would fetch them again. A lifting is refused while the file cannot be written; a takedown is made all the same, and the hub notes at its next start what the database has taken down that the file does not name. A file that cannot be read stops no start: the log says so (`takedown.file-failed`), nothing is taken down again and the file is left as it is until it reads. Make it a file that the hub's user (`node`) can read and write, or move it aside; the next start then notes again what the database has taken down, and liftings go through again. A deleted account's suspension goes from the file with the account.

**Accounts deleted since the backup** come back with the hub's data unless the hub knows their handles: at its start it deletes again every account whose handle is retired ([Deleting an account](#deleting-an-account)), from its database and from `/data/retired-handles`, when the account was made before its handle was retired within the last 12 months. A backup taken while an account was being deleted sends its person's mail once more. Unpacking the whole of `/data` puts the backup's older `retired-handles` and `takedowns` in place, so the steps above copy the current ones out before the volume is removed and put them back after unpacking, before `scripts/up`.

Such an account is deleted as the first time, without a second mail, and a workspace the server made for it is removed again or waits in the administrators' list as above. Leave it out when you make the workspaces again with `--recreate`: `users` no longer lists it.

**Accounts made since the backup** are not in it, but the provisioner's next report still names their workspaces, and a handle that such a report names is taken for every new account ([Deleting an account](#deleting-an-account)): its person cannot sign up for it again, and the page tells them only that the handle is taken (which machine lists it is said to you alone, by the admin CLI). When the workspace is that person's, invite them for it with `docker exec board-hub tilee-hub admin invite --handle <handle> --take-listed` (`page-account <handle> --manager <user> --take-listed` for a page account): their new account takes the handle, and with it the workspace and its volumes as the machine has them. Without `--take-listed` the command refuses and names the machine. A handle that is retired, or whose workspace waits in the administrators' list, stays taken all the same. When the workspace is nobody's any more, remove it (`scripts/remove-workspace <handle> --delete-volumes`), or, when its machine is gone for good, forget that machine's report with `forget-inventory <machine>`.

**A workspace's database** comes back from its dump into the running workspace:

```sh
scripts/restore-database ann "$B/board-ws-ann-db.dump"        # says what it replaces, asks for the handle (--yes for scripts)
```

It puts the dump *in place of* what is there: everything the workspace made in its database (the schema `public` and every project's schema) is removed first, as `db` (all of it, or nothing when something cannot be removed), then the dump's is made again. The roles, their rights and the guard stay as the workspace's own set-up made them. Each project's schema, the ones that were there and the ones the dump holds (every schema of the dump under a project's name, whatever owner the dump names), is made by that set-up too, with its owner role `proj_<name>`, before the dump is put back and once more afterwards, so that it belongs to the project and its tiles read it as they read a new project's, whatever the dump says about owners and rights; the project's command user (`projcmd1` to `projcmd4`, the one of the slot that holds the project now) is bound to it again then, and gets nothing from the dump; the script lists what it removes and puts back per schema. Of the dump's rights only those on the workspace's functions are read: a function the dump opened to the tiles' queries (`GRANT EXECUTE … TO board_ro`, or to everyone) is opened to them again, every other right on a function is taken back, and the script says how many it opened. A grant to everyone (`TO PUBLIC`) is made a grant to `board_ro` by the database itself, so it is always in a dump; a function of an older dump that has no rights in it (open to everyone then, or from before functions were closed) comes back closed, and the script names each such function before you confirm. A project that has tables now and of which the dump holds nothing is named before you confirm: its tables are removed and not put back, and the dump taken before the restore holds them. A dump from before backups held the projects' schemas puts back the schema `public` and leaves the projects' schemas empty. A project's environment is built again by its runner, and its sign-in is not in a backup: sign in again where the project asks for it. Before anything is removed, the database as it is is dumped to `~/board-removed/` (`BOARD_REMOVED_DIR`). The dump is put back with the rights of the workspace itself, never as the database's administrator `db`, because whatever is in a dump (a function behind a check, a trigger) runs while it is put back: each project's schema first, by a `pg_restore` of its own as the role `restore` acting as that project's owner role (lent for that one schema and taken back), then the schema `public` and the large objects as `backup` acting as `board_rw`. Never restore one with `pg_restore` as `db` by hand. An entry of a project's schema that names something outside it (the schema `public`, another role) fails. What does not come back is listed object by object with the database's own message, and the script then fails; the rest is back all the same. `--max-bytes` and `--max-seconds` bound how large and how long the restore may grow (by default the workspace's allowance and 6 hours). With `--project <name>` it puts only the schema `<name>` of a dump in place of that project's schema, in one transaction, and changes nothing when that fails: the way to bring a project's database from a machine of the person's own ([docs/operator-guide.md](operator-guide.md#a-projects-database-from-another-machine)).

**A file space** comes back from its copy. Files go to `job` and the group `files`, but the kept originals (`/files/kept`, with their ledger `.kept.jsonl`) go back to the runner, read-only, and the files attached to chat messages (`/files/uploads`) to `work`, as the runner writes them: folders 2755 and files 644, so that a tile's script or a job only reads them:

```sh
docker run --rm --network none --user 0 --entrypoint sh -v board-ws-ann-files:/files \
  -v /srv/backups/board/files/board-ws-ann-files:/copy:ro board-workspace:latest \
  -c 'cp -a --no-preserve=ownership /copy/. /files/ && chown -R -h job:files /files && chmod -R u+rwX,g+rwX,o+rX /files \
      && if [ -d /files/kept ] && [ ! -L /files/kept ] && [ -f /files/kept/.kept.jsonl ]; then chown -R -h runner:files /files/kept \
         && find /files/kept -type d -exec chmod 2755 {} + && find /files/kept -type f -exec chmod 444 {} + \
         && chmod 644 /files/kept/.kept.jsonl && { [ ! -d /files/kept/.incoming ] || chmod 700 /files/kept/.incoming; }; fi \
      && if [ -d /files/uploads ] && [ ! -L /files/uploads ]; then chown -R -h work:files /files/uploads \
         && find /files/uploads -type d -exec chmod 2755 {} + && find /files/uploads -type f -exec chmod 644 {} +; fi; true'
scripts/add-workspace ann --recreate     # puts the top folder right again, and makes /files/kept when the copy had none
```

A whole workspace, with its sign-ins if you like, can also be kept as one archive with `scripts/export-workspace` ([Moving a workspace to another server](#moving-a-workspace-to-another-server)).
