// One small change to what is in a tile (rules/item-change.ts), made by the hub for somebody who
// pressed something somewhere else than in the tile: "Done" on a line of Today (now-api.ts). Who asks
// brings the change from the hub's own records, never from a request.
//
// It is that person's own write, as any other (data-write.ts): with their right at the moment of the
// write, the owner's storage, the size, the same news to everyone who sees the tile, and what the tile
// held before kept. It needs no request, so that something that answers none can make it too.
//
// The change is made in the contents as they are then. When somebody else writes in between, it is made
// again in theirs, so two people who press at once never undo each other.

import type { HubContext } from './context.ts';
import { rightNow, writeWithout, type ValueWrite } from './data-write.ts';
import { sharedWidgetNow } from './shares.ts';
import { itemPlace, makeItemChange, samePlace, takeBackItemChange, type ItemChange, type ItemWords, type MadeChange, type PlainValues } from '@tilee/rules/item-change';

/** Whose change it is. */
export interface ItemWriter {
  /** The person whose right counts, and who is recorded as the one who changed the tile. */
  person: string;
  /** What writes (auth.ts, writerOfRequest); a person's own press without a request is `{ kind: 'person', run: null }`. */
  writer: ValueWrite<unknown>['writer'];
  /** For a press that came with a request: whether its sign-in holds, asked at the moment of the write. */
  signedIn?: () => boolean;
}

/** Whose tile it is, and its name. */
export interface ItemTile {
  owner: string;
  widget: string;
}

/** Why a person may not change a tile: signed out or suspended, no longer shared with them (or gone), shared only to look at. */
export type NoRight = 'ended' | 'not_shared' | 'read_only';

/**
 * Why nothing was written: no right to; the item is `gone` or of another form; the change was `made`
 * already; the place held something else than `expect`; the owner's storage or the tile is full; or
 * others kept writing (`busy`).
 */
export type NotChanged = NoRight | 'gone' | 'made' | 'changed' | 'full' | 'too_large' | 'busy';

/** So often the change is made again in newer contents when somebody else wrote in between. */
const TRIES = 8;

/** The person's right to change the tile as it is now: null while they have it. For a shared one the owner's published snapshot must be held. */
export function noRight(ctx: HubContext, person: string, { owner, widget }: ItemTile): NoRight | null {
  if (!ctx.server) return person === owner ? null : 'not_shared';
  if (!ctx.server.accounts.servable(person)) return 'ended';
  if (person === owner) return null;
  const shared = sharedWidgetNow(ctx, person, owner, widget);
  return !shared ? 'not_shared' : shared.access === 'edit' ? null : 'read_only';
}

type Next<T> = { data: unknown; result: T } | NotChanged;

async function write<T>(ctx: HubContext, who: ItemWriter, tile: ItemTile, next: (data: unknown) => Next<T>): Promise<{ ok: true; updatedAt: string; result: T } | { ok: false; reason: NotChanged }> {
  const own = tile.owner === who.person;
  if (own && !(await ctx.boards.widgetExists(tile.owner, tile.widget))) return { ok: false, reason: 'not_shared' };
  const value: ValueWrite<NoRight> = {
    ...tile,
    // As for any write in a browser; local mode records nobody (api.ts).
    by: ctx.server ? who.person : null,
    writer: who.writer,
    right: () => (who.signedIn?.() === false ? 'ended' : noRight(ctx, who.person, tile)),
    ...(own ? {} : { snapshot: { user: tile.owner, view: 'published' as const } }),
  };
  for (let i = 0; i < TRIES; i++) {
    // Before anything is said about the contents.
    const refused = await rightNow(ctx, value);
    if (refused) return { ok: false, reason: refused };
    const stored = ctx.store.get(tile.owner, tile.widget);
    if (!stored) return { ok: false, reason: 'gone' };
    const change = next(JSON.parse(stored.json) as unknown);
    if (typeof change === 'string') return { ok: false, reason: change };
    const written = await writeWithout(ctx, { ...value, base: stored.updatedAt }, change.data);
    if (written.ok) return { ok: true, updatedAt: written.updatedAt, result: change.result };
    if (written.reason === 'refused') return { ok: false, reason: written.refusal ?? 'not_shared' };
    if (written.reason !== 'changed') return { ok: false, reason: written.reason };
  }
  return { ok: false, reason: 'busy' };
}

/**
 * Makes the change for the person. `words` are what the hub fills in; `expect`, what the place must
 * still hold (itemPlace), where the change was agreed on earlier. The answer has what takeBackItem needs.
 */
export async function changeItem(
  ctx: HubContext,
  who: ItemWriter,
  tile: ItemTile,
  change: ItemChange,
  { words, expect }: { words?: ItemWords; expect?: PlainValues } = {},
): Promise<{ ok: true; updatedAt: string; made: MadeChange } | { ok: false; reason: NotChanged }> {
  const written = await write<MadeChange>(ctx, who, tile, (data) => {
    if (expect) {
      const place = itemPlace(data, change);
      if (place && !samePlace(place, expect)) return 'changed';
    }
    const next = makeItemChange(data, change, words);
    return typeof next === 'string' ? next : { data: next.data, result: next.made };
  });
  return written.ok ? { ok: true, updatedAt: written.updatedAt, made: written.result } : written;
}

/** Takes back what changeItem made, and nothing else; `gone` when it no longer stands there as it was left. */
export async function takeBackItem(ctx: HubContext, who: ItemWriter, tile: ItemTile, made: MadeChange): Promise<{ ok: true; updatedAt: string } | { ok: false; reason: NotChanged }> {
  const written = await write<null>(ctx, who, tile, (data) => {
    const next = takeBackItemChange(data, made);
    return next === 'gone' ? next : { data: next.data, result: null };
  });
  return written.ok ? { ok: true, updatedAt: written.updatedAt } : written;
}
