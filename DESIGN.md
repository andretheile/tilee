# Tilee's look

A board belongs to one person. Its richness is in that person's tiles and what they hold; the page around them stays calm and out of the way.

`shell/src/shared/theme/presets.ts` holds the values, `shell/src/shared/theme.ts` what a board makes of them, `shell/src/shared/looks.ts` what a style changes besides them, `shell/src/styles.css` (the list of a file for each area) and `shell/src/atelier.css` the page's styles, and `shell/test/theme.test.ts` checks what this file promises.

## For every style
- **Calm chrome.** When the board is healthy and connected, its status stays quiet: a small dot and small text that keeps its contrast. No glowing status dots, rows of pills or pulsing badges. Alerts (unpublished changes, problems, a workspace offline) show only while there is one.
- **Contrast.** Every style keeps every text colour at WCAG AA (4.5:1), `day`, `glaze`, `leaf`, `lines`, `terminal`, `calm` and `contrast` at AAA (7:1), with any accent, in light and dark, on solid and translucent tiles, and on every colour plate. The accent's shade is moved until it reads; its hue stays. `clean` is the one exception: its neutral text keeps 4.5:1, its accent is used as given.
- **Tiles never move.** Under the pointer a tile shows a deeper shadow and a darker border only.
- **Motion is a reply to the person.** A change made in the Look settings may reveal itself (only with `prefers-reduced-motion: no-preference` and not in lite); a page load and a change from elsewhere apply at once. One exception: a tile's page fades in once it has its data (`data-coming` in `crates/document/src/sdk/widget-sdk.js`). Until then its place is the plain tile of the look: never the browser's white, and no "nothing here" for data that is on its way.
- **A dark board begins dark.** A board that is always light or always dark opens on that ground, whatever the system says (`shell/src/early.ts`, `shell/src/page/waiting.ts`).
- **Nothing from another site.** The page's fonts are bundled. A tile can load none (the tiles' origin allows fonts only as `data:`), so the page hands its tiles the fonts of a look (`shell/src/looks/`) as bytes. Atelier's (`shell/src/fonts/`) stay the page's alone, as they always were: in a tile its text falls to the next font of the same stack.
- **Lite drawing for slow devices.** In lite (`shell/src/parts/lite.ts`, `shell/src/lite.css`) a board has no background, nothing blurred, no soft shadows or glow, on the page and in the person's own tiles, solid tiles and no animations. A tile of another account keeps its style's shadow and glow inside its own page: of the viewer's look it gets only light or dark, the style and the text size. A tile at rest stands still, its own page too: an animation in it is at its end at once, and what a script draws again and again goes on once a second (`standStill` in `crates/document/src/sdk/widget-sdk.js`), because one dot that pulses all day keeps an old tablet busy all day. The opened tile moves as its page says. Every mark stays as it is: rings, lines, the focus, the chosen accent. Lite belongs to a browser: `?lite=1` in the address keeps it there, `?lite=0` drops it, and "Drawing" in the Look settings does the same. It changes what this browser draws and nothing that is stored: `theme.json` keeps the board's look.
- **Nothing runs that nobody sees.** In lite and on a wall a tile's page is there only while its tile is in or near view (`shell/src/tile/frames-in-view.ts`); further down stands an empty tile, which fills as it comes closer. A page somebody was in stays, with what they began. In lite the pages out of view take turns, one at a time, so that Today has their lines; on a wall, which has no Today, only those whose lines go to the phone do. And while nobody touches it, such a board does next to nothing: what the page looks at by the clock it looks at less often (`lookLessAtRest` in `shell/src/parts/focus-guard.ts`).
- **A screen on a wall.** In the wall mode (`shell/src/parts/wall.ts`, `shell/src/page/Wall.tsx`) the board is only its tiles: no bar, chat, dock, notice or tile menu. It belongs to a browser as lite does (`?wall=1`, `?wall=0`, "Wall mode" in the Look settings), and both can be on. The way out is a button that shows for some seconds after a touch and opens a small dialog. Nobody stands in front of a wall to press "Reload", so what a person decides elsewhere it does by itself: it finds back after an outage, says since when it shows an old state, loads a new build once nobody touches it, and is black at night; the touch that ends the black reaches nothing under it.
- **Every control has one shape.** A button is a pill, one filled button to a card, a dialog or a page at most. One of a few choices or pages stands on a slab (`.segmented`, `.tabs`), the chosen one raised. A dialog's foot ends on the right with the step it asks for; one that saves by itself needs no button to end it, only its ×.
- **An example says it is one.** Where a tile shows made-up data (the gallery, the First steps card), one sentence above says that the data is made up, once for all of them. On the front page, where a stranger tries three tiles, the heading "Try a few tiles" is enough. Nothing lies over a tile, and no second frame stands around it.
- **Clear of the clock.** Opened from an iPhone's home screen, the page scrolls through under the clock, and iOS blurs it there and some way below. What stands first on a page begins 40 pixels down, where the blur has ended (`--clock-room` in `shell/src/parts/base.css`). While nothing scrolls there the clock stands on one colour, the background's own at its upper edge (`--page-edge`), and the background begins in that colour, so that no edge shows. Nothing fixed in a plain colour stands at the upper edge while the board scrolls: iOS would paint the clock's place in it.
- **Reach.** At least 44 by 44 pixels to touch on a phone; `⌘K` opens the chat on Apple systems, and `Ctrl+K` stays the browser's.

## What a page shows
These hold for every page around the tiles, in every style. Whoever adds to a page or changes one follows them, on the pages beside it too. `hub/test/page-style.test.ts` checks what a test can see of them.

**Text**
- Leave out every text a person can act without. What helps now and then goes behind a small "?" (`shell/src/parts/Hint.tsx`) or into the help, not under a title or a field. An input has its label, and a line under it only for an error.
- Always said: what cannot be undone or others will see, before it happens; what an input asks for; why a control is off.
- One word for one thing on every page, in the person's words: server, AI (by the name of its service: Claude, ChatGPT, Google AI, GitHub Copilot), assistant, builder, key, notifications, look, list. Never hub, workspace, agent, secret, token, notice or commit, but where an administrator reads. The commands, the names of settings of the server and other insides belong in the administrator's guide.
- Plain sentences. A button names what it does: "Create routine", not "Submit" or "Done".
- Each fact once on a page. No small heading over a heading, no capitals for emphasis, no numbers like "01", and no words strung together with dots or bars: two facts stand in two lines, or in one with a gap between them (`shell/src/parts/Facts.tsx`).

**Less of it**
- A count, a time or a bar stands there only where the person can act on it. A badge marks an exception, never the usual case.
- As few borders as can be, never one inside another, and no coloured line down the left of a box. Colour carries a meaning. Nothing glows or pulses, and no icon is there for decoration.
- A part that does not apply is not shown. What few boards need is folded: "Advanced" in the settings. An empty one is a line and a button, where the person can fill it.

**Place**
- Each control beside what it changes, what belongs together close together, and one part of a view that leads.
- One container for all pages, and its whole width before anything wraps or is cut.
- Nothing moves while a page loads, under the pointer or when something is chosen; a chosen entry keeps its weight.
- The board's grid has no gaps. Where a tile is dragged, as few others move as can be: two of the same size change places. Before the person lets go the board shows what will be, and every step of arranging can be undone.

**Behaviour**
- **One window at a time.** A window opened from another takes its place and has an arrow back to it (`shell/src/parts/windows.ts`).
- **What is switched or chosen is saved at once.** Only something typed waits for its button, which stays in view, and leaving it asks first (`shell/src/parts/settings-foot.tsx`).
- **What cannot be undone is asked in words first,** in a row of its own under the button (`shell/src/parts/AskFirst.tsx`), so that a second press on the same spot does nothing.
- **What a page shows is in its address:** the tile, the folder, the entry of the settings, a filter, a search, the open chat. A reload or a link shows the same.
- A whole row is pressed, and shows that it can be before the pointer is on it. A long list shows its first entries and "Show more".
- One drawing of what loads, in the shape of what comes, and never an empty state before the answer is there. The board's is its plain tiles, without lines in them (`shell/src/parts/Skeleton.tsx`).
- A tile's cover fills the size it has, first with the next most useful rows (`board.fitRows`). A chart has straight lines and square marks.
- An AI is called by its name, with the program and its maker beside it, and never by a logo: their owners do not allow it (`shell/src/words/agent-names.ts`). The fixed-width font only for what a machine reads.

## The standard look
`day`, called "Calm" on the page, in light, on the `mist` gradient, with its own slate accent (`DEFAULT_THEME`). It is what shows where no look was chosen: the pages before a board, a board whose `theme.json` is missing or names no style, and a new board. The pages around a board (the gallery, the lists, what is shared, the welcome) stand on that board's background, the pages without one (sign-in, Explore, a public tile, an address with no page) on the standard's.

What `day` is made of:
- **The day comes first.** Today has no card: its first sentence is the page's headline, a short note from the assistant or the date, and what is due stands under it. A note that is too long for a headline stays a paragraph.
- **One thing at a time.** Chat stands in the top bar, so nothing lies over the tiles; open, it stands beside the page, which gives it its room from a window of 1160 pixels on. On a phone it stays at the lower edge, under the thumb, and steps aside while the page moves down.
- **Black, slate and lines.** Every text colour keeps 7:1, the second level also on the `mist` gradient itself. Tiles stand on 1px hairlines with one soft shadow. The accent marks what can be pressed or is done; amber and red say soon and overdue, and nothing else.
- **A number is large, its words are small.** A tile leads with one figure or one line, and its list fills the room that is left.
- **Quiet at rest.** A tile's actions show under the pointer or with keyboard focus (always on a touch screen, and always while one carries a state to see).

`calm` is the standard from before: boards that have it keep it, and it is a variant of `day` now ("The styles are choices").

## Glazed tiles
`glaze` is a tiled wall: square tiles edge to edge with a thin grout between them, for whoever wants a board with one strong colour. It follows the system's light or dark like the others.
- **The accent is the glaze.** Everything coloured is made of it: the day in full, folders thinned with white, the grout, the pattern (`shell/src/shared/looks/tones.ts`). Any accent works, because it is moved until white reads on it at 7:1.
- **The day is a tile**, the largest, at the top left of the grid (`StyleLook.dayColumns`). What it covers moves down, for showing only: the stored places stay as they are, and Arrange shows them without the day and says so. Its height follows its words when the board is opened and when the person asks for more lines; it does not change while someone reads.
- **Yellow says today.** A tile with something due today is yellow whole, two at most; inside a tile the card for today and a chip that warns are. The pattern never has it.
- **The pattern is the board's own.** It is laid out from the board's name (`shell/src/look/pattern.ts`), the same every time, in the bar and in the grid's free places from two columns on. A smaller place, and the wall beside and under the tiles, stay plain. A screen reader hears none of it. A person can choose one of four fixed patterns in its place, or none (`pattern` in `theme.json`): then the bar's heading takes the room, the free places are plain tiles, and everything else stands where it stood.
- **No half rows.** Rows are as high as a column is wide, and a tile folded to its title keeps one whole row.
- **Its type** is Familjen Grotesk, large and bold for the day and for a tile's figure.

## Tear-off calendar
`leaf` is printed matter: black on white, or white on black in the dark, with one red, for whoever likes paper and a clear page.
- **The day is a calendar's leaf** (`StyleLook.calendar`, `CalendarLeaf.tsx`): the date large, the week's number as the region counts it, the moon and the days left in the year, with the assistant's sentence and the day's lines under it. It is the grid's first tile, three columns wide (`dayColumns`). All of it is calculated in the browser (`shell/src/parts/calendar.ts`). It changes at midnight, and nothing on it moves. The bar does not say the date again.
- **A rule in place of a box.** A tile is a heavy rule, a printed title and its content on the page itself. Its room at the sides (`--board-gap`) is half the space to the next tile, so its words begin where its rule does.
- **Red says today or overdue,** and nothing else does: the rule and the title of a tile with something due today, a line of Today that is overdue, a card for today. A Sunday is red, as printed. Public holidays are not, because the board does not know the region's. A warning is a bold word in black.
- **Its type** is Besley for titles and figures and Libre Franklin for the text, both cut down (`shell/src/looks/fonts/leaf_fonts.py`).
- **One second colour:** the ink is the accent until a person picks one. That colour then takes the place of the red, as the second colour of the print, on the page and in the tiles (`StyleLook.print`). Late stays red.

## One line each
`lines` is two colours, blotting-paper pink and ink, which change places in the dark, for whoever wants all of the board at a glance and one thing large.
- **The board is a list** (`StyleLook.list`): every tile is one line, its name and its own form of one line, in the order of the phone's column. Arranging orders the list, on a desk too. The places the other looks use stay as they are.
- **What counts today stands open** beside the list, on the paler ground: up to four tiles with something overdue or due today, and at least two, filled up with what else Today says and then with the first of the list (`shell/src/board/list.ts`). Which ones is chosen when the board is opened, at midnight and when the page comes back into sight, never while someone looks. On a narrow screen they stand between the day and the list. A tile turns from a line to an open one by CSS alone, so its page does not start again.
- **An opened tile takes the open side**, and the list stays in sight: a press on another line opens that one in its place, a press beside the lines closes it. Below 1000 pixels it is the sheet of every look.
- **A tile without a form of one line** says so by itself (`cut` in `board:extent`, measured by the SDK in a frame of at most 100 pixels); its line then has what the tile says in Today, or "Open". A folder without a cover tile names its tiles.
- **No third colour.** Late and wrong are words, bold and underlined. Nothing is red.
- **Its type** is Atkinson Hyperlegible Next, made for people who see little, cut down (`shell/src/looks/fonts/lines_fonts.py`), and set large.
- **Four more pairs** of paper and ink are its variants: mint and forest, butter and plum, sky and oxblood, stone and black. The two change places in the dark, as pink and ink do.
- **No accent and no folding:** the ink is the accent, and a line needs no bar to fold to.

## Terminal
`terminal` is one face, one line and one colour of ink, for whoever likes a screen that reads like a console. It follows the system's light or dark like the others.
- **Frames.** A tile, Today and First steps are a line with the title in it; a folder has two lines. No shadow, no round corner.
- **Reverse is what counts now.** The status line at the top, the bar of an opened tile, the main button and a tile's card for today stand light on dark (or dark on light). Nothing else does.
- **Colour is a state.** Green, amber and red say well, soon and overdue, and the word says it too. The accent is the ink unless a person picks one. Its variants are other inks on their own paper: green, amber, and white on blue.
- **Chat is the prompt** at the lower edge, on a phone too: "Ask, or say what to change", and in its place what Chat has to say. It takes its room from the page, so it covers no tile, and it does not step aside.
- **Signs are drawn, not read.** `[ ]` and `[x]`, the bars in blocks, `>` and the cursor come from the look; a screen reader hears the box, the share and the button. Nothing blinks.
- **Its type** is Iosevka, cut down and drawn a little larger, and "Tilee Blocks" for a tile's figure, whose sizes are steps of six so that every block is whole pixels. Both are made by the scripts beside them (`shell/src/looks/fonts/`).

## The styles are choices
`day`, `glaze`, `leaf`, `lines`, `terminal` and `contrast` are the looks in the Look settings. Under them one section adjusts the look that is chosen, "Adjust “Calm”", and offers only what that look leaves open: its variants, for Calm where Today and the chat button are, for Glazed tiles its pattern, a colour plate (a fixed list of palettes), an accent, a font, the corners, a background and the tiles' opacity. "Undo the adjustments" gives the look back as it is. Light or dark, the text size and the spacing belong to the person and stay with every look.

- **A variant** (`variant` in `theme.json`; `STYLE_VARIANTS`, `theme/presets.ts`) is another whole preset for the same look, fixed like a style: other papers and inks for `lines` and `terminal`. A new one keeps the contrast its look keeps.
- **A look of a person's own** is a variant that lives in a file of their board, `looks/<name>.json`, laid over `day`, `lines` or `terminal`: colours for light and dark, an accent, and for `day` a font, the corners and one of four shadows. It holds values and a title, and no CSS, font, picture or address. `theme.json` names it (`look`) beside the style it is laid over, which shows whenever the file is missing or wrong. The person chooses it like the others, under "Your looks".
- **The builder makes such a look, and the person tries it before they keep it.** Its card stands under the answer, light beside dark. "Try it" shows it on their own board in this browser only, and a line stays in sight that says so, with "Use this look" and "Back" (`shell/src/look/TryLook.tsx`): at the foot of a wide screen, and on a phone over the page, where it covers nothing. Until "Use this look" nothing is stored, and leaving the page is "Back".
- **A look can be taken and given.** The gallery's page has them on a shelf of their own ("Looks"), each drawn light beside dark by the same samples as in the settings; "Try it" is the one from above, and "Use this look" there writes the look's file and puts it on in one step. It is the taker's own from then on: it never changes by itself, a newer version is offered, and a question comes first if they changed theirs. A person shares one of their own from "Your looks" ("Share this look…"), first with the people on their server, then with everyone. The builder never does either.
- **Free colours are safe because the server decides what they become** (`crates/rules/src/theme/own.rs`): every text is moved until it has 7:1 on the page, on a tile and on the thin tints of both, and a look for which no shade does that is refused with a sentence that says why. Danger, warning and success are not in the file: they come from the look below. The page draws from what the server read (`wears`) and never opens the file. Over a gradient of Tilee's, text on the page gets the plates it has over a picture.
- **The styles from before the looks**, `calm`, `atelier`, `clean`, `paper`, `soft` and `neon`, are the variants of `day` (`variantOf`, `looks.ts`). Such a style is that variant with Today on a card and the chat floating: a board that names it is drawn as it always was, and the settings show it so. The settings write the old name again whenever somebody comes back to that combination (`shell/src/look/theme-file.ts`).
- **A board that names a style keeps it.** The product never changes a named style, and the settings write the chosen one out, so a later change of the standard does not move anyone. Whoever leaves one can come back.

A look is a style that changes more than colours, and there are few places where it may. Everything else is shared: dialogs, the settings, the gallery, the sign-in and the open chat follow a look through its values alone.
- **Its values** (`StylePreset`, `theme/presets.ts`): a palette for light and dark, an accent, a corner radius, a tile shadow, and the contrast it keeps, 7:1 for a new one. `shell/test/theme.test.ts` checks every style there is.
- **What code has to know** (`StyleLook`, `looks.ts`): its font and the files it brings, the settings it brings itself, whether Today and the chat can be moved (`adjusts`), whether its accent is the second colour of a print (`print`), the space between tiles (`gap`, which the page sets as `--grid-gap`), and whether the day stands in the grid (`dayColumns`), has a calendar's leaf (`calendar`), which pattern the free places have (`mosaic`), and whether the board is a list (`list`). The Look settings do not offer what it brings itself; what `theme.json` holds of them stays there and shows again after the look. A component asks for a part of the look, never for a style's name, and takes the look from the board's theme (`lookOf`, `useLook`), where the person's own choice of the layout and the pattern is in it. A look that puts a part of the page somewhere else adds a field there that says so.
- **Its own tones**, where the board's colours are not enough (`shell/src/shared/looks/tones.ts`): variables for the page, and the colours of a tile on a folder's cover or one that is about today, all made of the tokens in effect.
- **Its drawing**: `shell/src/looks/<key>.css`, every rule under `:root[data-style='<key>']` and none with `!important`; and for the tiles `StyleLook.tile`, in the same lowest layer as the SDK's base, so that a tile's own rules win.

A tile says what a part is and the look how it is drawn: the classes of the base (`t-figure`, `t-lead`, `t-check`, `t-meter`, `t-now`, `t-chip` with `t-warn` and `t-urgent`, and for a tile with pages `t-menu`, `t-tabs`, `t-switch`, `t-popup`, `t-dialog`) carry no meaning of a style, and the starters set no size, weight, corner or fill on them. A tile written before them keeps its own drawing in every look.

`pnpm looks` (after `pnpm build`) draws the looks on a sample board, on a desk and a phone, in light and dark, and measures the contrast of every text and the size of everything to press (`e2e/looks/`). `LOOKS=cookbook,harbour,kiosk` draws the three looks of a person's own in `e2e/looks/own/`, and `LOOKS=<file.json>` the look of any file, also of a gallery's `looks/`. Whoever changes a look, or a part of the page that every look draws, looks at its pictures. `GALLERY_LOOK=<key>` before the command of a gallery test shows every starter in that look, with its fonts.
