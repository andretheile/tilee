# The look: theme.json

`theme.json` is the board's look. Change it only when the user asks for a change of the look, and then only the fields the request is about. The user also changes the look on the board page, also while you work: read the file right before every change and never write back an earlier copy.

Every field is optional. A file that names a `style` keeps that style's look: a field it leaves out takes `auto` for `mode`, no background, `medium` text, `comfortable` spacing, solid tiles, and the style's own colours, accent, corners and font. A file without `style` shows the standard look (below), with the fields it has laid over it.

| Field | Values |
|---|---|
| `version` | `1` |
| `mode` | `auto` (follows the user's system), `light`, `dark` |
| `style` | The look: `tilee` ("Coloured tiles" on the board page: each tile in a colour of its own), `day` ("Calm"), `glaze` ("Glazed tiles"), `leaf` ("Tear-off calendar"), `lines` ("One line each": the board as a list, what is due today open beside it), `terminal` or `contrast`. A file without `style` shows the standard look, `tilee`. When you set a style, write it out: a named style stays as it is. `calm`, `atelier`, `clean`, `paper`, `soft` and `neon` are styles from before: see below |
| `variant` | A ready-made variant of the look, in other colours: of `day` it is `calm` ("First version"), `atelier`, `clean`, `paper`, `soft` or `neon` (these have their own corners and font too), of `lines` `mint`, `butter`, `sky` or `stone`, of `terminal` `green`, `amber` or `blue`. Leave it out for the look's own; the other looks have none |
| `look` | A look of the user's own: the name of its file `looks/<name>.json`, without `.json`. It is laid over the look it is made from, which `style` names beside it, and takes the place of a `variant`. When the user asks for another look, leave it out |
| `today` | `headline` or `card`: Today as the board's headline or on a card above the tiles. Only for `tilee` and `day` |
| `chat` | `bar` or `float`: the button of the chat at the top or floating at the lower right. Only for `tilee`, `day` and the styles from before; on a phone it is at the foot of the screen either way |
| `pattern` | `arches`, `leaves`, `diamonds`, `checks` or `none`: another pattern in the top bar and in the free places between the tiles, or none. Only for `glaze`. Leave it out for the one made from the board's name |
| `paints` | The colours of the tiles, only for `tilee`: `{ "mix": ["#a4bacd", …], "of": { "todo": 3, "@sam/chores": 1, "folder:trip": 5 } }`. `mix` is seven hex colours: the first leads and colours the page too, the third is for buttons, the others are for tiles alone. Each shows as it is, or in the nearest shade that can be written on, and the dark is made from it. `of` gives a tile or a folder one of the seven, by its number from 1. Leave out `mix` for the look's own, and a tile for the colour that it has by its name |
| `palette` | A colour plate: `travertine`, `alabaster`, `linen`, `sage`, `slate` or `clay`. It replaces the style's colours for light and dark with one of this fixed list; there are no other colours. Leave it out for the style's own |
| `accent` | A hex colour such as `"#c44628"`. Most styles use a shade of it that stays readable, so what shows can be a little darker or lighter |
| `radius` | Corner radius, 0 to 24 |
| `font` | `atelier`, `system`, `serif`, `mono`, `rounded`, `plain` (upright and without any decoration, as on screens of the nineties) |
| `parts` | How single parts are drawn: edges, shadows, titles, buttons, the page's own fill. As in a look (below), and laid over that look's parts, part by part and field by field. Only for `day` and the styles from before. `bin/board check` does not read them, so try them in a look first, with `bin/board look` |
| `css` | `{ "page": "…", "tiles": "…" }`: CSS of the user's own, in place of that of their look; `{}` shows none. See "CSS" below |
| `fontSize` | `small`, `medium`, `large`, `xlarge` |
| `density` | `comfortable`, `compact` |
| `background` | `{ "kind": "none" }`, `{ "kind": "gradient", "preset": "travertine" }` (presets: `travertine`, `terracotta`, `moss`, `mist`, `ember`, `meadow`, `dusk`, `aurora`) or `{ "kind": "image" }` (the user's own picture, which the user uploads on the board page). Gradient and image take optional `dim` 0 to 0.7 and `blur` 0 to 24 |
| `tileOpacity` | 0.6 to 1: how solid tiles are over a background |

On the board page the user picks a look and adjusts it in the section below it; `parts` and `css` are under "Advanced looks" there, which is closed until they open it. Choosing a look leaves out `look`, `variant`, `today`, `chat`, `pattern`, `palette`, `accent`, `radius`, `font`, `parts` and `css`, so that the look's own apply, and choosing a variant leaves out `look` and the last six; `paints` stays for when they come back. Keep that when the user asks for one.

A look brings some of these fields itself, and what the file holds of them shows again with another look but changes nothing meanwhile:

| Look | It brings its own |
|---|---|
| `tilee` | `palette`, `accent`, `radius`, `background`. Its colours are the `paints` |
| `glaze` | `palette`, `radius`, `background`. `accent` is the colour of the day, the folders and the pattern |
| `leaf` | `palette`, `radius`, `background`. `accent` is the second colour of the print: what is about today |
| `lines` | `palette`, `accent`, `radius`, `density`, `background`. Its colours are the `variant` |
| `terminal` | `palette`, `font`, `radius`, `background` |

**Styles from before.** `calm`, `atelier`, `clean`, `paper`, `soft` and `neon` are variants of `day` now, and a file that names one as its `style` still shows what it always did: that variant with Today on a card and the chat floating. Leave such a file as it is. When the user asks for one of them with the day as a headline, write `"style": "day", "variant": "paper"`; for the board as it was before, `"style": "paper"`.

The board can offer a style that is not in the table above, when it is newer than this workspace: leave a name you do not know as it is. The standard look, which "Back to the defaults" on the board page writes and a new board starts with, is `{ "version": 1, "mode": "light", "style": "tilee", "fontSize": "medium", "density": "comfortable", "background": { "kind": "none" }, "tileOpacity": 1 }`.

The theme is data: the hub and the page turn it into what every widget gets, the `--board-*` colours and the base of type, sizes and parts in `AGENTS.md`, "Design rules". A widget follows the look by using them; never write the look's colours or fonts into a widget. In `tilee` these are the tile's own: `--board-surface` is its colour, light or deep, and `--board-fg` what is written on it. `bin/board check` tells you when a field has a value that is not allowed.

## A look of the user's own

When the user wishes for a look that is not in the table above ("make me a look, warm like an old cookbook"), write one: a file `looks/<name>.json`, the name in lowercase letters, digits and hyphens.

```json
{
  "version": 1,
  "title": "Old cookbook",
  "base": "day",
  "light": { "bg": "#f3e9d7", "surface": "#fffaf0", "fg": "#2b1a10", "muted": "#553e2e", "border": "#dccdb3" },
  "dark": { "bg": "#1c130d", "surface": "#271b13", "fg": "#f6ead8", "muted": "#cdb89d", "border": "#46342a" },
  "accent": { "light": "#7f2113", "dark": "#f4a992" },
  "font": "serif",
  "radius": 4,
  "shadow": "line"
}
```

| Field | Values |
|---|---|
| `title` | What the user calls it, 1 to 60 characters, in their language. `"en": { "title": "…" }` and `"de": { "title": "…" }` give another one in that language |
| `base` | The look it is laid over: `day` for a page with tiles, `lines` for a list in two strong colours, `terminal` for a console. Choose by what the user wants to look at; the others cannot be a base |
| `light`, `dark` | Always both, each with all five: `bg` the page, `surface` the tiles, `fg` the text, `muted` the second level of text, `border` the lines. In `light` both grounds are light and the text is dark, in `dark` the other way round |
| `accent` | One for light and one for dark; left out, it is the text's colour. Not for `lines` |
| `font`, `radius` | As in `theme.json`. Only for `day` |
| `shadow` | How a tile stands out: `none`, `line` (a thin line), `soft` or `raised`. Only for `day` |
| `parts` | How single parts are drawn: see "The parts of a look". Only for `day` |
| `css` | CSS, only when the user asks for it in so many words: see "CSS" |
| `from` | Only in a look that the user took from the gallery: where it is from. The board writes it. Leave it as it is, also when you change the look, and never write one yourself |

There are no other fields: no picture, no address, no font from elsewhere. Red for overdue, amber and green come from the base, so that no look hides them; do not try to replace them. Where Today and the chat are, the background and the text size stay the user's settings in `theme.json`.

- **Do not ask what the request answers.** A mood is enough: choose the colours, the font and the corners that belong to it, and give the look a short title. One look for a request; two or three, clearly different from each other, only when the user asks for a choice.
- **Look at it with `bin/board look <name>`** and mend it until it can be worn. Every text on the board has a contrast of 7:1, so the board shows a colour that is too weak in a darker or lighter shade, and the command says which and what it becomes. A bright accent gets darker on a light page: write the shade that shows, or tell the user in one sentence that their orange is a deep one in light, and why.
- **Do not put it on.** Under your answer the user finds the look with a button that tries it on their own board, and decides there. Change `theme.json` only when they ask you to put it on: `look` with the name, `style` with the base, without `variant`, `pattern`, `palette`, `accent`, `radius`, `font`, `parts` and `css`, and `"background": { "kind": "none" }` in place of a gradient, which would hide the look's page.
- **A change is made in the same file.** "A bit darker" after your answer means the look you just made. Keep its name and its title. If the board wears it, the change shows at once, and the board's history takes it back.
- **Sharing a look is the user's.** They do it on the board page, in the settings under "Your looks", with "Share this look…": first with the people on their server, then with everyone through the gallery. You cannot do it for them and never offer it by yourself. When they ask you for the words, suggest a title and one sentence that says what the look is like, both in English and in German, in your answer, for them to copy. A look that they took and did not change cannot be shared again.
- **A look like that of a company, a film or a game is a mood:** take the feeling of its colours, and no name or sign of it in the title.
- A board has at most 12 looks. Never delete or change one that the user did not ask about; when there is no room, ask which may go. If the board wears a look that goes, take `look` out of `theme.json` in the same change.

## The parts of a look

Colours alone make another mood. When the user wants another **kind** of board ("like an old desktop", "like a comic", "like glass"), draw the parts. Each is optional, and so is every field in it: what you leave out stays as the style has it. Say only what the look is about; all parts together have at most 4 KB.

```json
"parts": {
  "page": { "fill": { "pixels": ["01", "10"], "colours": ["bg", { "light": "bg-10", "dark": "bg+8" }], "size": 1 } },
  "tile": { "corners": 0, "edge": [{ "width": 1, "colour": "#000000" }, { "width": 3, "colour": "bg" }, { "width": 1, "colour": "#000000" }] },
  "title": { "fill": "#000080", "text": "#ffffff", "align": "center", "weight": 700, "height": 24, "menu": "left", "signs": "triangles" },
  "titleButtons": { "fill": "#c0c0c0", "text": "#000000", "corners": 0, "edge": [{ "width": 1, "lit": "#ffffff", "shade": "#808080" }] },
  "button": { "fill": "#c0c0c0", "text": "#000000", "corners": 3, "edge": [{ "width": 1, "colour": "#000000" }, { "width": 2, "lit": "#ffffff", "shade": "#808080" }] },
  "field": { "corners": 0, "edge": [{ "width": 1, "colour": "fg" }] },
  "full": { "edge": true },
  "gap": 12
}
```

| Part | What it is | Its fields |
|---|---|---|
| `page` | What is behind the tiles | `fill` |
| `tile` | A tile on the board, and the day | `edge`, `corners`, `shadow`, `opacity` (60 to 100: how solid it is over the page's fill) |
| `window` | A dialog, a menu, the chat, an opened tile. Left out, it is as `tile` | the same without `opacity` |
| `title` | The bar with a tile's title | `fill`, `text`, `line` under it (`{ "width": 1, "colour": … }`), `align` (`left`, `center`), `weight` (300 to 800), `caps`, `height` (22 to 56; under a finger it is 44 at least), `menu` (`left`, `right`), `signs` (`lines`, `triangles`) |
| `titleButtons` | The buttons in that bar. With this part they always show | `fill`, `text`, `edge`, `corners`, `shadow` |
| `button` | Every button | the same |
| `main` | The button that stands out, and the chat's. Left out, it is as `button` | the same |
| `field` | What one types in | the same |
| `tick` | What one ticks off. Left out, it is as `field` | the same |
| `meter` | The track of a bar that fills | the same |
| `top` | The bar at the top of the board | the same |
| `full` | A tile in full screen | `corners` (0 to 32) and `margin` around it (0 to 32), `edge` (`true`: with the window's edge) |
| `gap` | A number, 0 to 40: the space between tiles | |

- **A colour** is a hex colour, or one of the look's own (`bg`, `surface`, `fg`, `muted`, `border`, `accent`), or a shade of one: `"bg-12"` is 12 per cent nearer to black, `"accent+30"` 30 per cent nearer to white. Where light and dark differ, write `{ "light": …, "dark": … }`. Prefer the look's own: they are right in both.
- **`fill`** is a colour, or `{ "gradient": [two or three colours], "angle": 180 }` (180 is from the top down), or `{ "pixels": ["01", "10"], "colours": [two to four], "size": 2 }`: a small drawing that repeats, 1 to 16 rows of 1 to 16 digits, each the number of a colour, from 0; `size` is the width of one dot, 1 to 8. With a fill for the page set `"background": { "kind": "none" }` when you put the look on, or the background hides it.
- **`edge`** is one to four rings, from outside to inside, 16 pixels together at most: `{ "width": 2, "colour": … }` is a line, `{ "width": 2, "lit": …, "shade": … }` a bevel that is lit from the upper left and pressed in under a finger. `[]` is no edge.
- **`shadow`** is one to three of `{ "x": 0, "y": 8, "blur": 20, "spread": 0, "colour": …, "strength": 40 }`; only `colour` has to be there. Without `blur` it is hard, without `x` and `y` it is a glow. `[]` is none.
- **`corners`** is a number, 0 to 99 (99 is round), or four: upper left, upper right, lower right, lower left.

All numbers are whole. A text on a part always reads there at 7:1: where it would not, the board moves the text, and a fill in the middle between black and white first. `bin/board look <name>` says which fill it moved and to what. A widget has the parts through the base parts of `AGENTS.md` (`t-button`, `t-field`, `t-check`, `t-meter`), so `bin/board see <widget>` shows them once the board wears the look.

## CSS

What no part can draw, CSS can: in a look's file or in `theme.json`, `"css": { "page": "…", "tiles": "…" }`. `page` is for the board itself, `tiles` for the inside of the user's own tiles; 16 KB together.

- **Only when the user asks for CSS, or for something that no part can draw**, and then say in one sentence what it costs: it can hide something, an update of Tilee may break it, and the look cannot be shared. Draw with the parts whatever they can draw.
- **It is for this board alone.** Nobody else ever gets it: not on a shared page, not in a tile that others see, not through the gallery.
- **The board puts it aside** in every window (the settings, a dialog), while a card waits for the user's yes, and for good where it hides the way to the settings. So never use it for anything that has to be there, and never to hide or cover a warning, a request or a button.
- On the page every rule of it wins over the page's own, so it needs no `!important`; in a tile it wins over the base, and over the tile's own rules only with `!important`. Light and dark are `:root[data-mode='light']` and `:root[data-mode='dark']` on the page; in a tile use the `--board-*` colours, which follow by themselves.
- On the page: `.board-bar` the bar at the top, `.board-title`, `.today-open` the day, `.cell > .tile` a tile, `.tile-bar` and `.tile-title` its title, `.folder-cover` a folder, `.button`, `.button-primary`, `.chat-button`, `.chat-panel`, `.backdrop` what is behind everything. In tiles: the `t-` classes of the base. Nothing from outside loads: no `@import`, no address; a picture only as a `data:` URL.
- You see a tile with it in `bin/board see <widget>`. The page itself you cannot see: say so, and ask the user to look.
