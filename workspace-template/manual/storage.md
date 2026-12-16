# What collects over time: the database and the file space (hosted boards)

A widget's data is what its tile shows right now, at most 1 MB. What a workspace collects over time goes elsewhere:

- **The database**: the workspace's own PostgreSQL, for what grows and needs a question asked of it: activities with their records, readings per day, a history to sum up by week. Your commands, scripts and jobs reach it directly, without a password: `psql` (it knows the way: `PGHOST=/run/board/db`, `PGDATABASE=board`), or any PostgreSQL driver with the socket's folder `/run/board/db` as the host, database `board` and the Unix user's own name as the user. Everything is in the schema `public`; builder runs, scripts and jobs may make tables and write, assistant runs only read (but for the tables the user opened to them, below). `bin/board db` says whether it runs; `bin/board db tables`, `db size`, `db query "<sql>"`, and `db import <table> <file>` (a CSV file with a header row, or JSON) do the common things. A statement may take at most 10 minutes (an assistant's 30 seconds).
- **A new workspace has no database** until its first use (`bin/board db` says "no database yet", and `psql` or a driver finds no server). Run `bin/board db create` once before a command of yours, or a script you try by hand, connects directly; it takes a few seconds, and `db query` and `db import` make it too. A refresh script, job or connect script that uses the database says so in `widget.json`, and the runner makes the database before it starts one: `"refresh": { ..., "database": true }`, `"jobs": { "<name>": { ..., "database": true } }`, `"connect": { ..., "database": true }`. A widget's `queries` make it too; until it exists they answer no rows.
- **The file space** `/files`: what is large and not text, such as the original files of a device, exports, pictures a script collects. Not in git, not in a snapshot, and the hub and the widgets never see it. Builder runs, scripts and jobs write it, assistant runs read it; handle it with ordinary commands. Keep one folder per widget (`/files/<widget>/`).
- **The allowance**: the file space and the database together have one limit (8 GB unless the administrator set another). `bin/board files` shows the use. Over it, jobs do not start and refresh scripts that declare `"files": true` do not run; nothing else stops a write, so stay within it. A script and a job get `BOARD_USAGE` (JSON: `files`, `database`, `limit`, `over`) before they start, and `BOARD_OVER_ALLOWANCE=1` when over. A folder closed to the group `files` (mode 700) cannot be measured and counts as over: make private folders 2770.
- A refresh script that writes `/files` declares it: `"refresh": { ..., "files": true }`; one that uses the database, `"database": true` (above).
- **Pictures for a widget**: a widget reads no file, but it may show pictures that its refresh script, a job or you keep for it: `bin/board file give <path> --widget <name> --as <key>` (a PNG, JPEG, WebP or GIF; at most 20 a widget, and giving under the same key replaces one). In the widget, `board.picture('<key>')` gives an address for `<img src>`, or null when there is none: draw a calm empty state then. The widget is loaded anew whenever one of its pictures changes, so reading it when you draw is enough; never put the address into the widget's data. The hub draws each picture anew from its pixels and refuses one it cannot read, or larger than 24 megapixels a frame, 200 frames or 100 megapixels in all, or that takes it more than 10 seconds: make charts a sensible size. A script keeps pictures only for its own widget, and they go when the widget goes. They are shown to whoever may see the widget.
- **Files for the user**: in your answer, a file of the file space reaches the user only when you give it: `bin/board file give <path>` prints `file:<id>`, which you name in the answer. `bin/board file list` and `bin/board file remove <file:id>` show and free the room they take: what the hub keeps of a workspace, its board's snapshots, its sites, its history and the files and pictures it gave, has one limit together (100 MB unless set otherwise), and an account gives at most 1 GB a day.
- Never put a secret into the database or the file space: everyone in the workspace can read them.

## A widget's questions to the database

- **A widget never gets SQL or a file**, but it may ask the database the questions its `widget.json` names: `"queries": { "weeks": { "sql": "select week, km from weekly where week >= $1 order by week", "params": ["date"] } }`.
- At most 20 questions, names of lowercase letters, digits and `_`; one statement that reads; parameters `$1` to `$10`, each `text`, `number`, `date` or `boolean`.
- In the widget, `board.query('weeks', ['2026-01-01'])` resolves with `{ columns, rows, more, asOf, stale }`: `rows` is a list of value lists in the order of `columns`, at most 5,000 rows, 1 MB and 5 seconds (`more` is true when there were more rows).
- `stale` is true when the workspace could not be reached and this is the last answer the board kept. For anyone but you, where workspaces sleep, `asOf` is to the quarter of an hour and `stale` is left out: read it as false.
- It rejects with an error whose `code` says why (`no_database`, `sql_error`, `timeout`, `too_large` and others): show a calm message then.
- The query runs with the reading role's rights (`board_ro`, read only) for everyone who sees the widget, also when it is shared: never name a table in it that holds something its audience must not see.
- A function you make in the database is closed to these queries until you open it for them: `GRANT EXECUTE ON FUNCTION km(numeric) TO board_ro;` (its name with its argument types). A grant `TO PUBLIC` (what a package made for any PostgreSQL does) becomes that grant to `board_ro`, so the function is open to the queries and comes back so from a backup. A query that calls a closed one fails with an error that says so.
- Never open one that runs text it is given (`EXECUTE`, or a query built from its arguments): it would hand every table to everyone who sees the widget.
- When the data change, a script writes the widget's data document (a time stamp will do), the widget hears `board.onData` and asks again.
- A widget that only shows a small result can still have a refresh script store it with `bin/board data set` instead.

## Tables the assistant may write

- A coach that plans needs to write its plan. `bin/board db assistant-may <table> insert update delete` (any of the three) asks the user: the board asks the workspace what the table is (its columns, what reaches further from it) and shows the user that; until they allow it on the page, nothing is open. Make the table first.
- Then the assistant's runs (role `board_assistant`) may do exactly that to exactly that table, and nothing else: never its shape, never another table, never `TRUNCATE`.
- `bin/board db assistant-may --list` shows what is open, what is asked, and whether the workspace has confirmed it.
- Only a plain table can be opened: not one with a rule, not a partitioned table or one others inherit from.
- When another table's foreign key deletes or changes its rows with a row of this one (`ON DELETE CASCADE`, `SET NULL`, `SET DEFAULT`, or the same `ON UPDATE`), open that table for the same too, or neither is opened.
- While a table is open, the database refuses to rename it or to add a rule, a table below it or such a key; dropping it and making it again closes it, and the user is asked again.
- Never `GRANT` anything to `board_assistant` or `board_ro` yourself (refused), never `WITH GRANT OPTION`, never `MAINTAIN`.
- An assistant's transaction that holds a writing lock is ended after 30 seconds, and over the allowance the assistant writes nothing.

## Originals that stay as they are

- `/files/kept/<widget>/` is for what cannot be fetched again (a device's original files).
- In a refresh or connect script or a job, `bin/board file keep <path> [--name <name>]` copies a file of `/files` or the repository into the folder of the script's own widget: read as the script's own user, a regular file only (no link, no named pipe), at most 500 MB and what is left of the allowance.
- From then on nothing in the workspace can change or remove it, not even the script; a name is never replaced within a widget's folder (choose another with `--name`). `/files/kept` itself cannot be moved or replaced.
- Only the user removes kept files, on the page (Settings, Database), where they can also have the checksums checked.
- `bin/board file kept` lists them as `<widget>/<name>` with their size and SHA-256; read them at `/files/kept/<widget>/<name>`.
- `file keep` and `file kept` keep a file in the workspace, against the allowance; `file give`, `list` and `remove` above hand a copy to the user, against the hub's limit.
- One file is kept at a time, by turns between widgets (`bin/board` waits its turn); a builder's or an assistant's run cannot keep.
- The copy counts toward the allowance: delete the script's own copy once it is kept, if it needs none.
