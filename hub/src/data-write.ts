// Every write of a widget's data that a request asks for goes through writeData(): the
// owner's own, with a session, the workspace token or a run token (api.ts), an
// editor's (sharing-api.ts), and a push (push-api.ts). A new path that writes data uses it too, so
// that it cannot forget what every write needs:
//
// - The right, checked before the body is read and again at the moment of the write, inside the
//   store's transaction (store.ts, `allowed`). A body can take up to 30 seconds to arrive (the HTTP
//   server's limit, hub.ts); a right that ended meanwhile (a share reduced to view, a push address
//   revoked, a run that ended, a session that was signed out) writes nothing.
// - The size (1 MB of JSON, read no further than that), the JSON itself, the version it is based on
//   (`base`), and the owner's storage (413 `storage_full`).
// - Who is recorded as the one who changed it, and everyone who sees the widget hearing of it.

import type { Context } from 'hono';
import type { HubContext } from './context.ts';
import { apiError, changedAnswer, MAX_DATA_BYTES, readCapped } from './http.ts';
import { dataBody, dataChanged } from './shares.ts';
import { writerOf } from './people.ts';
import type { BoardView, DataBy } from './shared/types.ts';

interface DataWrite {
  /** Whose widget it is. */
  owner: string;
  widget: string;
  /** Who is recorded as the one who changed it: a person's id, or null for a script, an agent or a push. */
  by: string | null;
  /** The `updatedAt` the write is based on; undefined replaces whatever is there. */
  base?: string | null;
  /** Whether whoever gets a 409 `changed` may be told who changed the data. */
  named: boolean;
  /**
   * The writer's right: null while it holds, otherwise the answer to send. Asked before the body is
   * read and again right before the write. It must not wait for anything: it runs inside the write.
   */
  right(): Response | null;
  /**
   * The snapshot `right` reads, if any: held in the hub's memory for each check, and read from disk
   * again first when it fell out of the cache while the body arrived, so that an eviction never
   * turns into a refusal.
   */
  snapshot?: { user: string; view: BoardView };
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
 * Reads the body and writes it as the widget's data, if the right still holds then. Returns the
 * answer to send for a refusal, or what was stored.
 */
export async function writeData(ctx: HubContext, c: Context, write: DataWrite): Promise<Response | { updatedAt: string; by: DataBy }> {
  const hold = async (): Promise<() => void> =>
    write.snapshot && ctx.server ? ctx.server.snapshots.hold(write.snapshot.user, write.snapshot.view) : () => {};
  let release = await hold();
  let early: Response | null;
  try {
    early = write.right();
  } finally {
    release();
  }
  if (early) return early;
  const text = await readCapped(c.req.raw, MAX_DATA_BYTES);
  if (text === null) return apiError(c, 413, 'payload_too_large', write.tooLarge ?? 'data must be at most 1 MB of JSON');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return apiError(c, 400, 'invalid_json', write.notJson ? write.notJson(error as Error) : `the body must be JSON: ${(error as Error).message}`);
  }
  let refusal: Response | null = null;
  release = await hold();
  let writer: ReturnType<typeof writerOf>;
  let result: ReturnType<typeof ctx.store.write>;
  try {
    // A person a tile that knows its people may not name is stored as
    // nobody, at the moment of the write, so that nothing later (the switch off, leaving the list, a
    // later yes) can name them for it. Decided once more after the body arrived, with the write, while
    // the snapshot the right reads is held.
    writer = writerOf(ctx, write.owner, write.widget, write.by);
    result = ctx.store.write(write.owner, write.widget, JSON.stringify(data), {
      by: writer.store,
      base: write.base,
      // At the moment of the write, after the body arrived.
      allowed: () => (refusal = write.right()) === null,
    });
  } finally {
    release();
  }
  if (!result.ok) {
    switch (result.reason) {
      case 'refused':
        return refusal ?? apiError(c, 403, 'forbidden', 'you may no longer change this data');
      case 'changed':
        return changedAnswer(c, dataBody(ctx, result.current, write.named, { owner: write.owner, widget: write.widget }));
      case 'full':
        return apiError(c, 413, 'storage_full', write.full(result));
    }
  }
  // The owner's pages, viewers of a shared widget and its public page follow along.
  await dataChanged(ctx, write.owner, write.widget, data, result.updatedAt, writer.tell);
  return { updatedAt: result.updatedAt, by: writer.tell };
}
