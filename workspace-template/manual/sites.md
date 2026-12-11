# A site of the account

A site is a folder of static files that the hub serves as a web page of its own: `sites/<name>/`, with `site.json` beside its files. Use one for a whole web application that already exists or that a build makes, such as a project's `dist/` whose calculations run in the browser and which needs no server. A widget stays the way for a tile that shows the user's data; an embed shows a site that runs elsewhere.

## The folder and the tile

```
sites/<name>/site.json      { "version": 1, "title": "Budget simulator", "description": "…", "entry": "index.html" }
sites/<name>/index.html     the page the site's address opens ("entry" in site.json)
sites/<name>/assets/…       its scripts, styles, fonts, pictures and JSON
widgets/<tile>/widget.json  { "version": 1, "title": "…", "kind": "site", "site": "<name>", "size": { "w": 12, "h": 8 } }
```

`bin/board new <tile> --site <name>` writes the tile's `widget.json`, and `site.json` with a first page when `sites/<name>/` does not exist yet. A site's tile has no `index.html` and no data. Pin it in `board.json` like any tile.

## What a site may hold

Files of these kinds only: `.html .htm .js .mjs .css .json .map .txt .csv .md .png .jpg .jpeg .webp .gif .svg .ico .woff .woff2 .webmanifest`. At most 1 MB a file, 16 MB and 500 files a site, 5 sites a workspace. No file or folder whose name starts with a dot, no symbolic link, at most 10 folders deep, names of letters, digits and `. _ - ~ @ +`. One file that breaks a rule keeps the whole site from being uploaded, and `bin/board check` names it.

## What it can do in the browser

The site runs with no origin of its own, under a policy that lets it load its own files and nothing else in the world:

- **Paths relative to the page:** `./assets/app.js`, never `/assets/app.js`. The site lives under an address of its own (`…/sites/<handle>/<name>/`), and a path that starts with `/` leads out of it. With Vite, build with `--base=./` (or `base: './'` in its config).
- It loads its own scripts (modules and `import()` too), styles, fonts, pictures and JSON (`fetch('./data.json')`); inline scripts and styles run. Nothing from another address: no CDN, no font service, no API, no counter of visits. Put into the site what it needs.
- No cookies, and `localStorage`, `sessionStorage` and IndexedDB throw. What it must remember goes into its own address, in the fragment (`#lang=en&s=…`), which can be passed on; wrap every use of a storage in `try`, so that the site works without it.
- No frame that loads an address, no form sent anywhere (a submit handler in a script works), no worker from a file (one made from a `Blob` works), no service worker.
- A link to another site needs `target="_blank"`: in a tile the board shows nothing but the site in its frame. A file the site makes itself (a `Blob` with `download`) can be saved only where the site is a page of its own, at its public address; in a tile and in the full view nothing is saved.
- No `board` object, no data, no message from the board: a site is a page that the hub serves. A widget beside its tile can show figures.

## Making and updating it

Write its files, or build them: a job that runs the project's own build (with the relative base) and copies the output into `sites/<name>/`. Commit as for any change: the user's board shows the working folder within seconds, the page and its visitors the latest commit.

## Who sees it

The user sees it on their board. Others see it only once the user puts its tile on their page (the share dialog offers nothing else for a site); it then has a public address of its own, `…/sites/<handle>/<name>/`, which opens it as a page by itself and can be passed on with what the site keeps in its fragment. The moment the tile leaves the page, that address is gone. An administrator can give a public site a host name of its own. Search engines index it only when the user's page allows it.

## Rules

- Never put a secret or the user's private data into a site: on the page it is public, every file of it, also one that no page links to.
- What a public site must show by law (an imprint, a privacy statement) is the user's to give: ask them, and never make it up.
