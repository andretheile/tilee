# 11. Risks and debts

What can go wrong, and what we owe. Ordered by how much it would hurt. What stays open in security is told in full, for operators, in [What stays open](../operator-guide.md#what-stays-open), and here only where it shapes the architecture.

## Risks

### Tilee is young

Few people have lived with it, and not for long. Something the tests do not hold will be found by people.

**What we do:** tests from outside for everything it promises. The dev stage has each change first, the live server is backed up before an update, and one that does not come up goes back by itself.

### An agent does what somebody else wrote

An agent reads mails, web pages and tiles, and can be talked into things. No separation decides whether it is. It only decides what the agent can do then: a builder's run can delete a whole workspace's contents, an assistant's can read all of it.

**What we do:** users of their own, no network for an assistant's commands, a yes from the person for everything that lasts, a history to go back in, and other people's boards on the other side of the hub.

### What a tile can send out

No policy of today's browsers refuses WebRTC to a frame. So a tile can send what it holds, and what somebody types into it, to any address.

**What we do:** the page says so before anybody takes a tile, and shows its scripts. A tile holds only its own data and does not know who is looking.

### What a tile's buttons can do

A tile with actions has a script that holds a key to a service. An agent wrote both and can change both. The person agreed to actions, hosts and a key, and nothing measures whether the script does what an action's title says: it can do whatever the key allows at those hosts. Nor can the page tell on which button of the tile somebody pressed.

**What we do:** the page says both where the person agrees. A changing action needs a press in the tile seconds before, hosts and keys beyond the agreed ones do not reach the script, one press switches all of it off, and such tiles stay with their owner.

### Workspaces share their machine's kernel

A workspace is a container and not a machine of its own. A fault in the Linux kernel could let somebody out of it, onto a server with other people's boards.

**What we do:** no process is root once a workspace has started, none has a capability, none can get one. Workspaces can stand on another machine than the hub. A person can have theirs on their own computer.

### Vendors change their agents

Six programs we do not write change without telling us: what they print, how one signs in, what they allow. A person can also break their vendor's terms by using a subscription on somebody else's server.

**What we do:** one adapter for each, versions fixed, "Check" in the page, and an API key as the other way. The published image has only the program whose licence lets anyone pass it on; the others each person has fetched from the vendor, unchanged, into their own workspace.

### One hub, one machine

When the hub's machine is down, everything is. There is no second hub that takes over.

**What we do:** a restart takes less than a second, a backup is one command. More than that is [put off](09-decisions.md#put-off) until somebody needs it.

### The easy way in from outside is another company's

A server at home that nobody can call gets its visitors through Tailscale's tunnel, and its address is a name of theirs. They cannot read what passes, but they can end the offer or change its terms.

**What we do:** it is one way of several, and one compose file. Changing to a name or an address of one's own is a question answered differently, with every board and account kept.

### A release is only as safe as the repository

Whoever controls the repository on GitHub, or GitHub itself, can publish an official build.

**What we do:** checks before a merge, signatures in a public log that nobody can take back, no key that could be stolen, and servers that fetch instead of being pushed to.

### Few people know it all

Much of Tilee was written in a short time by coding agents, for one owner.

**What we do:** small interfaces, comments that say why, tests from outside, and these chapters.

## Debts

| Debt | What it costs | Paid when |
|---|---|---|
| **Rules in Rust and in TypeScript**, where the page decides too | Two places to change, held together by cases both have to pass | It stays, but should stay small |
| **Open sign-up has no cost** for whoever asks for a code, and accounts that nobody uses stay | On a server for strangers an administrator has to watch it | Not planned yet |
| **A hub that starts opens the file of every account once**, to find the runs that went on without it | About a second of work for each 1,000 accounts. What an agent says meanwhile waits for it; pages do not | A server has tens of thousands of accounts |
| **The base images in `docker/`** are raised by hand | Somebody has to remember it | Not planned yet |
