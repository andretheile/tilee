// What other people changed in a tile since a person last looked at it: the quiet line under a tile's
// title, "Mira added 3 things" (shell/src/components/TileNews.tsx).
//
// `tile_looks` keeps, per person and tile, when they last looked, and whether they want to be told. A
// person gets a row for a tile when their board first shows it (its owner: when somebody else may change
// it), so nothing from before they had it is ever news. When they looked is told to nobody, not to the
// tile's owner either. "Looked" is the page's word (tile-news-api.ts): the tile was opened, changed, or in
// view for some seconds; never on a wall, where whoever looks is not the account.
//
// What changed is read from the summaries kept with a tile's earlier contents (earlier-data.ts), never
// from the contents. What counts is what other people did, themselves or through an assistant in a chat
// or an app of theirs; not a script, a push, a routine or a builder, which nobody did just now.
//
// Privacy. The answer says how many things, never which: what somebody deleted is in the summaries, and
// only the tile's owner may read it, in its history. Who it was follows the rule of `board.by` (people.ts,
// writerOf): whoever the tile may not name is "Someone", and so is everyone to a person who sees the tile
// through its owner's page alone.

import type { DatabaseSync } from 'node:sqlite';
import type { DataChanges } from '@tilee/rules/data-changes';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import type { HubContext, ServerParts } from './context.ts';
import type { ChangeSince, EarlierRecord } from './earlier-data.ts';
import { writerOf } from './people.ts';
import { asUser, namesTold } from './sharing.ts';
import { parseWidgetRef, widgetRef, type ContentsWriterKind, type TileNews, type WidgetInfo } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

/** At most this many people are named; whoever else changed something is "and others". */
const NAMES_MAX = 2;

/** Who changes a tile as a person does, or has it done for them in that moment. */
const PEOPLE: ReadonlySet<ContentsWriterKind> = new Set(['person', 'assistant', 'app']);

type Did = TileNews['did'];
const KINDS = ['added', 'removed', 'ticked', 'unticked', 'changed'] as const satisfies readonly Did[];

interface LookRow {
  owner_id: string;
  widget: string;
  looked_at: string;
  quiet: number;
}

interface TileNewsOptions {
  db: DatabaseSync;
  context: HubContext;
  now?: () => number;
}

export class TileNewsHub {
  readonly #db: DatabaseSync;
  readonly #ctx: HubContext;
  readonly #now: () => number;

  constructor({ db, context, now = Date.now }: TileNewsOptions) {
    this.#db = db;
    this.#ctx = context;
    this.#now = now;
  }

  get #server(): ServerParts {
    return this.#ctx.server!;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  /**
   * Says on each tile of `person`'s board that others may change whether they want to be told of it and,
   * for a page that begins a visit (`visit`), what others changed since they last looked. A tile their
   * board shows for the first time begins here. `widgets` are the board's tiles as this request may show
   * them, other people's included.
   */
  addTo(person: string, widgets: Record<string, WidgetInfo>, visit: boolean): void {
    const editable = this.#server.sharing.editedByOthers(person);
    const tiles = Object.entries(widgets).flatMap(([key, info]) => {
      if (!hasOwnPage(info.manifest)) return [];
      const ref = parseWidgetRef(key);
      // What changes on another server is not told as news: only the tile as it is comes from there.
      if (ref ? !info.shared || info.shared.server : !editable.has(key)) return [];
      return [{ info, owner: ref?.owner ?? person, widget: ref?.name ?? key, named: ref ? namesTold(info.shared!.via) : true }];
    });
    if (tiles.length === 0) return;
    const rows = new Map(
      (this.#db.prepare('SELECT owner_id, widget, looked_at, quiet FROM tile_looks WHERE person_id = ?').all(person) as unknown as LookRow[]).map((row) => [widgetRef(row.owner_id, row.widget), row]),
    );
    this.#begin(person, tiles.filter(({ owner, widget }) => !rows.has(widgetRef(owner, widget))));
    for (const { info, owner, widget, named } of tiles) {
      const row = rows.get(widgetRef(owner, widget));
      const on = row?.quiet !== 1;
      const line = visit && on && row ? this.#line(person, owner, widget, named, row.looked_at) : null;
      info.news = line ? { on, line } : { on };
    }
  }

  /** From now on what others change in these tiles is news to `person`; only in tiles that are still theirs to see. */
  #begin(person: string, tiles: readonly { owner: string; widget: string }[]): void {
    if (tiles.length === 0) return;
    transaction(this.#db, () => {
      const insert = this.#db.prepare('INSERT OR IGNORE INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES (?, ?, ?, ?)');
      const at = this.#iso();
      for (const { owner, widget } of tiles) if (this.#has(person, owner, widget)) insert.run(person, owner, widget, at);
    });
  }

  /** Whether the tile can have news for `person`: their own while somebody else may change it, another's while it is shared with them. */
  #has(person: string, owner: string, widget: string): boolean {
    const { sharing } = this.#server;
    return person === owner ? sharing.editedByOthers(owner).has(widget) : sharing.admission(asUser(person), owner, widget) !== null;
  }

  #line(person: string, owner: string, widget: string, named: boolean, since: string): TileNews | null {
    const others = ({ kind, by, other }: EarlierRecord['writer']): boolean => {
      if (!PEOPLE.has(kind)) return false;
      if (person === owner) return other;
      if (!other) return true;
      // Somebody the hub may not name. A press of `person`'s own never gets here, as it counts as a look
      // (data-write.ts); what an assistant or an app did could be their own.
      if (by === null) return kind === 'person';
      return by !== person;
    };
    const { changes, gone } = this.#ctx.store.changesSince(owner, widget, since, others);
    if (gone) return { by: [], others: false, did: 'changed', n: null };
    if (changes.length === 0) return null;
    const told = changes.map(({ by }) => (named ? writerOf(this.#ctx, owner, widget, by).tell : null));
    const names = [...new Map(told.flatMap((who) => (who ? [[who.id, who.name] as const] : []))).values()];
    return { by: names.slice(0, NAMES_MAX), others: names.length > NAMES_MAX || told.includes(null), ...done(changes) };
  }

  /**
   * `person` looked at these tiles (as their board names them), at `at` or now. A tile that is not
   * theirs to see, or that they have no row for, is passed over.
   */
  looked(person: string, tiles: readonly string[], at?: string): void {
    const now = this.#iso();
    // A write's own time can be a moment ahead of the clock (store.ts).
    const time = at !== undefined && at > now ? at : now;
    const update = this.#db.prepare('UPDATE tile_looks SET looked_at = ? WHERE person_id = ? AND owner_id = ? AND widget = ? AND looked_at < ?');
    const all = tiles.map((tile) => parseWidgetRef(tile) ?? { owner: person, name: tile });
    transaction(this.#db, () => {
      for (const { owner, name } of all) update.run(time, person, owner, name, time);
    });
  }

  /** The person's own switch for a tile. Switched on again, it begins anew. False when the tile has no news for them. */
  setOn(person: string, tile: string, on: boolean): boolean {
    const { owner, name } = parseWidgetRef(tile) ?? { owner: person, name: tile };
    return transaction(this.#db, () => {
      if (!this.#has(person, owner, name)) return false;
      this.#db
        .prepare(
          `INSERT INTO tile_looks (person_id, owner_id, widget, looked_at, quiet) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (person_id, owner_id, widget) DO UPDATE SET looked_at = CASE WHEN quiet = excluded.quiet THEN looked_at ELSE excluded.looked_at END, quiet = excluded.quiet`,
        )
        .run(person, owner, name, this.#iso(), Number(!on));
      return true;
    });
  }

  /**
   * After `owner`'s shares may have changed: what is kept of anybody a tile is no longer shared with goes,
   * so that a share given again begins anew, and so does the owner's own where nobody else may change the
   * tile. Where somebody may now, the owner's begins.
   */
  settle(owner: string): void {
    const { sharing } = this.#server;
    const editable = sharing.editedByOthers(owner);
    transaction(this.#db, () => {
      const rows = this.#db.prepare('SELECT person_id, widget FROM tile_looks WHERE owner_id = ?').all(owner) as { person_id: string; widget: string }[];
      const viewers = new Map<string, { users: ReadonlySet<string>; all: boolean }>();
      const drop = this.#db.prepare('DELETE FROM tile_looks WHERE person_id = ? AND owner_id = ? AND widget = ?');
      for (const { person_id: person, widget } of rows) {
        let who = viewers.get(widget);
        if (!who) {
          const { users, instance } = sharing.viewers(owner, widget);
          viewers.set(widget, (who = { users: new Set(users), all: instance }));
        }
        if (person === owner ? !editable.has(widget) : !who.all && !who.users.has(person)) drop.run(person, owner, widget);
      }
      const begin = this.#db.prepare('INSERT OR IGNORE INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES (?, ?, ?, ?)');
      const at = this.#iso();
      for (const widget of editable) begin.run(owner, owner, widget, at);
    });
  }
}

/** What all of these changes did together, and to how many things; no number where one of them has none. */
function done(changes: readonly ChangeSince[]): Pick<TileNews, 'did' | 'n'> {
  const kinds = new Set<Did>();
  let n = 0;
  for (const { changes: one } of changes) {
    const count = one ? things(one, kinds) : 0;
    if (count === 0) return { did: 'changed', n: null };
    n += count;
  }
  const [only] = kinds;
  return { did: only !== undefined && kinds.size === 1 ? only : 'changed', n };
}

function things({ lists }: DataChanges, kinds: Set<Did>): number {
  let n = 0;
  for (const list of lists) {
    for (const kind of KINDS) {
      const count = list[kind]?.count ?? 0;
      if (count > 0) kinds.add(kind);
      n += count;
    }
  }
  return n;
}
