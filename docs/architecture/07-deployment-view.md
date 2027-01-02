# 7. Deployment

What runs where. The commands and settings are in [Running a server](../running-a-server.md).

## One server

This is what almost every Tilee is: one computer with Docker. `scripts/up` starts it and updates it.

```mermaid
flowchart TB
    Net(["Internet"])
    subgraph Server["Linux computer with Docker"]
        subgraph HubNet["network board-hub-net"]
            Caddy["<b>board-caddy</b><br/>ports 80 and 443,<br/>certificates"]
            Hub["<b>board-hub</b><br/>:4400 page and API<br/>:4401 tiles"]
        end
        subgraph Anna["network board-ws-anna"]
            WA["<b>board-ws-anna</b>"]
        end
        subgraph Ben["network board-ws-ben"]
            WB["<b>board-ws-ben</b>"]
        end
        subgraph Inner["internal networks, no way out"]
            Embed["<b>board-embed</b><br/>(optional)"]
            Speech["<b>board-speech</b><br/>(optional)"]
            Model["<b>board-model</b><br/>(optional), on a<br/>graphics card"]
        end
        Prov["<b>board-provisioner</b><br/>no network"]
        Socket["Docker's socket"]
        Data[("board-hub-data")]
        VA[("anna: repo, home,<br/>db, files")]
        VB[("ben: repo, home,<br/>db, files")]
    end
    Net --> Caddy --> Hub
    WA -->|"hub:4400"| Hub
    WB -->|"hub:4400"| Hub
    Hub --> Embed
    Hub --> Speech
    Hub --> Model
    Hub --- Data
    Prov -->|"socket in board-provision"| Hub
    Prov --> Socket
    WA --- VA
    WB --- VB
```

- **Each workspace has a network of its own**, which only the hub joins. It reaches the hub and the internet, and no other workspace. It also reaches every address its host answers on, which [the operator has to close](../running-a-server.md#warning-workspaces-can-reach-the-host).
- **The provisioner has no network.** It holds Docker's socket, and so whoever controls it is root on that computer. That is why it takes from the hub only a kind of job, a handle and a token.
- **What is optional is a file.** Mail, Telegram, search by meaning, speech, an open model, numbers, events, identity providers and the link each have a file in `compose/`, which the operator names in `.env`. A server without it runs nothing of it.
- **What must be kept** is the hub's volume and each workspace's. `scripts/backup` copies them, except for the home volumes with the agents' sign-ins and secrets, which are in no backup. `scripts/restore` brings a backup back, on the same computer or on a new one ([why it does so as a whole](09-decisions.md#33-a-backup-comes-back-with-one-command-whole-or-not-at-all)).
- **A copy elsewhere** is up to the operator: `scripts/copies` encrypts a backup and sends it to a place of their choice. The program that talks to that place, rclone, is a container of its own. It sees the encrypted copy and the place's sign-in, and neither Docker's socket nor the server's data.

**The ready server** (`docker/server.Dockerfile` and `crates/ready`) sets all of this up with a few questions, for somebody who has only Docker. It is an image with the compose files and scripts of its release, and runs only while somebody talks to it. It works in the volume `tilee`, at the path that volume has on the computer, so that the scripts do their work as in a copy of the repository. An update is the work of the new release's own program. It keeps what the version before starts from, and goes back to that when the new one does not start, or finds that something does not work ([why](09-decisions.md#32-an-update-that-fails-goes-back-with-the-data)). Whoever chooses a place for copies gets one more container, `board-copies`, which stays and makes them at night. It has no network and nothing that anybody can call. On a computer at home a program to download does the talking (`crates/installer`): it sees to a Docker where there is none and shows the same questions in a window, and later how the server is, what it writes and what can be done with it. Where that computer's graphics card can carry an open model, it also offers to start `tilee-ai` there, outside Docker, as [below](#at-peoples-homes).

**On Windows** there is Docker Desktop, or with `TILEE_OWN_LINUX=on` a small Linux that Tilee Server makes, with Docker and all of Tilee in it (`own_linux.rs`): an Alpine in WSL 2, which a scheduled task starts with the computer. It holds Docker's volumes, and beside them a whole second system in which Docker runs, so that "Renew the Linux" can replace that one and keep everybody's data (`tilee-docker.sh`). All Linuxes of WSL share one network, and of two Dockers in there each breaks the other's, so this one has a network of its own, and `pasta` leads in and out. Windows itself leads only its own computer to what answers in there. For a home network or a router, Tilee Server has an administrator open the ports in the firewall and lead them on, over IPv6, as IPv4 can miss the Linux when the computer starts; so the hub's ports are published there on both (`compose/ipv6.yaml`). For that computer alone they are too, on `::1`: a browser tries `localhost` over IPv6 first, and `pasta` takes the call even when nobody listens there, so the browser would not go on to IPv4. [Why not Docker Desktop](09-decisions.md#30-on-windows-tilee-server-brings-its-own-linux).

**How visitors get to it** is a file too. Caddy or Traefik stands in front with certificates. Where there is only one name, or none, the tiles are on another port of the same (`compose/one-name.yaml`, `compose/address.yaml`), which is another origin all the same. At home, where no public authority signs, Caddy does with an authority that the server made itself (`compose/own-authority.yaml`, [why](09-decisions.md#34-at-home-a-server-signs-for-itself)). Where nobody can call the computer, `board-tailscale` takes Caddy's place and calls out (`compose/tailscale.yaml`).

Which container has which volume is [a table in the guide](../running-a-server.md#what-runs-on-a-server), and so is [how much a server needs](../running-a-server.md#how-much-a-server-needs).

## Several machines

Workspaces fill a server long before the hub does. So they can stand on further machines, while the hub, its data and the page stay where they are.

```mermaid
flowchart LR
    subgraph M1["The hub's machine"]
        Hub["<b>board-hub</b>"]
        Gate["<b>board-link</b> (gate)<br/>port 4443"]
        P1["board-provisioner"]
        W1["Workspaces"]
        P1 --> Hub
        W1 --> Hub
        Gate --> Hub
    end
    subgraph M2["A further machine"]
        Stand["<b>board-hub</b>: the link's other end,<br/>stands in for the hub"]
        P2["board-provisioner"]
        W2["Workspaces"]
        P2 --> Stand
        W2 -->|"hub:4400"| Stand
    end
    Stand ==>|"TLS 1.3, each end knows the other's key"| Gate
```

The hub gives a new workspace to the machine with the most room, and every later job to the machine that has it. A further machine has to be trusted like the first: whoever is root there reads its workspaces.

**Not built yet:** several hubs side by side. [Chapter 9](09-decisions.md#put-off) says what would come first.

## At people's homes

- **A workspace on one's own computer** (`compose.workspace.yaml`) is the same container. It connects to its hub by HTTPS, so it needs no open port. The agents' sign-ins, keys, scripts and database stay on that computer. The board and its data still go through the hub.
- **A connector** (`compose.connector.yaml`) is the same image without agents, on a Raspberry Pi for example. It runs only the scripts its person allowed.
- **A computer with one of the server's models** runs `tilee-ai` (`crates/ai`) without Docker, as it needs the graphics card: with llama.cpp and a model that the program fetched, or beside an Ollama, LM Studio or vLLM that is there already. It calls the hub by HTTPS, so it needs no open port either. A server can have several, and whoever has such a computer can read what is asked of it.
- **Without Docker,** `pnpm dev` runs a hub for one person, with a folder as the board, for whoever works on Tilee or tries it.

## From a commit to a server

```mermaid
flowchart LR
    PR["Pull request"] -->|checks| Dev["dev"]
    Dev -->|"its machine fetches it"| Stage["dev.tilee.app"]
    Dev -->|"a release"| Main["main"]
    Main -->|"its machine fetches it"| Live["tilee.app"]
    Main -->|"tag"| Release["Signed images<br/>on GitHub"]
    Release -->|"scripts/official-build"| Others["Other people's servers"]
```

- **A stage fetches, GitHub never pushes.** GitHub holds no key of any server. A program on the stage's machine sees that a commit passed its checks, makes a backup, switches, and goes back if the hub does not come up healthy ([deployments](../deployments.md)).
- **A release is signed.** The images of the hub, the workspace, the provisioner and the ready server are built, tried as whole Tilees, and only then signed and published. The signature stands in a public log. Tilee Server starts no other image of the ready server than one with that signature. Whoever would rather builds their own.
