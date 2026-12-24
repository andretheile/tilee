// `lines` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. Two
// colours and a large, open text, made to be read from a step away. No colour says a state, so what is
// urgent is a bold word with a line under it.

import type { LookFont } from '../looks.ts';

export const LINES_FONTS: readonly LookFont[] = [
  { family: 'Atkinson Tilee', file: 'atkinson-tilee.woff2', weight: '400 700' },
  // The letters of Central Europe and Turkey, in a family of their own: a text falls to them letter by letter.
  { family: 'Atkinson Tilee Ext', file: 'atkinson-tilee-ext.woff2', weight: '400 700' },
];

export const LINES_TILE = `@layer board {
  :root {
    --t-xs: 14px; --t-s: 15px; --t-m: 16px; --t-l: 18px; --t-xl: 23px; --t-2xl: 40px;
    --t-gap-s: 8px; --t-gap: 12px; --t-radius: 0px; --t-check-size: 22px;
  }
  :root[data-view='cover'] { --t-top: 2px; }
  .t-figure { font-size: clamp(32px, min(22vmin, 16vw), 70px); font-weight: 500; line-height: 1.2; letter-spacing: -0.06em; }
  .t-lead { font-size: var(--t-xl); font-weight: 600; letter-spacing: -0.01em; }
  .t-label { font-size: var(--t-s); font-weight: 400; letter-spacing: 0; text-transform: none; }
  .t-row + .t-row { border-top: 2px dotted var(--board-border); }
  .t-chip, .t-chip.t-warn, .t-chip.t-urgent { padding: 0; border-radius: 0; background: none; font-size: inherit; font-weight: 600; color: var(--board-fg); }
  .t-chip:is(.t-warn, .t-urgent) { text-decoration: underline 2px; text-underline-offset: 4px; }
  /* What is today has no card: its name in the largest letters. */
  .t-now { padding: 0 0 12px; border-radius: 0; background: none; color: var(--board-fg); box-shadow: none; }
  .t-now .t-lead { font-size: clamp(30px, min(19vmin, 14vw), 64px); font-weight: 500; line-height: 1.2; letter-spacing: -0.04em; }
  .t-now .t-muted { opacity: 1; }
  .t-check { border-width: 2px; border-color: var(--board-fg); border-radius: 50%; }
  .t-meter { height: 8px; border-radius: 0; background: var(--board-border); }
  .t-meter > * { border-radius: 0; background: var(--board-fg); }
  .t-button { padding: 7px 12px; border: 2px solid var(--board-fg); }
  .t-button:hover { background: var(--board-fg); color: var(--board-surface); }
  .t-primary:hover { text-decoration: underline; }
  .t-field { border: 2px solid var(--board-fg); background: var(--board-surface); }
  .t-field:focus { border-color: var(--board-fg); box-shadow: 0 0 0 1px var(--board-fg); }
  :focus-visible { outline-color: var(--board-fg); }
  .t-empty strong { font-size: var(--t-l); }
  .t-empty svg { stroke: var(--board-fg); }
  /* One line of the list: its text no larger than the line. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-size: var(--t-xl); font-weight: 600; letter-spacing: -0.02em; }
    .t-lead, .t-now .t-lead { font-size: var(--t-m); line-height: 1.35; letter-spacing: 0; }
  }
}`;
