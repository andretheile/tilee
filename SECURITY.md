# Security

Tilee is a beta and not a finished service: nothing on a server that runs it is safe from loss. If you let other people onto your server, tell them so. Fixes go into the latest version of the `main` branch only.

## Reporting a weakness

Please report it privately: on this repository's page on GitHub, open **Security** and then **Report a vulnerability**. Please don't open a public issue for it, and don't publish details before a fix is out.

Tell us what you found, how to reproduce it (with the commit you tested), and what it lets someone do. A short proof is welcome.

This is a small project without a bug bounty. Reports are answered as soon as we can; there are no fixed response times.

## In scope

- The hub (`crates/hub/` and the crates that it is made of), the page (`shell/`) and the rules that the hub, the runner and the page share (`crates/rules/`, `shell/src/rules/`): accounts, sessions, passwords, passkeys, mail codes, invitations and open sign-up, sharing, public links, pages and sites, publishing tokens, the admin CLI, the channels (mail, Telegram), and what other Tilee servers can reach (`crates/servers/`, `docs/between-servers.md`).
- The tile sandbox: anything that lets a tile, a shared or public view, another account or a workspace reach what it should not.
- What the hub takes from outside: a tile idea fetched from a gallery, a publish from another repository, and what a workspace sends, including one on its person's own computer.
- The workspace image and the runner (`docker/`, `crates/runner/`, `crates/workspace/`, `workspace-template/bin/board`), including the separate Unix users inside a workspace and what each agent CLI can reach; the provisioner (`crates/provisioner/`), the embedding service (`docker/embed/`) and the server's scripts (`scripts/`).
- The server's own AI (`crates/model/`), the plain chat (`crates/talk/`) and `tilee-ai` (`crates/ai/`): who may ask a model, what a run's key opens, and what the hub can have a computer at home do.
- Tilee Server (`crates/installer/`) and the ready server (`docker/server.Dockerfile`): who gets to its page, and what it fetches and starts.
- A security statement in this repository's documents that is not true.

## Out of scope

- Limits that `docs/operator-guide.md` ("What stays open") already names, such as what a tile can still send out, unless you found a way past what it describes.
- Weaknesses in the agent CLIs themselves, in browsers, or in outside services; please report those to their makers.
- Anything that needs root on the server: whoever runs a server can read what is on it.
- Denial of service by sheer volume.

## Testing

Test on an installation of your own: on your computer (README, "Try it on your computer") or on a server you run. Don't test against a server you don't run, and don't touch other people's accounts or data.
