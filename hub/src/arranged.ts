// The board's order for one day: what the routine that arranges the board sent with
// `PUT /api/workspace/runs/:run/arrange` (arrange-api.ts), kept as a text of the person's Today
// (store.ts, TodayTexts), so that it needs no commit and never touches board.json.
//
// One per person: the day it is for (a date in the account's time zone, UTC while it has none),
// how many orders were sent that day (at most ARRANGE_WRITES_PER_DAY), and the order while there is
// one, with the run, the routine and its title then, and when. One of another day is no order, and the
// next day's takes its place. The order is dropped at once (its day's count stays) when the person asks
// (`DELETE /api/arranged`), and when the arranging routine loses its mark, is switched off or is
// removed (routines.ts calls `ended`). Only the owner's own working board shows it (api.ts).

import { localDate } from '@tilee/rules/wall-clock';
import { changeToday } from './now.ts';
import { ARRANGE_WRITES_PER_DAY, type ArrangedShown } from './shared/types.ts';
import type { DataStore, TodayTexts } from './store.ts';

interface Stored {
  day: string;
  writes: number;
  order: { entries: string[]; run: string; routine: { id: string; title: string }; at: string } | null;
}

type ArrangeOutcome = { ok: true; arranged: ArrangedShown; writesLeft: number } | { ok: false };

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

  /** What is stored while it is today's; null for another day. */
  #todays(user: string, text: string | null): Stored | null {
    const stored = text === null ? null : (JSON.parse(text) as Stored);
    return stored?.day === this.today(user) ? stored : null;
  }

  /** Today's order, or null. */
  shown(user: string, today: TodayTexts): ArrangedShown | null {
    const order = this.#todays(user, today.order)?.order;
    return order ? { order: order.entries, routine: order.routine.title, at: order.at } : null;
  }

  /** How many more orders may be sent today. */
  writesLeft(user: string, today: TodayTexts): number {
    return Math.max(0, ARRANGE_WRITES_PER_DAY - (this.#todays(user, today.order)?.writes ?? 0));
  }

  /** Keeps `order` as today's, counted among today's writes; refused once today has had ARRANGE_WRITES_PER_DAY. */
  set(user: string, order: readonly string[], run: string, { id, title }: { id: string; title: string }): Promise<ArrangeOutcome> {
    return changeToday<ArrangeOutcome>(this.#store, user, { kind: 'order', widget: '' }, (was) => {
      const writes = this.#todays(user, was)?.writes ?? 0;
      if (writes >= ARRANGE_WRITES_PER_DAY) return { is: was, answer: { ok: false } };
      const at = new Date(this.#now()).toISOString();
      const entries = [...order];
      const stored: Stored = { day: this.today(user), writes: writes + 1, order: { entries, run, routine: { id, title }, at } };
      return { is: JSON.stringify(stored), answer: { ok: true, arranged: { order: entries, routine: title, at }, writesLeft: ARRANGE_WRITES_PER_DAY - writes - 1 } };
    });
  }

  /** Drops today's order, keeping the day's count; returns whether there was one. */
  drop(user: string): Promise<boolean> {
    return changeToday(this.#store, user, { kind: 'order', widget: '' }, (was) => {
      const stored = this.#todays(user, was);
      return stored?.order ? { is: JSON.stringify({ ...stored, order: null } satisfies Stored), answer: true } : { is: was, answer: false };
    });
  }
}
