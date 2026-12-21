// What a tile's data was before its last changes, and putting it back (earlier-data.ts keeps it).
//
//   GET    /api/widgets/:widget/contents               the earlier contents: when, who, what changed
//   POST   /api/widgets/:widget/contents/:id/restore   puts one back: { base, otherVersion? }
//   POST   /api/widgets/:widget/contents/undo          undoes one run's change: { run, otherVersion? }
//   DELETE /api/widgets/:widget/contents               deletes all of them
//   POST   /api/shared/:owner/:widget/contents/undo    the same undo, for an editor whose own assistant
//                                                      changed a tile shared with them (sharing-api.ts)
//
// All of them are a session's (auth.ts): no token, no app and no visitor reaches them. The list is the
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
import { authEnded, writerOfRequest, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { dataVersionOf, ownerFull, rightNow, writeValue, type DataWrite } from './data-write.ts';
import type { EarlierRecord } from './earlier-data.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { writerOf } from './people.ts';
import { WIDGET_NAME_PATTERN, type ContentsWriter, type EarlierContentsResponse, type PutDataResponse } from './shared/types.ts';

const MAX_BODY_BYTES = 16 * 1024;

const otherVersion = z.boolean({ error: 'otherVersion must be true or false' }).optional();
const restoreSchema = z.strictObject({ base: z.string({ error: 'base is the updatedAt of the contents you are looking at' }).max(40), otherVersion });
const undoSchema = z.strictObject({ run: z.string({ error: 'run is the id of the run to undo' }).min(1).max(100), otherVersion });

/**
 * Whether contents may have another form than the tile reads now. Contents from before the hub kept
 * their version can only be older ones, so there is no doubt about them while the tile is at version 1.
 */
function isOtherVersion(kept: number | null, now: number | null): boolean {
  return kept === null ? now !== 1 : now !== null && kept !== now;
}

/** Writes one of the earlier contents back, if the person may and nothing came between. */
async function putBack(ctx: HubContext, c: Context<Env>, write: Omit<DataWrite, 'writer'>, id: number, secondYes: boolean): Promise<Response> {
  const now = await dataVersionOf(ctx, write.owner, write.widget, write.snapshot?.view ?? 'draft');
  const kept = ctx.store.earlierContents(write.owner, write.widget, id);
  if (!kept) return apiError(c, 404, 'not_kept', 'these earlier contents are no longer kept');
  if (!secondYes && isOtherVersion(kept.dataVersion, now)) {
    return apiError(c, 409, 'other_version', 'these contents may have another form than the tile reads now, so it may not show them correctly; send "otherVersion": true to put them back all the same');
  }
  const writer = { ...writerOfRequest(c), putBack: { storedAt: kept.storedAt, dataVersion: kept.dataVersion } };
  const written = await writeValue(ctx, c, { ...write, writer }, JSON.parse(kept.json) as unknown);
  return written instanceof Response ? written : c.json(written satisfies PutDataResponse);
}

/**
 * Undoes what the run named in the body changed in the tile `write` names, for the tile's owner or,
 * where `write.by` is somebody else, for the person whose assistant the run was.
 */
export async function undoRun(ctx: HubContext, c: Context<Env>, write: Omit<DataWrite, 'writer' | 'base'>): Promise<Response> {
  const body = await readBody(c, undoSchema);
  if (body instanceof Response) return body;
  const refused = await rightNow(ctx, write);
  if (refused) return refused;
  const before = ctx.store.beforeRun(write.owner, write.widget, body.run, write.by === write.owner ? null : write.by);
  if (before === 'none') return apiError(c, 404, 'not_kept', 'nothing is kept of a change by this run');
  if (before === 'changed') return apiError(c, 409, 'changed', 'the tile was changed again since this run changed it');
  return putBack(ctx, c, { ...write, base: before.base }, before.id, body.otherVersion === true);
}

export function registerContentsRoutes(app: Hono<Env>, ctx: HubContext): void {
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  /** A tile of the user's own that exists. */
  const ownWidget = async (c: Context<Env>): Promise<string | Response> => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    if (!(await ctx.boards.widgetExists(c.get('user'), name))) return apiError(c, 404, 'unknown_widget', `there is no widget "${name}" on your board`);
    return name;
  };

  const ownWrite = (c: Context<Env>, widget: string): Omit<DataWrite, 'writer' | 'base'> => ({
    owner: c.get('user'),
    widget,
    // As for any write in a browser; local mode records nobody (api.ts).
    by: c.get('auth') === 'session' ? c.get('user') : null,
    named: true,
    right: () => (c.get('stillAuthorized')() ? null : authEnded(ctx, c)),
    full: ownerFull,
  });

  app.get('/api/widgets/:widget/contents', async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    const owner = c.get('user');
    const dataVersion = await dataVersionOf(ctx, owner, widget, 'draft');
    const told = (writer: EarlierRecord['writer']): ContentsWriter => ({ kind: writer.kind, own: !writer.other, by: writerOf(ctx, owner, widget, writer.by).tell });
    const body: EarlierContentsResponse = {
      widget,
      updatedAt: ctx.store.get(owner, widget)?.updatedAt ?? null,
      dataVersion,
      earlier: ctx.store.earlier(owner, widget).map((kept) => ({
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
    return c.json({ deleted: ctx.store.dropEarlier(c.get('user'), widget) });
  });

  app.post('/api/widgets/:widget/contents/undo', limit, async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    return undoRun(ctx, c, ownWrite(c, widget));
  });

  app.post('/api/widgets/:widget/contents/:id/restore', limit, async (c) => {
    const widget = await ownWidget(c);
    if (typeof widget !== 'string') return widget;
    const id = c.req.param('id') ?? '';
    if (!/^\d{1,15}$/.test(id)) return apiError(c, 404, 'not_kept', 'these earlier contents are no longer kept');
    const body = await readBody(c, restoreSchema);
    if (body instanceof Response) return body;
    return putBack(ctx, c, { ...ownWrite(c, widget), base: body.base }, Number(id), body.otherVersion === true);
  });
}
