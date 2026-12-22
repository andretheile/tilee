# Tilee's look

A board belongs to one person. Its richness is in that person's tiles and what they hold; the page around them stays calm and out of the way.

`hub/src/shared/theme.ts` holds the values, `shell/src/styles.css` and `shell/src/atelier.css` the page's styles, and `hub/test/theme.test.ts` checks what this file promises.

## For every style
- **Calm chrome.** When the board is healthy and connected, its status stays quiet: a small dot and small text that keeps its contrast. No glowing status dots, rows of pills or pulsing badges. Alerts (unpublished changes, problems, a workspace offline) show only while there is one.
- **Contrast.** Every style keeps every text colour at WCAG AA (4.5:1), `calm` and `contrast` at AAA (7:1), with any accent, in light and dark, on solid and translucent tiles, and on every colour plate. The accent's shade is moved until it reads; its hue stays. `clean` is the one exception: its neutral text keeps 4.5:1, its accent is used as given.
- **Tiles never move.** Under the pointer a tile shows a deeper shadow and a darker border only.
- **Motion is a reply to the person.** A change made in the Look settings may reveal itself (only with `prefers-reduced-motion: no-preference` and not in lite); a page load and a change from elsewhere apply at once.
- **Nothing from another site.** The page's fonts are bundled (`shell/src/fonts/`). Inside a tile they do not load (the tiles' origin allows fonts only as `data:`), so a tile's text falls to the next font of the same stack.
- **Lite drawing for slow devices.** In lite (`shell/src/lite.ts`, `shell/src/lite.css`) a board has no background, nothing blurred, no soft shadows or glow, on the page and in the person's own tiles, solid tiles and no animations. A tile of another account keeps its style's shadow and glow inside its own page: of the viewer's look it gets only light or dark, the style and the text size. Every mark stays as it is: rings, lines, the focus, the chosen accent. Lite belongs to a browser: `?lite=1` in the address keeps it there, `?lite=0` drops it, and "Drawing" in the Look settings does the same. It changes what this browser draws and nothing that is stored: `theme.json` keeps the board's look.
- **A screen on a wall.** In the wall mode (`shell/src/wall.ts`, `shell/src/components/Wall.tsx`) the board is only its tiles: no bar, chat, dock, notice or tile menu. It belongs to a browser as lite does (`?wall=1`, `?wall=0`, "Wall mode" in the Look settings), and both can be on. The way out is a button that shows for some seconds after a touch and opens a small dialog. Nobody stands in front of a wall to press "Reload", so what a person decides elsewhere it does by itself: it finds back after an outage, says since when it shows an old state, loads a new build once nobody touches it, and is black at night; the touch that ends the black reaches nothing under it.
- **Reach.** At least 44 by 44 pixels to touch on a phone; `⌘K` opens the chat on Apple systems, and `Ctrl+K` stays the browser's.

## The standard look
`calm` in light, on the `mist` gradient, with a stone-grey accent (`DEFAULT_THEME`). It is what shows where no look was chosen: the pages before a board, a board whose `theme.json` is missing or names no style, and a new board. The pages around a board (the gallery, the lists, what is shared, the welcome) stand on that board's background, the pages without one (sign-in, Explore, a public tile, an address with no page) on the standard's.

`calm` keeps every text colour at 7:1 like `contrast`, its second text level also on the `mist` gradient itself, and that level reads as second; tiles and controls have 1px hairlines and one soft shadow, and a tile's actions show under the pointer or with keyboard focus (always on a touch screen, and always while one carries a state to see).

## The styles are choices
`calm`, `atelier`, `clean`, `paper`, `contrast`, `soft` and `neon` are all in the Look settings, with colour plates (a fixed list of palettes, never free colours), an accent, a font, a background and the tiles' opacity. A board that names a style keeps it: the product never changes a named style, and the settings write the chosen style out, so a later change of the standard does not move anyone. Every style stays in the picker, so whoever leaves one can come back.

A new style provides a palette for light and dark, an accent, a corner radius, a font from the bundled or system stacks, a tile shadow, and the contrast it keeps (`StylePreset`), and is added to the contrast test before it is offered.
