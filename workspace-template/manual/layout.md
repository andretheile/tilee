# Main tiles and sub-tiles

A tile in `pinned` may be a main tile that holds other tiles, its sub-tiles: a topic of the board, such as "Running" with a pace chart and a shoe log under the training plan. The board page shows the main tile with a strip that opens the topic as a board of its own (`"subMode": "drill"`), or with a tab for itself and one for each sub-tile, inside the tile (`"tabs"`). The user can bundle tiles on the board page too, in arrange mode.

```json
{ "widget": "training", "x": 0, "y": 0, "w": 4, "h": 3, "groupTitle": "Running", "subMode": "drill",
  "subTiles": [{ "widget": "pace", "x": 0, "y": 0, "w": 6, "h": 3 }, { "widget": "shoes", "x": 6, "y": 0, "w": 6, "h": 3 }] }
```

- `subTiles`: tiles of five fields (`widget`, `x`, `y`, `w`, `h`) on a 12-column grid of their own, the topic's board, with the rules of `pinned`: integers, `x + w <= 12`, no overlaps among them. One level only: a sub-tile has no `subTiles`, `groupTitle` or `subMode`. A shared widget (`@owner/name`) may be a sub-tile too.
- `subMode`: `"drill"` (the default) or `"tabs"`. `groupTitle`: the topic's name, 1 to 60 characters; without it the main tile's title is the topic's name. A wrong `groupTitle` or `subMode` is a warning, and the board ignores that field.
- A widget is on the board once: as a tile or as a sub-tile, never both and never in two topics. A widget named twice leaves the whole board without tiles until it is fixed. A board has at most 200 tiles, sub-tiles included.
- Bundle tiles only when the user asks for it (a topic, tabs, "put X under Y"); never move a tile into or out of a topic on your own, and never change a topic's sub-tiles unless asked.
- To remove a widget that is a sub-tile, take its entry out of its main tile's `subTiles` (and out of `page.pinned` and the Now zone). To remove a main tile, first put each of its sub-tiles into `pinned` as a tile of its own at a free spot, as the board page does, unless the user wants them gone too.
- To put a widget into a topic, take its tile out of `pinned` and add it to the main tile's `subTiles` at a free spot of that grid.
- `page.pinned`, the user's public page, has no sub-tiles: there every widget is a tile of its own, and when the page follows the board, a sub-tile stands right after its main tile.
- Only what is shown runs: while the user has a topic open, the rest of the board is not loaded; a tab that is not chosen and a collapsed tile have no frame at all. A widget must not count on running while it is not shown: keep its state in its data.
- `bin/board check` reports what the hub would refuse or ignore in a main tile and its sub-tiles; `bin/board widgets` names each sub-tile's main tile.
