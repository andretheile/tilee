# A tile at rest and opened

At rest the board shows each tile as its cover. The tile's title, or a press on a free spot of its cover (every tile at rest, marked or not), opens it as a sheet over the board (on a phone, the whole screen), at the address `/widget/<name>`, in a larger frame. Both are the same `index.html`: the base sets `data-view` on `<html>` to `cover` or `open` and hides what is marked for the other view.

- `t-cover`: shown only at rest, such as the first items and a "+ 4 more" line.
- `t-detail`: shown only when opened: add fields and forms, the full list, legends, settings, explanations, second-rank buttons.
- `t-fill` on `<body>`: on a phone, where a tile is as high as its content (the band in which something is drawn), the board shows the whole cover; for a cover that must fill its room (a chart, a map, a board), never for a list or a figure. A list cut on the cover keeps its "+ n more" line.
- What has neither class shows in both. Without `data-view` (a preview, the library) both marked parts show, so the page must still make sense with both.
- `data-view` does not change while the page runs. Style by it in CSS, e.g. `:root[data-view='cover'] .legend { display: none }`; a script may read it once.

## The cover

One lead figure or line, as many items as fit, at most one kind of action (tick an item, mark today's habit). Everything else goes in `t-detail`. Where a list is cut, a `t-cover` line says how many more there are. A tile whose point is a picture, such as a temperature curve, keeps the picture on the cover. On the cover a row is something to read or tick, not a button that opens a form: the form is in the opened tile.

```html
<p class="t-lead" id="count"></p>
<ul class="t-cover" id="next"></ul>
<p class="t-cover t-muted" id="more" hidden></p>
<ul class="t-detail" id="all"></ul>
```

```js
board.fitRows(next, open, row, (n) => {   // row(item) returns the <li class="t-row">
  more.hidden = n === 0;
  more.textContent = `+ ${n} more`;
});
```

`board.fitRows` shows at least one row, at most five on a phone, and three while the tile is folded and nothing can be measured. Call it each time the cover is drawn, and never count rows or pixels yourself: how high a row is depends on the look, the text size and the tile. The lead is a `t-figure` for a number and a `t-lead` for a line; both grow with the tile, and the look decides their size, weight and letters. It is what the tile would say aloud: "Parcel back to the post office, tomorrow", "Alex: bathroom". A number leads only where the tile is there for it, such as money, days or degrees. "4 open" over four rows that all show says nothing.

A press on a link, button, field or anything with a press listener of its own stays on the cover. Mark a part that handles presses some other way (a listener on the document) with `data-no-open`.

A tile with nothing to show sets the class `is-empty` on its `<body>` where it draws its empty state, and takes it away when it has something again. The board then shows the tile collapsed to its title and a muted "Nothing yet", until it has something, unless the user chose otherwise or the board says something under its title (a failed refresh, a missing secret, a running job). When it says so depends on who fills the tile:

- **The person fills it** (a list, a log, a set of dates): while nothing was ever stored (`data === null`) it stays open and asks for the first thing, as below. Used and emptied, it says it is empty: `document.body.classList.toggle('is-empty', data !== null && items.length === 0)`. An emptied list stores `{ "items": [] }`, never `null`. `examples/todo` does it so.
- **A script, a routine or you fill it:** it is empty while nothing has come yet, and when what came holds nothing: `document.body.classList.toggle('is-empty', !data || data.items.length === 0)`. It is a bar until the first refresh. `examples/weather` does it so.
- Set it for nothing else: not while it loads (before the first `onData`), not for a fault (data it cannot read says so, open).
- A "nothing now" that is worth a line is no empty tile: "All done", "Nothing in the coming 60 days", "Done for today" stay on the cover.

Its empty state is an element of class `t-empty`. In a tile that the person fills it has three parts:

```html
<div class="t-empty" id="empty" hidden>
  <strong class="t-lead">What must not be forgotten?</strong>
  <div class="t-blank" aria-hidden="true">
    <div class="t-row"><span class="t-check"></span><i style="width: 70%"></i></div>
    <div class="t-row"><span class="t-check"></span><i style="width: 45%"></i></div>
  </div>
  <span class="t-button t-cover">Add a task</span>
  <span class="t-detail">Add a task below.</span>
</div>
```

- **A question that only this tile would ask**, in the words of the person's life: "Whose birthday must you not miss?", "What does your meter say today?". Never "No birthdays yet" or "Get started".
- **The tile as it will be, still blank** (`t-blank`): its own rows, boxes, calendar leaves or bars with nothing in them, and an `<i>` for each line to write on. It is the same form the filled tile has, thin as on ruled paper: no icon in the middle, no grey bars, which look like loading. What has no room leaves whole, and only the cover shows it.
- **One button that says what it does.** On the cover it is a `<span>`: a press anywhere opens the tile. Opened, say there what to do, where the field is.

Someone who may only look (`board.readOnly`) sees neither the blank form nor the button: give them a plain title, such as "Nothing here yet.". A tile that a script fills has nothing to ask: a `<strong>` and a line such as "It appears after the first refresh." are enough.

Your page hides it once there is something: `<div class="t-empty" id="empty" hidden>` and `$('empty').hidden = items.length > 0`. The base only gives it its form, and `is-empty` hides nothing in the page. Seen: "No week yet" under a full week, in every tile whose page forgot it.

Nothing on the cover moves without end: no pulsing dot, no `infinite` animation, no loop of `requestAnimationFrame`. The board is on all day, also on an old tablet on a wall, and one dot that pulses keeps that tablet busy all day. Say "live" or "new" by a colour or a word; what changes may move once. On a slow device (the board's drawing "Lite") the base lets nothing on a cover move by itself: an animation or a transition is at its end at once, and what a script draws again and again goes on once a second. In the opened tile everything moves as the page says.

The cover does not scroll: the base keeps its page still, so a swipe on it moves the board, on a phone too. A list in a scrolling box of its own that is longer than its box on the cover would take that swipe: cut it, as above.

## The parts

The base's classes say what a part is, and the board's look decides how it is drawn: one look sets figures large, another in capitals, another with square corners. So give a part no size, weight, capitals, corners or fill of your own; its place and its margins are yours.

| Class | What it is |
|---|---|
| `t-figure`, `t-lead` | The number a tile is about; the line that leads a tile without a number |
| `t-row` | A row of a list, with a line between rows |
| `t-check` | A box to tick: a `<button>` with `aria-checked` or `aria-pressed` (and a label), or a `<span>` in one that has it. The tick draws itself |
| `t-meter` | A bar for a share: `<div class="t-meter"><i style="width: 40%"></i></div>`. Say the share in words too |
| `t-now` | A card for what is today, such as a birthday; one at most |
| `t-chip` | A short word on its own ground; with `t-warn` for soon, with `t-urgent` for overdue |
| `t-label`, `t-muted` | A small heading; text of second rank |
| `t-button`, `t-primary`, `t-field` | A button; the one main button; an input or a select |
| `t-fade` | Fades the foot of a list that goes on |

A small thing of your own that is round, such as a choice to press, takes `border-radius: var(--t-pill, 999px)`, so that it is square where the look is.

`--t-top` is the room the look leaves above the content, under the tile's title: `body { padding: var(--t-top) var(--board-gap) var(--board-gap) }`.

## Sizes

`size` in `widget.json` is the tile's default: 3x2 for a figure, 3x3 for a short list, a chart what it needs and no more than 6x4. The library's check of an offer warns about a default size over 4x4 that is not a chart's 6x4 at most, and about an `input` (other than a checkbox or a radio button), a `select`, a `textarea` or a `form` outside `.t-detail`.

## One line

A frame at most 100 px high shows one line: the lead figure and what it is about, ending in an ellipsis, with nothing to press. Every page needs this form, for folders, and for the look "One line each", where every tile is such a line; one that is cut off there gives its place to the tile's line in Today, or to "Open":

```css
.line { display: none; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }   /* flex: none, or the body's padding squeezes it */
@media (max-height: 100px) {
  body { justify-content: center; }
  .list, .more { display: none; }
  .line { display: block; }
}
```

Keep the forms between, too: drop secondary parts at about 170 and 120 px.

## Today: what is current

Today, the board's first row, shows short lines that the tiles on a person's board say themselves, each under its tile's name (a shared tile's with its owner's); a press on a line opens the tile. A tile shared with others says its lines on each person's board, for that person alone. A tile with dates says what matters and when: a birthday tomorrow, a paper to renew, a last day to cancel. A list without dates says nothing.

```js
const day = (y, m, d) => new Date(y, m - 1, d);   // the viewer's local midnight
board.setNow([
  { text: 'Maya turns 30 tomorrow', from: day(2026, 12, 16), until: day(2026, 12, 17) },
  { text: 'Maya turns 30 today', from: day(2026, 12, 17), until: day(2026, 12, 18) },
]).catch((error) => console.error(error.message));
```

- At most 3 lines, each one line of plain text of at most 80 characters (no markup, no link); `from` and `until` are a `Date` or an ISO time, `from` left out is "from now on", and `until` is at most 30 days ahead. Cut a long name to fit.
- A line about something with a deadline says its day in `due`: `'2026-12-24'`, or a `Date` for the viewer's day, such as `{ text: 'Pay the rent', from, until, due: '2026-12-01' }`. Today shows what is overdue first, then what is due today, then the rest. `due` only orders the lines: nothing shows it, and the board never guesses it from the words, so the text still says "due today" or "overdue". Set it to the real deadline, or to the day by which to begin; leave it out where nothing is due (a birthday, an appointment, a forecast), and never set it to be higher up. In the look `glaze` a tile that says something due today is yellow whole, in `leaf` its title is red.
- A line about something the person ticks off in the tile says in `done` how it is ticked off: which item of which list in the tile's data, and the values it gets. The line then has a round tick in Today, and a press changes the tile without opening it:

  ```js
  // The tile's data: { "items": [ { "id": "t4", "text": "Pay the rent", "done": false, "due": "2026-12-01" } ] }
  { text: 'Due today: Pay the rent', from, until, due: '2026-12-01', done: { list: 'items', id: 't4', set: { done: true } } }
  ```

  - `list` is a list at the top of the data, `id` the item's own `id` in it (an item without one gets no tick), `set` one to five plain values: texts, numbers, `true`, `false` or `null`, never a list or an object.
  - Where an item keeps a list of when it was done, `add` enters it there instead of `set`: `add: { done: { period: '2026-12-21', by: 'alex', at: '$today' } }, once: 'period'`. `once` names the value that no other entry has, so nothing is entered twice; `'$today'` is the day of whoever presses.
  - Write exactly what the tile's own button writes. The tile gets the change through `board.onData` like any other, and the board takes the line away once the data holds it, whoever ticked it off and wherever.
  - It is no code, and it reaches only this tile's data. Who may only look at a shared tile sees no tick.
  - Leave it out where one press does not finish the matter: a birthday, an appointment, a paper that needs a new date.
- The board shows a line while its window is open, also on days nobody opens the tile. So give each line the window in which its text is true: "tomorrow" on the day before, "today" on the day. A line from outside data (a forecast, a price) gets a short window, to the end of the day at most: if the next refresh fails, the line is not left standing.
- Call it where the cover is drawn, once the data is known, with all of the tile's lines: a call replaces the earlier ones, and `[]` clears them. The board sends only what changed.
- It rejects lines that break these rules, with the reason. Where the board takes no lines (a page, a public link) it resolves and nothing happens.
- The person can hide a line; it stays away until the tile says a line with another text. They can also put it off until tomorrow, where its window goes on past midnight or another line of the tile about the same matter begins then; nothing changes in the tile.
- At rest Today shows one line per tile, the one overdue or due today, else the one that ends soonest; the others show on a press.
- The person can have a tile's lines sent to their phone as well, each when its window begins, also with the board closed.
- So a line meant to be useful on a phone keeps a fixed text with its time ("Fold at 15:49", not a countdown such as "in 12 minutes") and a `from` at the moment it should arrive.
- No web or mail address in a line: the phone gets no line that has one.

### From a script

A tile whose data comes from its refresh or connect script or its job says its lines there, once the data is stored: they are in Today when the board opens, also on days nobody opens the tile, and also when it sits in a folder whose cover is shown (its page runs only when the folder is opened). Prefer this to `board.setNow` whenever the script knows what is current, as Weather's says "Rain from 15:00".

```js
// In refresh.mjs, after bin/board data set: all of the tile's lines, [] when there is nothing to say.
const lines = rain ? [{ text: `Rain from ${rain.from}`, until: rain.end }] : [];
execFileSync(process.execPath, [BOARD_CLI, 'now', 'say', WIDGET, '-'], { input: JSON.stringify(lines) });
```

- `bin/board now say <widget> <file|->` takes the same list as `board.setNow` (times as ISO with a time zone, `due` as a day such as `2026-12-24`, `done` as above) and replaces what the script said before; `[]` clears it. Not saying anything leaves the old lines standing until their `until`.
- A script says only its own tile's lines, and the whole workspace at most 30 times a minute: once a run is plenty. A run of the assistant or the builder cannot; to try it, `bin/board refresh <widget>`.
- These lines are the tile's: its owner and everyone it is shared with see them. Say nothing in them that is one person's. The page's lines and the script's are kept apart, each call replaces only its own, and a text both say shows once.
- Outside data gets the short window, to the end of the day at most. When the refresh fails, the board takes the script's lines away by itself.

## What the assistant can fill in

When a photo, a letter or a table could fill the tile, say so in `widget.json`, in one line of at most 160 characters in the user's language:

    "takes": "A photo of a meter, or the reading as a number"

The assistant finds the tile by it (`bin/board widgets`), reads the file, and proposes the new contents; the user sees them in the tile and takes them over. So keep the comment that says what the data means exact: the shape, the units, what may be left out. Leave `takes` out where only the tile itself knows what belongs in it. A kind of file that comes again, such as a roster every month, is read by the tile's own script, without the assistant: `intake` in `manual/spreadsheets.md`.

## Closing

The board closes the sheet with its close button, Escape and the browser's Back. Escape does so also while the keyboard is in the tile, unless the page used the key itself: it closed or changed something at once in its `keydown` listener, or called `event.preventDefault()`. A listener that answers later, after an `await` or a timer, calls `event.preventDefault()`, or the whole tile closes with it. Never rely on Escape to close anything of the page's own (a form, a menu, a confirmation) that the person cannot also close by a button: a phone has no Escape key. Every action must work with the keyboard, and nothing may need hover.
