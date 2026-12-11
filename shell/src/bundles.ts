// Pure layout transformations for Main & Sub Tiles (bundling per topic).
// Keeps hierarchy strictly 1 level deep (Main Tile -> Sub-Tiles) and preserves non-overlapping grids.

import { GROUP_TITLE_MAX, normalizePinnedEntry, type PinnedEntry, type SubTileEntry, type SubTileMode } from '@tilee/hub/shared';
import { firstFree } from './layout.ts';

function toSub(entry: PinnedEntry): SubTileEntry {
  return { widget: entry.widget, x: entry.x, y: entry.y, w: entry.w, h: entry.h };
}

/**
 * Moves a top-level tile (`sourceWidget`) into another main tile (`targetWidget`) as a sub-tile,
 * placed at the first free spot in the target's sub-grid. Refuses if `sourceWidget` already owns
 * sub-tiles (hierarchy is strictly 1 level deep) or equals `targetWidget`.
 */
export function bundleInto(layout: readonly PinnedEntry[], sourceWidget: string, targetWidget: string): PinnedEntry[] {
  if (sourceWidget === targetWidget) return [...layout];
  const source = layout.find((e) => e.widget === sourceWidget);
  const target = layout.find((e) => e.widget === targetWidget);
  if (!source || !target || (source.subTiles && source.subTiles.length > 0)) return [...layout];

  return layout
    .filter((e) => e.widget !== sourceWidget)
    .map((entry) => {
      if (entry.widget !== targetWidget) return entry;
      const existing = entry.subTiles ?? [];
      const spot = firstFree(existing, { w: source.w, h: source.h });
      return normalizePinnedEntry({
        ...entry,
        subTiles: [...existing, { widget: source.widget, ...spot }],
        subMode: entry.subMode ?? 'drill',
      });
    });
}

/**
 * Moves a sub-tile (`subWidget`) out of `parentWidget` and places it back onto the main board at
 * the first free spot.
 */
export function unbundleFrom(layout: readonly PinnedEntry[], parentWidget: string, subWidget: string): PinnedEntry[] {
  const parent = layout.find((e) => e.widget === parentWidget);
  const sub = parent?.subTiles?.find((s) => s.widget === subWidget);
  if (!parent || !sub) return [...layout];

  // With its last sub-tile a main tile loses its title and way of showing too (normalizePinnedEntry).
  const updated = layout.map((entry) =>
    entry.widget !== parentWidget ? entry : normalizePinnedEntry({ ...entry, subTiles: (entry.subTiles ?? []).filter((s) => s.widget !== subWidget) }),
  );

  const spot = firstFree(updated, { w: sub.w, h: sub.h });
  return [...updated, { widget: sub.widget, ...spot }];
}

/** Replaces the sub-tiles grid of `parentWidget` (used by drag/resize/remove inside a sub-board). */
export function updateSubTiles(layout: readonly PinnedEntry[], parentWidget: string, nextSubTiles: readonly PinnedEntry[]): PinnedEntry[] {
  return layout.map((entry) => (entry.widget !== parentWidget ? entry : normalizePinnedEntry({ ...entry, subTiles: nextSubTiles.map(toSub) })));
}

/** Adds an unpinned widget directly into `parentWidget`'s sub-tiles at the first free spot. */
export function addSubTile(layout: readonly PinnedEntry[], parentWidget: string, widget: string, size: { w: number; h: number }): PinnedEntry[] {
  return layout.map((entry) => {
    if (entry.widget !== parentWidget) return entry;
    const existing = entry.subTiles ?? [];
    if (existing.some((s) => s.widget === widget) || entry.widget === widget) return entry;
    const spot = firstFree(existing, size);
    return normalizePinnedEntry({
      ...entry,
      subTiles: [...existing, { widget, ...spot }],
      subMode: entry.subMode ?? 'drill',
    });
  });
}

/** Switches how `parentWidget` presents its sub-tiles (`'drill'` sub-board vs `'tabs'` in-place). */
export function setGroupSubMode(layout: readonly PinnedEntry[], parentWidget: string, mode: SubTileMode): PinnedEntry[] {
  return layout.map((entry) => (entry.widget === parentWidget ? normalizePinnedEntry({ ...entry, subMode: mode }) : entry));
}

/** Sets or clears a topic bundle's custom label (`groupTitle`). */
export function setGroupTitle(layout: readonly PinnedEntry[], parentWidget: string, groupTitle: string | null): PinnedEntry[] {
  const cleaned = groupTitle?.trim().slice(0, GROUP_TITLE_MAX) ?? '';
  return layout.map((entry) => {
    if (entry.widget !== parentWidget) return entry;
    const next: PinnedEntry = { ...entry };
    if (cleaned) next.groupTitle = cleaned;
    else delete next.groupTitle;
    return normalizePinnedEntry(next);
  });
}

/**
 * The layout without the tile of `widget`, wherever it is. A main tile's
 * sub-tiles stay on the board: each becomes a tile of its own at the first free spot, in the order
 * of their own grid, and `released` names them, so that what is said can say how many.
 * A sub-tile is taken out of its main tile alone.
 */
export function withoutTile(layout: readonly PinnedEntry[], widget: string): { layout: PinnedEntry[]; released: string[] } {
  const entry = layout.find((e) => e.widget === widget);
  let next: PinnedEntry[] = layout
    .filter((e) => e.widget !== widget)
    .map((e) => (e.subTiles?.some((s) => s.widget === widget) ? normalizePinnedEntry({ ...e, subTiles: e.subTiles.filter((s) => s.widget !== widget) }) : e));
  const released: string[] = [];
  for (const sub of [...(entry?.subTiles ?? [])].sort((a, b) => a.y - b.y || a.x - b.x)) {
    next = [...next, { widget: sub.widget, ...firstFree(next, { w: sub.w, h: sub.h }) }];
    released.push(sub.widget);
  }
  return { layout: next, released };
}
