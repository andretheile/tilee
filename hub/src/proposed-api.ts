// New contents for a tile that wait for the person's yes (store.ts keeps them). What comes from
// a file, a picture, a mail or a page is never written by the assistant: it proposes, and only a press
// of the person puts it into the tile.
//
//   POST /api/workspace/runs/:run/propose   { widget, base, from, data }: the whole new contents, made
//                                           from the version `base` (null while the tile has none), and
//                                           what they came from (bin/board data propose)
//   GET  /api/proposed                      { proposed }: how each stands, the newest first
//   GET  /api/proposed/:id                  { proposed, data }: one that waits, for "Look"
//   POST /api/proposed/:id/take             "Take it over": the person's own write of it, with `base`
//   POST /api/proposed/:id/undo             puts back what was there before: { otherVersion? }
//   POST /api/proposed/:id/close            { answer }: `no`, or `again` when the person asked the
//                                           assistant to read it once more
//
// The first is for the run of an assistant, with its own token (rules/run-paths.ts): in a chat for every
// tile its person may change, a routine's for the person's own tiles alone. It needs no other yes, also
// for a tile that is shared, since nothing is written. Never the builder, a script, a check or an app.
// All others are a session's (auth.ts): no token and no app learns of a proposal, and nobody a tile is
// shared with does.
//
// What the person reads of a proposal is what the hub found when it compared the two contents, never
// what the assistant said of it. It holds only for the version it was compared with, so a proposal can
// be taken over only while the tile is at that version: later it is `changed`, and has to be made again.
// Taking it over is a write as any other (data-write.ts): the right to change the tile is asked at that
// moment, it is recorded as the person's own change, and it can be undone.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { CONTROL_OR_INVISIBLE } from '@tilee/rules/text';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { tileIn } from './account-ids.ts';
import { writerOfRequest, type Env } from './auth.ts';
import { ownWrite, putBack } from './contents-api.ts';
import type { HubContext } from './context.ts';
import { dataVersionOf, editorsWrite, notShared, rightNow, writeValue, type DataWrite } from './data-write.ts';
import { apiError, bodyMax, MAX_DATA_BYTES, readBody, readCapped } from './http.ts';
import { noticesChanged } from './notice-events.ts';
import type { RunProposer } from './chat.ts';
import type { NewProposal, ProposedRecord } from './store.ts';
import { sharedWidget } from './shares.ts';
import { parseWidgetRef, PROPOSED_FROM_MAX, UNSURE_SHOWN, WIDGET_NAME_PATTERN, type DataChanges, type ProposedContents, type ProposedLookResponse, type ProposedResponse } from './shared/types.ts';

const MAX_BODY_BYTES = 1024;
/** The contents, and room for what else a proposal says. */
const MAX_PROPOSAL_BYTES = MAX_DATA_BYTES + 16 * 1024;

const proposeSchema = z.strictObject(
  {
    widget: z.string({ error: 'widget is the name of a tile, or @owner/name' }).max(200),
    base: z.union([z.string().max(40), z.null()], { error: 'base is the updatedAt of the data the new contents were made from, or null for a tile without any' }),
    from: z.string({ error: 'from says what the contents came from, such as the name of a file' }).max(1000),
    data: z.unknown(),
  },
  { error: 'expected { "widget", "base", "from", "data" } and nothing else' },
);
const undoSchema = z.strictObject({ otherVersion: z.boolean({ error: 'otherVersion must be true or false' }).optional() });
const closeSchema = z.strictObject({ answer: z.enum(['no', 'again'], { error: 'answer is "no" or "again"' }) });

const INVISIBLE_RUNS = new RegExp(`(?:${CONTROL_OR_INVISIBLE.source}|[\\s\\u061c\\u2066-\\u2069\\ufeff\\p{Cs}])+`, 'gu');

/** What a proposal came from as it is kept: one line without characters that do not show, cut to PROPOSED_FROM_MAX; '' when nothing is left. */
export function sourceLine(text: string): string {
  const line = [...text.slice(0, 1000).replace(INVISIBLE_RUNS, ' ').trim()];
  return line.length <= PROPOSED_FROM_MAX ? line.join('') : `${line.slice(0, PROPOSED_FROM_MAX - 1).join('').trimEnd()}…`;
}

/** Whether a proposal's tile is at another version than the one it was made from, or reads data of another form. */
const movedOn = (made: Pick<ProposedRecord, 'base' | 'dataVersion'>, updatedAt: string | null, dataVersion: number | null): boolean =>
  made.base !== updatedAt || (made.dataVersion !== null && dataVersion !== null && made.dataVersion !== dataVersion);

/**
 * The proposals of `user` as they stand now, for the page and the notices. One for a tile that somebody
 * shared and shares no longer, or only to view, is not kept: its contents were made from theirs.
 */
export async function proposedTo(ctx: HubContext, user: string): Promise<ProposedContents[]> {
  /** Per tile, its version if the person may still change it: asked once for all its proposals. */
  const tiles = new Map<string, Promise<{ updatedAt: string | null; dataVersion: number | null } | null>>();
  const tileNow = async (tile: string): Promise<{ updatedAt: string | null; dataVersion: number | null } | null> => {
    const ref = tileIn(ctx.server?.db, tile);
    const may = ref ? (await sharedWidget(ctx, user, ref.owner, ref.name))?.access === 'edit' : await ctx.boards.widgetExists(user, tile);
    if (!may) return null;
    const [owner, name] = ref ? [ref.owner, ref.name] : [user, tile];
    return { updatedAt: (await ctx.store.get(owner, name))?.updatedAt ?? null, dataVersion: await dataVersionOf(ctx, owner, name, ref ? 'published' : 'draft') };
  };
  return Promise.all(
    (await ctx.store.proposed(user)).map(async (made): Promise<ProposedContents> => {
      const { id, tile, at, from, run, conversation, routine, changes, read } = made;
      const unsure = read?.unsure && { names: read.unsure.names.slice(0, UNSURE_SHOWN), count: read.unsure.count };
      const facts = { id, tile, at, from, run, conversation, ...(routine ? { routine } : {}), changes, ...(unsure ? { unsure } : {}), ...(read ? { reader: true as const } : {}) };
      if (made.state !== 'open' && made.state !== 'taken') return { ...facts, state: made.state };
      const asked = tiles.get(tile) ?? tileNow(tile);
      tiles.set(tile, asked);
      const now = await asked;
      if (made.state === 'taken') {
        return { ...facts, state: 'taken', ...(now && made.taken?.earlier != null && now.updatedAt === made.taken.at ? { undo: true as const } : {}) };
      }
      if (!now) {
        if (parseWidgetRef(tile)) await ctx.store.answerProposed(user, id, 'gone');
        return { ...facts, state: 'gone', changes: null };
      }
      return { ...facts, state: movedOn(made, now.updatedAt, now.dataVersion) ? 'changed' : 'open' };
    }),
  );
}

/** The person's open pages, and their devices, hear that a proposal came or was answered. */
function proposedMoved(ctx: HubContext, user: string): void {
  ctx.bus.publish(user, { event: 'proposed', data: {} });
  noticesChanged(ctx.bus, user);
}

/** The write of `tile` that the request's account may make now, or the refusal. */
async function proposedWrite(ctx: HubContext, c: Context<Env>, tile: string): Promise<Omit<DataWrite, 'writer' | 'base'> | Response> {
  const ref = tileIn(ctx.server?.db, tile);
  let write: Omit<DataWrite, 'writer' | 'base'>;
  if (ref) {
    const editors = await editorsWrite(ctx, c, ref.owner, ref.name);
    if (!editors) return notShared(c);
    write = editors;
  } else {
    if (!WIDGET_NAME_PATTERN.test(tile)) return apiError(c, 400, 'invalid_widget_name', 'widget is the name of a tile, or @owner/name');
    if (!(await ctx.boards.widgetExists(c.get('user'), tile))) return apiError(c, 404, 'unknown_widget', `there is no widget "${tile}" on your board`);
    write = ownWrite(ctx, c, tile);
  }
  return (await rightNow(ctx, write)) ?? write;
}

const tooLarge = (c: Context) => apiError(c, 413, 'payload_too_large', 'data must be at most 1 MB of JSON');

/** What is proposed for a tile: the whole new contents, made from the version `base`, and from what. */
export interface Proposal extends Pick<NewProposal, 'base' | 'from' | 'read'> {
  widget: string;
  data: unknown;
}
/** Who proposes: a run, or a reader the page started. `room` false: nothing is proposed. */
interface Proposer extends Pick<NewProposal, 'run' | 'routine' | 'conversation'> {
  room?: () => boolean;
}

/** Keeps new contents for one of the account's tiles, for the person to take over, and tells the pages; or the refusal. */
export async function proposeContents(ctx: HubContext, c: Context<Env>, by: Proposer, { widget, base, data, read, ...made }: Proposal): Promise<{ id: number; changes: DataChanges | null; replaced: number } | Response> {
  const user = c.get('user');
  if (data === undefined) return apiError(c, 400, 'invalid_body', 'data is the whole new contents of the tile');
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json, 'utf8') > MAX_DATA_BYTES) return tooLarge(c);
  const from = sourceLine(made.from);
  if (from === '') return apiError(c, 400, 'invalid_body', 'from says what the contents came from, such as the name of a file');
  const write = await proposedWrite(ctx, c, widget);
  if (write instanceof Response) return write;
  const ref = parseWidgetRef(widget);
  if (!ref) {
    const { widgets } = await ctx.boards.load(user, 'draft');
    if (Object.hasOwn(widgets, widget) && !hasOwnPage(widgets[widget]!.manifest)) return apiError(c, 409, 'no_contents', `"${widget}" shows a page and has no data of its own`);
  }
  const dataVersion = await dataVersionOf(ctx, write.owner, write.widget, ref ? 'published' : 'draft');
  const current = await ctx.store.get(write.owner, write.widget);
  if (base !== (current?.updatedAt ?? null)) return apiError(c, 409, 'changed', 'the tile changed since the version the new contents were made from; read it again');
  if (by.room && !by.room()) return apiError(c, 409, 'too_many', 'this run proposed changes for as many tiles as one answer can show');
  const kept = await ctx.store.propose(user, { tile: widget, base, from, run: by.run, routine: by.routine, conversation: by.conversation, dataVersion, read, json, before: current?.json ?? null });
  if (!kept) return apiError(c, 409, 'nothing_changes', 'the tile holds exactly this already');
  proposedMoved(ctx, user);
  return kept;
}

/** The same in the name of a run: the card stands under its answer, and one that has no room for one more proposes nothing. */
export async function proposeInRun(ctx: HubContext, c: Context<Env>, { run, channel, routine, conversation }: { run: string } & RunProposer, proposal: Proposal): Promise<Response> {
  const user = c.get('user');
  const { chat } = ctx.server!;
  const kept = await proposeContents(ctx, c, { run, routine, conversation, room: () => chat.roomForProposal(user, run, proposal.widget) }, proposal);
  if (kept instanceof Response) return kept;
  chat.proposedContents(user, run, { id: kept.id, tile: proposal.widget });
  return c.json({ ...kept, channel }, 201);
}

/** `workspaceWriteRate` counts what a run proposes with its writes of data (api.ts). */
export function registerProposedRoutes(app: Hono<Env>, ctx: HubContext, workspaceWriteRate: (c: Context<Env>) => Response | null): void {
  if (!ctx.server) return;
  const server = ctx.server;
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');
  const notKept = (c: Context) => apiError(c, 404, 'not_kept', 'this proposed change is no longer kept');
  const answered = (c: Context) => apiError(c, 409, 'answered', 'this proposed change was answered already');

  const tellPages = (user: string): void => proposedMoved(ctx, user);
  const writeOf = (c: Context<Env>, tile: string) => proposedWrite(ctx, c, tile);

  app.post('/api/workspace/runs/:run/propose', async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', 'contents are proposed by the run of an assistant, with its run token');
    const user = c.get('user');
    const made = c.req.param('run') === run.id ? server.chat.proposer(user, run.id) : null;
    if (!made) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const tooMany = workspaceWriteRate(c);
    if (tooMany) return tooMany;
    const text = await readCapped(c.req.raw, MAX_PROPOSAL_BYTES);
    if (text === null) return tooLarge(c);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const parsed = proposeSchema.safeParse(raw);
    if (!parsed.success) return apiError(c, 400, 'invalid_body', parsed.error.issues[0]?.message ?? 'invalid body');
    const { widget, base, from, data } = parsed.data;
    if (parseWidgetRef(widget) && made.routine !== null) return apiError(c, 403, 'own_tiles_only', "a routine proposes changes of the user's own tiles only");
    return proposeInRun(ctx, c, { run: run.id, ...made }, { widget, base, from, data, read: null });
  });

  app.get('/api/proposed', async (c) => c.json({ proposed: await proposedTo(ctx, c.get('user')) } satisfies ProposedResponse));

  /** The proposal a request names as it is kept, or the refusal. */
  const named = async (c: Context<Env>): Promise<NonNullable<Awaited<ReturnType<typeof ctx.store.proposedContents>>> | Response> => {
    const id = c.req.param('id') ?? '';
    return (/^\d{1,15}$/.test(id) ? await ctx.store.proposedContents(c.get('user'), Number(id)) : null) ?? notKept(c);
  };

  app.get('/api/proposed/:id', async (c) => {
    const made = await named(c);
    if (made instanceof Response) return made;
    if (made.json === null) return answered(c);
    const proposed = (await proposedTo(ctx, c.get('user'))).find((one) => one.id === made.id);
    if (!proposed || (proposed.state !== 'open' && proposed.state !== 'changed')) return notKept(c);
    return c.json({ proposed, data: JSON.parse(made.json) as unknown } satisfies ProposedLookResponse);
  });

  app.post('/api/proposed/:id/take', limit, async (c) => {
    const made = await named(c);
    if (made instanceof Response) return made;
    if (made.json === null) return answered(c);
    const user = c.get('user');
    const write = await writeOf(c, made.tile);
    if (write instanceof Response) return write;
    if (movedOn(made, made.base, await dataVersionOf(ctx, write.owner, write.widget, write.snapshot?.view ?? 'draft'))) {
      return apiError(c, 409, 'changed', 'the tile changed since this was proposed');
    }
    // Answered elsewhere meanwhile, it is not written any more.
    if ((await ctx.store.proposedContents(user, made.id))?.state !== 'open') return answered(c);
    const written = await writeValue(ctx, c, { ...write, writer: { ...writerOfRequest(c), alone: true }, base: made.base }, JSON.parse(made.json) as unknown);
    if (written instanceof Response) return written;
    await ctx.store.answerProposed(user, made.id, { taken: { at: written.answer.updatedAt, earlier: written.replaced } });
    tellPages(user);
    return c.json({ proposed: await proposedTo(ctx, user) } satisfies ProposedResponse);
  });

  app.post('/api/proposed/:id/undo', limit, async (c) => {
    const body = await readBody(c, undoSchema);
    if (body instanceof Response) return body;
    const made = await named(c);
    if (made instanceof Response) return made;
    if (made.state !== 'taken' || !made.taken || made.taken.earlier === null) return notKept(c);
    const write = await writeOf(c, made.tile);
    if (write instanceof Response) return write;
    const put = await putBack(ctx, c, { ...write, base: made.taken.at }, made.taken.earlier, body.otherVersion === true);
    if (!put.ok) return put;
    const user = c.get('user');
    await ctx.store.answerProposed(user, made.id, 'back');
    tellPages(user);
    return c.json({ proposed: await proposedTo(ctx, user) } satisfies ProposedResponse);
  });

  app.post('/api/proposed/:id/close', limit, async (c) => {
    const body = await readBody(c, closeSchema);
    if (body instanceof Response) return body;
    const made = await named(c);
    if (made instanceof Response) return made;
    const user = c.get('user');
    if (!(await ctx.store.answerProposed(user, made.id, body.answer))) return answered(c);
    tellPages(user);
    return c.json({ proposed: await proposedTo(ctx, user) } satisfies ProposedResponse);
  });
}
