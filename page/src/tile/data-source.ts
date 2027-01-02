// What a tile's frame (WidgetFrame.tsx) reads and writes through: data.ts on a signed-in person's
// pages, a class of a few lines on those for visitors.

import type { PeopleState, QueryAnswer, QueryParam, TileMark, TileWriter } from '../server/index.ts';
import type { NowLineInput } from '../shared/index.ts';
import { t } from '../i18n/index.ts';

export interface DataEntry {
  data: unknown;
  updatedAt: string | null;
  /** Who changed it last; null for a script, an agent, or nobody this viewer may be told. */
  by?: TileWriter | null;
}

/**
 * A write based on an older version: the hub answered 409 `changed` with the data that is stored now,
 * for `board.update` to try again on.
 */
export class ChangedError extends Error {
  readonly current: DataEntry;

  constructor(message: string, current: DataEntry) {
    super(message);
    this.current = current;
  }
}

/** A write that a later one of the same tile holds too: only the later one is sent. */
export class ReplacedError extends Error {
  constructor() {
    super(t('A newer change replaced this one.'));
  }
}

/** What a tile's frame says with a write (putData). */
export interface WriteHow {
  /** The write of the same frame, as putData returned it, whose data this one was made of and holds too. */
  after?: Promise<string>;
  /** Hears `true` once the write waits because the hub cannot be reached, `false` once it is sent again. */
  waits?: (waiting: boolean) => void;
}

/**
 * What changed of a tile that knows its people, for its open frames: all of it
 * (`people` null once it no longer knows them here), or one key's marks.
 */
export type PeopleChange = { kind: 'all'; people: PeopleState | null } | { kind: 'key'; key: string; marks: TileMark[] };

/** The person's own mark under `key`, set or cleared; `all`, everyone's (the owner). */
export type MarkChange = { key: string; value: unknown } | { key: string; keys?: string[]; clear: 'mine' | 'all' };

/** What a mark change answered: the key's marks, and for several keys each one's. */
export interface MarkAnswer {
  marks: TileMark[];
  keys?: Record<string, TileMark[]>;
}

/** Where a widget frame gets its data from: the board client, or a public page. */
export interface DataSource {
  ensureData(key: string): Promise<DataEntry>;
  /** A frame of the tile loads, and will ask for its data: the source may read it meanwhile. */
  expectData?(key: string): void;
  subscribeData(key: string, listener: (entry: DataEntry) => void): () => void;
  /**
   * One of the widget's named queries, asked on the hub's path for where the widget is shown. Rejects
   * with a HubError that carries the hub's code.
   */
  query?(key: string, name: string, params: QueryParam[]): Promise<QueryAnswer>;
  /**
   * Has one of the tile's actions done, and gives what its script printed. Rejects with a HubError that carries the hub's
   * code. Only the board client has it, and it takes the person's own tiles alone.
   */
  run?(key: string, action: string, input: Record<string, QueryParam>): Promise<unknown>;
  /**
   * Calls `fn(true)` each time the runner of the widget's workspace is connected again after it was
   * not, and `fn(false)` each time it goes away, where this page knows it (the account's own page,
   * for its own widgets). Null where it does not (another person's widget, a page, a public link): a
   * frame that was given an answer with `stale: true` then asks again on its own clock.
   */
  whenWorkspaceBack?(key: string, fn: (online: boolean) => void): (() => void) | null;
  /**
   * The people and marks of a tile that knows its people, for the person looking; null where it does
   * not (any refusal). Only the board client has these: a page and a public link never ask.
   */
  ensurePeople?(key: string): Promise<PeopleState | null>;
  subscribePeople?(key: string, listener: (change: PeopleChange) => void): () => void;
  /** Sets or clears a mark for the person looking; the key's marks after it, or a HubError. */
  mark?(key: string, change: MarkChange): Promise<MarkAnswer>;
  /**
   * Takes a tile's lines for Now (checked by nowLinesOf). Only the board client has it, and it takes
   * the lines of the tiles on the person's board alone, their own and those shared with them.
   */
  setNowLines?(key: string, lines: readonly NowLineInput[]): void;
  /**
   * Whether anybody hears what the tile says for Now while nobody looks at it here: then its page takes
   * turns out of view (frames-in-view.ts). Asked anew before each turn; only the board client has it.
   */
  heardUnseen?(key: string): boolean;
  /** A write of a frame that is gone by now was refused: the person is told outside the tile. */
  changeLost?(key: string, error: unknown): void;
}
