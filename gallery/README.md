# The gallery's content

What the page's gallery (`/gallery`) shows that the product brings itself. The page also lists the tiles people on a server offered to its library; those live in the hub's database, not here.

| Path | What it is |
|---|---|
| `starters/<name>/` | The starters: tiles in both languages that come with the product (below), read by the hub. Edited here. |
| `ideas.json` | Ideas in words, without code: a request to ask the builder for. Edited here. |
| `shared/` | A copy of the product's gallery of shared tile ideas (`shared/tiles/<name>/`, the projects of packages they name in `shared/projects/<name>/`, with `index.json` beside; and its looks, once it has some, in `shared/looks/<name>.json`, with `looks.json` beside), as it stood at the commit `shared/source.json` names. Every build carries it. **Not edited here**: ideas are proposed to the gallery's own repository, and the copy is renewed from it in one step (below). |
| `starters.mjs` | The starters for a test that needs one without a hub: what a take of each writes, its page in a language, its example on a day. It asks the program below, which `pnpm native` builds. |
| `test/` | The starters in a browser, as the board shows them (needs Playwright's Chromium; skipped without it). |

Commands, from the repository's root. The program is `tilee-gallery` ([`crates/gallery`](../crates/gallery/src/bin/tilee-gallery/main.rs)). It judges as the hub does, by the same code (`crates/check`): it reads what others wrote, runs nothing of it, and never uses the network.

```sh
pnpm gallery:check                      # the starters, ideas.json, and the copy in shared/ (index.json current, source.json); notes on covers
pnpm gallery:check --dir <folder>       # a checkout of the gallery's repository, or a proposal to it (ideas in tiles/, projects in projects/, looks in looks/, no index.json)
pnpm gallery:index <folder> [--out <dir>]   # check the ideas and the looks, and write index.json and looks.json; with --out, a folder ready to publish
pnpm gallery:pull <checkout>            # renew shared/ from a clean checkout of the gallery's repository, at its commit
pnpm gallery:test                       # the starters in a browser
```

**A tile's cover.** At rest the board shows a tile as its cover; its title opens it as a sheet over the board, in a larger frame. Both are the same page: the tile base sets `data-view="cover"` or `"open"` on `<html>` (from `#view=` in the frame's address) and hides what is marked for the other view: `t-cover` shows only at rest, `t-detail` only opened, and a page without `data-view` (a preview) shows both. The cover is one lead figure (`t-figure`) or line (`t-lead`), as many items as fit (`board.fitRows`) and at most one kind of action (ticking an item off); add fields, forms (the starters' `.sheet` too), full lists, legends and explanations are `t-detail`, and a cut list has a `t-cover` line "+ n more". A tile whose point is a picture (Weather's curve) keeps it on the cover. Default sizes in `starter.json`: 3x2 for a figure, 3x3 for a short list, a chart what it needs and at most 6x4. Every starter has a form for a frame at most 100 px high: one line, ending in an ellipsis, with nothing to press. The tests in `test/` look at each starter as its cover (at its size, the smallest tile, a phone), as one line (100 and 36 px) and opened (a laptop, a phone). `pnpm gallery:check` notes, for a starter and for an idea alike, a field, a select, a text area or a form outside `t-detail` and a default size over 4x4 that is not a chart's 6x4; a note stops nothing, and the starters have none. The builder's version of these rules is `workspace-template/manual/cover.md`.

**A look in a gallery** is one file, `looks/<name>.json`, of at most 8 KB:

```json
{
  "version": 1,
  "licence": "Apache-2.0",
  "credit": "Mira",
  "en": { "title": "Harbour", "description": "Cool water and a warm sail." },
  "de": { "title": "Hafen", "description": "Kühles Wasser und ein warmes Segel." },
  "look": {
    "base": "day",
    "light": { "bg": "#cfe6e6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#2f5558", "border": "#a9cfce" },
    "dark": { "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#9fcac8", "border": "#1d474e" },
    "accent": { "light": "#e4572e", "dark": "#ff9c78" },
    "font": "rounded",
    "radius": 22
  }
}
```

`look` holds what a look of a person's own holds, without its title ([`workspace-template/manual/look.md`](../workspace-template/manual/look.md) has the fields). `credit` and `de` may be left out, and so may `after`, the title and the credit of the look that this one was made from. The check refuses what a board would refuse: a field that nobody knows, a value that is no colour, and colours for which no shade gives every text a contrast of 7:1. It notes the colours that a board shows in another shade to reach that. `looks.json` beside `index.json` lists the looks. A gallery without looks has no such file. Whoever proposes or reviews a look draws a board in it with `LOOKS=<the file> pnpm looks`.

**A starter's files and its take.** A starter is `starter.json` (its size, tags, scripts and set-up, its words in `en` and `de`, and maybe `takes`, one line in English for the assistant that says what it can put into the tile from a file or a picture), `index.html` written once for both languages, `strings.json` (the same keys in `en` and `de`), `example.en.json` and `example.de.json`, and maybe `refresh.<ext>` and `connect.<ext>`. A starter that is another one for another use, such as `shared-notebook`, names that one as its `page` in `starter.json` and has no `index.html` and no `strings.json`. In `index.html`, `{{t.<key>}}` stands for a string, escaped for HTML, and `/*STRINGS*/{}` (once, in a script) for all strings of the language; numbers and dates are written with `Intl.*(board.locale)`, so they follow the viewer's page. A take is the same for everyone who takes it and holds both languages: `index.html` with `strings.json` as its strings block (`<script type="application/json" data-board-strings>`), which the hub fills in the viewer's language each time it serves the page (`in_language` in `crates/document`); `widget.json` with `en` and `de` (title, description, and the connect button's and the set-up steps' titles where the starter has them), its own `title` and the like in English for where no language is at hand; and the scripts as they are, which say their words in `BOARD_LANGUAGE`, the account's language that the runner gives every script. A take writes no data: the examples are the gallery's preview only. An idea of a followed gallery is taken with the `en` and `de` of its `idea.json` written into its `widget.json`.

**Tags that arriving reads.** Step 1 of the board's First steps asks two questions. It suggests the starter `notebook` first, whatever was answered, and then tiles whose `tags` (in `starter.json`, or an idea's own) hold these words (`shell/src/gallery/arriving.ts`, the table `ANSWERS`). Each chosen topic whose words a tile's tags meet counts two, the word of who uses the board one more (no topic chosen counts as all four); a tile that meets no chosen topic is not suggested. A starter or an idea that should be found this way carries at least one topic word.

| Answer | Tag words |
|---|---|
| Just me | (adds none; a tile tagged `flatshare` or `people` is not suggested) |
| Me and my family | `family` |
| A flatshare | `flatshare` |
| Everyday and shopping | `tasks`, `shopping`, `groceries`, `household`, `chores`, `weather` |
| Money | `money`, `budget`, `expenses`, `energy` |
| Dates and deadlines | `deadlines`, `birthdays`, `countdown`, `calendar`, `dates`, `trip` |
| Habits and learning | `habits`, `learning`, `language`, `routine`, `reading` |

Only starters are suggested, never an idea of a gallery or a tile from people here; a starter without a project, instructions for the assistant or a secret, and with a script only when the board has a workspace.

**Renewing the copy before a release.** Clone the gallery's repository, check out the commit to ship, and run `pnpm gallery:pull <that checkout>` here. It refuses a checkout with any file that is not its commit, checks every idea, project and look (and fails, changing nothing, when one fails), then replaces `shared/tiles/`, `shared/projects/` and `shared/looks/` and writes `shared/index.json`, `shared/looks.json` if there are looks, and `shared/source.json` (the repository's address, kept from the current copy or given with `--repository <address>`, and the commit). Commit the result. The gallery's repository is https://github.com/andretheile/tilee-gallery (`GALLERY_REPOSITORY_URL` in `shell/src/shared/repositories.ts`, and `repository` in `shared/source.json`); it names its commits by SHA-256, so a commit is 64 hexadecimal digits (40 are taken too).

**What a hub does with it**: it judges every idea and every look of the copy at its start and lists those that pass, the ideas beside the starters; with `PRODUCT_GALLERY_URL` set it also fetches the published gallery for newer versions, and `GALLERIES` adds other galleries ([`docs/running-a-server.md`, "Galleries of tile ideas"](../docs/running-a-server.md#galleries-of-tile-ideas)).

**A newer version of what someone took.** A take writes `from` with the files' hash into the tile's `widget.json` (`crates/rules/src/taken.rs`). An idea is newer for a tile when a gallery lists it at a higher `version`; a starter when the files a take writes now differ from the hash taken (one hash per starter, whoever takes it), so a change to a starter's page or scripts reaches every tile taken from it as an update the person may take, and a change only to its example does not. Raise an idea's `version` with every change its takers should be offered. What a taker changed in the tile stays when they update: their workspace compares it, line by line, with the version that they took. So change the lines that a new version is about and leave the others as they are; a page written anew meets everybody's changes, and then their builder has to combine both.
