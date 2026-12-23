// Every write of a widget's data that a request asks for goes through writeData(): the
// owner's own, with a session, the workspace token or a run token (api.ts), an
// editor's (sharing-api.ts), and a push (push-api.ts). A new path that writes data uses it too, so
// that it cannot forget what every write needs:
//
// - The right, checked before the body is read and again right before the write, with nothing awaited
//   between the check and the call: the store writes in the order it is asked (store.ts). A body can
//   take up to 30 seconds to arrive (the HTTP server's limit, hub.ts); a right that ended meanwhile (a share reduced to view, a push address
//   revoked, a run that ended, a session that was signed out) writes nothing.
// - The size (1 MB of JSON, read no further than that), the JSON itself, the version it is based on
//   (`base`), and the owner's storage (413 `storage_full`).
// - What a run changed, for the line under its answer (chat.ts, wroteContents).
// - Who is recorded as the one who changed it, and everyone who sees the widget hearing of it.
// - What the data was before, kept so that the change can be undone (earlier-data.ts).
//
// writeValue() is the same for a write that has no body: the hub changes the data for somebody who
// pressed something, such as putting earlier contents back (contents-api.ts) or taking proposed ones over
// (proposed-api.ts). writeWithout() is what both do in the end, and needs no request at all: its
// refusals are data, for a write that answers none (item-write.ts).

import type { Context } from 'hono';
import { refOf } from './account-ids.ts';
import { authEnded, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import type { DataWriter } from './earlier-data.ts';
import { apiError, changedAnswer, MAX_DATA_BYTES, readCapped } from './http.ts';
import { dataBody, dataChanged, sharedWidget, sharedWidgetNow } from './shares.ts';
import { writerOf } from './people.ts';
import { type BoardView, type DataBy, type PutDataResponse } from './shared/types.ts';
import type { RunChanges, StoredData, WriteResult } from './store.ts';

/** A write as every one of them needs it. `R` is what a right that no longer holds says. */
export interface ValueWrite<R> {
  /** Whose widget it is. */
  owner: string;
  widget: string;
  /** Who is recorded as the one who changed it: a person's id, or null for a script, an agent or a push. */
  by: string | null;
  /** What writes (auth.ts, writerOfRequest), and what it puts back when it does (contents-api.ts); `alone` for a write that is a change of its own (proposed-api.ts). */
  writer: Pick<DataWriter, 'kind' | 'run' | 'alone'> & { putBack?: { storedAt: string; dataVersion: number | null } };
  /** The `updatedAt` the write is based on; undefined replaces whatever is there. */
  base?: string | null;
  /**
   * The writer's right: null while it holds, otherwise why not (for a request, the answer to send).
   * Asked before the body is read and again right before the write, in the same step: it must not wait
   * for anything.
   */
  right(): R | null;
  /**
   * The snapshot `right` reads, if any: held in the hub's memory for each check, and read from disk
   * again first when it fell out of the cache while the body arrived, so that an eviction never
   * turns into a refusal.
   */
  snapshot?: { user: string; view: BoardView };
}

export interface DataWrite extends ValueWrite<Response> {
  /** Whether whoever gets a 409 `changed` may be told who changed the data. */
  named: boolean;
  /** What a write beyond the owner's storage says to this writer. */
  full(usage: { used: number; limit: number }): string;
  /** Messages of a path that may not repeat what it was sent (a push). */
  tooLarge?: string;
  notJson?: (error: Error) => string;
}

/** How much a limit of bytes is, for people: "200 MB", "1.5 MB". */
export function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 || Number.isInteger(mb) ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** What the owner, or the owner's agent, is told when their data has reached the limit. */
export function ownerFull({ limit }: { used: number; limit: number }): string {
  return (
    `your widgets' data has reached the ${megabytes(limit)} this server keeps for you, so this change was not saved. ` +
    'Remove widgets you no longer use (their data is deleted 7 days after they leave the workspace), or keep less data in them; ' +
    'the administrator can raise the limit (DATA_LIMIT_MB)'
  );
}

/**
 * A write of a widget somebody shares with the user of the request, as every path of an editor needs
 * it: only while the share says `edit`, recorded as the editor's own change. Null when no such widget is
 * shared with them.
 */
export async function editorsWrite(ctx: HubContext, c: Context<Env>, owner: string, widget: string): Promise<Omit<DataWrite, 'writer' | 'base'> | null> {
  const editor = c.get('user');
  const target = await sharedWidget(ctx, editor, owner, widget);
  if (!target) return null;
  return {
    owner: target.ownerId,
    widget: target.name,
    by: editor,
    named: target.named,
    // The person's right to change it, at the moment it is asked.
    right: () => {
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      const now = sharedWidgetNow(ctx, editor, owner, widget);
      if (!now) return notShared(c);
      return now.access === 'edit' ? null : apiError(c, 403, 'read_only', `${now.owner.name} shares this widget with you to view, not to change`);
    },
    snapshot: { user: target.ownerId, view: 'published' },
    full: ({ limit }) => `${target.owner.name}'s widgets have reached the ${megabytes(limit)} this server keeps for them, so this change was not saved; ${target.owner.name} has to make room first`,
  };
}

/** One answer for every reason: not shared, no such user or widget, not published, your own. */
export const notShared = (c: Context): Response => apiError(c, 404, 'not_found', 'this widget is not shared with you');

/** The `dataVersion` of a tile as `view` has it, or the other view when it is not there; null when it is in neither. */
export async function dataVersionOf(ctx: HubContext, owner: string, widget: string, view: BoardView): Promise<number | null> {
  for (const one of [view, view === 'draft' ? 'published' : 'draft'] as const) {
    const widgets = (await ctx.boards.load(owner, one)).widgets;
    if (Object.hasOwn(widgets, widget)) return widgets[widget]!.manifest.dataVersion;
  }
  return null;
}

/** The snapshot the right reads, held in memory until what this returns is called. */
const holdFor = async (ctx: HubContext, write: Pick<ValueWrite<unknown>, 'snapshot'>): Promise<() => void> =>
  write.snapshot && ctx.server ? ctx.server.snapshots.hold(write.snapshot.user, write.snapshot.view) : () => {};

/** The writer's right as it is now, asked with its snapshot at hand: null while it holds. */
export async function rightNow<R>(ctx: HubContext, write: Pick<ValueWrite<R>, 'snapshot' | 'right'>): Promise<R | null> {
  const release = await holdFor(ctx, write);
  try {
    return write.right();
  } finally {
    release();
  }
}

/** What a write that was stored says to who asked for it, and the earlier contents that hold what it replaced. */
interface Stored {
  answer: PutDataResponse;
  replaced: number | null;
}

/**
 * Reads the body and writes it as the widget's data, if the right still holds then. Returns the
 * answer to send for a refusal, or what was stored.
 */
export async function writeData(ctx: HubContext, c: Context, write: DataWrite): Promise<Response | Stored> {
  const early = await rightNow(ctx, write);
  if (early) return early;
  const text = await readCapped(c.req.raw, MAX_DATA_BYTES);
  if (text === null) return apiError(c, 413, 'payload_too_large', write.tooLarge ?? 'data must be at most 1 MB of JSON');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return apiError(c, 400, 'invalid_json', write.notJson ? write.notJson(error as Error) : `the body must be JSON: ${(error as Error).message}`);
  }
  return store(ctx, c, write, data, JSON.stringify(data));
}

/**
 * Writes `data` as the widget's data without a request's body: the same right, size, base and storage
 * as a body has, and the same news to everyone who sees the widget.
 */
export async function writeValue(ctx: HubContext, c: Context, write: DataWrite, data: unknown): Promise<Response | Stored> {
  return store(ctx, c, write, data, JSON.stringify(data));
}

async function store(ctx: HubContext, c: Context, write: DataWrite, data: unknown, json: string): Promise<Response | Stored> {
  const written = await writeWithout(ctx, write, data, json);
  if (written.ok) {
    // A run's answer says what it changed, but not where a tile that knows its people may not name them.
    const { run } = write.writer;
    if (run !== null && ctx.server) {
      const user = c.get('user') as string;
      const own = write.owner === user;
      if (own || written.stored !== null) ctx.server.chat.wroteContents(user, run, own ? write.widget : refOf(ctx.server.db, write.owner, write.widget), written.changed);
    }
    return { answer: { updatedAt: written.updatedAt, by: written.by }, replaced: written.replaced };
  }
  switch (written.reason) {
    case 'too_large':
      return apiError(c, 413, 'payload_too_large', write.tooLarge ?? 'data must be at most 1 MB of JSON');
    case 'refused':
      return written.refusal;
    case 'changed':
      return changedAnswer(c, dataBody(ctx, written.current, write.named, { owner: write.owner, widget: write.widget }));
    case 'full':
      return apiError(c, 413, 'storage_full', write.full(written));
  }
}

/**
 * `stored`: who is recorded with it, a person's id; null for nobody, or somebody the tile may not name.
 * `replaced` and `changed` as the store says them (WriteResult).
 */
export type Written<R> =
  | { ok: true; updatedAt: string; by: DataBy; stored: string | null; replaced: number | null; changed: RunChanges | null }
  | { ok: false; reason: 'too_large' }
  | { ok: false; reason: 'refused'; refusal: R }
  | { ok: false; reason: 'changed'; current: StoredData | null }
  | { ok: false; reason: 'full'; used: number; limit: number };

/**
 * The write itself, without a request: the checks of the right, the size, the version it is based on
 * and the owner's storage, who is recorded, and the news to everyone who sees the widget.
 */
export async function writeWithout<R>(ctx: HubContext, write: ValueWrite<R>, data: unknown, json = JSON.stringify(data)): Promise<Written<R>> {
  if (Buffer.byteLength(json, 'utf8') > MAX_DATA_BYTES) return { ok: false, reason: 'too_large' };
  const { putBack, ...kind } = write.writer;
  const dataVersion = putBack ? putBack.dataVersion : await dataVersionOf(ctx, write.owner, write.widget, write.snapshot?.view ?? 'draft');
  const release = await holdFor(ctx, write);
  let writer: ReturnType<typeof writerOf>;
  let asked: Promise<WriteResult>;
  try {
    // At the moment of the write, after the body arrived. Nothing is awaited from here to the write.
    const refusal = write.right();
    if (refusal !== null) return { ok: false, reason: 'refused', refusal };
    // A person a tile that knows its people may not name is stored as
    // nobody, at the moment of the write, so that nothing later (the switch off, leaving the list, a
    // later yes) can name them for it. Decided once more after the body arrived, with the write, while
    // the snapshot the right reads is held.
    writer = writerOf(ctx, write.owner, write.widget, write.by);
    asked = ctx.store.write(write.owner, write.widget, json, {
      by: writer.store,
      writer: { ...kind, person: write.by, dataVersion, ...(putBack ? { putBack: putBack.storedAt } : {}) },
      base: write.base,
    });
  } finally {
    release();
  }
  const result = await asked;
  if (!result.ok) return result;
  // A person's own change that the hub keeps without their name would be told to them as someone else's:
  // it counts as a look at the tile (tile-news.ts).
  if (ctx.server && write.by !== null && writer.store === null && kind.kind === 'person') ctx.server.tileNews.looked(write.by, [refOf(ctx.server.db, write.owner, write.widget)], result.updatedAt);
  // The owner's pages, viewers of a shared widget and its public page follow along.
  await dataChanged(ctx, write.owner, write.widget, data, result.updatedAt, writer.tell);
  return { ok: true, updatedAt: result.updatedAt, by: writer.tell, stored: writer.store, replaced: result.replaced, changed: result.changed };
}
