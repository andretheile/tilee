# 2. Constraints

What was given, and what every solution has to live with. What we chose ourselves is in [chapter 9](09-decisions.md).

## Technical

| Constraint | What follows |
|---|---|
| **People bring their own agent**: Claude Code, Codex, GitHub Copilot CLI, Grok Build, the Antigravity CLI or OpenCode, each a command-line program with a sign-in for its vendor | They run as they are, in a Linux container, and change without notice. Each one's peculiarities are kept in one adapter |
| **Most vendors' programs may not be passed on** | The published workspace image holds OpenCode alone, whose licence allows it. Each person has the others installed in their own workspace, or a server builds the image with them itself |
| **A tile is a page somebody else wrote**, and it runs in the browsers people have | What a tile may do is what a browser's sandbox and policy can enforce. A gap there, such as WebRTC, stays open |
| **A server is a 64-bit Linux machine with Docker**, x86-64 or arm64, with Docker Engine 26 and Compose 2.26 or later | No Kubernetes, no cloud service that has to be there. A Raspberry Pi counts as a server |
| **Two host names**, one for the page and one for the tiles | A tile's origin is never the page's |
| **A workspace may stand behind somebody's home router** | It calls the hub, and nothing ever calls it |
| **Memory is what a server runs out of first**: about 1.5 GB is planned for each workspace that is awake, and an idle hub takes about 45 MB ([measured](../running-a-server.md#how-much-a-server-needs)) | Workspaces sleep when nothing needs them, and can stand on other machines |

## Organizational

| Constraint | What follows |
|---|---|
| **Open source** under the Apache License 2.0 | Everything a server needs is in the repository. What a hub's operator keeps to themselves runs beside Tilee and never inside it |
| **One owner, and coding agents that work on many parts at once** | Parts with small interfaces, checks that a machine can run, and decisions that are written down |
| **People already have boards** | Names under which data is kept stay as they are: settings, routes, file formats, Docker's objects (`board-…`). A change to the database is a step forward and never a rewritten start |
| **An operator answers to the law of their country** | The imprint, the privacy notice and the terms are the operator's own texts, which Tilee shows. What leaves a server for a monitoring program is [a public list](../events.md) |

## Conventions

- Code, comments, logs and documents are in English. The page is in English and German, and every text a person sees exists in both.
- What people call a **tile** is a `widget` in files, code and the API, because tiles in people's repositories say so.
- Comments, commit messages and documents are plain sentences that say why.
