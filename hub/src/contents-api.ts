// What a tile's data was before its last changes, and putting it back (earlier-data.ts keeps it).
//
//   GET    /api/widgets/:widget/contents               the earlier contents: when, who, what changed
//   POST   /api/widgets/:widget/contents/:id/restore   puts one back: { base, otherVersion? }
//   POST   /api/widgets/:widget/contents/undo          undoes one run's change: { run, otherVersion? }
//   DELETE /api/widgets/:widget/contents               deletes all of them
//   POST   /api/shared/:owner/:widget/contents/undo    the same undo, for an editor whose own assistant
//                                                      changed a tile shared with them (sharing-api.ts)
//   POST   /api/workspace/runs/:run/undo               "undo that" said to the assistant (bin/board data
//                                                      undo): { widget }, the last change of it
//
// The last is for the run of an assistant in a chat, with its own token: never a routine, the builder, a
// script or an app (rules/run-paths.ts, mcp-rights.ts). It undoes only what the person's own assistant
// changed last, in a chat or by a routine, tells nothing of what a tile held, and has no second yes:
// for contents of another form the person is sent to the tile's history.
//
// All others are a session's (auth.ts): no token, no app and no visitor reaches them. The list is the
// owner's alone: a tile's earlier contents hold what somebody deleted, so nobody it is shared with
// learns of them, and no answer, not even the owner's, carries the contents themselves.
//
// Putting back is a write as any other (data-write.ts), by the person who pressed, and can be undone
// itself. It is refused with 409 `changed` when the tile changed since the version the person was
// looking at, or, for a run's change, when anybody else changed the tile since the run first did.
// Contents of another form than the tile reads now need a second yes: 409 `other_version` until the
// request says `otherVersion: true`.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { tileIn } from './account-ids.ts';
import { authEnded, writerOfRequest, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { dataVersionOf, editorsWrite, notShared, ownerFull, rightNow, writeValue, type DataWrite } from './data-write.ts';
import type { EarlierRecord } from './earlier-data.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { writerOf } from './people.ts';
import { sharedWidget } from './shares.ts';
import { WIDGET_NAME_PATTERN, type ChatMessage, type ContentsWriter, type EarlierContentsResponse, type RunContents } from './shared/types.ts';

const MAX_BODY_BYTES = 16 * 1024;

const otherVersion = z.boolean({ error: 'otherVersion must be true or false' }).optional();
const restoreSchema = z.strictObject({ base: z.string({ error: 'base is the updatedAt of the contents you are looking at' }).max(40), otherVersion });
const undoSchema = z.strictObject({ run: z.string({ error: 'run is the id of the run to undo' }).min(1).max(100), otherVersion });
const undoLastSchema = z.strictObject({ widget: z.string({ error: 'widget is the name of a tile, or @owner/name' }).max(200) });

/**
 * Whether contents may have another form than the tile reads now. Contents from before the hub kept
 * their version can only be older ones, so there is no doubt about them while the tile is at version 1.
 */
function isOtherVersion(kept: number | null, now: number | null): boolean {
  return kept === null ? now !== 1 : now !== null && kept !== now;
}

/** Writes one of the earlier contents back, if the person may and nothing came between. */
export async function putBack(ctx: HubContext, c: Context<Env>, write: Omit<DataWrite, 'writer'>, id: number, secondYes: boolean): Promise<Response> {
  const now = await dataVersionOf(ctx, write.owner, write.widget, write.snapshot?.view ?? 'draft');
  const kept = await ctx.store.earlierContents(write.owner, write.widget, id);
  if (!kept) return apiError(c, 404, 'not_kept', 'these earlier contents are no longer kept');
  if (!secondYes && isOtherVersion(kept.dataVersion, now)) {
    return apiError(c, 409, 'other_version', 'these contents may have another form than the tile reads now, so it may not show them correctly; send "otherVersion": true to put them back all the same');
  }
  const writer = { ...writerOfRequest(c), putBack: { storedAt: kept.storedAt, dataVersion: kept.dataVersion } };
  const written = await writeValue(ctx, c, { ...write, writer }, JSON.parse(kept.json) as unknown);
  return written instanceof Response ? written : c.json(written.answer);
}

/**
 * Undoes what the run named in the body changed in the tile `write` names, for the tile's owner or,
 * where `write.by` is somebody else, for the person whose assistant the run was.
 */
export async function undoRun(ctx: HubContext, c: Context<Env>, write: Omit<DataWrite, 'writer' | 'base'>): Promise<Response> {
  const body = await readBody(c, undoSchema);
  if (body instanceof Response) return body;
  return (await rightNow(ctx, write)) ?? undo(ctx, c, write, body.run, body.otherVersion === true);
}

/** Whose changes of a tile `write` may undo: null for the owner, any run's; else the person's own alone. */
const undoes = (write: Pick<DataWrite, 'by' | 'owner'>): string | null => (write.by === write.owner ? null : write.by);

async function undo(ctx: HubContext, c: Context<Env>, write: Omit<DataWrite, 'writer' | 'base'>, run: string, secondYes: boolean): Promise<Response> {
  const change = await ctx.store.runChange(write.owner, write.widget, run, undoes(write));
  if (!change) return apiError(c, 404, 'not_kept', 'nothing is kept of a change by this run');
  if (!change.undo) return apiError(c, 409, 'changed', 'the tile was changed again since this run changed it');
  return putBack(ctx, c, { ...write, base: change.undo.base }, change.undo.id, secondYes);
}

/**
 * The messages of `user`'s chat with how each change under an answer stands now (RunContents), so that
 * the page offers to undo only what still can be.
 */
export async function withStanding(ctx: HubContext, user: string, messages: readonly ChatMessage[]): Promise<ChatMessage[]> {
  /** Per tile, whether the person may still put something back there: asked once for all messages. */
  const may = new Map<string, Promise<boolean>>();
  const mayChange = (tile: string): Promise<boolean> => {
    const ref = tileIn(ctx.server?.db, tile);
    const answer = may.get(tile) ?? (ref ? sharedWidget(ctx, user, ref.owner, ref.name).then((target) => target?.access === 'edit') : ctx.boards.widgetExists(user, tile));
    may.set(tile, answer);
    return answer;
  };
  const standing = async ({ tile, changes }: RunContents, run: string): Promise<RunContents> => {
    if (!(await mayChange(tile))) return { tile, changes, stands: 'gone' };
    const ref = tileIn(ctx.server?.db, tile);
    const change = await (ref ? ctx.store.runChange(ref.owner, ref.name, run, user) : ctx.store.runChange(user, tile, run, null));
    return { tile, changes, ...(!change ? { stands: 'gone' } : change.back ? { stands: 'back' } : {}) };
  };
  return Promise.all(
    messages.map(async (message) => {
      const { run, contents } = message;
      return run && contents ? { ...message, contents: await Promise.all(contents.map((one) => standing(one, run))) } : message;
    }),
  );
}

/** A write of a tile of the user's own, which the caller has found. */
export const ownWrite = (ctx: HubContext, c: Context<Env>, widget: string): Omit<DataWrite, 'writer' | 'base'> => ({
  owner: c.get('user'),
  widget,
  // As for any write in a browser; local mode records nobody (api.ts).
  by: c.get('auth') === 'session' ? c.get('user') : null,
  named: true,
  right: () => (c.get('stillAuthorized')() ? null : authEnded(ctx, c)),
  full: ownerFull,
});

/** `workspaceWriteRate` counts a run's undo with its other writes of data (api.ts). */
export function registerContentsRoutes(app: Hono<Env>, ctx: HubContext, workspaceWriteRate: (c: Context<Env>) => Response | null): void {
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  /** A tile of the user's own that exists. */
  const ownWidget = async (c: Context<Env>): Promise<string | Response> => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    if (!(await ctx.boards.widgetExists(c.get('user'), name))) return apiError(c, 404, 'unknown_widget', `there is no widget "${name}" on your board`);
    return name;
  };

  app.get('/api/widgets/:widget/contents', async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    const owner = c.get('user');
    const dataVersion = await dataVersionOf(ctx, owner, widget, 'draft');
    const { updatedAt, present, earlier } = await ctx.store.history(owner, widget);
    const told = (writer: EarlierRecord['writer']): ContentsWriter => ({ kind: writer.kind, own: !writer.other, by: writerOf(ctx, owner, widget, writer.by).tell });
    const body: EarlierContentsResponse = {
      widget,
      updatedAt,
      dataVersion,
      present: present && { writer: told(present.writer), replaced: present.replaced },
      earlier: earlier.map((kept) => ({
        ...kept,
        writer: told(kept.writer),
        otherVersion: isOtherVersion(kept.dataVersion, dataVersion),
        change: { ...kept.change, writer: told(kept.change.writer) },
      })),
    };
    return c.json(body);
  });

  app.delete('/api/widgets/:widget/contents', async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    return c.json({ deleted: await ctx.store.dropEarlier(c.get('user'), widget) });
  });

  app.post('/api/widgets/:widget/contents/undo', limit, async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    return undoRun(ctx, c, ownWrite(ctx, c, widget));
  });

  app.post('/api/widgets/:widget/contents/:id/restore', limit, async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    const id = c.req.param('id') ?? '';
    if (!/^\d{1,15}$/.test(id)) return apiError(c, 404, 'not_kept', 'these earlier contents are no longer kept');
    const body = await readBody(c, restoreSchema);
    if (body instanceof Response) return body;
    return putBack(ctx, c, { ...ownWrite(ctx, c, widget), base: body.base }, Number(id), body.otherVersion === true);
  });

  // "Undo that", said to the assistant. A run token reaches its own run only (auth.ts, run-paths.ts).
  app.post('/api/workspace/runs/:run/undo', limit, async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', 'this undo is for the run of an assistant in a chat, with its run token');
    if (c.req.param('run') !== run.id) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const tooMany = workspaceWriteRate(c);
    if (tooMany) return tooMany;
    const body = await readBody(c, undoLastSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const ref = tileIn(ctx.server?.db, body.widget);
    let write: Omit<DataWrite, 'writer' | 'base'>;
    if (ref) {
      const editors = await editorsWrite(ctx, c, ref.owner, ref.name);
      if (!editors) return notShared(c);
      write = editors;
    } else {
      if (!WIDGET_NAME_PATTERN.test(body.widget)) return apiError(c, 400, 'invalid_widget_name', 'widget is the name of a tile, or @owner/name');
      if (!(await ctx.boards.widgetExists(user, body.widget))) return apiError(c, 404, 'unknown_widget', `there is no widget "${body.widget}" on your board`);
      write = ownWrite(ctx, c, body.widget);
    }
    const refused = await rightNow(ctx, write);
    if (refused) return refused;
    // Only what is there now, and only when the person's own assistant wrote it.
    const last = (await ctx.store.history(write.owner, write.widget)).present?.run ?? null;
    if (last === null || !ctx.server?.chat.isAssistantRun(user, last)) {
      return apiError(c, 409, 'not_last', 'the last change of this tile was not made by this assistant, or is not known to be');
    }
    return undo(ctx, c, write, last, false);
  });
}
