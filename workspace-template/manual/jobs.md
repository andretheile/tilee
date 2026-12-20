# Jobs

A refresh script is short and runs often, one after the other, at most 60 seconds. A first import, or a sync that pages through years, is neither: make it a job.

```json
"jobs": { "backfill": { "command": "./backfill.mjs", "title": "Import everything since 2020", "secrets": ["GARMIN_TOKEN"], "limit": "6h" } }
```

- `command`: a script in the widget's folder, as for refresh. `limit`: a number and `m` or `h`, at most `12h` (default `1h`). `secrets`: as for refresh; `bin/board secret update` works in a job too.
- It reports with lines of JSON on stdout: `{ "progress": 0.4, "note": "2023" }` while it works (0 to 1), and at the end `{ "done": true, "message": "Imported 1,240 activities" }`. The tile shows the progress and lets the user stop it. Exit non-zero on failure; what it wrote to the database or `/files` stays, so make it resumable: it skips what is already there and can be started again. A job of a tile that names no project starts every run with an empty home and temporary folder (`HOME`, `TMPDIR`); a job of a tile that names a project runs in the project's home and temporary folder, which keep what the project's earlier runs left. Either way, keep what must last in the database or in `/files/<widget>/` (`manual/storage.md`).
- Only the user starts a job, on the tile, never a schedule and never the assistant. To have one run, ask: `bin/board job start <widget> <job>`; the user gets "Start" and "Not now" under your answer. `bin/board jobs` lists the declared jobs. One job runs at a time per workspace; refresh scripts keep running meanwhile.
- `ask`: one question the user answers wherever they start the job, instead of a value you write into the script. `"type": "choice"`: 2 to 8 `choices`, each a `value` (1 to 64 of `A-Z a-z 0-9 . _ -`) and a `label`; or `"type": "date"`, a day, with `min` and `max` (a day or `"today"`). `label`s are short plain text in the user's language; `default` is picked first. The job gets the answer as `BOARD_JOB_INPUT` (a choice's `value`, or `YYYY-MM-DD`); fail with a clear message when it is missing or not one you expect. Nothing else: no free text, no second question.

```json
"import": { "command": "./import.mjs", "title": "Import your history", "ask": { "label": "From which day", "type": "date", "min": "2015-01-01", "max": "today", "default": "2024-01-01" } }
```

- When the user told you the answer in the chat, propose it: `bin/board job start <widget> <job> --input <value>`. They see it picked and can change it before Start.
