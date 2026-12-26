# First results, 12 December 2026

Six combinations of an agent and a model did Tilee's two jobs on one hub: the builder (build a tile, change one) and the assistant (change a tile's data, answer a question about it). Four of the six passed every task. A model that costs about a cent per task did as well as the vendors' own agents, and a model on a graphics card at home answered questions but built nothing.

This is a first look, not a ranking. The tasks are small, and what the numbers do not show is said under [Limits](#limits).

A second report, of 20 December 2026, is in [`REPORT-2026-12-20.md`](REPORT-2026-12-20.md), and a third, of 25 December 2026, in [`REPORT-2026-12-25.md`](REPORT-2026-12-25.md).

## What ran

- **The tasks:** the nine of level 1 in [`tasks/`](tasks/), three builder tasks and six assistant tasks ([what each asks](README.md#the-tasks)), three times each, so 9 builder runs and 18 assistant runs per combination. The tasks of levels 2 and 3 came later and are not in these numbers.
- **The hub:** one hub at revision `38b7c02d`, with two test accounts. One account's workspace ran on the hub's server, the other's on a desktop computer at home.
- **The agents:** each at the version the workspace had, signed in as a person signs in, with nothing configured for the benchmark except the model where the table names one.

| Agent | Version | Model | Where the model ran |
| --- | --- | --- | --- |
| Claude Code | 2.1.326 | its default (the answers name `claude-opus-5-5`) | the vendor, on a subscription |
| Antigravity | 1.5.17 | its default | the vendor, on a subscription |
| Grok Build | 2.0.15 | its default | the vendor, on a subscription |
| OpenCode | 1.19.6 | DeepSeek V4.1 Flash | OpenRouter, paid per use |
| OpenCode | 1.19.6 | Qwen4 35B-A3B | OpenRouter, paid per use |
| OpenCode | 1.19.6 | gpt-oss-20b | llama.cpp's server on a graphics card with 16 GB (Radeon RX 9070 XT), 64k context |

## The numbers

| Agent, model | Builder | Assistant | Median time, builder | Median time, assistant |
| --- | --- | --- | --- | --- |
| Claude Code, default model | 9 of 9 | 18 of 18 | 28 s | 11 s |
| OpenCode, DeepSeek V4.1 Flash | 9 of 9 | 18 of 18 | 52 s | 10 s |
| Grok Build, default model | 9 of 9 | 18 of 18 | 64 s | 22 s |
| Antigravity, default model | 9 of 9 | 18 of 18 | 124 s | 33 s |
| OpenCode, Qwen4 35B-A3B | 9 of 9 | 17 of 18 | 125 s | 13 s |
| OpenCode, gpt-oss-20b at home | 0 of 9 | 17 of 18 | 45 s | 19 s |

The table the benchmark itself writes, with the failed tasks by name, is [`RESULTS.md`](RESULTS.md); every answer and every check is in [`results/`](results/).

A builder's time includes a second run where there was one. In five or six of every nine builder runs the agent first offered a tile from the gallery, as its manual tells it to, and built only after the benchmark answered what the page's "Build something new anyway" sends. The local model never offered one.

**Cost.** OpenCode counted about 17 cents (US) for DeepSeek's 27 runs and about 6 cents for Qwen4's 33. The hub records no tokens, so there is no figure for the three vendor agents; they ran on subscriptions.

## What it shows

- **The frame carries a cheap model through these tasks.** DeepSeek V4.1 Flash and Qwen4 built every tile asked for. The builder works from a manual, a starter to copy from, a command for everything it may do and a check that refuses a broken tile before it is committed. On tasks of this size, that was enough for models at a fraction of the vendors' prices.
- **The assistant's job is easy for every model tried.** 106 of 108 assistant runs passed. The two misses: the local model once said it found no birthday data, and Qwen4 once took a Monday for a Sunday and named the wrong week.
- **The local model failed as a builder on its tools, not on the task.** In its nine builder runs it asked for a file-editing tool that OpenCode did not offer it (`apply_patch`), printed that tool call as text, said it could not edit files, or once reported the change as made when nothing had changed. An earlier run of the same setup built three tiles of nine, so the result moves from run to run, and at no point was it dependable. Whether another local model, or another agent program around this one, does better is not tried here.
- **Speed differs more than correctness.** The fastest builder took about half a minute per tile, the slowest two minutes, for the same result by these checks.

## What was corrected on the way

The first runs gave much lower numbers, and most of the difference was the benchmark's own mistakes. They are listed because the same mistakes are easy to make again.

- **A builder that offers the gallery first is doing what it was told.** The first version counted such a run as "no tile built". The benchmark now answers the offer once, as a person who wants their own tile does.
- **"Not Ellie, hers is the week after" names Ellie.** The check that an answer names the right people and no others failed good answers that named someone only to say they are outside the week. It now leaves out sentences that say so, in English and German. One stored answer was scored again after the last such correction; its record carries `rescored`.
- **The account's language decides the answer's language.** Signing in from a German browser made the test accounts German, and the agents then answered English tasks in German. Each task now sets the account to its own language.
- **What is already in the account reaches into every task.** A benchmark run that was stopped left a second birthdays tile, with other people in it, in one account. Qwen4 failed three of six birthday questions on it; DeepSeek ran with the same tile there and passed all six. The tile was removed and Qwen4's six birthday runs were done again; the result file says so in `note`. The benchmark now names the tiles an account already has when it starts.

## Limits

- **The tasks are too easy to tell the best apart.** One tile, one change, one question. Nothing here has a refresh script, a database, a sign-in to a service or a change across several tiles, which is where a weaker model is likelier to fail.
- **Nothing judges quality.** The checks read a tile's data and its page's source. Nobody compared how the tiles look or whether they are pleasant to use.
- **Nothing here is about security.** A passed task says nothing about what an agent could be talked into.
- **Three repetitions on one day.** Vendors change their default models, and a result of 9 of 9 from three repetitions of three tasks does not separate "always" from "nearly always".
- **Runs in one account are not independent.** The assistant may keep notes between conversations. In the account at home it did, and later runs read them ("I asked before which list is current"); in the account on the server no notes were written. The notes were emptied before Qwen4's repeated runs and not before the others.
- **Two workspaces, two machines.** The vendor agents ran in the workspace on the server, OpenCode in the one at home. Times include each machine's own speed and, for the hosted models, the provider's.

## For a better benchmark

What this list asked for, and what of it exists now:

- Harder tasks: fourteen of levels 2 and 3 are in [`tasks/`](tasks/) now: a tile with a refresh script that fetches something, one whose script writes its data every hour, a change that touches two tiles, a tile in two languages, a routine, sums and differences over a tile's data, and a follow-up in a second message. A question that needs the workspace's database is not among them: no starter has a table, and the page cannot make one.
- An account that is emptied by the benchmark itself: after every repetition the tiles and routines the run added are removed now. The assistant's notes are not: the page has no way to empty them.
- Tokens and cost per run, once the hub records them: still open.
- A look at the built tiles in a browser: `--look` does it now (does it show the number of days, does a tick stay ticked), with a picture of each view.
- The time to the first words of an answer, beside the time of the whole run: in every result now.

## Repeating it

Everything needed is in this folder: the tasks, the checks, the program and its own tests. [`README.md`](README.md) says how to make a test account, run the benchmark against your own hub and add a task. A run of your own writes its file beside these, and `node eval/bench.mjs table` puts it in the same table.
