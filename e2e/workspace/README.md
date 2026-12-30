# A workspace from outside

The tests in this folder have a real workspace on a real server: they start the runner, ask for something as the person at their page or as whoever works in the repository, and look at what came of it on both sides. They know nothing of the runner's inside. The server is that of [`e2e/api`](../api/README.md), and everything its README says about a server's tests holds here too.

```sh
sudo -E env "PATH=$PATH" pnpm workspace:test            # builds what it needs first
sudo -E env "PATH=$PATH" pnpm workspace:test secrets    # one file of them
```

The workspace runs in the container of `crates/workspace/tests/machine`: with the image's users, start, rights and packet filter, but without Docker. That needs Linux, root, `tini`, `nft`, `openssl`, Python with `venv`, and PostgreSQL 17 as the Debian package has it (`.github/actions/workspace-machine` installs them on GitHub's machines).

`support/workspace.ts` is what a test has of a workspace: `start`, `stop` as an update does it, `sh` for what somebody does in the repository, `log` and `logged`. What it keeps stays for its next start. `support/page.ts` is the person's page: `asks` sends something for the workspace to do and waits until the page hears what became of it.

The agents' programs are stand-ins (`e2e/fixtures/fake-cli`), which stand first on the search path; that of OpenCode stands behind the program that the image has in front of it. `support/agents.ts` says what one of them does next, and signs in or out as somebody at a terminal would. Each runs as its own user, so what a test finds of a login is what that user has. `support/chat.ts` is the chat: `says` has an agent do something, and what comes back tells what the page saw of it on the way and how it ended.

`support/out-there.ts` stands in for the host of repositories and the index of Python's packages that a project comes from: `commit` and `publish` put something there, `asked` says what a workspace wanted of it. `support/mail-server.ts` stands in for the server of a person's mailbox: `logins` and `changes` say what was wanted there.

`support/box.ts` is the box at a person's home that runs some of their tiles (a connector): `Box.turnOn` starts it with its token, and it starts again whenever it ends, as Docker has it. `device` is something at that home that answers, such as a lamp.

A test waits for what it is about (`waitFor`), never for a time. It names what a person or an agent sees, a commit or a file in the repository, before a line of the log.
