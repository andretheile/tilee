# The server from outside

The tests in this folder ask a whole server over HTTP, as the page, a runner, a stranger with a link and an operator meet it. They know nothing of its inside, so that the same file judges two servers: the hub in TypeScript (`hub/`) and the one in Rust that takes its place ([docs/architecture](../../docs/architecture/README.md)).

```sh
pnpm api:test                          # the hub in TypeScript; builds what it needs first
pnpm api:test chat                     # one folder of them, or one file
TILEE_TRIAL=new pnpm api:test chat     # the hub in Rust: target/release/tilee-trial
pnpm api:new                           # those that the hub in Rust passes already
```

`new-hub.txt` names the files that the hub in Rust passes, and every pull request to its branch runs them. Whoever makes another one pass adds it there; none is taken out.

`support/world.ts` is what a test has of a server: people with sessions and workspace tokens, requests, event streams, the admin CLI, the log. `createWorld({ env })` starts one with the settings that an operator writes into `.env`, and `closeWorlds` ends those of a test.

Around it stand those a server has to do with, each in a file of its own. What takes several steps to set up belongs there, not into the tests.

| File | What it has |
| --- | --- |
| `board.ts` | what a runner uploads, the board that the page makes of it, and what the server says against a board.json |
| `hub-board.ts` | a board that lives on the server, its way to a workspace and back, and its files on the disk |
| `local-world.ts` | the server without accounts, whose board is a folder |
| `mcp-world.ts` | an AI app of a person's own, which they let use their board |
| `mail-world.ts` | people with a mail address, a relay that takes or refuses their mail, and a browser that keeps its cookies |
| `passkey-world.ts` | people who sign in with passkeys, and the device that keeps them |
| `oidc-world.ts` | providers of identities, at which people sign in |
| `sign-up.ts` | the way to an account: an invitation, a proven address, the sign-up; and a new password |
| `new-accounts.ts` | an administrator who invites people |
| `deletions.ts` | a server that deletes accounts at once, or stands still while it does |
| `one-of-everything.ts` | somebody of whom the server keeps one of everything, and `traces.ts` what is left of them |
| `telegram-world.ts` | a chat in Telegram |
| `device-world.ts` | a person's browser that takes notifications, and the push service behind it |
| `assistant.ts` | an assistant that answers, and tells its person something by itself |
| `agents.ts` | workspaces in which agents run: a run of a chat or a routine, its token and its end |
| `proposals.ts` | contents that an agent proposed and that wait for the person's yes |
| `notes-workspace.ts` | a workspace that answers for its notes |
| `servers-world.ts` | several servers that know each other |
| `two-servers.ts` | Andi, who shares tiles with Mira on another server; `server-by-hand.ts` is one that is no Tilee |
| `making-world.ts` | the machines on which workspaces are made, and what each side is told of it |
| `machine.ts` | the machine on which workspaces sleep and wake |
| `publish-world.ts` | a program outside that publishes tiles and sites, and the workspace that takes them |
| `export-world.ts` | somebody who takes their tiles along, and the workspace that gives the files |
| `provisioner.ts` | the provisioner itself, with the real scripts and a stand-in for Docker |
| `shares.ts` | what people share with each other, and what the page of whoever may see it is told |
| `page-world.ts` | a page of a handle, with a tile shared in each way beside the one on it |
| `shown-notes.ts` | Ann's notes, with Nora and Ben to whom she shows some of them |
| `from-others.ts` | a tile taken from the library or published by a program, on its way to a workspace |
| `library.ts` | the library: a copy that a workspace prepared, its offer, what others see of it and their take |
| `galleries.ts` | galleries of tiles that a server follows, and the ideas and projects in them |
| `projects.ts` | the projects of packages that a tile brings, from the ask to what a workspace has installed |
| `gallery-account.ts` | the way of a tile into the gallery for everyone: the server's account at the host, and what it sends there |
| `tile-libraries.ts` | tiles that load scripts from the hosts of code, which `code-hosts.ts` are |
| `searching.ts` | tiles to be looked for; `search-service.ts` is the service that turns their texts into vectors |
| `people-world.ts` | a tile that knows its people: Alice's chores, with her list Family |
| `asks-world.ts` | questions to the people who have a tile: Alice's rides, and Bob, Carol, Dave and Erin |
| `monitoring.ts` | the port at which whoever runs a server reads its numbers and what happened on it |
| `archives.ts` | archives of an account, as the scripts for them write, send and read them |

## What a test may use

1. **What anybody outside can use**: the routes, the event streams, the admin CLI, and stand-ins in this process for what the server talks to (a mail relay, Telegram, a gallery, a provider of identities).
2. **The trial** (`support/trial.ts`): the program that has the servers of a test file. It is the server itself with a clock that can be set, rounds that are made when they are asked for, shorter waits, smaller limits and a network of stand-ins. Everything it can do is declared in that file, for both servers. What a test could reach by a route does not belong there.
3. **What is on the disk**, where a test is about it: `world.db` is the server's database, `world.file('alice')` what is kept of one account (`support/account-file.ts`), and `world.dataDir` the data folder. Their form is kept from version to version, so it is no inside. A test looks there for what is left of an account, or puts there what an earlier version left. What a route answers it asks the route.

A test never imports from `hub/src` or from a crate. What the page works out by itself, without asking a server, is tested in `shell/test` (`pnpm shell:test`). The types of answers come from `support/types.ts`, as the page has them.

## Time

A world starts at the real time and goes on, or stands at the time `at` names. `pass(ms)` and `setClock` move the clock of all servers of the test file; timers go by the real time. Work that a server does again and again waits for `round('routines')` and the like, unless `every` lets it go by itself.

A request returns after everything the server said before it on its event streams has arrived, and after its log lines are in `world.log`. So a test can say right after a request what somebody was told, or that nobody was told anything. What a server does after its answer is waited for with `waitFor`, or with `settled()`.

## Refusals

A test holds the status and the code of a refusal. A message that refuses a body begins with the place in it (`events.0.text: …`); a test holds the place and not the words after it, which each server has its own of. What a person reads on a page is said by the page, from the code.

## The log

`world.logged('mail.refused')` gives the lines of one event. A line's event name and the values in it are the same in both servers; how the values are written is not, so a test looks for the value (`@alice`, a code, a number) and not for the whole line.
