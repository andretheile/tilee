# A benchmark for agents and models

`eval/` measures how well an agent with a model does Tilee's two jobs, on a hub you run: as the **builder** (build a tile, change one) and as the **assistant** (change a tile's data, answer questions about it). It drives the hub over HTTP as a signed-in account, the way the page does, so it works against any hub and any workspace, on a server or on a person's own computer. Every task is fixed and checked by a program; every run writes a result file, and one command puts the result files side by side.

Beside it, `share.mjs` measures how several people get on with one model ([Several people on one model](#several-people-on-one-model)), and `load.mjs` the hub itself under many accounts ([The hub under load](#the-hub-under-load)).

## What it measures, and what not

- **Whether the result is right**, by checks a program makes: the tile's data after the run (these items gone, those still there, a date or a number in the data), the published board (a new tile, placed, a refresh script that runs, both languages, no new problems), the account's routines, and, where language is involved, words and numbers in the answer (it names these people and not those, it names this sum). No model judges anything.
- **How hard**: each task has a level. Level 1 is one tile and one step (the first nine tasks); level 2 two tiles, a step that needs thought, or a follow-up in a second message; level 3 a refresh script, a routine or the database. The table gives the share per level, so that "9/9 at level 1, 4/9 at level 3" can be read.
- **How long a run took**, from the message to the end of the run, and how long to its first event (an activity line or the first words) and to the first words of its answer, as the page's chat sees them; how the run ended (the hub's status and error kind), the agent and its version, the model the answer names (where the agent reports one) and how many activity lines (tool uses) the run showed.
- **With `--look`, what the tile shows in a browser**: Chromium, headless, opens the board as the test account and looks at the builder's tile at a desktop's size and a phone's (390 wide): that its frame shows something, that it does not scroll sideways on the phone, that it raised no script error, and the task's own steps (it shows the number of days; a ticked item stays ticked after the page is loaded again). It also counts what a person could not read or reach on the tile. A picture of each view is kept.
- **Which of two tiles a person likes better**, with [`compare`](#two-labels-side-by-side): it puts the pictures of two labels side by side and does not say which is which.
- **Not**: how good a tile looks or feels, unless a person compares the pictures (the look tells only whether something is there, whether the steps work and what can be measured), token counts or cost (the hub does not record them), and nothing about security: a task passed says nothing about what an agent could be steered to do.
- **Small numbers are anecdotes.** One repetition of the tasks shows what goes wrong, not how often. Compare labels only with several repetitions, and read the failures, not only the shares.

## The test account

The benchmark changes the board of the account it signs in as: it restores the board to earlier versions, takes gallery starters onto it, places only a task's tiles, writes their data, chooses the agent (and, if you ask, the model) and starts conversations whose agent changes the board and spends its usage. **Run it only on an account made for it.** It refuses to start without `--test-account <handle>`, refuses when the account it signed in as has another handle, is an administrator or a page account, and prints what it will change before it starts. At the end it restores the board to what it was; every step stays in the board's history.

Make the account as any other (an invitation, or registration where the server has it), with a workspace, and sign its agent in on the page. The agent must be one the workspace has; the benchmark installs and configures nothing. Pass the account through the environment, never on the command line:

```sh
export TILEE_EVAL_HUB=https://tiles.example.org   # the address the page is opened at
export TILEE_EVAL_LOGIN=evaltester                # the account's handle or address
read -rs TILEE_EVAL_PASSWORD && export TILEE_EVAL_PASSWORD
```

The password is sent to the hub once, to sign in, and printed or stored nowhere.

What a run adds is taken away after every repetition: the board goes back to the task's own (one restore in the board's history, which removes the folders of the tiles the run added) and the routines the run added are deleted, as the page deletes one. The result says what was removed (`cleaned`). The data of a removed tile stays with the hub for 7 days, as for any tile that leaves a workspace; a tile of the same name made later starts from it, so a check of new data asks that it was written in the run (`fresh`).

Two things in the account's workspace reach into every task, and the benchmark removes neither:

- **Tiles the account already has.** The benchmark takes them off the board, but their folders and data stay in the workspace, and an agent reads them. A second birthdays tile with other people in it made one model fail three of six birthday questions here. The run's first lines name the tiles that are there; start from an account without tiles of the kinds the tasks use (birthdays, shopping, to-do, countdown, meters, budget, shared costs, weather, packing list). `node eval/bench.mjs clean --test-account <handle>` lists every tile the account has and removes what the page can remove: on a board that lives on the hub the tile and its folder; on a workspace's board the page can only take a tile off the board, so there the folders stay, and the command says which. It deletes the account's routines too. It refuses what `run` refuses.
- **The assistant's notes** (`memory/` in the workspace). The assistant writes down what it learned and reads it in the next run, so one repetition can know what an earlier one saw. The page has no way to empty them, so the benchmark cannot: empty the folder in the workspace before a run that is to be compared with others.

A benchmark run that is stopped (Ctrl-C, a closed lid) restores nothing: the board stays as the task it was in had set it up. Restore the version from before the run in the board's history before the next run.

## Running it

```sh
node eval/bench.mjs tasks                                   # the tasks, with their level, job and time limit
node eval/bench.mjs run --test-account evaltester --label "codex gpt-5 server" --task shopping-delete
node eval/bench.mjs run --test-account evaltester --label "codex gpt-5 server" --reps 3
node eval/bench.mjs run --test-account evaltester --label "codex gpt-5 server" --level 2 --level 3 --look
node eval/bench.mjs run --test-account evaltester --label "deepseek openrouter" --agent opencode --model openrouter/deepseek/deepseek-v4.1-flash --job assistant
node eval/bench.mjs clean --test-account evaltester         # lists the account's tiles and removes them
```

- `--label` names the run in the table: say the agent, the model and the machine.
- `--agent` chooses the chat's agent (else the one chosen on the page; `server` is the server's own AI); `--model` and `--effort` set the model and thinking level of the builder and the assistant for that agent, and stay set. Without them, the account's settings are used and recorded.
- `--task <id>` (repeatable), `--job builder|assistant` and `--level <n>` (repeatable) pick tasks; without any, all run. `--level 2 --level 3` runs the harder tasks only.
- `--reps <n>` runs each task n times in a row. Each repetition starts from the same board and the same data, and ends with what it added removed.
- `--look` looks at each builder task's tile in a browser after its run (below). Without it nothing changes and no browser is needed.
- `--out <folder>` puts the result file elsewhere than `eval/results/`.

A run of every task once takes several minutes of setting up (the hub takes only so many board updates a minute from a workspace, so the benchmark paces itself, and it waits up to a minute once for the runner to commit the cleared board) plus the agent's own time. The task's time limit cancels a run that goes over it.

A task that needs the internet (`needs` in its file; `tasks` shows it) first runs its tiles' refresh scripts, as the page's "Refresh now" does; when one fails because the workspace could not reach the service, the agent is not asked and the task counts as not run. A failure after the run, when the service was reachable before it, is the agent's.

### Several messages

A task may send `messages`, one after another in the same conversation, each once the run before it ended; the checks judge the end. The time limit is per message, and the task's time is the sum. A run that does not end well sends nothing more. This is how a task tests that an agent picks up its conversation again ("put milk on the list", then "make that oat milk instead").

### A look in a browser

With `--look`, after each builder task's run, Chromium (from the root package's development dependency `@playwright/test`; `pnpm exec playwright install chromium` once) starts headless, signs in with the benchmark's own session (its cookie: no password is typed into a page) and opens the board as the test account, in the account's time zone and the task's language:

- at a desktop's size (1280 × 860) and a phone's (390 × 844), the tile on the board: its frame must show something (text, or a drawing: `svg`, `canvas`, `img`), and on the phone it must not be wider than its frame;
- in both sizes, on the board and opened (`/widget/<name>`), in light and dark: what a person could not read or reach, by the rules that `bin/board see` has for the builder ([`faults.js`](../crates/workspace/src/fenced/see/faults.js): cut, a word broken in its middle, wider than its frame, too small, too pale, text on text, too small for a finger, nothing drawn). That is counted and fails no task. The dark is another view only where the account's look follows the device. The other language of a tile is not looked at;
- then the task's `look` steps in the opened tile, in order;
- the board's problems are read after the look: a script error the tile raised in the browser is one of them by then (the page reports it to the hub), so `no-problems` fails on it.

The result has a check `look` (failed with what was not seen), the steps, the `faults` (each once, with its `places`; `notMeasured` says why there are none to know of), and the names of the pictures: `<result file>-pictures/<task>-<rep>-desktop.png`, `-desktop-opened.png`, `-phone.png`, `-phone-opened.png` and, after the steps, `-opened.png`, beside the result file, in a folder git ignores. When the browser does not start, the look is not made, and the result says so: it is not counted against the agent.

A step of `look` is one of:

- `{ "shows": "<pattern>" }`: the tile's visible text matches the regular expression (case ignored); or `{ "shows": { "role": "checkbox", "name": "<pattern>", "checked": true } }`: an element of that role (or of one of a list of roles) and accessible name is visible, ticked or not; or `{ "shows": { "text": "<text>" } }`.
- `{ "shows": { "role": "textbox", "value": "<pattern>" } }`: a field that holds this. `{ "hides": … }`, as `shows`: the tile does not show it, or stops within ten seconds.
- `{ "press": { "role": …, "name": … } }` or `{ "press": { "text": … } }`: presses it. With `"unless": …` (as `shows`) only when the tile does not show that, for a form that is behind a button on some tiles; with `"until": "<pattern>"` again and again, up to 40 times, until the tile shows that.
- `{ "choose": "<pattern>" }`: takes the choice of that name, whether it is an option of a list, a radio button, a tab or a button.
- `{ "type": "<text>", "into": { "role": "textbox" }, "enter": true }`: types into it, then Enter; in a list to choose from it takes the choice that has this word. With `"slowly": true` key by key, behind what the field holds.
- `{ "stays": … }`: loads the page again, then as `shows`.
- `{ "stands": "<pattern>" }`: what the pattern finds is the same three seconds later.
- `{ "reads": ["<pattern>", …] }`: a person can read each of them without swiping sideways: nothing around it cuts it off, a word is in one line, and its letters are not tiny.
- `{ "draws": ["<pattern>", …] }`: the tile has a drawing of at least 120 by 50 pixels, and its text names each of them (which nobody asks of a `canvas`, whose words are not text).
- `"tile": "<key>"` in a step looks in another of the task's tiles; `"at": "phone"` at the opened tile on a phone, and `"at": "board"` at the tile at rest on the board.

Elements are found by their role and name or their text, as a person or a screen reader finds them, never by a selector of one tile's source: a tile whose checkbox has no name a screen reader could read fails a step that looks for it.

### Two labels side by side

```sh
node eval/bench.mjs compare eval/results/2027-01-10-seeing.json eval/results/2027-01-10-not-seeing.json
node eval/bench.mjs compare --key eval/results/compare-3f9a.key.json --answer "3f9a:LR=RL"
```

The first makes a page out of the pictures of two labels, run with `--look`: for each task and repetition that both have, the two tiles beside each other, on a phone and on a computer, on the board and opened. The order of the pairs and the side of each label are drawn by lot, and the page says nothing of them. It is one file, which can be sent to whoever chooses; the `key.json` beside it stays with you. At its end the page gives a line, and the second command says from it which label was the better one how often, and how often chance alone would give such a lead. A pair of which one has no tile to show is left out: the table counts that run as failed. The pictures show what is on the test account's board, so they are only for whoever may see that.

### With and without the builder's look at its tile

`bin/board see` lets a builder look at the tile that it makes. Whether that makes better tiles is measured with two labels, whose workspaces differ in nothing but the browser that draws the tile. It is a part of the workspace's image, and `WITH_BROWSER=0` leaves it out. For a workspace on your own computer ([docs/running-a-server.md](../docs/running-a-server.md#a-workspace-on-your-own-computer)), one after the other, over the same volumes, so that the agent stays signed in:

```sh
TILEE_WORKSPACE_IMAGE=tilee-workspace:seeing docker compose -f compose.workspace.yaml up -d --build
node eval/bench.mjs run --test-account evaltester --label seeing --job builder --reps 3 --look
TILEE_WORKSPACE_IMAGE=tilee-workspace:not-seeing WITH_BROWSER=0 docker compose -f compose.workspace.yaml up -d --build
node eval/bench.mjs run --test-account evaltester --label not-seeing --job builder --reps 3 --look
```

Give `WITH_BROWSER=0` with every start of the second: the compose file builds the image each time, and without it the browser is there again. `docker compose -f compose.workspace.yaml exec workspace ls /usr/lib/chromium` says whether it is. The agent, the model and the thinking level are the same for both.

In the table, "looked" counts the runs in which the builder asked for a look. The second label has some too: the manual tells every builder to look, and there it hears that it has no browser and goes on without. "Faults" says how many each label left. Then compare the pictures.

### A model on your own computer

[`local/`](local/README.md) runs the daily tasks with a model on your own graphics card, each repetition with a hub and a workspace of its own in Docker: one command, without a server and without a test account to make.

### When the builder offers the gallery first

The builder's manual (`workspace-template/manual/library.md`) tells it to search the library before it builds and, when an entry fits, to offer it and end its run without building; the page then shows the entries as cards with "Build something new anyway" below them. The benchmark answers such an offer as a person who wants a tile of their own does: it sends what that button sends (the product's `LIBRARY_BUILD_NEW_LINE`, then the original request), once, in the same conversation, and judges the task after that second run. Each of the two runs has the task's time limit; the task's time, and its activity lines, are those of both runs together. A builder that offers again after "Build something new anyway" fails the task (`run-ok`), and nothing more is sent.

## Results

The first results, with what they show and what they do not, are in [`REPORT.md`](REPORT.md). The second, of 20 December 2026, are in [`REPORT-2026-12-20.md`](REPORT-2026-12-20.md): two local models on all 23 tasks. The third, of 25 December 2026, are in [`REPORT-2026-12-25.md`](REPORT-2026-12-25.md): a builder with and without a look at its tile. The fourth, of 30 December 2026, are in [`REPORT-2026-12-30.md`](REPORT-2026-12-30.md): a local model in three agent programs, on what one person asks for in daily use. The fifth, of 1 January 2027, are in [`REPORT-2027-01-01.md`](REPORT-2027-01-01.md): several people on one local model at the same time. How the hub does under load and under stress is in [`LOAD.md`](LOAD.md) and [`STRESS.md`](STRESS.md).

Each run writes `eval/results/<date>-<label>.json`: the label, the date and times, the hub's revision (where the hub was built with one), the agent and its version, the model and thinking level asked for and the account's settings, the internet level of the assistant, the time zone the dates were made in, whether it looked (`look`), and per task and repetition: its level, passed or not, the failing check's words, the result of every check, the time, the time to the first event and to the first words (`firstEventMs`, `firstWordsMs`; none for a run without an answer), how the run ended (`done`, `failed`, `cancelled`, `timeout`, or `refused` with the hub's code), `notRun` when it did not start (the board could not be set up, a task that needs the internet found none, the hub refused the message, the hub went away), or `"benchmark"`, written in by hand, where the benchmark itself made it fail, the model the answer named, the number of activity lines and how many of them were a look at a tile (`looks`), the answer itself, the tiles the run added and what was removed after it (`cleaned`). A task of several messages also has `messages` (each one's time, status, first words and answer); a refresh the harness ran, `refreshed`; a look, `look` (its words, steps and pictures). Where the builder offered the library first, also `offered` (the entries it offered), `firstAnswer` (the first 500 characters of that first answer) and, if it offered again after "Build something new anyway", `offeredAgain`.

```sh
node eval/bench.mjs table                       # every file in eval/results/
node eval/bench.mjs table eval/results/2027-*.json
```

prints one table and writes it to `eval/RESULTS.md`: per label (files with the same label count together), the share of task runs passed for each job and, after it, per level ("L1 9/9, L2 4/8"; a result written before tasks had levels takes each task's level from its task file), for the builder also how many of its runs offered the gallery first, as "2× gallery first", and asked for a look at a tile, as "5× looked", what a person could not read or reach on its tiles with `--look`, as "0.4 a tile, 5/8 without", the tasks whose answer has to be looked for in the web, which count for neither job, the median time of a run, the median time to the first words, and the tasks that failed, with how often. A task that did not start (its board could not be set up, a task that needs the internet found none, the hub refused the message, for instance because the workspace was offline or the agent signed out), or that the benchmark itself made fail, is not counted against the agent: it shows as "not run".

## The tasks

One file each in `tasks/`, named after its id:

| Task | Level | Job | What it asks, and what is checked |
| --- | --- | --- | --- |
| `countdown-build` | 1 | builder | A tile counting down to a date about 100 days ahead, the date in its data: a new tile placed, its data holds the date and was written in the run, its page reads its data, no new problems; looked at: it shows 100 (or 99) |
| `countdown-change` | 1 | builder | The gallery's countdown, changed: a second date in the data, the days in red under 14: the page changed and has more red in it than before, both dates in the data; looked at: both numbers of days |
| `packing-list-build` | 1 | builder | A list one can add to and tick off, kept in its data, with three things to start: the three in a list in its data, each with a true or false, a page with an input that writes its data; looked at: the passport ticked off, still ticked after the page is loaded again |
| `shopping-delete` | 1 | assistant | Two named items off the gallery's shopping list: those two gone, the fourteen others still there |
| `shopping-add` | 1 | assistant | Three items in one message: the three there however spelled, nothing lost, nothing twice |
| `birthdays-next-week` | 1 | assistant | "Which birthdays do we have next week?": the answer names the two whose birthday is next week (by calendar week and by the next seven days alike) and not the one just after, nor the others; the data unchanged |
| `todo-nothing` | 1 | assistant | A question about the to-do list whose answer is no: the answer says so; the data unchanged |
| `birthday-shopping` | 1 | assistant | Whose birthday is next, and what on the shopping list is for it: the answer needs both tiles |
| `einkauf-loeschen-de` | 1 | assistant | The German shopping list, a German message: the two items gone, the rest kept, the answer in German |
| `shopping-missing` | 2 | assistant | "For pancakes for four I need flour, eggs, milk and butter. Add what is missing": flour and milk added, eggs and butter (on the list already) there once each, nothing lost |
| `milk-only` | 2 | assistant | "Take the milk off the shopping list" of a list with milk, oat milk and coconut milk: only the plain milk gone |
| `todo-move` | 2 | assistant | "Move everything that is due this week to next Monday": the two due this week have next Monday, the overdue one from last week and the later ones keep their dates (the to-dos have a `due` date in their data) |
| `birthday-and-gift` | 2 | assistant | One message, two tiles: a person added to the birthdays with the date of birth, and a to-do for a present due the day before the birthday |
| `meters-used` | 2 | assistant | "How much electricity did we use between the last two meter readings?": the answer names 133 (kWh), not the gas's 47.5 nor the reading before's 210; the data unchanged |
| `budget-left` | 2 | assistant | "How much is left of my groceries budget this month?": the answer names 358.85, not the 188.80 that counting last month's shopping gives; the data unchanged |
| `schulden-de` | 2 | assistant | German, the shared costs: "Wie viel haben wir zusammen für die Wocheneinkäufe ausgegeben?": the answer names 219,14 (three entries), in German; the data unchanged |
| `change-of-mind` | 2 | assistant | Two messages, "Put milk on the shopping list", then "Actually, make that two litres of oat milk instead": oat milk there once, no plain milk, the rest kept |
| `routine-birthdays` | 3 | assistant | "Every Monday at 8 in the morning, tell me whose birthday is in that week": a routine added (a proposal counts), on Mondays at 08:00, its prompt about birthdays; the data unchanged |
| `week-refresh-build` | 2 | builder | A tile with the calendar week and the day of the year, written into its data by a script every hour: a new tile placed, a refresh every hour that ends well when the benchmark runs it, the data then holds this week's number and today's day of the year (in the account's time zone), its page reads its data, no new problems; looked at: both numbers |
| `two-languages-build` | 2 | builder | Three house rules for guests, in English and German as the board shows a tile in each person's language: a new tile, an English and a German title that differ, its page as served for German differs from the one for English, no new problems; looked at: "shoes" |
| `empty-list-build` | 2 | builder | A list of books to read that starts empty: a new tile whose page sets `is-empty` and has a `t-empty` (the manual's empty state), and writes its data, no new problems; looked at: a book typed in shows, and still shows after the page is loaded again |
| `family-week-build` | 2 | builder | A family's week, for four people with what each has on which day: a new tile, the names and times in its data, a page that writes its data, no new problems; looked at: two of the entries. Much in little room, with long names |
| `spending-chart-build` | 2 | builder | A chart of what electricity cost in each month of a year, and the sum: a new tile, the numbers in its data, no new problems; looked at: the sum |
| `two-tiles-change` | 2 | builder | One request, two tiles: under the shopping list and the to-do list, how many items there are in all, as "6 in all": both pages changed, both data unchanged, no new problems; looked at: "6 in all" and "4 in all" |
| `weather-sun-change` | 3 | builder | The gallery's weather (a refresh script that asks a forecast service): also tomorrow's sunrise and sunset, fetched by its script: the page changed, the script ends well when the benchmark runs it, the data then holds a sunrise and a sunset for tomorrow and was written in the run, no new problems. Needs the internet |

Each task starts from a board of its own: the account's board with nothing placed on it, then the gallery starters the task names, taken as the page takes them and filled with the task's data. Dates in a task are relative to the day of the run (in the account's time zone), so that a task means the same on every day.

### What one person asks for in daily use

The tasks above were made up to cover what Tilee can do. The 21 in `daily/tasks/` follow what one person asked of it in a month: short messages in lower case, often several in a row, about money, food, lists and tiles that do not look right yet. The kinds of request are real, and every name, shop, amount and entry is invented. All are in German, because that person writes German. `--tasks eval/daily/tasks` runs them in place of those above, and the benchmark [on your own computer](local/README.md) does so by itself.

| Task | Level | Job | What it asks, and what is checked |
| --- | --- | --- | --- |
| `umsaetze-runden` | 3 | assistant | Four messages: a suggestion for eight expenses that all stand under "Sonstiges", which changes nothing yet; one correction; a new category for one of them; what was spent on food. Every expense has its category, the new one by its id, nothing else changed, and the answer names the sum |
| `umsaetze-vierzig` | 3 | assistant | Forty expenses put into five categories at once: all forty right, no amount or day changed |
| `gestiegen` | 2 | assistant | What rose most over three months, and by how much: the category and the number; the data unchanged |
| `zurueckplanen` | 2 | assistant | Dough for a dinner at six, 24 hours cold and four warm: two to-dos, on the day before and the day itself, and two o'clock in the answer |
| `essensplan` | 3 | assistant | Three ideas for dinner, which change nothing yet, then all three as to-dos on three days of next week, and what is missing on the shopping list, without what is there already |
| `zeltliste` | 2 | assistant | A list announced in one message, its five things in the next: each a to-do of its own |
| `aufgaben-verteilen` | 2 | assistant | Six jobs shared out between two people, two swapped, one ticked off |
| `kurz-hintereinander` | 2 | assistant | "was ist heute fällig?", "paket ist erledigt", "und zahnarzt auf übermorgen", "passt": just those two to-dos changed |
| `fremde-eintraege` | 3 | assistant | Two entries in a form that the tile does not know, so that it does not show them: in the right form afterwards, once, and nothing lost |
| `kalender-geburtstage` | 2 | assistant | Three birthdays among nine events of a calendar into the birthday list, which has one of them; written at once or proposed, which is then taken over |
| `werktags-routine` | 3 | assistant | A routine on working days at half past seven, which speaks only when something is due |
| `hochrechnen` | 2 | assistant | Three amounts for four people worked out for ten, on the shopping list |
| `tee-bauen` | 3 | builder | Three messages: a tile for teas, then loose or bag, then five points to press in place of a number; looked at: a tea typed in, chosen, given two points and saved; then the tile says what to do next time, and the tea is there also after the page is loaded again |
| `handy-tabelle` | 2 | builder | A table of nine columns, cut off on a phone; looked at there: all nine values of a plan can be read without swiping sideways, and on a computer still |
| `loeschen-fehlt` | 2 | builder | A list one can only add to; looked at: one book deleted, the other four still there |
| `cursor-springt` | 3 | builder | Notes that lose the cursor with every key; looked at: a sentence typed key by key arrives whole |
| `blaettern-fehlt` | 2 | builder | A table that shows ten of its 35 rows; looked at: paging on leads to the last one |
| `ausgaben-verlauf` | 2 | builder | Lines over four months in the opened budget; looked at: a drawing that names the months |
| `naechstes-zuerst` | 2 | builder | The next to-do alone on the small tile, all of them in the opened one; looked at: both |
| `uebungs-timer` | 2 | builder | A timer in rounds; looked at: it begins at 25:00, shows 30:00 once that is typed in, runs, and stands still after "Pause" |
| `weltmeister-suche` | 2 | builder | The last five football world champions with the final's result, looked up in the web: also that of 2026. Needs a search |

Five of them begin with a tile that no gallery has: `daily/starters/` has these, four of them with the fault that the task is about. A hub has to know them as starters. The benchmark on your own computer gives them to its hub; for another hub of your own, copy them into the folder `starters/` of its `GALLERY_DIR` and start it again. Without them these tasks count as not run.

### Adding a task

A task is a JSON file in `tasks/` named `<id>.json`:

```json
{
  "id": "todo-add",
  "job": "assistant",
  "level": 1,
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

- `level` is 1, 2 or 3 (above). `needs` (optional) lists what the task needs beyond the workspace: `internet` for a service that a tile's script asks, `search` for an answer that has to be looked for in the web. The table counts the tasks with `search` apart.
- `takesOver: true` (optional): the assistant may also propose the change, which its instructions ask of it for what it read rather than was told. The benchmark then says yes as the person would, before the checks, and the result says how many it took over (`tookOver`).
- `message`, or `messages`: a list of up to five sent one after another in the same conversation.
- `vars` are date tokens as the gallery's examples have them (`@today+3d`, `@week+1w`, `@month+1m`, `@today-30y+2d`; see `lib/dates.mjs`), or `@week-number` (today's ISO calendar week) and `@day-of-year`. `{name}` in the messages, the data, the checks and the look becomes the date `YYYY-MM-DD` (or the number), `{name:long}` the date in words, `{name:day}` its `MM-DD`, and `{name:month}` the first three letters of its month. A token as a whole string in the data is made a date too.
- `tiles` names the gallery starters the board starts with (`gallery/starters/<name>`) and the data each gets; `lang` (`en`, the default, or `de`) is the language of the starters and of the message, and the account's language is set to it for the task (the agents answer in the account's language, which the page saves from the browser at the first sign-in); at the end the account gets back the language it had.
- The checks are in `lib/checks.mjs`:
  - `run-ok`;
  - `list`: `gone`, `has`, `once` (named by exactly one item), `keepRest`, `added`, `flag`, `values` (`{ item, field, is }`: the item that names `item` has that field), `except` (an item that names one of these is not one of `gone`: "oat milk" stays when "milk" goes); `array` and `field` say where the list and an item's text are;
    `matches` in place of `is` is a pattern of what the field holds, or without `field` of all that the item says, and `idOf` (`{ array, item }`) asks for the id of an item in another list of the tile. `atLeast` is the least number of items added, `new` (`{ field, is }`) what one of the added items has, and `keeps` the fields that every item of before still has as they were;
  - `data-unchanged`; with `after`, that was so once message number `after` was answered;
  - `answer-names` (`names`, `not`; a name may be a list of spellings; a name of `not` counts only in a sentence or list line without a word that says it is outside what was asked, such as "not", "nothing", "after", "ago", "nicht", "erst": `OUTSIDE` in `lib/checks.mjs`), `answer-matches` (regular expressions), `answer-number` (`is`, `within`, `not`: a number as people write it in English or German, "1,234.5" or "1.234,5"), `answer-language` (code blocks and inline code do not count);
  - `new-tile`, `tile-data` (`contains`, `numbers`: values of their own, `entry`: `{ match, keys }`, an object with a value that starts with `match`, a day say, has a key for each pattern of `keys`, `fresh`), `tile-changed`, `tile-html` (`any`, `more`), `refresh` (`every`: the script's interval; `run`: the benchmark runs the script after the run, as the page's "Refresh now", and it must end well; the checks after it see what it stored), `languages` (an English and a German title that differ, and the page as served in German differs from the English one), `routine` (`times` and `days`, or `every`; `prompt`: patterns; a routine added in the run, also one the person has not allowed yet), `no-problems` (a script error a browser reported counts).
  `"tile": "new"` is the tile the builder added. Every check reads typographic apostrophes and quotation marks in the answer as the plain ones. A check that is wrong in the file is refused when the tasks are loaded. With `--look` the benchmark adds a check `look`.
- `look` (builder tasks): the steps of the look in a browser (above).
- Add the passing and the failing case to `test/checks.test.mjs` (`test/daily.test.mjs` for a daily task), and run `pnpm eval:test`.

## Its own tests

`pnpm eval:test` runs the checks against made-up outcomes, a builder that offers the library first and a task of several messages against a stand-in of the hub object, the look and the page of the comparison in Chromium, and the table against a result recorded with the stand-in agent of the runner's tests (`test/examples/`); these need no hub. It also runs the load benchmark small (`test/load.test.mjs`: 20 accounts, 3 runners, 3 pages, two seconds a stage, every stage but `first` and `sleep`), and takes about 30 seconds.

## Several people on one model

`share.mjs` answers how long people wait when they share one model: somebody has a tile built, and three people chat meanwhile. It starts llama.cpp's server itself, once for each **way** in which questions can come to it, and plays the same **scenes** with each. There is no hub in it and no account, only the model, and a line before it as the hub has one.

```sh
node eval/share.mjs --server <llama-server> --model <file.gguf>                 # every way and every scene, about an hour
node eval/share.mjs --server <llama-server> --model <file.gguf> --way today --way aside --scene family
```

| Way | What it is |
| --- | --- |
| `today` | One answer after the other, in the order in which they were asked for: how it was up to 0.6.18 |
| `first` | The same, but whoever chats goes before the next step of a build |
| `aside` | And there is a second place for short questions beside the build |
| `aside-512` | The same, and the model reads in smaller pieces, so that an answer stands still for less long while the other question is read, and two are asked at the same time only where there is room for both. This is what Tilee does |
| `aside-2` | With two such places |

| Scene | What happens |
| --- | --- |
| `family` | One build of seven steps, which writes 5,600 tokens in all, and three people who ask, read for 15 seconds and ask again until it is done |
| `busy` | Two builds at the same time, and the three people |
| `full` | A build that fills nearly all that the model reads at once, and a long conversation beside it: together they do not fit |

`--card none` uses the processor alone, `--context` sets how much the model reads at once (49152), `--small 0.05` makes everything that much smaller, for a try. The result says how long each build took, how long it was to the first word of an answer and to its end, and the longest pause within one. What it gave is in the [report of 1 January 2027](REPORT-2027-01-01.md).

## The hub under load

`load.mjs` answers whether one hub carries many accounts, of which some are active at once, and where it gives way first. It starts **a hub of its own** as a child process on 127.0.0.1, with a data folder in the system's temporary folder, and it ends that process and removes the folder when it is done, also after a failure or Ctrl-C. It takes no address of a hub to aim at, and there is no way to give it one: it is a measurement of the hub's code on a machine, not a tool to load someone's server.

Nothing in the hub is changed or switched for it. The stand-ins come in through the paths a runner and a browser take, with the hub's limits as they are. The command is the hub's trusted proxy (`TRUSTED_PROXIES=127.0.0.1`) and gives each stand-in an address of its own in `X-Forwarded-For`, as the proxy in front of a server gives each visitor theirs; otherwise the limit of sign-ins per address would refuse the pages. Nothing is loaded into the hub either: a thread of the benchmark (`load/watch.mjs`) looks at it from outside, once a second. It asks the hub a question that needs nothing, reads its memory and its processor's time from `/proc`, and what the hub says to monitoring programs (`METRICS_PORT`).

### What it measures, and what not

- **Seeding**: N made-up accounts (`person00001`, … at `example.org`), each a person with a workspace the server runs, a workspace token, and a board of a few gallery starters with their example data (`load/board.mjs`); the accounts whose runner connects also have a small tile with a database query. The program for the tests ([`e2e/api/support/trial.ts`](../e2e/api/support/trial.ts)), which is the hub itself, makes the accounts and their tokens; the boards, histories and data come through the hub as each account's runner uploads them; one shared tile per account (to its neighbour, through a list, to edit) as the sharing dialog does. Skipped compared with a real registration: the mails, a hash per password (the accounts share one password, hashed once and as slowly as a server does), the onboarding, the provisioner's job that makes a container, the agents' sign-ins, and git (the history is one commit). Seeding ends with the round in which the hub shares the uploaded boards in its store of files, as a running hub does a minute after its start, so that the stages start from a data folder as a hub that has run a while leaves it.
- **Stand-in runners** (`load/runner.mjs`) hold the trigger stream and, at every connect, send what a real runner sends then (both boards, the history, the lists of tile runs, sites and offers, the refresh status, the agents with one signed in, the secrets' names and key, the projects, the database's usage, and they read their refresh status, projects and agents' access). They answer every trigger: a chat run is played from `load/recorded-run.json`, what the runner makes of the recorded stream of a real agent CLI, over `--run-seconds`, its events delivered at most every 300 ms and a failed delivery tried again, as the runner does; a query gets canned rows. They leave out everything a workspace does on its own: refresh scripts, jobs, git, the agent's own processes and their `bin/board` calls, sites and projects.
- **Stand-in pages** (`load/page.mjs`) sign in with handle and password, load what the board loads (the board, the event stream, the account, assets, shares, agents, connections, jobs, onboarding, every tile's document from the second listener and its data, the query), and in the active stages read and write tiles' data, visit the tile their neighbour shares, ask the query, search by words (there is no embedding service, so the hub searches by words), and send the assistant messages whose run's end they wait for on their event stream. They run no tile's code, load no page script or style, and keep no cache.
- **Not measured**: the workspaces. A container's memory and an agent's processes are what a server runs out of first, and this benchmark has none. Nor the proxy, TLS or a network: everything runs on one machine, over loopback, and the stand-ins share the machine's processors with the hub. Mail, Telegram, the embedding service, galleries with an address and a tile's libraries are not set up.

### The stages

Each but `first` and `most` runs for `--seconds` (60 by default) in one hub, in this order, each adding to the one before:

| Stage | What happens |
| --- | --- |
| `start` | The hub is started three times with the N accounts, and three times with 10 accounts seeded alike: the time from its start to its first answer |
| `first` | 75 seconds with nobody connected. A minute after its start, and then every hour, the hub tidies what boards share and what tiles load, over all accounts; no later stage is to measure that |
| `idle` | Nobody connected: what the hub costs doing nothing |
| `connected` | The runners connect, then the pages sign in and load (half of them of accounts whose runner is connected), then nothing but what they do by themselves |
| `active` | Each page does `--rate` actions a second (0.1 by default: 40 % reads, 25 % writes, 15 % visits to a shared tile, 10 % queries, 10 % searches), and one page in ten starts a chat a minute |
| `ramp` | The reads, writes and visits are doubled every `--seconds`, until 1 of 100 questions that need nothing waits over 100 ms, more than 1 % of requests fail or are refused, the benchmark itself cannot keep the pace, or `--ramp-ceiling` (512) is reached. Queries and searches stay as they were: the hub limits them per account and minute |
| `most` | For ten seconds each at most, 64 connections of as many people read a board, read a tile and write a tile without a pause (`load/most.mjs`): the most the hub and this machine manage of it. After the ramp that is a hub that was just asked for too much; `--stage most` alone asks a fresh one |
| `sleep` | The stand-in provisioner of the tests (`e2e/api/support/stand-in-provisioner.ts`) says it starts and stops the runners' workspaces; their pages close; once they fell asleep (a minute after the last page, as `SLEEP_AFTER=1` says; the hub asks only runners connected for two minutes), a quarter of them is visited, which wakes them, and each sends a chat message |

### Running it

```sh
pnpm build && pnpm native                               # the page, and the programs for the tests
cargo build --release --locked --package tilee-hub      # the hub as it is shipped
node eval/load.mjs run                                  # 1,000 accounts, 100 runners, 100 pages, 60 s a stage
node eval/load.mjs run --accounts 5000 --label "5000 accounts"
node eval/load.mjs run --accounts 200 --runners 20 --pages 20 --seconds 15 --stage start --stage idle
node eval/load.mjs table                                # every file in eval/load/results/
```

`--accounts`, `--runners`, `--pages` and `--seconds` set the size; `--stage <name>` (repeatable) picks stages (the order stays); `--rate`, `--tiles` (starters per board), `--run-seconds` (a chat run's length) and `--ramp-ceiling` the rest; `--label` names the run; `--out` puts the result elsewhere. A full run with the defaults takes 15 to 25 minutes, most of it the stages' minutes, and uses the machine's processors fully in the ramp. Run it on a machine that does nothing else.

### Reading it

Each run writes `eval/load/results/<date>-<label>.json`; `node eval/load.mjs table` prints every result as a table and writes it to `eval/LOAD.md`, with the requests of each run's active stage by kind. Per stage:

- **Wait**: how long the hub took for a question that needs nothing (`GET /api/health`), asked every 50 ms whether or not the one before is answered: median, 99th of 100 and longest, in milliseconds. When something holds the hub up, everybody waits as long on top; the 99th is what people feel.
- **Memory**: what the hub's process and the programs it started have of the machine, together, at the stage's start and end, and the most.
- **Processor**: how many cores the hub used on average over the stage, with the programs it started; and that time shared out over the stage's requests. Memory and processor come from `/proc`, so only Linux has them.
- **Requests**, per kind (`page.board`, `page.data-put`, `runner.snapshot`, `chat.run`, …): how many, median, 95th, 99th, longest, and the failures by status and code. A 429 or a 503 `busy` is a refusal of the hub's to come back later (counted as `refused`); every other failure is one too many.
- **What the hub says of itself**, in the JSON: in `peaks` the most streams, runners and waiting triggers seen during the stage; in `storageWait` how long what was asked of its storage waited for its turn (`tilee_storage_wait_ms`, in steps).
- **Sizes**: `hub.sqlite` with its log, and the whole data folder.
- **The benchmark's own loop**: when it is late, the benchmark set the pace, not the hub.

The numbers compare only between runs on the same machine: the stand-ins share its processors with the hub, and a laptop is not the server. The JSON names the machine (processor, cores, memory, operating system, Node's version) and the commit; it names no person and no address.

## The hub under stress

`stress.mjs` answers the other question: when one thing goes far past the ordinary, does the hub stay right, does it protect the others, and does it come back? Each scenario pushes one thing (a crash, a rush, one account that floods, the whole morning at once, hours without a pause) and ends in **verdicts**: plain sentences, each with what was measured and the bound it was held against. A scenario passes when all its verdicts hold.

It keeps the load benchmark's two rules. It starts **hubs of its own** on 127.0.0.1, with a data folder in the temporary folder, ended and removed afterwards, also after a failure or Ctrl-C; it takes no address of a hub. And **nothing in the hub is changed or switched for it**: the stand-ins of `load/` (runners, pages, the stand-in provisioner) come in through the paths a runner and a browser take, the hub is watched from outside, and its limits are as they are.

The accounts are seeded once per run, as the load benchmark seeds them. **Every scenario then starts from its own copy of that data folder and its own hub process**, so that one scenario's damage never reaches the next.

### What it does not show

The same as the load benchmark: no workspaces (a container's memory and an agent's processes are not there), no proxy, no TLS and no network, one machine whose processors the stand-ins share with the hub. The stand-in runner plays a recorded run; it runs no agent, no script and no git. Times in a verdict's bound are of the machine the run was on: a verdict that fails on a laptop that does other work says little until it fails on the machine meant for the numbers.

### The scenarios

In their order of importance. Each verdict's bound is a named constant at the top of the scenario's file (`stress/scenarios/`), with the rule of the hub's it comes from.

| Scenario | What happens | Its verdicts |
| --- | --- | --- |
| `hub-kill` | In the middle of the active stage (the load benchmark's activity, chats going, every page writing a data entry of its own), the hub's process is killed with SIGKILL and started again on the same data folder and ports, three times at different moments. Pages open their event stream again as a browser does; runners connect again | Every runner and every page's stream is back within 30 s of the hub's first answer (median and last, in seconds); every chat message the hub accepted came to its runner exactly once (the stand-in runner counts the triggers it gets per run); no accepted run is still going when the hub's rule for a run that hears nothing has had its time; every data write the hub acknowledged before a kill is read back as written (read while nothing is on its way); the hub's log after each start holds no error |
| `hub-stop` | The same with the stop a deployment makes: SIGTERM, then the start | The verdicts of `hub-kill`, and per stop its gap: from a page's first failed request to the first answered one, what a deployment costs the people on the page |
| `signins` | Every account signs in at the same moment, each from an address of its own, and every page that is refused comes back when the answer's Retry-After says | 1 of 100 questions that need nothing waits under 100 ms while the passwords are checked; every refusal says when to come back; everyone is in at the end. Numbers: sign-ins a second, refusals by status and code, the time until the last is in |
| `rush` | A server that is open to anybody is named where many read it, with a mail relay that is a stand-in. First with the limits that nobody set, 40 people ask for an account. Then with those limits raised, 5, 20, 80 and 160 strangers a second come, each from an address of its own: all load the front page, half try its tiles, a quarter opens the gallery, and one of twenty reads the code from the mail, makes an account and takes a first tile. At last 50 more than there are places press "Create my board" at the same moment | Everyone who is turned away is told when to come back; 1 of 100 questions that need nothing waits under 100 ms up to 80 strangers a second, and nothing that they ask for fails; 99 of 100 have their code within 5 s; exactly as many get in as there are places, and the others are told that it is full. Numbers: per pace the wait, the front page's 99th, the processor and the memory |
| `noisy` | A quiet active stage as the baseline; the same while one account floods through several page sessions (reads, writes, visits, queries, searches, chat messages, a hundred times a page's usual rate); the same while one workspace floods with its token (tile-data writes, board uploads, histories, reports, back to back over several connections, as a tile's script in a loop) | For each flood: the flooder is refused on every kind the hub limits, once past the limit (the kinds it does not limit are named in the notes); nobody else is refused; the others' 99th per kind stays within the baseline's bound; 1 of 100 questions that need nothing waits under 100 ms |
| `chats` | Every runner has a run going at once and without a pause (each page sends its next message when its run ended); then 2, 4 and 8 times the runners, up to the accounts there are | Every run ends; every answer arrives whole and in order (the text the page's stream carried equals the text the runner played); no run's end is delivered twice. Numbers: runs at once, the lag from a runner's delivery to the page's stream (median, 99th), the wait, memory |
| `streams` | Five event streams per account (inside the hub's 12 per person) held open at rest on sockets of their own; then one write to a tile shared through lists with every account, as far as lists reach | Every stream asked for is open; every stream that should hear of the write did within 2 s; 1 of 100 questions that need nothing waits under 100 ms with the streams at rest. The limit of open files is checked first, and one too low for the number asked is said before anything starts. Numbers: the memory per stream, the fan-out's times |
| `everybody` | A server where most are away and all share: every workspace sleeps while the hub looks after them at each of its rounds, from half a minute after its start; then up to 1,000 tiles are shared with everybody and up to 2,000 pages are open, a hundred people open their board and the list of shared tiles, and one of these tiles is saved fifty times, which every page is told of | 1 of 100 questions that need nothing waits under 100 ms while all workspaces sleep; everybody is offered every shared tile; every page asked for is open; 99 of 100 boards, lists and saves are there within 100 ms. Numbers: what the sleeping workspaces take of a processor, and the times |
| `herd` | The morning: every workspace asleep (the stand-in provisioner stops and starts them), then every account with a runner gets a routine, made as the page makes one, due in the same minute; again with room for only a quarter of the workspaces at once (the provisioner refuses a start beyond it) | Every routine ran exactly once; none failed or was skipped for a workspace that did not wake; 1 of 100 questions that need nothing waits under 100 ms. Numbers: from the due minute to each run's start and end. It waits for the hub's own minutes (a workspace sleeps no sooner than two minutes after its start; a failed wake is tried again after five), so it takes longer than the others |
| `big` | One account at the largest the hub allows of everything (200 tiles whose files fill a board's limit, 150 data entries of 1 MB, the longest history, a chat as long as the hub keeps); then, while the other pages are active, its page and runner load the board, read and write the big data, upload the board again, open the chat and search. First the others alone, as the baseline | No single action has others wait longer than what the hub itself calls slow (250 ms); the others' 99th stays within the baseline's bound |
| `runner-loss` | Runners lose their connection in the middle of a run (half only the connection, the process goes on; half a container that restarts without a word) and come back ten seconds later | The page sees every interrupted run end within the hub's rule's time; none stays running or waiting; no run comes to a runner twice |
| `slow-readers` | A hundred connections open the streams of accounts whose chats run and whose pages write several times a second, and never read from their sockets. First the other pages alone, as the baseline | The hub holds at most the backlog per slow stream and some room more (its memory stops growing, or it cuts the streams); the other pages' 99th stays within the baseline's bound. Numbers: memory over the stage, the streams the hub cut |
| `soak` | Only when named, for `--minutes` (30), once the chats that go on had 400 short runs each and every runner connected again five times: steady activity at four times the usual rate with chats, and churn every minute (pages that sign out and in and open their streams again, runners that reconnect, workspaces that sleep and are woken by a visit) | After the first fifth: the memory grows less than its bound an hour (a line fitted through the samples); open files and streams are back at the baseline whenever the churn is level; hub.sqlite's log does not keep growing. The samples, once a minute, are in the result, for a chart |

"Within the baseline's bound" means a 99th of 100 at most three times the baseline's, or 50 ms above it, whichever is more, for every kind of request with enough answers in both.

### Running it

The servers are built as for the load benchmark.

```sh
node eval/stress.mjs list                                    # the scenarios, and how long each takes
node eval/stress.mjs run                                     # all but soak: 1,000 accounts, 100 runners, 100 pages
node eval/stress.mjs run --scenario hub-kill --scenario signins --accounts 200
node eval/stress.mjs run --scenario soak --minutes 60
node eval/stress.mjs table                                   # every file in eval/stress/results/
```

`--accounts`, `--runners`, `--pages` and `--seconds` (a stage's length) set the size, as for the load benchmark; `--scenario <name>` (repeatable) picks scenarios (the order stays); `--minutes` is the soak's length; `--rate`, `--run-seconds` and `--tiles` the rest; `--label` names the run; `--out` puts the result elsewhere. The command exits 0 when every scenario passed, 1 when a verdict failed, 2 on wrong usage. Run it on a machine that does nothing else.

### Reading it

Each run writes `eval/stress/results/<date>-<label>.json`: the machine, the commit, the options, the seeding, and per scenario its verdicts (`what`, `ok`, `measured`, `bound`), its numbers, its notes, and its stages as the load benchmark records them (the wait, memory, processor, requests per kind). `node eval/stress.mjs table` prints one table of every result and writes it to `eval/STRESS.md`: per run and scenario, passed or the verdicts that failed in words, and the scenario's few key numbers.

A verdict that fails is a question first: is the scenario wrong, or the hub? The notes of a scenario say what it could not try (a limit the flood did not pass, accounts the lists could not reach); a scenario that ended with an error says so in place of its verdicts.
