// `terminal` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. Signs
// stand for drawings, `[x]` for a tick and blocks for a bar; reverse video is what counts now; a colour
// says only that something is overdue, a warning or done.
//
// A sign drawn for the eye has an empty text for screen readers (`content: '[x]' / ''`). A browser that
// does not know that way of writing it keeps the line before.

import type { LookFont } from '../looks.ts';

export const TERMINAL_FONTS: readonly LookFont[] = [
  { family: 'Iosevka Tilee', file: 'iosevka-tilee-400.woff2', weight: '400' },
  { family: 'Iosevka Tilee', file: 'iosevka-tilee-700.woff2', weight: '700' },
  // Figures and a few signs, built from blocks; one drawing for every weight.
  { family: 'Tilee Blocks', file: 'tilee-blocks.woff2', weight: '100 900' },
];

export const TERMINAL_TILE = `@layer board {
  /* The title stands in the frame's line, half a line above the content. */
  :root[data-view='cover'] { --t-top: 8px; }
  :root { --t-xl: 17px; --t-2xl: 26px; --t-pill: 0; }
  /* A block is a sixth of the size: in steps of six pixels its edges are sharp. What the font of
     blocks does not have stands beside it in the text's font, as high. */
  .t-figure {
    font-family: 'Tilee Blocks', var(--board-font); font-weight: 400; line-height: 1.05; letter-spacing: 0;
    font-size: 42px; font-size: round(down, clamp(30px, min(24vmin, 13vw), 60px), 6px);
  }
  .t-lead { font-size: 15px; font-weight: 700; letter-spacing: 0; }
  .t-label { font-size: var(--t-s); font-weight: 400; letter-spacing: 0; text-transform: none; }
  .t-row { padding: 5px 0; }
  .t-row + .t-row { border-top: 0; }
  /* A chip is a word: bold, with a sign before what is a warning. */
  .t-chip, .t-chip.t-warn, .t-chip.t-urgent { padding: 0; border-radius: 0; background: none; font-size: inherit; font-weight: 700; color: var(--board-fg); }
  .t-chip.t-warn { color: var(--board-warning); }
  .t-chip.t-urgent { color: var(--board-danger); }
  .t-chip:is(.t-warn, .t-urgent)::before { content: '! '; content: '! ' / ''; }
  .t-now { border-radius: 0; background: var(--board-fg); color: var(--board-surface); box-shadow: none; }
  .t-now .t-muted { opacity: 1; }
  .t-now .t-chip { color: inherit; }
  .t-check {
    width: 3ch; height: 1.4em; border: 0; border-radius: 0; background: none; color: var(--board-fg); white-space: pre;
    font-size: min(calc(var(--t-check-size, 18px) * 0.75), 16px); font-weight: 700; line-height: 1.4;
  }
  .t-check::before { width: auto; height: auto; margin: 0; border: 0; visibility: visible; transform: none; content: '[ ]'; content: '[ ]' / ''; }
  .t-check:is([aria-checked='true'], [aria-pressed='true']), :is([aria-checked='true'], [aria-pressed='true']) > .t-check { background: none; color: var(--board-success); }
  .t-check:is([aria-checked='true'], [aria-pressed='true'])::before, :is([aria-checked='true'], [aria-pressed='true']) > .t-check::before { content: '[x]'; content: '[x]' / ''; }
  /* Only to look at: the sign without its brackets. */
  .t-check:disabled, :disabled > .t-check { background: none; color: var(--board-muted); }
  .t-check:disabled::before, :disabled > .t-check::before { content: '·'; content: '·' / ''; }
  .t-check:disabled:is([aria-checked='true'], [aria-pressed='true']), :disabled:is([aria-checked='true'], [aria-pressed='true']) > .t-check { color: var(--board-success); }
  .t-check:disabled:is([aria-checked='true'], [aria-pressed='true'])::before, :disabled:is([aria-checked='true'], [aria-pressed='true']) > .t-check::before { content: 'x'; content: 'x' / ''; }
  /* The mask cuts the bar and what fills it into the same blocks, whatever colour a tile gives them. */
  .t-meter { height: 12px; border-radius: 0; background: color-mix(in srgb, var(--board-fg) 20%, var(--board-surface)); -webkit-mask: repeating-linear-gradient(90deg, #000 0 6px, #0000 6px 8px); mask: repeating-linear-gradient(90deg, #000 0 6px, #0000 6px 8px); }
  .t-meter > * { border-radius: 0; background: var(--board-fg); }
  .t-button { padding: 4px 1ch; border-color: var(--board-fg); font-weight: 700; }
  .t-button:hover, .t-primary, .t-primary:hover { border-color: var(--board-fg); background: var(--board-fg); color: var(--board-surface); }
  .t-primary:hover { text-decoration: underline; }
  .t-field { background: var(--board-surface); }
  .t-field:focus { border-color: var(--board-fg); box-shadow: 0 0 0 1px var(--board-fg); }
  :focus-visible { outline-color: var(--board-fg); }
  .t-now :focus-visible { outline-color: currentColor; }
  .t-empty strong { font-weight: 700; }
  .t-empty svg { stroke: var(--board-muted); }
  /* A frame of one line is centred, and its figures are of its text. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-family: var(--board-font); font-size: var(--t-l); font-weight: 700; line-height: 1.4; }
    .t-lead { font-size: var(--t-l); }
  }
}`;
