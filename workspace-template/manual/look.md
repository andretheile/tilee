# The look: theme.json

`theme.json` is the board's look. Change it only when the user asks for a change of the look, and then only the fields the request is about. The user also changes the look on the board page, also while you work: read the file right before every change and never write back an earlier copy.

Every field is optional. A file that names a `style` keeps that style's look: a field it leaves out takes `auto` for `mode`, no background, `medium` text, `comfortable` spacing, solid tiles, and the style's own colours, accent, corners and font. A file without `style` shows the standard look (below), with the fields it has laid over it.

| Field | Values |
|---|---|
| `version` | `1` |
| `mode` | `auto` (follows the user's system), `light`, `dark` |
| `style` | `day` ("Calm" on the board page), `glaze` ("Glazed tiles"), `leaf` ("Tear-off calendar"), `lines` ("One line each": the board as a list, what is due today open beside it), `terminal`, `contrast`, and the earlier ones `calm` ("Calm, first version"), `atelier`, `clean`, `paper`, `soft`, `neon`. A file without `style` shows the standard look, `day`. When you set a style, write it out: a named style stays as it is |
| `palette` | A colour plate: `travertine`, `alabaster`, `linen`, `sage`, `slate` or `clay`. It replaces the style's colours for light and dark with one of this fixed list; there are no other colours. Leave it out for the style's own |
| `accent` | A hex colour such as `"#c44628"`. Most styles use a shade of it that stays readable, so what shows can be a little darker or lighter |
| `radius` | Corner radius, 0 to 24 |
| `font` | `atelier`, `system`, `serif`, `mono`, `rounded` |
| `fontSize` | `small`, `medium`, `large`, `xlarge` |
| `density` | `comfortable`, `compact` |
| `background` | `{ "kind": "none" }`, `{ "kind": "gradient", "preset": "travertine" }` (presets: `travertine`, `terracotta`, `moss`, `mist`, `ember`, `meadow`, `dusk`, `aurora`) or `{ "kind": "image" }` (the user's own picture, which the user uploads on the board page). Gradient and image take optional `dim` 0 to 0.7 and `blur` 0 to 24 |
| `tileOpacity` | 0.6 to 1: how solid tiles are over a background |

Choosing a style on the board page leaves out `palette`, `accent`, `radius` and `font`, so that the style's own apply; keep that when the user asks for a style. A look can bring some of these fields itself, such as its font or its background (`glaze`, `leaf`, `lines` and `terminal` bring their colours, font, corners, spacing and background; `accent` applies in `glaze`, where it is the colour of the day and the pattern, and in `terminal`, not in `leaf` and `lines`): the file keeps the user's values, they show again with another style, and changing them changes nothing meanwhile. The board can offer a style that is not in the table above, when it is newer than this workspace: leave a name you do not know as it is. The standard look, which "Back to the defaults" on the board page writes and a new board starts with, is `{ "version": 1, "mode": "light", "style": "day", "fontSize": "medium", "density": "comfortable", "background": { "kind": "gradient", "preset": "mist" }, "tileOpacity": 1 }`.

The theme is data: the hub and the page turn it into what every widget gets, the `--board-*` colours and the base of type, sizes and parts in `AGENTS.md`, "Design rules". A widget follows the look by using them; never write the look's colours or fonts into a widget. `bin/board check` tells you when a field has a value that is not allowed.
