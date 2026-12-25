# A workspace from outside

The tests in this folder have a real workspace on a real server: they start the runner, ask for something as the person at their page or as whoever works in the repository, and look at what came of it on both sides. The server is that of [`e2e/api`](../api/README.md), and everything its README says about a server's tests holds here too.

They know nothing of the runner's inside, so that the same file judges two of them: the runner in TypeScript (`runner/`) and the one in Rust that takes its place (`crates/runner`).

```sh
pnpm workspace:test                    # the runner in TypeScript; builds what it needs first
pnpm workspace:test secrets            # one file of them
sudo -E env "PATH=$PATH" pnpm workspace:new    # the runner in Rust, in its container
```

| | `TILEE_RUNNER=old` | `TILEE_RUNNER=new` |
| --- | --- | --- |
| Runs | as one user, with a folder for the repository and one for its home | in the container of `crates/workspace/tests/machine`: the image's users, start, rights and packet filter, without Docker |
| Needs | Node, git | Linux, root, `tini`, `nft`, `openssl`, Python with `venv`, PostgreSQL 17 as the Debian package has it |
| Keeps secrets | no, since a tile's script could read them | yes |

What only a workspace with separate users does stands under `describe.skipIf(!APART)`.

`support/workspace.ts` is what a test has of a workspace: `start`, `stop` as an update does it, `sh` for what somebody does in the repository, `log` and `logged`. What it keeps stays for its next start. `support/page.ts` is the person's page: `asks` sends something for the workspace to do and waits until the page hears what became of it.

The agents' programs are stand-ins (`runner/test/fixtures/fake-cli`), which stand first on the search path in both. `support/agents.ts` says what one of them does next, and signs in or out as somebody at a terminal would. In the container each runs as its own user, so what a test finds of a login is what that user has. `support/chat.ts` is the chat: `says` has an agent do something, and what comes back tells what the page saw of it on the way and how it ended.

`support/out-there.ts` stands in for the host of repositories and the index of Python's packages that a project comes from: `commit` and `publish` put something there, `asked` says what a workspace wanted of it. `support/mail-server.ts` stands in for the server of a person's mailbox: `logins` and `changes` say what was wanted there.

`support/box.ts` is the box at a person's home that runs some of their tiles (a connector): `Box.turnOn` starts it with its token, and it starts again whenever it ends, as Docker has it. `device` is something at that home that answers, such as a lamp.

A test waits for what it is about (`waitFor`), never for a time. It names what a person or an agent sees, a commit or a file in the repository, before a line of the log.
