# 10. Quality

The [five goals](01-introduction-and-goals.md#quality-goals) of chapter 1 as scenarios: what happens, what must then be true, what was measured last, and what checks it.

**About the numbers.** They were measured with made-up accounts and everything on one computer, and compare only with others from the same computer. The line under M9 says when and how. "The old hub" is the one in TypeScript, which this one replaced. None of the numbers may get worse without a reason that is written down.

## Overview

| Goal | In short | Scenarios |
|---|---|---|
| **Safe with strangers' code and words** | Everybody reaches only what they were given, also when they try | S1 to S6 |
| **Nothing lost, nothing half** | Old or new, never in between | N1 to N5 |
| **Easy to run small** | One command, little memory, every part can be left out | E1 to E4 |
| **Room for very many** | It costs what is used, not what there is | M1 to M9 |
| **Easy to change** | One place for a change, and a machine that says whether it held | C1 to C4 |
| **Pleasant to use** | Readable for everybody, on every device, in both languages | P1 to P3 |

## Safe with strangers' code and words

| | What happens | What must be true | Checked by |
|---|---|---|---|
| S1 | A tile tries to read the page, the session, another tile or the network | It gets nothing. What browsers do not refuse is [written down](11-risks.md#what-a-tile-can-send-out) | Browser tests |
| S2 | Somebody asks for a tile that is not shared with them | The same answer as for a tile that does not exist | Tests of the hub: the rule against a second one, written separately, for every kind of visitor and 250 random mixes |
| S3 | An owner stops sharing while somebody's change is on its way | Once "stop" is answered, no change of theirs takes effect | Tests of storage and the hub |
| S4 | An agent is talked into reading secrets, or into sending out what an assistant sees | A builder's run cannot read other agents' sign-ins, an assistant's commands have no network | Tests of the workspace, some of them in the real container |
| S5 | Another server lies, repeats a message or says too much | It learns and changes nothing that was not shared with it, and is told to slow down | Tests with servers written from the protocol's page alone |
| S6 | Somebody guesses passwords from very many addresses | They keep out only new addresses of their own networks, and lock no handle | Tests of the limits |

## Nothing lost, nothing half

| | What happens | What must be true | Measured last | Checked by |
|---|---|---|---|---|
| N1 | The hub is killed in the middle of work, three times | Everything that was answered is there, every run ends, everybody comes back by themselves | Down for 0.07 s (the old hub: 2.6 s), everybody back 4.5 s later | `eval/stress.mjs`, `hub-kill` |
| N2 | An operator updates the hub | The same | Down for 0.23 s at most (the old hub: 2.5 s), everybody back 4.9 s later | `hub-stop` |
| N3 | The power fails | The server comes up by itself with everything on it | | A journey |
| N4 | Two people change one tile at once | Both changes are in it, or one of them hears that it changed | | Browser tests |
| N5 | A workspace loses its connection during a run | The run goes on and its answer arrives, or it ends as failed within five minutes and a bit | 50 of 50 went on, last after 6 s; after a restart 50 of 50 ended, last after 303 s | `runner-loss` |

## Easy to run small

| | What happens | What must be true | Measured last |
|---|---|---|---|
| E1 | Somebody with a Linux computer and two host names sets up a server | Three settings in one file, three commands | The journeys set up their servers as the guide says |
| E2 | A hub has nothing to do | It takes little | 42 MB of memory with 1,000 accounts (the old hub: 213 MB); a workspace about 180 MB idle and 660 MB after runs |
| E3 | An operator wants no mail, no search by meaning, no AI | Every one of them can be left out, and the board works | Browser tests run without them |
| E4 | A server is lost | A backup of one folder brings everything back but the agents' sign-ins and secrets | A journey loses a server and gets it back |

## Room for very many

| | What happens | What must be true | Measured last |
|---|---|---|---|
| M1 | 1,000 or 5,000 accounts, 100 pages and 100 workspaces active at once, more and more requests | The slowest of 100 waits less than 100 ms for the hub's attention, and less than 1 % of requests fail | Held at 3,740 requests a second (4 ms), the most that the benchmark could send beside it. The old hub held 1,920 (17 ms), and at 2,400 people waited up to a minute |
| M2 | A server has 5,000 accounts and not 10 | It starts about as fast | 0.03 s and 0.03 s (the old hub: 7.7 s and 0.6 s) |
| M3 | 5,000 workspaces sleep | Looking after them takes no time anybody notices | 0.04 s a round, 36 s before it was mended |
| M4 | A tile shared with everybody changes, and 2,000 people are online | Saving it stays quick | 3.5 ms, 96 ms before |
| M5 | A change is to be heard by 5,000 open boards | All hear it before a person would notice | 82 ms (the old hub: 101 ms) |
| M6 | A person opens a board, and 1,000 tiles are shared with everybody | It is quick | 2 ms, 50 ms before |
| M7 | One account or one workspace floods the hub | The others notice nothing | The slowest of 100 waited 3 ms instead of 1.1 |
| M8 | 100 connections stop reading | They are cut, and memory stays | 100 of 100 cut, 30 MB more at most |
| M9 | 1,000 people sign in at the same moment | All are in within three minutes | All 1,000 were in after 127 s. The old hub let 424 in and told the others that they had tried too often |

M1, M2, M5 and M7 to M9, and N1, N2, N5 and E2 above: 25 December 2026, the hub in Rust and the old one after each other on one machine with 4 processors, [load](../../eval/LOAD.md) and [stress](../../eval/STRESS.md). M3, M4 and M6 are the old hub's: [pull request 119](https://github.com/andretheile/tilee/pull/119).

## Easy to change

| | What happens | What must be true |
|---|---|---|
| C1 | A new kind of small thing is kept for each account | No change to the form of any file, and none outside its area |
| C2 | A new agent comes, or one changes its output | One adapter changes |
| C3 | The inside of a crate is written anew | No test from outside changes |
| C4 | Somebody proposes a change | GitHub says within the hour whether the behaviour held, without a secret and without a person |

What the move to Rust did to this was counted before and after, on 24 and 25 December 2026, by the same rules and without tests. A part was a file in the old hub, as each could use all others, and is a crate in the new one.

| | Old hub | New hub |
|---|---|---|
| Parts | 249 files | 34 crates of 639 files |
| Longest file | 6,276 lines | 864 lines |
| Files of more than 1,000 lines | 16 | none |
| Parts that need each other in a ring | 47 in the largest | none: Cargo refuses that |
| Others that a part uses | 6.5 on average, 126 at most | 4.9 on average, 20 at most |
| Types, functions and constants that another part uses | 1,822 | 772 |
| Methods that another part uses | 1,211 | 2,672 |
| Text without comments | 3.4 million characters | 3.7 million characters |

So there is not less code. What got simpler is finding out what a change can touch: a part has a border that the compiler holds, and uses few others. Less than half as many names are to be known, while more is done by methods of their types. What only its own crate uses is `pub(crate)`, so the compiler also finds what nobody uses any more.

## Pleasant to use

Not among the five that shape the architecture, but held by tests.

| | What must be true | Checked by |
|---|---|---|
| P1 | Text has a contrast of at least 7:1 in every new look, and everything to press is large enough for a finger | `pnpm looks` |
| P2 | Everything on the page works by keyboard and on a phone, in English and German | Browser tests |
| P3 | A visitor on a slow connection sees a public tile soon | 1.4 s at 1.6 Mbit/s, 2.8 s before ([pull request 119](https://github.com/andretheile/tilee/pull/119)) |
