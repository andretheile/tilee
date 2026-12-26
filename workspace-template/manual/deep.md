# A tile with pages: menu, tabs, windows

A tile need not be small. At rest it is a cover (`manual/cover.md`); opened, it can be a whole app with a side menu and submenus, tabs, menus at a button and windows. The base brings all of these parts, on a computer and on a phone, by mouse, finger and keyboard, in every look. Use them and write none of your own: only the layout inside a page is yours. `examples/bookshelf` has every part; copy it to start.

## When

- One list or one number: no menu. The cover, and the rest in `t-detail`.
- Two or three views of the same thing: `t-tabs`, no menu.
- Areas that differ (plan, stock, statistics), or tiles that belong together and share their data: one tile with a `t-menu`. The user decides whether existing tiles become one: propose it, never do it unasked.
- With a menu, or a chart or a drawing beside its details, set `"opens": "wide"` in `widget.json`: opened on a computer the frame is up to 1180 px wide in place of 760. On a phone it is the whole screen either way.

At most two levels in the menu and five to seven items in each, then tabs, then a switch. What is deeper belongs in a list whose items open below or in a window.

## Pages

```html
<div class="t-app t-detail">
  <nav class="t-menu" aria-label="Coach">
    <button data-page="today"><svg …/>Today</button>
    <button data-page="body"><svg …/>Body</button>
    <button data-page="body/night">Last night</button>
    <button data-page="body/trends">Trends<span class="t-muted">3</span></button>
    <hr>
    <button data-page="settings">Settings</button>
  </nav>
  <main>
    <section data-page="today">…</section>
    <section data-page="body/night">…</section>
    <section data-page="body/trends">
      <h2 class="t-lead">Trends</h2>
      <div class="t-tabs">
        <button data-page="body/trends/heart">Heart</button>
        <button data-page="body/trends/sleep">Sleep</button>
      </div>
      <section data-page="body/trends/heart">…</section>
      <section data-page="body/trends/sleep">…</section>
    </section>
  </main>
</div>
```

`data-page` is a path. On a button or link it says where a press goes. On anything else it says when it is shown: on that page and every one below it. The base does the rest: it shows and hides, marks the current button (`aria-current`), opens the submenu, keeps for each item the page last seen below it and for each page how far down it was, and on a phone puts the menu behind the page's name.

- The first item is where the tile opens. An item with others below it has no page of its own: it leads to the first of them, later to the one last seen.
- `board.onPage((page) => …)` hears the page at once and after every change, when its parts are shown: draw there what the page needs, and only that. A chart measures its box there (`manual/phone.md`). `board.page` is the current one, `board.go('body/trends')` goes to one.
- Several items may share one section that your script fills by `board.page`, as the bookshelf's lists do. Items may be drawn from the data, also later.
- At rest there is no page: `board.page` is null and `onPage` is silent. Draw the cover from `onData`.
- Never use `history`, `location` or links to `#parts`: the browser's Back closes the tile, and going back inside its frame makes the board stop it.

| Class | What it is |
|---|---|
| `t-app` | Fills the opened tile: a `t-menu`, if any, and a `<main>` that scrolls. The body's padding does not count in it |
| `t-menu` | The side menu. Direct children only: buttons with an inline SVG (24 by 24, drawn as lines) and their name, one level below with `/` in the path. A `t-muted` at the end is a count. What follows an `<hr>` stands at the foot |
| `t-tabs` | The row of tabs under a page's title |
| `t-switch` | A second row, or a choice such as weeks or years: buttons with `data-page`, or with `aria-pressed` that your script sets |

## Menus, windows, a short word

```html
<button class="t-button" popovertarget="more" aria-label="More for Oats">⋯</button>
<div popover class="t-popup" id="more">
  <button id="rename">Rename…</button>
  <button popovertarget="move">Move to</button>
  <div popover class="t-popup" id="move"><button data-to="a">Pantry</button><button data-to="b">Cellar</button></div>
  <hr>
  <button class="t-danger" id="remove">Remove</button>
</div>

<dialog class="t-dialog" id="editor" aria-labelledby="t"><form id="form">
  <h2 class="t-lead" id="t">Rename</h2>
  <input class="t-field" name="name" aria-label="Name">
  <div class="t-actions"><button class="t-button" type="button" id="cancel">Cancel</button><button class="t-button t-primary">Save</button></div>
</form></dialog>
```

- `t-popup`: a menu at the button whose `popovertarget` names it, and in it another menu beside its item. No script opens, places or closes it. For the menus of a list use one `t-popup` for all rows, and note the row in the button's `click`.
- `t-dialog`: a window over the page, at the foot of a phone. Open it with `showModal()`, close it with `close()`; `submit` with `event.preventDefault()` stores. A name in dots ("Rename…") says that a window follows.
- `board.notice('Removed Oats', { label: 'Undo', run: putBack })` says a short word for six seconds, with one thing to do about it. What is undone needs no question before it: remove at once and offer Undo, in place of "Are you sure?".
- Escape closes the menu, then the window, then the tile, by itself.

## The data

All of the tile's data is one value of at most 1 MB that every change writes whole: keep records short, and store no text that can be worked out. What grows without end, such as measurements, belongs in the database (`manual/storage.md`). Where the person is and what is open is not data: everyone the tile is shared with would move along.

## Look at it

`bin/board see <name>` shows the cover and the first page. Read your page once more for the others: each has something to say while it is empty, and nothing on it is wider than a phone.
