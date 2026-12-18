// The board's order for one day: what the routine that arranges the board sent with
// `PUT /api/workspace/runs/:run/arrange` (arrange-api.ts), kept in the person's data.sqlite beside
// Today (store.ts, board_arranged), so that it needs no commit and never touches board.json.
//
// One row per person: the day it is for (a date in the account's time zone, UTC while it has none),
// how many orders were sent that day (at most ARRANGE_WRITES_PER_DAY), and the order while there is
// one, with the run, the routine and its title then, and when. A row of another day is no order: it is
// deleted when it is met. The order is dropped at once (its day's count stays) when the person asks
// (`DELETE /api/arranged`), and when the arranging routine loses its mark, is switched off or is
// removed (routines.ts calls `ended`). Only the owner's own working board shows it (api.ts).

import { localDate } from '@tilee/rules/wall-clock';
import { ARRANGE_WRITES_PER_DAY, type ArrangedShown } from './shared/types.ts';
import type { DataStore, StoredArranged } from './store.ts';

interface ArrangedOptions {
  store: DataStore;
  /** The account's time zone, UTC while it has none. */
  timezone: (user: string) => string;
  now?: () => number;
}

export class ArrangedBoards {
  readonly #store: DataStore;
  readonly #timezone: (user: string) => string;
  readonly #now: () => number;

  constructor(options: ArrangedOptions) {
    this.#store = options.store;
    this.#timezone = options.timezone;
    this.#now = options.now ?? Date.now;
  }

  /** Today's date in the account's time zone. */
  today(user: string): string {
    return localDate(this.#now(), this.#timezone(user));
  }

  /** The stored row while it is today's; one of another day is deleted. */
  #row(user: string): StoredArranged | null {
    const row = this.#store.getArranged(user);
    if (!row) return null;
    if (row.day === this.today(user)) return row;
    this.#store.setArranged(user, null);
    return null;
  }

  /** Today's order, or null. */
  shown(user: string): ArrangedShown | null {
    const order = this.#row(user)?.order;
    if (!order) return null;
    let keys: unknown;
    try {
      keys = JSON.parse(order.entries);
    } catch {
      keys = null;
    }
    if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) return null;
    return { order: keys as string[], routine: order.routineTitle, at: order.at };
  }

  /** How many more orders may be sent today. */
  writesLeft(user: string): number {
    return Math.max(0, ARRANGE_WRITES_PER_DAY - (this.#row(user)?.writes ?? 0));
  }

  /** Keeps `order` as today's, counted among today's writes; refused once today has had ARRANGE_WRITES_PER_DAY. */
  set(user: string, order: readonly string[], run: string, routine: { id: string; title: string }): { ok: true; arranged: ArrangedShown; writesLeft: number } | { ok: false } {
    const row = this.#row(user);
    const writes = row?.writes ?? 0;
    if (writes >= ARRANGE_WRITES_PER_DAY) return { ok: false };
    const at = new Date(this.#now()).toISOString();
    this.#store.setArranged(user, { day: this.today(user), writes: writes + 1, order: { entries: JSON.stringify(order), run, routineId: routine.id, routineTitle: routine.title, at } });
    return { ok: true, arranged: { order: [...order], routine: routine.title, at }, writesLeft: ARRANGE_WRITES_PER_DAY - writes - 1 };
  }

  /** Drops today's order, keeping the day's count; returns whether there was one. */
  drop(user: string): boolean {
    const row = this.#row(user);
    if (!row?.order) return false;
    this.#store.setArranged(user, { day: row.day, writes: row.writes, order: null });
    return true;
  }
}
