// The way out for events: what happens on this server, for a monitoring program that its operator runs
// beside it (docs/events.md). Which events there are and what may stand in one is the Rust part's
// (native.ts, crates/events), which keeps them for a week and refuses what is not on its list.
//
// It exists only with EVENTS_TOKEN_FILE. They are read at `GET /events` of the listener for Prometheus
// (metrics.ts), never on the page's or the widgets' origin.

import fs from 'node:fs';
import path from 'node:path';
import { native, type EventFields, type EventPage, type Events, type SharedWith } from './native.ts';
import { repeat, type Repeated } from './repeat.ts';
import type { SharingCode } from './sharing.ts';

const EVENTS_FILE = 'events.sqlite';
/** What waits in memory is written down this often. */
const KEEP_EVERY_MS = 1000;
/** What anybody can cause as often as they like is told together this often, with its number. */
const COUNT_FOR_MS = 60_000;
/** Where a reader goes on: an event's id. */
const LAST = /^\d{1,18}$/;

/** What a change in a tile's record of shares means for who has it; nothing for a change of what they may do with it. */
const SHARES: Readonly<Partial<Record<SharingCode, readonly ['tile.shared' | 'tile.unshared', SharedWith | 'all']>>> = {
  'share.person_shared': ['tile.shared', 'person'],
  'share.person_shared_edit': ['tile.shared', 'person'],
  'share.person_stopped': ['tile.unshared', 'person'],
  'share.person_left': ['tile.unshared', 'person'],
  'share.list_shared': ['tile.shared', 'list'],
  'share.list_shared_edit': ['tile.shared', 'list'],
  'share.list_stopped': ['tile.unshared', 'list'],
  'share.list_deleted': ['tile.unshared', 'list'],
  'share.people_ended_lists': ['tile.unshared', 'list'],
  'share.instance_shared': ['tile.shared', 'everyone'],
  'share.instance_shared_edit': ['tile.shared', 'everyone'],
  'share.instance_stopped': ['tile.unshared', 'everyone'],
  'share.people_ended_instance': ['tile.unshared', 'everyone'],
  'share.page_on': ['tile.shared', 'page'],
  'share.page_off': ['tile.unshared', 'page'],
  'share.people_ended_page': ['tile.unshared', 'page'],
  'share.link_created': ['tile.shared', 'link'],
  'share.link_replaced': ['tile.shared', 'link'],
  'share.link_revoked': ['tile.unshared', 'link'],
  'share.unpublished': ['tile.unshared', 'all'],
};

export interface EventsOutOptions {
  log: (line: string) => void;
  /** Tests shorten it. */
  countForMs?: number;
}

export class EventsOut {
  readonly #events: Events;
  readonly #log: (line: string) => void;
  #keeping: Repeated | null = null;

  constructor(dataDir: string, { log, countForMs = COUNT_FOR_MS }: EventsOutOptions) {
    this.#events = native.Events.open(path.join(dataDir, EVENTS_FILE), countForMs);
    this.#log = log;
  }

  start(): void {
    this.#keeping = repeat({ name: 'events.keep', everyMs: KEEP_EVERY_MS, work: () => this.#events.keep(false), log: this.#log });
  }

  /** Something happened. An account is named by its id. Never throws: what the event is about goes on whatever becomes of it. */
  tell<K extends keyof EventFields>(kind: K, fields: EventFields[K]): void {
    try {
      this.#events.tell(kind, fields);
    } catch (error) {
      this.#log(`events.not-told: ${(error as Error).message}`);
    }
  }

  /** A line of an account's record of shares. */
  shareChanged(account: string, change: SharingCode): void {
    const share = SHARES[change];
    if (!share) return;
    const [kind, shared] = share;
    if (kind === 'tile.unshared') this.tell(kind, { account, with: shared });
    else if (shared !== 'all') this.tell(kind, { account, with: shared });
  }

  /** The events after the last one a reader had, or null for a `last` that is none. */
  after(last: string | null): Promise<EventPage> | null {
    if (last === null) return this.#events.after(null);
    return LAST.test(last) ? this.#events.after(last) : null;
  }

  async close(): Promise<void> {
    this.#keeping?.close();
    await this.#events.keep(true).catch((error: unknown) => this.#log(`events.keep-failed: ${(error as Error).message}`));
  }
}

/** What accounts are called in the events, for `hub admin event-account`; null on a server that never kept any. */
export function readEvents(dataDir: string): Pick<Events, 'account'> | null {
  const file = path.join(dataDir, EVENTS_FILE);
  return fs.existsSync(file) ? native.Events.open(file, COUNT_FOR_MS) : null;
}
