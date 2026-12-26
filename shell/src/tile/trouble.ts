// What went wrong in a tile's page while it ran here: the notices say it to the person, and the hub keeps it for whoever
// builds the tile.

import { held } from '../parts/held.ts';
import { askLeaving } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { around } from './around.ts';

/** It stopped (its document failed), or its script threw. */
export interface TileTrouble {
  stopped: boolean;
  message: string;
}

/** The tiles of this page that stopped or ran into an error, with why. */
export const troubles = held<Readonly<Record<string, TileTrouble>>>({});

/** A tile of this page stopped or ran into an error, or is well again (null). */
export function noteTrouble(tile: string, trouble: TileTrouble | null): void {
  const { [tile]: known, ...others } = troubles.get();
  if (known?.stopped === trouble?.stopped && known?.message === trouble?.message) return;
  troubles.set(trouble === null ? others : { ...others, [tile]: trouble });
}

const MOST = 5;
const WINDOW_MS = 30_000;
const reports = new Map<string, number[]>();

/** Tells the hub of an error in a tile's script, a few per tile at most. */
export function reportError(tile: string, message: string, stack: string): void {
  // Errors of someone else's tile are theirs to see, not this person's builder's.
  if (parseWidgetRef(tile)) return;
  const now = Date.now();
  const recent = (reports.get(tile) ?? []).filter((at) => now - at < WINDOW_MS);
  if (recent.length >= MOST) return;
  reports.set(tile, [...recent, now]);
  const board = around().board();
  const view = board?.mode === 'server' ? board.view : undefined;
  void askLeaving('POST /api/widget-errors', { body: { widget: tile, message, stack, ...(view && { view }) } });
}
