// `day` inside the tiles: what the SDK's base (crates/document/src/sdk/widget-sdk.js) looks like in it. One size for
// every lead figure and one for every lead line, quiet lines, content right under the title, and a
// warning in amber instead of a tint of its dark brown text.

export const DAY_TILE = `@layer board {
  /* The title stands above the frame with its own room under it. */
  :root[data-view='cover'] { --t-top: 2px; }
  .t-figure { font-size: 34px; font-weight: 600; letter-spacing: -0.028em; }
  @media (max-width: 240px) { .t-figure { font-size: 30px; } }
  .t-lead { font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
  .t-label { font-size: var(--t-s); letter-spacing: 0; text-transform: none; }
  .t-row + .t-row { border-color: color-mix(in srgb, var(--board-fg) 10%, transparent); }
  .t-chip { font-weight: 500; }
  .t-chip.t-warn { background: #ffefc2; background: light-dark(#ffefc2, #3a2f14); color: var(--board-warning); }
  .t-button { border-color: color-mix(in srgb, var(--board-fg) 28%, transparent); }
  .t-button:hover { border-color: color-mix(in srgb, var(--board-fg) 60%, transparent); }
  .t-primary, .t-primary:hover { border-color: var(--board-accent); }
  .t-field { border-color: color-mix(in srgb, var(--board-fg) 50%, var(--board-surface)); background: var(--board-surface); }
  .t-field:focus { border-color: var(--board-fg); box-shadow: 0 0 0 1px var(--board-fg); }
  :focus-visible { outline-color: var(--board-fg); }
  .t-check { border-radius: 50%; }
  .t-now { background: color-mix(in srgb, var(--board-accent) 10%, var(--board-surface)); color: var(--board-fg); box-shadow: none; }
  .t-now .t-muted { color: var(--board-muted); opacity: 1; }
  .t-meter { background: color-mix(in srgb, var(--board-fg) 10%, var(--board-surface)); }
  .t-empty svg { stroke: var(--board-muted); }
  /* A frame of one line is centred, and its text no larger than the line. */
  @media (max-height: 100px) {
    :root[data-view='cover'] { --t-top: var(--board-gap, 16px); }
    .t-figure { font-size: 22px; }
    .t-lead { font-size: var(--t-l); }
  }
}`;
