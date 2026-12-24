# Tilee's architecture

How Tilee is built, and why it is built that way, for whoever works on it or decides about it. It follows [arc42](https://arc42.org), a template with the same twelve chapters for every system, so that whoever knows one such description finds their way in all of them.

| Chapter | Read it for |
|---|---|
| [1. Introduction and goals](01-introduction-and-goals.md) | What Tilee has to do, the five qualities that decide in doubt, who has a stake in it |
| [2. Constraints](02-constraints.md) | What was given and not chosen |
| [3. Context and scope](03-context-and-scope.md) | Who and what is around Tilee, and over which way they talk to it |
| [4. Solution strategy](04-solution-strategy.md) | The whole idea on one page |
| [5. Building blocks](05-building-blocks.md) | The programs and crates, what each one hides, and what is built of them |
| [6. Runtime view](06-runtime-view.md) | How the parts work together, in nine scenes |
| [7. Deployment](07-deployment-view.md) | What runs on which machine |
| [8. Concepts](08-concepts.md) | What holds everywhere: accounts and addresses, where data is, order, trust, rules for the code |
| [9. Decisions](09-decisions.md) | What was decided, against what, and why |
| [10. Quality](10-quality.md) | The goals as things that can be measured |
| [11. Risks and debts](11-risks.md) | What can go wrong, and what we owe |
| [12. Glossary](12-glossary.md) | What the words mean |

In a hurry: chapter 4, then the pictures of 3 and 5.

## Not built yet

The server is being moved from TypeScript to Rust ([decision 2](09-decisions.md#2-the-backend-is-written-in-rust)). These chapters describe it as it will be. What is not there yet carries the words **Not built yet**, and [chapter 5](05-building-blocks.md#what-is-built) lists all of it with what does its work until then.

## What stands elsewhere

Nothing is told twice. These have a reader or a use of their own, and the chapters point to them:

| Document | What it is |
|---|---|
| [`docs/between-servers.md`](../between-servers.md) | The protocol between two servers. Tests hold the program to it |
| [`docs/events.md`](../events.md) | Every event a monitoring program can read. Tests hold the program to it |
| [`docs/operator-guide.md`](../operator-guide.md) | What a server keeps apart and what stays open, in full, for whoever runs one |
| [`docker/README.md`](../../docker/README.md) | Running a server: every setting and command |
| [`docs/deployments.md`](../deployments.md) | How a commit reaches a stage |
| [`docs/publishing.md`](../publishing.md) | Publishing a tile or a site from another repository |
| [`DESIGN.md`](../../DESIGN.md) | How it looks |
| [`CONTRIBUTING.md`](../../CONTRIBUTING.md) | Getting the code running, the tests, proposing a change |

## Keeping it true

A chapter changes in the pull request that makes it untrue, not afterwards.

- **A crate or a program comes, changes what it offers, or goes:** its section in [chapter 5](05-building-blocks.md), and the words "Not built yet" with it.
- **A choice that is hard to take back, or that somebody will ask about:** a new decision at the end of [chapter 9](09-decisions.md). One that no longer holds stays there and names the one that replaced it.
- **A rule for every part:** [chapter 8](08-concepts.md).
- **Something new outside Tilee that it talks to:** [chapter 3](03-context-and-scope.md).

Say what a part is for and what it hides. How it does it is for its code and the comments there.
