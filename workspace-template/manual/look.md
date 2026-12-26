# The look: theme.json

`theme.json` is the board's look. Change it only when the user asks for a change of the look, and then only the fields the request is about. The user also changes the look on the board page, also while you work: read the file right before every change and never write back an earlier copy.

Every field is optional. A file that names a `style` keeps that style's look: a field it leaves out takes `auto` for `mode`, no background, `medium` text, `comfortable` spacing, solid tiles, and the style's own colours, accent, corners and font. A file without `style` shows the standard look (below), with the fields it has laid over it.

| Field | Values |
|---|---|
| `version` | `1` |
| `mode` | `auto` (follows the user's system), `light`, `dark` |
| `style` | The look: `day` ("Calm" on the board page), `glaze` ("Glazed tiles"), `leaf` ("Tear-off calendar"), `lines` ("One line each": the board as a list, what is due today open beside it), `terminal` or `contrast`. A file without `style` shows the standard look, `day`. When you set a style, write it out: a named style stays as it is. `calm`, `atelier`, `clean`, `paper`, `soft` and `neon` are styles from before: see below |
| `variant` | A ready-made variant of the look, in other colours: of `day` it is `calm` ("First version"), `atelier`, `clean`, `paper`, `soft` or `neon` (these have their own corners and font too), of `lines` `mint`, `butter`, `sky` or `stone`, of `terminal` `green`, `amber` or `blue`. Leave it out for the look's own; the other looks have none |
| `look` | A look of the user's own: the name of its file `looks/<name>.json`, without `.json`. It is laid over the look it is made from, which `style` names beside it, and takes the place of a `variant`. When the user asks for another look, leave it out |
| `today` | `headline` or `card`: Today as the board's headline or on a card above the tiles. Only for `day` |
| `chat` | `bar` or `float`: the button of the chat at the top or floating at the lower right. Only for `day` and the styles from before; on a phone it is at the foot of the screen either way |
| `pattern` | `arches`, `leaves`, `diamonds`, `checks` or `none`: another pattern in the top bar and in the free places between the tiles, or none. Only for `glaze`. Leave it out for the one made from the board's name |
| `palette` | A colour plate: `travertine`, `alabaster`, `linen`, `sage`, `slate` or `clay`. It replaces the style's colours for light and dark with one of this fixed list; there are no other colours. Leave it out for the style's own |
| `accent` | A hex colour such as `"#c44628"`. Most styles use a shade of it that stays readable, so what shows can be a little darker or lighter |
| `radius` | Corner radius, 0 to 24 |
| `font` | `atelier`, `system`, `serif`, `mono`, `rounded` |
| `fontSize` | `small`, `medium`, `large`, `xlarge` |
| `density` | `comfortable`, `compact` |
| `background` | `{ "kind": "none" }`, `{ "kind": "gradient", "preset": "travertine" }` (presets: `travertine`, `terracotta`, `moss`, `mist`, `ember`, `meadow`, `dusk`, `aurora`) or `{ "kind": "image" }` (the user's own picture, which the user uploads on the board page). Gradient and image take optional `dim` 0 to 0.7 and `blur` 0 to 24 |
| `tileOpacity` | 0.6 to 1: how solid tiles are over a background |

On the board page the user picks a look and adjusts it in the section below it. Choosing a look leaves out `look`, `variant`, `today`, `chat`, `pattern`, `palette`, `accent`, `radius` and `font`, so that the look's own apply, and choosing a variant leaves out `look` and the last four; keep that when the user asks for one.

A look brings some of these fields itself, and what the file holds of them shows again with another look but changes nothing meanwhile:

| Look | It brings its own |
|---|---|
| `glaze` | `palette`, `radius`, `background`. `accent` is the colour of the day, the folders and the pattern |
| `leaf` | `palette`, `radius`, `background`. `accent` is the second colour of the print: what is about today |
| `lines` | `palette`, `accent`, `radius`, `density`, `background`. Its colours are the `variant` |
| `terminal` | `palette`, `font`, `radius`, `background` |

**Styles from before.** `calm`, `atelier`, `clean`, `paper`, `soft` and `neon` are variants of `day` now, and a file that names one as its `style` still shows what it always did: that variant with Today on a card and the chat floating. Leave such a file as it is. When the user asks for one of them with the day as a headline, write `"style": "day", "variant": "paper"`; for the board as it was before, `"style": "paper"`.

The board can offer a style that is not in the table above, when it is newer than this workspace: leave a name you do not know as it is. The standard look, which "Back to the defaults" on the board page writes and a new board starts with, is `{ "version": 1, "mode": "light", "style": "day", "fontSize": "medium", "density": "comfortable", "background": { "kind": "gradient", "preset": "mist" }, "tileOpacity": 1 }`.

The theme is data: the hub and the page turn it into what every widget gets, the `--board-*` colours and the base of type, sizes and parts in `AGENTS.md`, "Design rules". A widget follows the look by using them; never write the look's colours or fonts into a widget. `bin/board check` tells you when a field has a value that is not allowed.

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
| `from` | Only in a look that the user took from the gallery: where it is from. The board writes it. Leave it as it is, also when you change the look, and never write one yourself |

There are no other fields: no CSS, no picture, no address, no font from elsewhere. Red for overdue, amber and green come from the base, so that no look hides them; do not try to replace them. Where Today and the chat are, the background and the text size stay the user's settings in `theme.json`.

- **Do not ask what the request answers.** A mood is enough: choose the colours, the font and the corners that belong to it, and give the look a short title. One look for a request; two or three, clearly different from each other, only when the user asks for a choice.
- **Look at it with `bin/board look <name>`** and mend it until it can be worn. Every text on the board has a contrast of 7:1, so the board shows a colour that is too weak in a darker or lighter shade, and the command says which and what it becomes. A bright accent gets darker on a light page: write the shade that shows, or tell the user in one sentence that their orange is a deep one in light, and why.
- **Do not put it on.** Under your answer the user finds the look with a button that tries it on their own board, and decides there. Change `theme.json` only when they ask you to put it on: `look` with the name, `style` with the base, without `variant`, `pattern`, `palette`, `accent`, `radius` and `font`, and `"background": { "kind": "none" }` in place of a gradient, which would hide the look's page.
- **A change is made in the same file.** "A bit darker" after your answer means the look you just made. Keep its name and its title. If the board wears it, the change shows at once, and the board's history takes it back.
- **Sharing a look is the user's.** They do it on the board page, in the settings under "Your looks", with "Share this look…": first with the people on their server, then with everyone through the gallery. You cannot do it for them and never offer it by yourself. When they ask you for the words, suggest a title and one sentence that says what the look is like, both in English and in German, in your answer, for them to copy. A look that they took and did not change cannot be shared again.
- **A look like that of a company, a film or a game is a mood:** take the feeling of its colours, and no name or sign of it in the title.
- A board has at most 12 looks. Never delete or change one that the user did not ask about; when there is no room, ask which may go. If the board wears a look that goes, take `look` out of `theme.json` in the same change.
