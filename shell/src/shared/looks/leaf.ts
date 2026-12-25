// `leaf` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. Printed
// matter: titles and figures in a slab serif, rules in place of boxes, one ink and one red. The red
// says today or overdue and nothing else, so a warning is a bold word in the ink.

import type { LookFont } from '../looks.ts';

export const LEAF_FONTS: readonly LookFont[] = [
  { family: 'Libre Franklin Tilee', file: 'libre-franklin-tilee.woff2', weight: '400 700' },
  { family: 'Besley Tilee', file: 'besley-tilee.woff2', weight: '100 900' },
  // The letters of Central Europe and Turkey, in families of their own: a text falls to them letter by letter.
  { family: 'Libre Franklin Tilee Ext', file: 'libre-franklin-tilee-ext.woff2', weight: '400 700' },
  { family: 'Besley Tilee Ext', file: 'besley-tilee-ext.woff2', weight: '100 900' },
];

export const LEAF_TILE = `@layer board {
  :root {
    --t-xs: 12px; --t-s: 13px; --t-m: 14px; --t-l: 15px; --t-xl: 19px; --t-2xl: 32px;
    --t-radius: 0px; --t-pill: 0px; --t-check-size: 19px;
    --t-print: 'Besley Tilee', 'Besley Tilee Ext', Rockwell, 'Roboto Slab', Georgia, serif;
  }
  :root[data-view='cover'] { --t-top: 4px; }
  .t-figure { font-family: var(--t-print); font-size: clamp(30px, min(21vmin, 14.5vw), 58px); font-weight: 750; line-height: 1.15; letter-spacing: -0.04em; }
  .t-lead { font-family: var(--t-print); font-size: 17px; font-weight: 750; letter-spacing: -0.01em; }
  .t-label { font-family: var(--t-print); font-size: var(--t-m); font-weight: 750; letter-spacing: 0; text-transform: none; color: var(--board-fg); }
  .t-chip, .t-chip.t-warn, .t-chip.t-urgent { padding: 0; border-radius: 0; background: none; font-weight: 700; color: var(--board-fg); }
  .t-chip.t-urgent { color: var(--board-danger); }
  /* What is today has no card: its name in the large print, and the day in red. */
  .t-now { padding: 0 0 10px; border-radius: 0; background: none; color: var(--t-second, var(--board-danger)); box-shadow: none; }
  .t-now .t-lead { font-size: clamp(24px, min(17vmin, 13vw), 42px); line-height: 1.15; letter-spacing: -0.03em; }
  .t-now :is(.t-lead, .t-figure, .t-muted) { color: var(--board-fg); }
  .t-now .t-muted { opacity: 1; }
  .t-check { border-width: 1.5px; border-color: var(--board-fg); border-radius: 0; }
  .t-meter { box-sizing: border-box; height: 9px; border: 1px solid var(--board-fg); border-radius: 0; background: none; }
  .t-meter > * { border-radius: 0; }
  .t-button { border: 1.5px solid var(--board-fg); border-radius: 0; }
  .t-button:hover { background: var(--board-fg); color: var(--board-surface); }
  .t-primary:hover { text-decoration: underline; }
  .t-field { border: 1.5px solid color-mix(in srgb, var(--board-fg) 55%, var(--board-surface)); background: var(--board-surface); }
  .t-field:focus { border-color: var(--board-fg); box-shadow: 0 0 0 1px var(--board-fg); }
  .t-empty strong { font-family: var(--t-print); font-weight: 750; }
  .t-empty svg { stroke: var(--board-fg); }
  /* A frame of one line: its text no larger than the line. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-size: 23px; letter-spacing: -0.02em; }
    .t-lead, .t-now .t-lead { font-size: var(--t-l); letter-spacing: 0; }
  }
}`;
