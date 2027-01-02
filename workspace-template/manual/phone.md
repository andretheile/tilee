# A tile on a phone

What the board gives a tile on a phone, measured on the board page at widths of 320 to 430 px, and the rules for what broke there. Make every page work at these sizes.

## The frames

- Up to a window of 720 px the board is one column: every tile is as wide as the screen less 34 px (356 px on a phone 390 px wide, 286 px on one of 320), whatever its `w`. Its frame stays `104 × h − 62` px high: 42, 146, 250, 354 px for 1 to 4 rows. The same in a folder's page; on a folder's cover a tile is a line 32 px high.
- On a phone a tile is as high as its content: the board shows only the band of the frame in which something is drawn (at least 40 px, at most the frame), so a figure or a short list makes a short tile. Your page keeps its whole frame and does not change for it. A chart, map or board that fills its room keeps the whole height by itself; to say so outright, put `t-fill` on `<body>` (`manual/cover.md`). Content cut at the foot fades and shows "More", which opens the tile: a list cut on the cover keeps its "+ n more" line.
- Opened, the tile is the whole screen under the sheet's bar (52 px) and above the board's dock (78 px, 96 with a home indicator): 390x714 px on a phone of 390x844, 320x510 on one of 320x640. With the on-screen keyboard up it is what is left, about 290 px high. So the opened tile is about twice as tall as wide.
- The frame is the page's own viewport: `@media (max-width: …)`, `vw` and `vmin` measure the frame. It answers `(hover: none)` and `(pointer: coarse)`; `env(safe-area-inset-*)` is 0 in the frame: the notch and the home indicator are the board's to keep clear.
- A swipe on a cover moves the board; opened, it scrolls the tile's page. A pinch zooms the whole board page, never the tile alone: nothing may need zooming in. The browser's Back closes the sheet.

## A chart is drawn for its box

Seen: charts drawn into a fixed `viewBox` of 520x180 and 520x140, which the browser shrank to fit: on a phone their labels were 6 px high, and the chart was a strip in a third of the sheet, the rest empty.

- Measure the chart's box, draw for its pixels (`viewBox` the same width and height), and draw again when the window changes size and when the chart is shown (a tab). Text is in real pixels then, never scaled with the drawing: at least 10 px.
- Fewer ticks and labels where it is narrow: a label every so many pixels, not one per bar.
- Straight lines and square marks: no curve that the data does not hold, no round ends on bars.
- With Chart.js, leave `responsive` on and set `maintainAspectRatio: false`, and the same holds. An axis of dates needs `https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0/dist/chartjs-adapter-date-fns.bundle.min.js` after it, which the hub has with it too.
- On the cover the chart may take the tile's room (`flex: 1`). Opened, give it a fixed, sensible height, `:root[data-view='open'] #chart { flex: none; height: clamp(160px, 40vh, 320px); }`, never `flex: 1` over the whole sheet: on a phone that makes a chart twice as tall as wide, with the rest of the tile below the fold.

```js
function draw() {
  const box = document.getElementById('chart');          // a <div>: flex: 1 on the cover, clamp() opened
  const { width: W, height: H } = box.getBoundingClientRect();
  if (!W || !H) return;                                   // hidden (another tab): drawn when shown
  const every = Math.max(1, Math.ceil(points.length / Math.floor(W / 48)));   // a label per 48 px
  // ... build an <svg viewBox="0 0 W H" width="W" height="H"> with text at font-size 11 ...
}
window.addEventListener('resize', () => requestAnimationFrame(draw));
```

`examples/weather` draws its curve so.

## A finger

Seen: in 13 of 20 starter and example tiles, ticks, delete buttons, rows and links of 17 to 38 px.

- Under `(pointer: coarse)` everything to press takes at least 44x44 px, and no two of these areas overlap. `t-button` and `t-field` do it by themselves.
- A row to press: `min-height: 44px`. A small button keeps its look and takes a finger with an area around it; an element that cuts its text (`overflow: hidden`) would cut that area too, so it grows by padding that a negative margin takes back.

```css
@media (pointer: coarse) {
  li { min-height: 44px; padding-top: 0; padding-bottom: 0; align-items: center; }
  .check { position: relative; }
  .check::after { content: ''; position: absolute; left: calc(50% - 22px); top: calc(50% - 22px); width: 44px; height: 44px; }
  .name { position: relative; z-index: 1; padding: 13px 0; margin: -13px 0; }
}
```

Buttons side by side stand so far apart that their areas do not meet: two round buttons of 26 px, 18 px apart. `examples/todo` has the row and the area around a small button.

## Fields at 16 px

Seen: fields of 12 and 13 px. A phone zooms the whole page into a field under 16 px when it is pressed, and the tile is then cut off.

- Give every field `t-field`, which is 16 px under a finger; a field of your own gets `@media (pointer: coarse) { input, select, textarea { font-size: 16px; } }`.

## Tall, not wide

Seen: an overview whose three parts were spread over the whole height (`justify-content: space-between`): on a phone, two empty bands of about 160 px.

- Stack from the top (`justify-content: flex-start`, the default) and let one part, such as a list, take the rest (`flex: 1; min-height: 0`); an opened chart keeps its fixed height (above).

## Never sideways

Seen: a toolbar of buttons in one line (`white-space: nowrap`), 14 px wider than its cover.

- A row of buttons, chips or figures wraps (`flex-wrap: wrap`), or drops what is secondary below a width (`@media (max-width: 340px) { .later { display: none; } }`). Use flex or grid, `minmax(0, 1fr)` and `clamp()`, which give way.
- A row of tabs or segment buttons wraps, or scrolls sideways in its own box (`overflow-x: auto`); nothing of it is cut off, and nothing lies behind the board's dock.
- A list scrolls in its own box, up and down only.

## Look at it

`bin/board see <name>` shows the cover and the opened tile on a phone of 360x720 and names what is cut, sideways, too small to read or too small for a finger, in both of the board's languages where the tile has both (`manual/see.md`). It does not show a short phone, or one with the keyboard up (390x390 px opened): think that one through, so that every part can be reached.
