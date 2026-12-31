# Publishing into Tilee from another repository

This is for someone, or an agent, who works in a repository of its own (a project with its own build, such as a static site) and wants what that project makes to appear in an account of Tilee: a **widget** on the account's board, the widget's **data**, or a whole **site**. Nothing else of Tilee's documentation is needed for it. What follows is binding: the hub checks every publish by exactly these rules, and refuses what breaks one.

Two programs in this repository help:

- `tools/publish/check.mjs` checks a widget folder or a site folder as the hub will. Copy it into your repository and run it in your build, so that the build fails before it publishes something the hub refuses. One file, Node 18 or later, no dependencies.
- `tools/publish/publish.mjs` sends a widget folder, a widget's data or a site folder, and runs `check.mjs` first (it needs `check.mjs` beside it). With it, a pipeline needs nothing but Node. Everything it does can also be done with `curl` (below).

## What you need from the account's person

The person makes a **source** in their account: Settings, Publishing. They choose its name (such as `my-site`), the widget names and site names it may publish (at most 20 widgets and 5 sites), whether a widget or site it publishes for the first time is placed on their board, and optionally a last day. They then get its **token** once: `bs_` followed by 43 letters, digits, `-` and `_`.

- The token can publish exactly those names into exactly that account, and nothing else. It reads nothing, not even what it published; every other address of the hub answers it `403`.
- Keep it as a secret of your pipeline (such as a repository secret of your CI), never in a file of the repository, a log or a command line. `publish.mjs` reads it from the environment variable `TILEE_SOURCE_TOKEN`.
- Send it over https only. `publish.mjs` refuses an address that is not `https://…`, with one exception: `http://localhost`, `http://127.0.0.1` or `http://[::1]`, a hub on the same computer, for trying things out.
- When the person ends the source, or its last day is over, the token stops working at once (`401 invalid_token`, the same answer as for a token that never existed). What it published stays in the account. A publish that was still on its way then is dropped, its data too, and answered `401 invalid_token` if its request is still open. The same happens to every source a manager of a page account made, when that manager is removed from it.
- The address of the hub (`https://<the board's address>`) comes from the person too. `publish.mjs` reads it from `TILEE_URL`.

A source replaces only what it published itself. A name that holds a widget or site made in any other way (by the person's own agent, taken from the gallery, published by another source) is refused with `409 not_yours`, and the person decides what to do with it.

## A widget

A widget is the app shown in a tile of the board: a web page in a sandboxed frame. It is two files: `index.html` and `widget.json`. Nothing else is published with it: no script that runs on the server, no other file.

### `index.html`

- **One self-contained HTML file**, with its CSS and JavaScript inline, at most 1 MB (1,048,576 bytes of UTF-8).
- **Scripts may also be loaded from `https://cdn.jsdelivr.net` and `https://cdnjs.cloudflare.com`**, with an exact version, each address written out whole in the page (`https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js`): the hub fetches such a script and serves it itself, and an address put together while the page runs is refused. Nothing else may be loaded: no `fetch`, no WebSocket, no remote pictures, fonts or style sheets. Pictures are inline SVG or `data:` addresses. The browser refuses everything else (the page is served with a content security policy that allows only this).
- **No `localStorage`, cookies or other browser storage.** State lives in the widget's data.
- **It renders something sensible when its data is `null`** (nothing stored yet), and when a field is missing.
- **It fills its tile** (`html, body { margin: 0; height: 100%; }`) and adapts to the tile's size: anything from about 200 by 88 pixels to the full width of the board. Use flex or grid, `clamp()` and `@media (max-height: …)` to drop secondary parts in small tiles.
- **The board draws the title** from `widget.json` on the tile; the page does not repeat it.
- **Colours come from the board's CSS variables**, so that dark mode and the person's accent colour work: `--board-bg`, `--board-surface` (the tile's background), `--board-fg` (text), `--board-muted`, `--board-border`, `--board-accent`, `--board-accent-fg` (text on the accent), `--board-danger`, `--board-warning`, `--board-success`, and `--board-font`, `--board-gap`, `--board-radius`.
- Forms work: a `submit` handler runs (call `event.preventDefault()`), and nothing is ever sent anywhere. `alert`, `confirm`, `prompt`, popups and downloads do nothing.
- Links work: a click on an ordinary `<a href="https://…">` opens the address in a new tab. The page must never navigate its own frame (`location = …`, `target="_self"`); the board then replaces the tile with an error.
- An error your page throws while it runs is told to the account's agent only as "there was one, at this time", never with its text: find it in your own build, not by asking the person.

### The `board` object

The board puts `window.board` into the page before any of its scripts run:

| Member | What it does |
|---|---|
| `board.onData(fn)` | Calls `fn(data)` once the data is known, and again after every change. `data` is `null` until something is stored. Render from here |
| `board.data` | The data as last delivered (`undefined` before the first delivery) |
| `board.setData(value)` | Replaces the whole data; returns a promise that rejects on failure and while `board.readOnly` is true |
| `board.update(fn)` | Stores what `fn(data)` returns for the current data; if someone changed it meanwhile, calls `fn` again with the newer data. Use it for every change that depends on the current data, and call it at once: several changes keep their order, and while the network is away their promises stay open until they are stored |
| `board.readOnly` | True where the viewer may not change the data (a shared view, a public page): hide or disable editing then |
| `board.theme`, `board.onTheme(fn)` | The theme's values; rarely needed, as the CSS variables follow the theme by themselves. A widget shared with someone else gets their light or dark, style and text size, and the style's own accent, radius, font and colours |
| `board.lang`, `board.locale` | The language of the page the widget is on (`"en"` or `"de"`) and its locale, such as `"de-AT"`: write numbers and dates with `Intl.*(board.locale)`. Fixed while the widget is shown; the page loads its widgets again when the person switches |
| `board.people`, `board.me`, `board.marks`, `board.onPeople(fn)`, `board.onMarks(fn)`, `board.setMark(key, value)`, `board.clearMark(key)`, `board.clearMarks(key)` | For a widget whose `widget.json` says `"people": true` (below), where the account's person shared it with people by name and let it know them: the people who agreed to show their names, the one looking when they are one of them, and marks that only each person sets for themself, right after their own press in the widget. Everywhere else `board.people` and `board.marks` are `null`, and the widget must work without them. A name told to a tile is for showing; whoever may write a tile's data can write anything into it, so nothing in the data proves who did what: use marks for that |
| `board.canAsk`, `board.ask({ text, answers, need, until, change })`, `board.asks`, `board.onAsks(fn)` | Asking the people the widget is shared with by name: while `board.canAsk` is true, `board.ask` opens the board's own window with the question filled in, right after the person's own press in the widget; their press there asks, never the widget. `change` is one small change of the data that the first yes enters (`{ "list": "rides", "id": "r1", "set": { "who": "$name" } }`). `board.asks` holds the open questions that concern the person looking, with a number for each answer. On a page, a public link and in a preview `board.canAsk` is false and `board.asks` is `null` |
| `board.page`, `board.go(page)`, `board.onPage(fn)` | For an opened widget with pages of its own, parts of a `t-app` marked with `data-page`: the page it is on (`"body/trends"`), going to one, and `fn(page)` at once and after every change. At rest `board.page` is `null` |
| `board.notice(text, { label, run })` | Says a short sentence at the foot of the opened widget for six seconds, with a button if you give one, such as "Undo" |
| `board.canOpenGraph`, `board.openGraph(id)`, `board.onOpenNote(fn)` | For a widget whose data has `notes`, a list of `{ id, title, text }`: while `board.canOpenGraph` is true, `board.openGraph` shows them, right after the person's own press in the widget, as a graph in the widget's place, together with what their assistants noted; `id` is the note to begin with. The widget is told nothing of the assistants' notes. `board.onOpenNote` calls `fn(id)` when the person opens one of the widget's notes there. Everywhere but in the opened widget on its owner's board it is false: draw a graph of your own then, or none |

The page also has a sheet of base styles below its own, whose classes follow the person's look: text (`t-lead`, `t-muted`, `t-label`, `t-figure`), lists (`t-row`, `t-check`), `t-chip`, `t-meter`, `t-button` with `t-primary`, `t-field`, and `t-detail` for what shows only once the tile is opened. For a widget with pages of its own there are a side menu with submenus (`t-app`, `t-menu`), tabs and switches (`t-tabs`, `t-switch`), a menu at a button (`t-popup`), a window (`t-dialog` with `t-actions`) and the notice above. A page has these when its `index.html` names one of them. [The chapter that the account's own agent reads](../workspace-template/manual/deep.md) has their HTML, and [`bookshelf`](../workspace-template/examples/bookshelf/index.html) is a widget with all of them.

The data is the person's: the widget's own writes and yours (below) both change it, and everyone who sees the widget sees it live. Write it as `textContent`, never as `innerHTML`.

### `widget.json`

```json
{ "version": 1, "title": "Balance", "description": "This month's balance", "size": { "w": 4, "h": 3 }, "dataVersion": 1 }
```

| Field | |
|---|---|
| `title` | Required: 1 to 80 characters, without control characters or characters that change the direction of text |
| `version` | `1`, or left out |
| `description` | At most 500 characters, as `title` |
| `size` | The tile's size the first time it is placed, in grid units: `w` 1 to 12 (columns), `h` 1 to 48 (rows of 88 pixels). 3 by 2 for a single number, 4 by 3 for a list or a small chart, 6 by 4 for a large chart, 12 wide for a whole page |
| `opens` | `"wide"`, or left out: the opened tile gets a window of up to 1180 pixels in place of 760, for a menu or a list beside what it opens |
| `dataVersion` | A whole number from 1, for the shape of the data; raise it when the shape changes |
| `people` | `true`, or left out: the widget is made to know the people it is shared with. It switches nothing on: only the account's person does, when sharing it, and each of those people agrees or not |
| `en`, `de` | Each `{ "title", "description" }`, as `title` and `description`, either left out: the widget's title and description in English and in German. The page names the tile in its own language where one is given, else by `title` |

Nothing else: a field the hub does not know is refused. A published widget has no `refresh` and no `connect` script, no `jobs`, no `queries`, no `actions`, no `secrets`, names no `project`, is no `embed`, no `memory` and no `site` (a site is published on its own path, below). Leave `from` out too: the hub writes `"from": { "source": "<your source's name>", "version": "<your version>" }` into the copy the account keeps, which is how it knows the widget is yours. The account keeps a `widget.json` written anew from these fields as checked (`size` 4 by 3 and `dataVersion` 1 when you left them out), not your text.

### What else the hub refuses in a widget

Both files are searched, as written and with HTML entities and JavaScript and CSS escapes resolved:

- **an email address** (`email`). A published widget is shown to other people; put an address into its data if it must be shown;
- **anything that looks like a key or a token** (`looks_like_key`): `sk-…`, `ghp_…`, `xoxb-…`, `AKIA…`, `AIza…`, a JWT, a private key, `Bearer …`, and any run of 32 or more letters, digits, `_ - + =` with both a letter and a digit in it. The base64 of a `data:` picture or font and the `integrity` hash of a `<script>` tag written on one line in `index.html` are not looked at. A minified bundle with a long identifier in it is refused: inline less, or load the library from one of the two CDNs.

### Examples

The 20 starters of the gallery are good widgets to read: `gallery/starters/<name>/index.html` in this repository (`todo`, `weather`, `budget`, `countdown`, `habits`, `shopping`, `who-does-what` for a widget that knows its people, …). Their `{{t.…}}` places are filled in from `strings.json` when the hub renders them; a widget of your own writes its words directly, and its `widget.json` is as above.

### Publishing it

`PUT /api/publish/widgets/<name>`, with `Authorization: Bearer <token>` and `Content-Type: application/json`:

```json
{ "files": { "index.html": "<!doctype html>…", "widget.json": "{ \"version\": 1, … }" }, "data": { "balance": -42.1 }, "version": "9f2c1e7" }
```

- `files`: exactly the two files, each as its text.
- `data`: optional; the widget's new data (any JSON, at most 1 MB), stored once the account has taken the widget. Leave it out to keep the data it has.
- `version`: required, your own word for this state, such as a commit or a tag: at most 80 letters, digits and `. _ + : @ / -`, starting with a letter or a digit. It names the commit in the account's history ("Publish balance from my-site (9f2c1e7)") and stands on the tile's menu.
- The body is at most 8 MB.

With `curl` and `jq`:

```sh
jq -n --rawfile page dist/widget/index.html --rawfile manifest dist/widget/widget.json \
      --slurpfile data dist/widget/data.json --arg version "$(git rev-parse --short HEAD)" \
      '{ files: { "index.html": $page, "widget.json": $manifest }, data: $data[0], version: $version }' |
  curl --fail-with-body -sS -X PUT "$TILEE_URL/api/publish/widgets/balance" \
       -H "Authorization: Bearer $TILEE_SOURCE_TOKEN" -H 'Content-Type: application/json' --data-binary @-
```

or with Node alone: `node tools/publish/publish.mjs widget dist/widget --name balance --version "$(git rev-parse --short HEAD)" --data dist/widget/data.json`.

The first time, the widget is placed in the first free spot of the board when the person chose so; later publishes replace its two files and leave the tile where the person put it.

### Its data alone

`PUT /api/publish/widgets/<name>/data` with the token: the body is the widget's new data, any JSON of at most 1 MB, and the answer is `204`. Only for a widget this source published (`404 not_published` before the widget, `409 not_yours` for someone else's). The widget shows it at once, everywhere it is shown.

```sh
curl --fail-with-body -sS -X PUT "$TILEE_URL/api/publish/widgets/balance/data" \
     -H "Authorization: Bearer $TILEE_SOURCE_TOKEN" -H 'Content-Type: application/json' --data-binary @dist/widget/data.json
```

## A site

A site is a folder of static files (a page, its scripts, styles, fonts, pictures and data, such as the output of a Vite build) that the hub serves at an address of its own and shows in a tile of the board, in the full view, and, when the person puts its tile on their public page, at a public address.

### What a site must be

- **`site.json` beside the files**: `{ "version": 1, "title": "Field notes", "description": "…", "entry": "index.html" }`. `title` is required (1 to 80 characters), `description` at most 500, `entry` the page its address opens (an `.html` file of the site, `index.html` when left out). At most 16 KB. Nothing else: a field the hub does not know is refused. Leave `from` out: the hub writes it. The account keeps a `site.json` written anew from these four fields and `from`, not your text.
- **Only these kinds of file**, by their ending: `html htm js mjs css json map txt csv png jpg jpeg webp gif svg ico woff woff2 webmanifest`. A file without one of them, or of another kind, keeps the whole site out.
- **No Markdown file**: nothing that ends in `.md` (or `.MD`, `.Md`), whatever its name and in whatever folder, not even a `README.md`. The site lands in a folder of the account's workspace, where the person's own coding agents work, and those agents take a file such as `CLAUDE.md`, `AGENTS.md` or `GEMINI.md` for instructions to them, in the folder it is in and below. So a source, or whoever got hold of its token, could tell the agent that holds the person's subscription and data what to do. Put such text into a `.txt` or an `.html` file, or leave it out. (A site the person's own agent makes for them may hold Markdown; only a published one may not.)
- **Paths** of letters, digits and `. _ - ~ @ +`, no part starting with a dot (no `.well-known/`, no `.env`), at most 200 characters and 10 folders deep. No path inside another file's path as if that were a folder (`a.html` and `a.html/b.html`), and none in a folder `site.json/`. No symbolic link.
- **At most 1 MB a file, 16 MB and 500 files in all.**
- **Relative addresses.** The site is served under a path of its own (`…/sites/<handle>/<name>/`), so a page that loads `/assets/app.js` from the root of its address finds nothing. For Vite build with `vite build --base=./` or `base: './'` in `vite.config.ts`; in your own HTML write `./assets/…`.
- **Everything it needs is in the folder.** The site may load its own files and nothing else: no request to another address, no form sent anywhere, no frame of another page, and it runs as a page without an origin, so `localStorage`, `sessionStorage`, IndexedDB and cookies throw. A site must work without them (keep what it remembers in the fragment of its address, `#…`). Fonts and pictures from a CDN do not load: put them into the site.
- **It gets nothing of the board**: no `board` object, no data, no token.
- **On the public page it is public**, every file of it: no secret and no private data in a site. What must stand on it by law (an imprint, a privacy statement) is the person's to put there.

### Publishing it

`PUT /api/publish/sites/<name>`, with `Authorization: Bearer <token>` and `Content-Type: application/octet-stream`. The body is one line of JSON that names the files, a newline, and then the bytes of every file, one after the other, in the order the line names them, as they are (nothing is encoded):

```
{"version":"9f2c1e7","site":"{ \"version\": 1, \"title\": \"Field notes\" }","files":[{"path":"index.html","size":1043},{"path":"assets/index-B2kV9.js","size":201977}]}
<the 1043 bytes of index.html><the 201977 bytes of assets/index-B2kV9.js>
```

- `version`: your word for this state, as for a widget.
- `site`: the text of `site.json`.
- `files`: every file of the folder but `site.json`, each with its path inside the folder and its size in bytes. Nothing else.
- The first line is at most 256 KB, and the bytes after it must be exactly as many as the sizes add up to. A body that ends early, or goes on longer, is refused, and the site in the account stays as it was.
- The whole body must arrive within 5 minutes (a widget's and data's within 60 seconds), or it is dropped with `408 too_slow`.

`curl` alone cannot make such a body; with the standard tools of a shell (`find`, `wc`, `jq`, `cat`) it is a few lines, run in the folder of the build:

```sh
cd dist
find . -type f ! -name site.json | sed 's|^\./||' | LC_ALL=C sort > /tmp/files
{ jq -cn --arg version "$(git rev-parse --short HEAD)" --rawfile site site.json \
      --argjson files "$(while IFS= read -r f; do jq -cn --arg path "$f" --argjson size "$(wc -c < "$f")" '{path:$path,size:$size}'; done < /tmp/files | jq -cs .)" \
      '{version:$version, site:$site, files:$files}'
  while IFS= read -r f; do cat "$f"; done < /tmp/files
} > /tmp/site.body
curl --fail-with-body -sS -X PUT "$TILEE_URL/api/publish/sites/notes" \
     -H "Authorization: Bearer $TILEE_SOURCE_TOKEN" -H 'Content-Type: application/octet-stream' --data-binary @/tmp/site.body
```

(`jq -cn` prints the line with its newline; a path with a newline in it is no path of a site anyway.) Simpler, with Node alone: `node tools/publish/publish.mjs site dist --name notes --version "$(git rev-parse --short HEAD)"`, which checks the folder first.

The site replaces the account's `sites/<name>/` whole. The first time, when the person chose so, a tile of it is placed on the board; later publishes change only the site, and the tile shows the new one by itself.

## The answers

Every refusal is `{ "error": { "code", "message" } }`, the message a sentence for you. A widget's `422` also carries `"problems": [{ "file", "line", "reason", "message" }]`, `line` null for the whole file, the same reasons `check.mjs` gives.

| Status | Code | |
|---|---|---|
| `200` | | Taken: `{ "widget": "<name>", "commit": "<sha>" }` (with `"data": "stored"` when it carried data, or `"storage_full"` when the account had no room for it), or `{ "site": "<name>", "commit" }` |
| `202` | | `{ …, "status": "waking" }`: the account's workspace was asleep and is woken for it; it takes the publish then. `"status": "taking"`: it is still taking it after a minute. The account's person sees how it ended in Settings |
| `204` | | A widget's data, stored |
| `400` | `invalid_body`, `invalid_json`, `invalid_version`, `invalid_path`, `invalid_kind`, `invalid_site`, `incomplete` | The body is not what this page says, or ended early (`invalid_kind` also for a Markdown file in a site) |
| `401` | `invalid_token` | No token, or one that does not work: ended, past its last day, or never made; also a publish whose source was ended while it was on its way |
| `403` | `name_not_allowed` | This source may not publish that name (whatever the account has of that name) |
| `403` | `token_not_allowed` | Any other address or method: a source does nothing else |
| `404` | `not_published` | Data for a widget this source has not published yet |
| `408` | `too_slow` | The body did not arrive whole in its time (60 seconds, 5 minutes for a site): nothing was kept |
| `409` | `not_yours` | That name holds something this source did not publish |
| `409` | `publish_pending` | The last publish of that name is still being taken: publish again when it is done |
| `409` | `too_many_sites` | The account has 5 sites already |
| `409` | `workspace_offline` | The account's workspace is not running and does not sleep |
| `409` | `workspace_changes` | That folder has changes in the workspace that are not committed yet: publish again later |
| `413` | `file_too_large`, `data_too_large`, `too_large`, `too_many_files`, `site_too_large` | Over a size above |
| `422` | `not_publishable` | A widget that is not what this page says, with its `problems` |
| `429` | `too_many_publishes` | Over the limits below; `Retry-After` says in how many seconds to try again |
| `429` | `day_full` | The account has taken its bytes of published widgets and sites for the day (below); `Retry-After` says when it has room again |
| `429` | `too_many_requests` | More than 120 requests a minute from your address |
| `503` | `busy` | Not taken now, with `Retry-After`: two publishes of the account are arriving already, or what the account has arriving would hold more than its share of the hub's room, the hub takes in as much as it can at once, the account's workspace sleeps and was woken for a publish less than 10 minutes ago, or the hub is busy with an update |
| `503` | `no_answer`, `not_woken`, `hub_closing` | The workspace did not take it this time: publish again later |

## Limits

- Widgets and their data: 30 publishes an hour for a source, 200 a day for the account (all its sources together).
- Sites: 6 publishes an hour for a source, 30 a day for the account, counted apart from the widgets'.
- A publish counts once its token and its name were found good and it was not refused for the workspace (`workspace_offline`) or for one of the same name on its way (`publish_pending`): one refused for what it holds counts too, so a build that keeps sending what the hub refuses runs out of its hour.
- One publish of a name at a time, and at most two publishes of the account arriving at a time (from all its sources): a third is `503 busy` before its body is read.
- While a body arrives it holds room in the hub by the length it declares (`Content-Length`), and one account's bodies hold at most a quarter of the hub's room for them (16 MB by default, or one site at its largest). A body sent without a length (in chunks) holds the largest size of its kind: 8 MB for a widget, 1 MB for data, 16.25 MB for a site. So send the length: `publish.mjs` and `curl --data-binary` do.
- Widgets and sites together: at most 100 MB a day for the account, counted by the bytes as they arrive, also of a publish that is then refused. A widget's data alone is not counted here (it goes to the account's storage, which has its own limit).
- A workspace that sleeps is woken for publishes at most once in 10 minutes; until then a publish is `503 busy`. Publish again after `Retry-After`; once it is awake, publishes go straight in.

## What happens in the account

Each publish is one commit in the history of the account's workspace, "Publish <name> from <source> (<version>)" or "Publish site <name> from <source> (<version>)", which the person can restore like any other version. The tile's menu says "Published by <source>, <version>", and Settings shows each source with when it last published what, and how that went. The person decides whether a published widget is on their public page and whom it is shared with, as for every widget, and may move or remove its tile; your next publish does not put a tile back.

What you publish belongs to your source: a change the person's agent makes to it in the workspace is overwritten by your next publish, and their agent is told so. If you need a widget the person may change, publish its data and let them keep the widget.
