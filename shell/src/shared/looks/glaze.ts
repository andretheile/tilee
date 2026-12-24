// `glaze` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. Large
// figures, full bars, square corners, and yellow only for what is today or needs a look. A tile the
// page colours whole (tones.ts, glowTokens) has the yellow as its surface, and a card for today in it
// has no edge of its own.

import type { LookFont } from '../looks.ts';

/** The yellow of what is today, the same in light and dark, and what is written on it. */
export const GLOW = '#efb13a';
export const ON_GLOW = '#191306';

export const GLAZE_FONTS: readonly LookFont[] = [
  { family: 'Familjen Grotesk', file: 'familjen-grotesk.woff2', weight: '400 700' },
  // The letters of Central Europe and Turkey, in a family of their own: a text falls to it letter by letter.
  { family: 'Familjen Grotesk Ext', file: 'familjen-grotesk-ext.woff2', weight: '400 700' },
];

export const GLAZE_TILE = `@layer board {
  :root {
    --t-xs: 12px; --t-s: 13px; --t-m: 15px; --t-l: 16px; --t-xl: 20px; --t-2xl: 32px;
    --t-radius: 2px; --t-pill: 3px; --t-check-size: 20px;
    --glow: ${GLOW}; --on-glow: ${ON_GLOW};
  }
  :root[data-view='cover'] { --t-top: 4px; }
  body { line-height: 1.35; }
  .t-figure { font-size: clamp(30px, min(22vmin, 17vw), 64px); font-weight: 700; line-height: 1.15; letter-spacing: -0.04em; }
  .t-lead { font-size: 20px; font-weight: 700; letter-spacing: -0.01em; }
  .t-label { font-size: var(--t-s); font-weight: 700; letter-spacing: 0; text-transform: none; color: var(--board-fg); }
  .t-row + .t-row { border-color: color-mix(in srgb, var(--board-fg) 22%, transparent); }
  .t-chip { font-weight: 600; }
  .t-chip.t-warn { background: var(--glow); color: var(--on-glow); }
  .t-check { border-width: 2px; border-color: var(--board-fg); border-radius: 2px; }
  .t-now { padding: 14px 16px; border-radius: 0; background: var(--glow); color: var(--on-glow); box-shadow: none; }
  .t-now .t-muted { opacity: 1; }
  /* From edge to edge of the tile, its words under the title. In a tile that is yellow whole it has no edge. */
  body > .t-now { margin-right: calc(-1 * var(--board-gap, 16px)); margin-left: calc(-1 * var(--board-gap, 16px)); padding: 14px var(--board-gap, 16px); }
  .t-meter { height: 14px; border-radius: 0; background: color-mix(in srgb, var(--board-accent) 16%, var(--board-surface)); }
  .t-meter > * { border-radius: 0; }
  .t-button { padding: 6px 12px; border: 2px solid var(--board-border); font-weight: 700; }
  .t-field { border-width: 2px; border-color: color-mix(in srgb, var(--board-fg) 50%, var(--board-surface)); background: var(--board-surface); }
  .t-field:focus { border-color: var(--board-accent); }
  .t-empty svg { stroke: var(--board-fg); }
  /* A frame of one line: its text no larger than the line. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-size: 24px; letter-spacing: -0.02em; }
    .t-lead { font-size: var(--t-l); }
  }
}`;
