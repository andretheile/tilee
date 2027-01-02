// `tilee` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. A tile stands on a
// colour of its own (theme/paints.ts), written on in one ink or in white, with large figures and plates that are a shade
// of what it stands on. Yellow is only for today and for what needs a look.

import type { LookFont } from '../looks.ts';

/** The yellow of what is today, the same in light and dark and on every colour, and what is written on it. */
export const SUN = '#f3cf62';
export const ON_SUN = '#171d26';

export const TILEE_FONTS: readonly LookFont[] = [
  { family: 'Rubik Tilee', file: 'rubik-tilee.woff2', weight: '400 700' },
  // The letters of Central Europe and Turkey, in a family of their own: a text falls to it letter by letter.
  { family: 'Rubik Tilee Ext', file: 'rubik-tilee-ext.woff2', weight: '400 700' },
];

export const TILEE_TILE = `@layer board {
  :root {
    --t-xs: 12px; --t-s: 13px; --t-m: 15px; --t-l: 16px; --t-xl: 20px; --t-2xl: 34px;
    --t-radius: 6px; --t-pill: 6px;
    --sun: ${SUN}; --on-sun: ${ON_SUN};
  }
  :root[data-view='cover'] { --t-top: 2px; }
  .t-figure { font-size: clamp(32px, min(20vmin, 15vw), 46px); font-weight: 500; line-height: 1.1; letter-spacing: -0.035em; }
  .t-lead { font-size: 20px; font-weight: 500; letter-spacing: -0.012em; line-height: 1.25; }
  .t-label { font-size: var(--t-s); font-weight: 500; letter-spacing: 0; text-transform: none; }
  .t-row + .t-row { border-color: color-mix(in srgb, var(--board-fg) 16%, transparent); }
  .t-chip { font-weight: 500; background: color-mix(in srgb, var(--board-fg) 10%, transparent); }
  .t-chip.t-warn { background: var(--sun); color: var(--on-sun); }
  .t-check { border-width: 2px; border-color: var(--board-fg); border-radius: 50%; }
  .t-now { border-radius: 6px; background: var(--sun); color: var(--on-sun); box-shadow: none; }
  .t-now .t-muted { color: inherit; opacity: 1; }
  .t-meter { background: color-mix(in srgb, var(--board-fg) 16%, transparent); }
  .t-button { border-color: color-mix(in srgb, var(--board-fg) 40%, transparent); font-weight: 500; }
  .t-button:hover { border-color: var(--board-fg); }
  .t-primary, .t-primary:hover { border-color: var(--board-accent); }
  .t-field { border-color: color-mix(in srgb, var(--board-fg) 55%, transparent); background: color-mix(in srgb, var(--board-fg) 5%, transparent); }
  .t-field:focus { border-color: var(--board-fg); box-shadow: 0 0 0 1px var(--board-fg); }
  :focus-visible { outline-color: var(--board-fg); }
  .t-empty svg { stroke: var(--board-fg); }
  /* A frame of one line: its text no larger than the line. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-size: 24px; letter-spacing: -0.02em; }
    .t-lead { font-size: var(--t-l); }
  }
}`;
