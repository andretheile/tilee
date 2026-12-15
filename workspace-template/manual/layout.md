# Folders

An entry of `pinned` is a tile or a folder: tiles that belong together, such as "Running" with a training plan, a pace chart and a shoe log. On the board a folder shows as its cover; the cover opens the folder as a page of its own, at `/folder/<key>`, where each tile opens in its sheet (`/folder/<key>/<name>`).

```json
{ "folder": "running", "groupTitle": "Running", "cover": "training", "x": 0, "y": 0, "w": 4, "h": 3,
  "subTiles": [{ "widget": "training", "x": 0, "y": 0, "w": 6, "h": 3 }, { "widget": "pace", "x": 6, "y": 0, "w": 6, "h": 3 }] }
```

- `folder`: the folder's key, lowercase letters, digits and hyphens, at most 40 characters, as a widget's name; one key names one folder. It is a tile's name only when that tile is in the folder. It names the folder's address and its chat: never change it.
- `groupTitle`: the folder's name, 1 to 60 characters. `cover`: one of its tiles, whose cover is the folder's cover; without it the page makes the cover from the first tiles, one line each, and names the rest. A folder has at least one of the two; without `groupTitle` the cover tile's title names the folder.
- On a cover the page makes, each tile is a line about 32 px high under its title, and takes no pointer: the line opens the folder. Give a tile that may be in a folder a one-line form (`@media (max-height: 100px)`) that says the one thing worth knowing.
- `subTiles`: at least one tile of five fields (`widget`, `x`, `y`, `w`, `h`) on a 12-column grid of their own, the folder's page, with the rules of `pinned`: integers, `x + w <= 12`, no overlaps. A folder holds tiles, never a folder. A shared widget (`@owner/name`) may be in a folder too.
- A widget is on the board once: as a tile or in a folder, never both and never in two folders. A widget named twice leaves the whole board without tiles until it is fixed. A board has at most 200 tiles, the tiles of folders included.
- Make a folder, or put a tile into one or take it out, only when the user asks for it; the user does the same on the board page, in a tile's menu.
- To remove a widget in a folder, take its entry out of the folder's `subTiles` (and out of `page.pinned` and the Now zone). A folder left without tiles goes from `pinned` too; to remove a folder, put each of its tiles into `pinned` at a free spot, unless the user wants them gone too.
- `page.pinned`, the user's public page, has no folders: there every widget is a tile of its own, and when the page follows the board, a folder's tiles stand where the folder is.
- A tile in a folder has the folder's chat.
- A folder is never shared, only tiles are, each with its own audience, and sharing is the user's, on the board page: the folder's "Share" there shares each of their own tiles in it with the same people in one go. A tile you put into a folder is not shared by that; the page asks the user when they put one in.
- Only what is shown runs: while the user has a folder open, the rest of the board is not loaded. A widget must not count on running while it is not shown: keep its state in its data.
- `bin/board check` reports what the hub would refuse or ignore in a folder, and explains the shape from before folders (a tile with `subTiles`); `bin/board widgets` names each tile's folder.
