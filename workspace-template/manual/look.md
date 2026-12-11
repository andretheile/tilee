# The look: theme.json

`theme.json` is the board's look. Change it only when the user asks for a change of the look, and then only the fields the request is about. The user also changes the look on the board page, also while you work: read the file right before every change and never write back an earlier copy.

Every field is optional. A file that names a `style` keeps that style's look: a field it leaves out takes `auto` for `mode`, no background, `medium` text, `comfortable` spacing, solid tiles, and the style's own colours, accent, corners and font. A file without `style` shows the standard look (below), with the fields it has laid over it.

| Field | Values |
|---|---|
| `version` | `1` |
| `mode` | `auto` (follows the user's system), `light`, `dark` |
| `style` | `atelier`, `clean`, `paper`, `contrast`, `soft`, `neon`. A file without `style` shows the standard look, `contrast`. When you set a style, write it out: a named style stays as it is |
| `palette` | A colour plate: `travertine`, `alabaster`, `linen`, `sage`, `slate` or `clay`. It replaces the style's colours for light and dark with one of this fixed list; there are no other colours. Leave it out for the style's own |
| `accent` | A hex colour such as `"#c44628"`. Most styles use a shade of it that stays readable, so what shows can be a little darker or lighter |
| `radius` | Corner radius, 0 to 24 |
| `font` | `atelier`, `system`, `serif`, `mono`, `rounded` |
| `fontSize` | `small`, `medium`, `large`, `xlarge` |
| `density` | `comfortable`, `compact` |
| `background` | `{ "kind": "none" }`, `{ "kind": "gradient", "preset": "travertine" }` (presets: `travertine`, `terracotta`, `moss`, `mist`, `ember`, `meadow`, `dusk`, `aurora`) or `{ "kind": "image" }` (the user's own picture, which the user uploads on the board page). Gradient and image take optional `dim` 0 to 0.7 and `blur` 0 to 24 |
| `tileOpacity` | 0.6 to 1: how solid tiles are over a background |

Choosing a style on the board page leaves out `palette`, `accent`, `radius` and `font`, so that the style's own apply; keep that when the user asks for a style. The standard look, which "Back to the defaults" on the board page writes and a new board starts with, is `{ "version": 1, "mode": "light", "style": "contrast", "fontSize": "medium", "density": "comfortable", "background": { "kind": "gradient", "preset": "mist" }, "tileOpacity": 1, "accent": "#57534e" }`.

The theme is data: the hub and the page turn it into the CSS variables every widget gets (`--board-bg`, `--board-surface`, `--board-fg`, `--board-muted`, `--board-accent` and the rest). A widget follows the look by using them; never write the look's colours into a widget. `bin/board check` tells you when a field has a value that is not allowed.
