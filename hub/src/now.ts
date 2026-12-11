// The Now zone as data, in both modes: at most 4 entries per user, each with
// an end, kept in the user's data.sqlite next to the widget data, so a change needs no commit.
//
// `by` and `at` are set here from who made the request, never taken from it. Replacing the list
// keeps `by` and `at` of every entry that stays as it was, so an agent that reads the list, adds
// one entry and writes it back does not take credit for the others.

import type { HubContext } from './context.ts';
import { NOW_BY, type NowBy, type NowEntry, type NowItem } from './shared/types.ts';
import type { DataStore } from './store.ts';

interface NowInput {
  widget: string;
  reason: string;
  until: string;
}

function isItem(value: unknown): value is NowItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.widget === 'string' &&
    typeof v.reason === 'string' &&
    typeof v.until === 'string' &&
    Number.isFinite(Date.parse(v.until)) &&
    typeof v.at === 'string' &&
    (NOW_BY as readonly unknown[]).includes(v.by)
  );
}

export class NowZone {
  readonly #store: DataStore;
  readonly #now: () => number;

  constructor(store: DataStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  /** The stored entries, or null when the user never had Now data. */
  #read(user: string): NowItem[] | null {
    const raw = this.#store.getNow(user);
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isItem) : [];
    } catch {
      return [];
    }
  }

  #write(user: string, entries: readonly NowItem[]): void {
    this.#store.setNow(user, JSON.stringify(entries));
  }

  #live(entries: readonly NowItem[]): NowItem[] {
    const now = this.#now();
    return entries.filter((e) => Date.parse(e.until) > now);
  }

  /** The user's entries without the ones whose `until` has passed (which are dropped for good). */
  list(user: string): NowItem[] {
    const stored = this.#read(user);
    if (stored === null) return [];
    const live = this.#live(stored);
    if (live.length !== stored.length) this.#write(user, live);
    return live;
  }

  /** Replaces the list. Entries that stay exactly as they were keep who set them, and when. */
  replace(user: string, entries: readonly NowInput[], by: NowBy): NowItem[] {
    const before = this.#read(user) ?? [];
    const at = this.#iso();
    const next = this.#live(
      entries.map((entry) => {
        const until = new Date(entry.until).toISOString();
        const same = before.find((b) => b.widget === entry.widget && b.reason === entry.reason && b.until === until);
        return same ?? { widget: entry.widget, reason: entry.reason, until, by, at };
      }),
    );
    this.#write(user, next);
    return next;
  }

  /** Removes the entry of one widget. */
  remove(user: string, widget: string): { entries: NowItem[]; removed: boolean } {
    const before = this.#live(this.#read(user) ?? []);
    const entries = before.filter((e) => e.widget !== widget);
    this.#write(user, entries);
    return { entries, removed: entries.length !== before.length };
  }
}

/** The user's Now zone as `board.now` of the board's answer, with `by`. */
export function boardNow(ctx: HubContext, user: string): NowEntry[] {
  const entries = ctx.nowZone.list(user);
  return entries.map(({ widget, reason, until, by }) => (reason ? { widget, reason, until, by } : { widget, until, by }));
}
