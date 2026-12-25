# 11. Risks and debts

What can go wrong, and what we owe. Ordered by how much it would hurt. What stays open in security is told in full, for operators, in [What stays open](../operator-guide.md#what-stays-open), and here only where it shapes the architecture.

## Risks

### The hub in Rust is young

It came in one step, and nobody lived with it before. Something the tests do not hold will be found by people.

**What we do:** the tests from outside passed on the old hub and on this one before the change. What is on the disk and on the wire stayed as it was, so that going back is starting the old image. The dev stage has each change first, and the live server gets a fresh backup.

### An agent does what somebody else wrote

An agent reads mails, web pages and tiles, and can be talked into things. No separation decides whether it is. It only decides what the agent can do then: a builder's run can delete a whole workspace's contents, an assistant's can read all of it.

**What we do:** users of their own, no network for an assistant's commands, a yes from the person for everything that lasts, a history to go back in, and other people's boards on the other side of the hub.

### What a tile can send out

No policy of today's browsers refuses WebRTC to a frame. So a tile can send what it holds, and what somebody types into it, to any address.

**What we do:** the page says so before anybody takes a tile, and shows its scripts. A tile holds only its own data and does not know who is looking.

### Workspaces share their machine's kernel

A workspace is a container and not a machine of its own. A fault in the Linux kernel could let somebody out of it, onto a server with other people's boards.

**What we do:** no process is root once a workspace has started, none has a capability, none can get one. Workspaces can stand on another machine than the hub. A person can have theirs on their own computer.

### Vendors change their agents

Six programs we do not write change without telling us: what they print, how one signs in, what they allow. A person can also break their vendor's terms by using a subscription on somebody else's server.

**What we do:** one adapter for each, versions fixed in the image, "Check" in the page, and an API key as the other way.

### One hub, one machine

When the hub's machine is down, everything is. There is no second hub that takes over.

**What we do:** a restart takes less than a second, a backup is one command. More than that is [put off](09-decisions.md#put-off) until somebody needs it.

### A release is only as safe as the repository

Whoever controls the repository on GitHub, or GitHub itself, can publish an official build.

**What we do:** checks before a merge, signatures in a public log that nobody can take back, no key that could be stolen, and servers that fetch instead of being pushed to.

### Few people know it all

Much of Tilee was written in a short time by coding agents, for one owner.

**What we do:** small interfaces, comments that say why, tests from outside, and these chapters.

## Debts

| Debt | What it costs | Paid when |
|---|---|---|
| **Two runners.** The image of the workspace has the one in TypeScript while the one in Rust grows beside it | What changes in one has to change in the other | The new one does all of it ([what is built](05-building-blocks.md#what-is-built)) |
| **Rules in Rust and in TypeScript**, where the page decides too | Two places to change, held together by cases both have to pass | It stays, but should stay small |
| **A rush of sign-ins is too slow** (M9). Only few passwords are checked at once, on purpose. Whoever is sent away comes back as told, but each try counts, until they have none left | A large server's morning after everybody was signed out | Not planned yet. To be measured again on the new hub |
| **Open sign-up has no cost** for whoever asks for a code, and accounts that nobody uses stay | On a server for strangers an administrator has to watch it | Not planned yet |
| **The numbers in chapter 10 are the old hub's** | We do not know yet whether the new one is better | Before the change-over |
| **The types of the API** are written twice, by hand: in the areas of the hub, and for the page in `shell/src/shared/types.ts` | Only the tests from outside and in a browser notice when the two differ | Not planned yet |
| **The base images in `docker/`** are raised by hand | Somebody has to remember it | Not planned yet |
