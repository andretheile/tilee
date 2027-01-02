# The images of a Tilee server

**How to set up and run a server is in [`docs/running-a-server.md`](../docs/running-a-server.md).** Until version 0.7.1 it was on this page.

This folder has what the images are made of. Each is built from the root of the repository, and the head of its Dockerfile says how.

| Dockerfile | The image | Its files here |
|---|---|---|
| `hub.Dockerfile` | The hub with the page | |
| `workspace.Dockerfile` | One person's workspace: the runner, the agents' programs and the database | `antigravity/`, `claude-code/`, `codex/`, `copilot/`, `grok/`, `opencode/`: the settings of each agent's program; `postgres/`, `python/`, `profile/`, `workspace/` |
| `provisioner.Dockerfile` | The provisioner, which makes workspaces for the hub | |
| `link.Dockerfile` | The link to other machines that run workspaces | |
| `embed.Dockerfile` | The embedding service, for search by meaning | `embed/` |
| `speech.Dockerfile` | The speech service, for speaking to Tilee | `speech/` |
| `server.Dockerfile` | The ready server, which sets all of this up | |

`Caddyfile` is the configuration of Caddy, which runs as its makers publish it (`compose/proxy.yaml`). `rust.sh` compiles our programs in each Dockerfile that has some, and `age.sh` puts `age` into an image, which encrypts the copies of backups and exported workspaces.
