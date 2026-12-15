# A tile at rest and opened

At rest the board shows each tile as its cover. The tile's title, or a press on a free spot of its cover (every tile at rest, marked or not), opens it as a sheet over the board (on a phone, the whole screen), at the address `/widget/<name>`, in a larger frame. Both are the same `index.html`: the base sets `data-view` on `<html>` to `cover` or `open` and hides what is marked for the other view.

- `t-cover`: shown only at rest, such as the first three items and a "+ 4 more" line.
- `t-detail`: shown only when opened: add fields and forms, the full list, legends, settings, explanations, second-rank buttons.
- What has neither class shows in both. Without `data-view` (a preview, the library) both marked parts show, so the page must still make sense with both.
- `data-view` does not change while the page runs. Style by it in CSS, e.g. `:root[data-view='cover'] .count { font-size: var(--t-l) }`; a script may read it once.

## The cover

One lead figure or line, at most three items, at most one kind of action (tick an item, mark today's habit). Everything else goes in `t-detail`. Where a list is cut, a `t-cover` line says how many more there are. A tile whose point is a picture, such as a temperature curve, keeps the picture on the cover. On the cover a row is something to read or tick, not a button that opens a form: the form is in the opened tile.

A press on a link, button, field or anything with a press listener of its own stays on the cover. Mark a part that handles presses some other way (a listener on the document) with `data-no-open`.

## Sizes

`size` in `widget.json` is the tile's default: 3x2 for a figure, 3x3 for a short list, a chart what it needs and no more than 6x4. The library's check of an offer warns about a default size over 4x4 that is not a chart's 6x4 at most, and about an `input` (other than a checkbox or a radio button), a `select`, a `textarea` or a `form` outside `.t-detail`.

## One line

A frame at most 100 px high shows one line: the lead figure and what it is about, ending in an ellipsis, with nothing to press. Every page needs this form:

```css
.line { display: none; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }   /* flex: none, or the body's padding squeezes it */
@media (max-height: 100px) {
  body { justify-content: center; }
  .list, .more { display: none; }
  .line { display: block; }
}
```

Keep the forms between, too: drop secondary parts at about 170 and 120 px.

## Closing

The board closes the sheet with its close button, Escape and the browser's Back. Never rely on Escape to close anything of the page's own (a form, a menu, a confirmation) that the person cannot also close by a button: a phone has no Escape key. Every action must work with the keyboard, and nothing may need hover.
