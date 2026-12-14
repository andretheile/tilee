# A benchmark for agents and models

`eval/` measures how well an agent with a model does Tilee's two jobs, on a hub you run: as the **builder** (build a tile, change one) and as the **assistant** (change a tile's data, answer questions about it). It drives the hub over HTTP as a signed-in account, the way the page does, so it works against any hub and any workspace, on a server or on a person's own computer. Every task is fixed and checked by a program; every run writes a result file, and one command puts the result files side by side.

Beside it, `load.mjs` measures the hub itself under many accounts: see [The hub under load](#the-hub-under-load).

## What it measures, and what not

- **Whether the result is right**, by checks a program makes: the tile's data after the run (these items gone, those still there, the date in the data), the published board (a new tile, placed, no new problems), and, where language is involved, words in the answer (it names these people and not those). No model judges anything.
- **How long a run took**, from the message to the end of the run, how the run ended (the hub's status and error kind), the agent and its version, the model the answer names (where the agent reports one) and how many activity lines (tool uses) the run showed.
- **Not**: how good a tile looks or feels (no browser, no screenshots), whether a tile works when pressed (the checks read its data and its page's source, they do not click), token counts or cost (the hub does not record them), and nothing about security: a task passed says nothing about what an agent could be steered to do.
- **Small numbers are anecdotes.** One repetition of nine tasks shows what goes wrong, not how often. Compare labels only with several repetitions, and read the failures, not only the shares.

## The test account

The benchmark changes the board of the account it signs in as: it restores the board to earlier versions, takes gallery starters onto it, places only a task's tiles, writes their data, chooses the agent (and, if you ask, the model) and starts conversations whose agent changes the board and spends its usage. **Run it only on an account made for it.** It refuses to start without `--test-account <handle>`, refuses when the account it signed in as has another handle, is an administrator or a page account, and prints what it will change before it starts. At the end it restores the board to what it was; every step stays in the board's history.

Make the account as any other (an invitation, or registration where the server has it), with a workspace, and sign its agent in on the page. The agent must be one the workspace has; the benchmark installs and configures nothing. Pass the account through the environment, never on the command line:

```sh
export TILEE_EVAL_HUB=https://tiles.example.org   # the address the page is opened at
export TILEE_EVAL_LOGIN=evaltester                # the account's handle or address
read -rs TILEE_EVAL_PASSWORD && export TILEE_EVAL_PASSWORD
```

The password is sent to the hub once, to sign in, and printed or stored nowhere.

Two things in the account's workspace reach into every task, and the benchmark removes neither:

- **Tiles the account already has.** The benchmark takes them off the board, but their folders and data stay in the workspace, and an agent reads them. A second birthdays tile with other people in it made one model fail three of six birthday questions here. The run's first lines name the tiles that are there; start from an account without tiles of the kinds the tasks use (birthdays, shopping, to-do, countdown, packing list).
- **The assistant's notes** (`memory/` in the workspace). The assistant writes down what it learned and reads it in the next run, so one repetition can know what an earlier one saw. Empty the folder before a run that is to be compared with others.

A benchmark run that is stopped (Ctrl-C, a closed lid) restores nothing: the board stays as the task it was in had set it up. Restore the version from before the run in the board's history before the next run.

## Running it

```sh
node eval/bench.mjs tasks                                   # the tasks, with their job and time limit
node eval/bench.mjs run --test-account evaltester --label "codex gpt-5 server" --task shopping-delete
node eval/bench.mjs run --test-account evaltester --label "codex gpt-5 server" --reps 3
node eval/bench.mjs run --test-account evaltester --label "opencode local own-pc" --agent opencode --model qwen3-coder --job assistant
```

- `--label` names the run in the table: say the agent, the model and the machine.
- `--agent` chooses the chat's agent (else the one chosen on the page); `--model` and `--effort` set the model and thinking level of the builder and the assistant for that agent, and stay set. Without them, the account's settings are used and recorded.
- `--task <id>` (repeatable) or `--job builder|assistant` picks tasks; without either, all run.
- `--reps <n>` runs each task n times in a row. Each repetition starts from the same board and the same data.
- `--out <folder>` puts the result file elsewhere than `eval/results/`.

A run of all nine tasks once takes a few minutes of setting up (the hub takes only so many board updates a minute from a workspace, so the benchmark paces itself, and it waits up to a minute once for the runner to commit the cleared board) plus the agent's own time. The task's time limit cancels a run that goes over it.

### When the builder offers the gallery first

The builder's manual (`workspace-template/manual/library.md`) tells it to search the library before it builds and, when an entry fits, to offer it and end its run without building; the page then shows the entries as cards with "Build something new anyway" below them. The benchmark answers such an offer as a person who wants a tile of their own does: it sends what that button sends (the product's `LIBRARY_BUILD_NEW_LINE`, then the original request), once, in the same conversation, and judges the task after that second run. Each of the two runs has the task's time limit; the task's time, and its activity lines, are those of both runs together. A builder that offers again after "Build something new anyway" fails the task (`run-ok`), and nothing more is sent.

## Results

The first results, with what they show and what they do not, are in [`REPORT.md`](REPORT.md).

Each run writes `eval/results/<date>-<label>.json`: the label, the date and times, the hub's revision (where the hub was built with one), the agent and its version, the model and thinking level asked for and the account's settings, the internet level of the assistant, the time zone the dates were made in, and per task and repetition: passed or not, the failing check's words, the result of every check, the time, how the run ended (`done`, `failed`, `cancelled`, `timeout`, or `refused` with the hub's code), `notRun` when it did not start (the board could not be set up, the hub refused the message, the hub went away), the model the answer named, the number of activity lines, the answer itself and the tiles the run added. Where the builder offered the library first, also `offered` (the entries it offered), `firstAnswer` (the first 500 characters of that first answer) and, if it offered again after "Build something new anyway", `offeredAgain`.

```sh
node eval/bench.mjs table                       # every file in eval/results/
node eval/bench.mjs table eval/results/2027-*.json
```

prints one table and writes it to `eval/RESULTS.md`: per label (files with the same label count together), the share of task runs passed for each job (for the builder also how many of its runs offered the gallery first, as "2× gallery first"), the median time of a run, and the tasks that failed, with how often. A task that did not start (its board could not be set up, the hub refused the message, for instance because the workspace was offline or the agent signed out) is not counted against the agent: it shows as "not run".

## The tasks

One file each in `tasks/`, named after its id:

| Task | Job | What it asks, and what is checked |
| --- | --- | --- |
| `countdown-build` | builder | A tile counting down to a date about 100 days ahead, the date in its data: a new tile placed, its data holds the date and was written in the run, its page reads its data, no new problems |
| `countdown-change` | builder | The gallery's countdown, changed: a second date in the data, the days in red under 14: the page changed and has more red in it than before, both dates in the data |
| `packing-list-build` | builder | A list one can add to and tick off, kept in its data, with three things to start: the three in a list in its data, each with a true or false, a page with an input that writes its data |
| `shopping-delete` | assistant | Two named items off the gallery's shopping list: those two gone, the fourteen others still there |
| `shopping-add` | assistant | Three items in one message: the three there however spelled, nothing lost, nothing twice |
| `birthdays-next-week` | assistant | "Which birthdays do we have next week?": the answer names the two whose birthday is next week (by calendar week and by the next seven days alike) and not the one just after, nor the others; the data unchanged |
| `todo-nothing` | assistant | A question about the to-do list whose answer is no: the answer says so; the data unchanged |
| `birthday-shopping` | assistant | Whose birthday is next, and what on the shopping list is for it: the answer needs both tiles |
| `einkauf-loeschen-de` | assistant | The German shopping list, a German message: the two items gone, the rest kept, the answer in German |

Each task starts from a board of its own: the account's board with nothing placed on it, then the gallery starters the task names, taken as the page takes them and filled with the task's data. Dates in a task are relative to the day of the run (in the account's time zone), so that a task means the same on every day.

### Adding a task

A task is a JSON file in `tasks/` named `<id>.json`:

```json
{
  "id": "todo-add",
  "job": "assistant",
  "about": "One line for the task list",
  "limitSeconds": 300,
  "vars": { "due": "@today+3d" },
  "tiles": { "todo": { "starter": "todo", "data": { "items": [] } } },
  "message": "Add 'call the plumber' to my to-do list, due {due:long}.",
  "checks": [
    { "check": "run-ok" },
    { "check": "list", "tile": "todo", "array": "items", "field": "text", "has": [["plumber"]], "added": 1 },
    { "check": "tile-data", "tile": "todo", "contains": ["{due}"] }
  ]
}
```

- `vars` are date tokens as the gallery's examples have them (`@today+3d`, `@week+1w`, `@month+1m`, `@today-30y+2d`; see `gallery/render.mjs`). `{name}` in the message, the data and the checks becomes the date `YYYY-MM-DD`, `{name:long}` the date in words. A token as a whole string in the data is made a date too.
- `tiles` names the gallery starters the board starts with (`gallery/starters/<name>`) and the data each gets; `lang` (`en`, the default, or `de`) is the language of the starters and of the message, and the account's language is set to it for the task (the agents answer in the account's language, which the page saves from the browser at the first sign-in); at the end the account gets back the language it had.
- The checks are in `lib/checks.mjs`: `run-ok`, `list` (`gone`, `has`, `keepRest`, `added`, `flag`), `data-unchanged`, `answer-names` (`names`, `not`; a name may be a list of spellings; a name of `not` counts only in a sentence or list line without a word that says it is outside what was asked, such as "not", "nothing", "after", "ago", "nicht", "erst": `OUTSIDE` in `lib/checks.mjs`), `answer-matches` (regular expressions), `answer-language` (code blocks and inline code do not count), `new-tile`, `tile-data` (`contains`, `fresh`), `tile-changed`, `tile-html` (`any`, `more`), `no-problems`. `"tile": "new"` is the tile the builder added. Every check reads typographic apostrophes and quotation marks in the answer as the plain ones. A check that is wrong in the file is refused when the tasks are loaded.
- Add the passing and the failing case to `test/checks.test.mjs`, and run `pnpm eval:test`.

## Its own tests

`pnpm eval:test` runs the checks against made-up outcomes, a builder that offers the library first against a stand-in of the hub object, and the table against a result recorded with the stand-in agent of the runner's tests (`test/examples/`); these need no hub. It also runs the load benchmark small (`test/load.test.mjs`: 20 accounts, 3 runners, 3 pages, two seconds a stage, every stage but `sleep`), which needs the built hub (`pnpm build`) and takes about three minutes.

## The hub under load

`load.mjs` answers whether one hub carries many accounts, of which some are active at once, and where it gives way first. It starts **a hub of its own**: the built hub (`hub/dist`) as a child process on 127.0.0.1, with a data folder in the system's temporary folder, and it ends that process and removes the folder when it is done, also after a failure or Ctrl-C. It takes no address of a hub to aim at, and there is no way to give it one: it is a measurement of the hub's code on a machine, not a tool to load someone's server.

Nothing in the hub is changed or switched for it. The stand-ins come in through the paths a runner and a browser take, with the hub's limits as they are. The command is the hub's trusted proxy (`TRUSTED_PROXIES=127.0.0.1`) and gives each stand-in an address of its own in `X-Forwarded-For`, as the proxy in front of a server gives each visitor theirs; otherwise the limit of sign-ins per address would refuse the pages. A small module loaded into the hub's process (`load/observer.mjs`) measures what the hub measures itself, how late a timer due every 10 ms fires, once a second, so that each stage has its own numbers: the hub's own report looks back over 10 minutes.

### What it measures, and what not

- **Seeding**: N made-up accounts (`person00001`, … at `example.org`), each a person with a workspace the server runs, a workspace token, and a board of a few gallery starters with their example data (`load/board.mjs`); the accounts whose runner connects also have a small tile with a database query. The accounts are written with the hub's own store classes before the hub starts (an invitation and its acceptance each, as the admin command and the invitation form do); the boards, histories and data through the hub as each account's runner uploads them (a hub restarted after every 2,000 accounts, because a hub keeps every data file it wrote open and one hub runs out of files from about 3,400 on macOS); one shared tile per account (to its neighbour, through a list, to edit) as the sharing dialog does. Skipped compared with a real registration: the mails, a scrypt hash per password (the accounts share one password, hashed once), the onboarding, the provisioner's job that makes a container, the agents' sign-ins, and git (the history is one commit). Seeding then waits for the hub's collector to share the uploaded boards into its store of files (a minute after the hub's start), so that the stages start from a data folder as a hub that has run a while leaves it.
- **Stand-in runners** (`load/runner.mjs`) hold the trigger stream and, at every connect, send what a real runner sends then (both boards, the history, the lists of tile runs, sites and offers, the refresh status, the agents with one signed in, the secrets' names and key, the projects, the database's usage, and they read their refresh status, projects and agents' access). They answer every trigger: a chat run is played from a recorded stream of a real agent CLI (`runner/test/fixtures/streams/claude-session.jsonl`) through the runner's own parser, over `--run-seconds`, its events delivered at most every 300 ms and a failed delivery tried again, as the runner does; a query gets canned rows. They leave out everything a workspace does on its own: refresh scripts, jobs, git, the agent's own processes and their `bin/board` calls, sites and projects.
- **Stand-in pages** (`load/page.mjs`) sign in with handle and password, load what the board loads (the board, the event stream, the account, assets, shares, agents, connections, jobs, onboarding, every tile's document from the second listener and its data, the query), and in the active stages read and write tiles' data, visit the tile their neighbour shares, ask the query, search by words (there is no embedding service, so the hub searches by words), and send the assistant messages whose run's end they wait for on their event stream. They run no tile's code, load no page script or style, and keep no cache.
- **Not measured**: the workspaces. A container's memory and an agent's processes are what a server runs out of first, and this benchmark has none. Nor the proxy, TLS or a network: everything runs on one machine, over loopback, and the stand-ins share the machine's processors with the hub. Mail, Telegram, the embedding service, galleries with an address and a tile's libraries are not set up.

### The stages

Each runs for `--seconds` (60 by default) in one hub, in this order, each adding to the one before:

| Stage | What happens |
| --- | --- |
| `start` | The hub is started three times with the N accounts, and three times with 10 accounts seeded alike: the time from its start to its first answer |
| `idle` | Nobody connected: what the hub costs doing nothing |
| `connected` | The runners connect, then the pages sign in and load (half of them of accounts whose runner is connected), then nothing but what they do by themselves |
| `active` | Each page does `--rate` actions a second (0.1 by default: 40 % reads, 25 % writes, 15 % visits to a shared tile, 10 % queries, 10 % searches), and one page in ten starts a chat a minute |
| `ramp` | The reads, writes and visits are doubled every `--seconds`, until the main loop's 99th of 100 is over 100 ms, more than 1 % of requests fail or are refused, the benchmark itself cannot keep the pace, or `--ramp-ceiling` (512) is reached. Queries and searches stay as they were: the hub limits them per account and minute |
| `sleep` | The stand-in provisioner of the hub's tests (`hub/test/stand-in-provisioner.ts`) says it starts and stops the runners' workspaces; their pages close; once they fell asleep (a minute after the last page, as `SLEEP_AFTER=1` says; the hub asks only runners connected for two minutes), a quarter of them is visited, which wakes them, and each sends a chat message |

### Running it

```sh
pnpm build
node eval/load.mjs run                                  # 1,000 accounts, 100 runners, 100 pages, 60 s a stage
node eval/load.mjs run --accounts 5000 --label "5000 accounts"
node eval/load.mjs run --accounts 200 --runners 20 --pages 20 --seconds 15 --stage start --stage idle
node eval/load.mjs table                                # every file in eval/load/results/
```

`--accounts`, `--runners`, `--pages` and `--seconds` set the size; `--stage <name>` (repeatable) picks stages (the order stays); `--rate`, `--tiles` (starters per board), `--run-seconds` (a chat run's length) and `--ramp-ceiling` the rest; `--label` names the run; `--out` puts the result elsewhere. A full run with the defaults takes 15 to 25 minutes, most of it the stages' minutes, and uses the machine's processors fully in the ramp. Run it on a machine that does nothing else.

### Reading it

Each run writes `eval/load/results/<date>-<label>.json`; `node eval/load.mjs table` prints every result as a table and writes it to `eval/LOAD.md`, with the requests of each run's active stage by kind. Per stage:

- **Main loop**: how late a timer due every 10 ms fired, median, 99th of 100 and longest, in milliseconds. One request that holds the loop for 100 ms makes everything else wait as long; the 99th is what people feel. A median of about 2 ms is what the timer itself costs on macOS and nothing of the hub's.
- **Memory**: the hub's whole process (its workers included) at the stage's start and end, and the most; also its heap at the end in the JSON. macOS compresses memory a process does not touch, which lowers the resident size of a quiet hub; compare memory between stages of one run rather than between machines.
- **Processor**: the share of one core the hub used over the stage, its workers included.
- **Requests**, per kind (`page.board`, `page.data-put`, `runner.snapshot`, `chat.run`, …): how many, median, 95th, 99th, longest, and the failures by status and code. A 429 or a 503 `busy` is a refusal of the hub's to come back later (counted as `refused`); every other failure is one too many.
- **The hub's own report** (`load.json`) at the stage's end, as `hub admin load` shows it: its loop over the last 10 minutes, its streams, runners, waiting triggers and work per kind, and in `peaks` the most of these seen during the stage.
- **Sizes**: `hub.sqlite` with its log, and the whole data folder.
- **The benchmark's own loop**: when it is late, the benchmark set the pace, not the hub.

The numbers compare only between runs on the same machine: the stand-ins share its processors with the hub, and a laptop is not the server. The JSON names the machine (processor, cores, memory, operating system, Node's version) and the commit; it names no person and no address.
