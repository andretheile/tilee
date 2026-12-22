// Publishing into an account from outside.
//
//   GET    /api/sources                       the account's sources (session): never a token
//   POST   /api/sources                       makes one (session): 201 { source, token }, the token this once
//   DELETE /api/sources/:id                   ends one (session); what it published stays
//
//   PUT    /api/publish/widgets/:name         a source's widget       } the source's token alone,
//   PUT    /api/publish/widgets/:name/data    a source's widget's data} before the API's sign-in
//   PUT    /api/publish/sites/:name           a source's site         } check (api.ts)
//
//   GET    /api/workspace/publish/:id         the runner fetches what it was sent (its workspace token)
//   POST   /api/workspace/publish/:id/done    and says whether it took it
//
// What a source can do is decided here and in auth.ts (sourceTokenGuard): the three PUTs, for its own
// account and its own names, and nothing else; every other path and method of both origins answers
// its token 403 before anything else looks at it. A token that does not work (never made,
// ended, or past its last day) is 401 `invalid_token`, one answer for all. A name not among the
// source's is 403 `name_not_allowed`, whether or not the account has something of that name.
//
// The order of a publish, so that a refusal costs nothing more than it must: the limit
// per client address of every public path (public-api.ts), the token, the name, the
// workspace (409 `workspace_offline` when it neither runs nor sleeps), one publish of the name at a
// time (409 `publish_pending`), the limits of a source's hour and an account's day
// (429 `too_many_publishes`, counted from here on), whether the name holds something this source
// did not publish (409 `not_yours`, by what the hub knows of the workspace; the runner looks again in the repository); only then the body,
// read only as far as its limit and checked (400, 413, 422) before the workspace hears of it.
//
// 409 `not_yours` against 404: for a name among its own, a source learns whether it holds something
// that it did not publish. The person chose those names for it, and a source has to be told why its
// publish was refused; for any other name it learns nothing (403 whatever is there). A data publish
// to a name of its own that holds nothing says 404 `not_published`, which is no more than a publish of
// the widget would say by creating it. Its answers name nothing else of the account: never the
// runner's sentence of a refusal (that is for the person, in Settings), only a fixed one per code.

import { CONTROL_OR_BIDI } from '@tilee/rules/text';
import fs from 'node:fs';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import { publishPath } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { dataVersionOf, megabytes } from './data-write.ts';
import { apiError, bodyMax, MAX_DATA_BYTES, readCapped, workspaceOffline } from './http.ts';
import { checkSiteHeader, PUBLISH_WIDGET_BODY_MAX_BYTES, type SiteHeaderCheck, type WidgetFileCheck } from './publish-check.ts';
import type { Arrival, Pending, PublishEnd, PublishKind } from './publish.ts';
import { dataChanged } from './shares.ts';
import {
  PUBLISH_LIMITS,
  SOURCE_ID_PATTERN,
  WIDGET_NAME_PATTERN,
  type MadeSourceResponse,
  type SourcesResponse,
} from './shared/types.ts';
import { SITE_MAX_BYTES, SITES_MAX } from '@tilee/rules/sites';
import { SITE_HEADER_MAX_BYTES } from './sites.ts';
import type { CountedKind, SourceRecord } from './sources.ts';

const CONTROL_OR_BIDI_ALL = new RegExp(CONTROL_OR_BIDI.source, 'g');

/** How long a source's request waits for the workspace to take what it sent; then 202. */
const PUBLISH_WAIT_MS = 60_000;
/** A site's body: at most 16 MB of files and the line that names them. */
export const PUBLISH_SITE_BODY_MAX_BYTES = SITE_MAX_BYTES + SITE_HEADER_MAX_BYTES + 1;

/** The fixed sentence of each refusal of the runner's, for the source; the runner's own is the person's. */
const RUNNER_REFUSALS: Record<string, { status: 401 | 409 | 422 | 500 | 503; sentence: string }> = {
  not_yours: { status: 409, sentence: 'this name holds something this source did not publish; the person decides what to do with it' },
  workspace_changes: { status: 409, sentence: 'this folder has changes in the workspace that are not committed yet; publish again later' },
  too_many_sites: { status: 409, sentence: `an account has at most ${SITES_MAX} sites` },
  invalid: { status: 422, sentence: 'the workspace refused what was sent' },
  failed: { status: 500, sentence: 'the workspace could not take it; publish again later' },
  no_answer: { status: 503, sentence: 'the workspace did not say in time whether it took it; look at the account, or publish again' },
  source_ended: { status: 401, sentence: "the token does not work: its source was ended while the publish was on its way, and nothing of it was kept" },
  not_woken: { status: 503, sentence: 'the workspace could not be woken; publish again later' },
  hub_closing: { status: 503, sentence: 'the hub is restarting; publish again in a minute' },
};

const tokenOf = (c: Context): string | null => {
  const header = c.req.header('authorization');
  if (header === undefined) return null;
  return /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? '';
};

function invalidToken(c: Context): Response {
  return apiError(c, 401, 'invalid_token', "the token does not work: send a source's token as Authorization: Bearer bs_…; a source that was ended, or whose last day is over, has none that works");
}

/** The answer for a publish that ended (the runner's word or the hub's), as the source gets it. */
function endAnswer(c: Context, kind: PublishKind, name: string, end: PublishEnd, data?: string): Response {
  if (end.ok) return c.json({ [kind]: name, commit: end.commit, ...(data ? { data } : {}) });
  const refusal = RUNNER_REFUSALS[end.code] ?? RUNNER_REFUSALS.failed!;
  // A source ended while its publish was on its way answers as a token that does not work.
  const code = end.code === 'source_ended' ? 'invalid_token' : RUNNER_REFUSALS[end.code] ? end.code : 'failed';
  return apiError(c, refusal.status, code, refusal.sentence);
}

export { checkSiteHeader };

/** 503 `busy` with when to try again: nothing of the publish was kept. */
function busy(c: Context, retryAfterMs: number, why: string): Response {
  c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return apiError(c, 503, 'busy', why);
}

const sourceSchema = z.object(
  {
    name: z.string({ error: 'name is required' }).regex(WIDGET_NAME_PATTERN, { error: 'a source name is lowercase letters, digits and hyphens, at most 40 characters' }),
    widgets: z
      .array(z.string().regex(WIDGET_NAME_PATTERN, { error: 'each widget is a widget name: lowercase letters, digits and hyphens, at most 40 characters' }))
      .max(PUBLISH_LIMITS.widgetsPerSource, { error: `at most ${PUBLISH_LIMITS.widgetsPerSource} widgets` })
      .default([]),
    sites: z
      .array(z.string().regex(WIDGET_NAME_PATTERN, { error: 'each site is a site name: lowercase letters, digits and hyphens, at most 40 characters' }))
      .max(PUBLISH_LIMITS.sitesPerSource, { error: `at most ${PUBLISH_LIMITS.sitesPerSource} sites` })
      .default([]),
    place: z.boolean({ error: 'place is true or false' }).default(true),
    ends: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'ends is a day, YYYY-MM-DD, or null' })
      .nullable()
      .default(null),
  },
  { error: 'expected { "name", "widgets", "sites", "place", "ends" }' },
).strict();

/** The bytes a body may have at most, by its kind: what an arrival holds a place for when no length is announced. */
const BODY_MAX = { widget: PUBLISH_WIDGET_BODY_MAX_BYTES, data: MAX_DATA_BYTES, site: PUBLISH_SITE_BODY_MAX_BYTES } as const;

/** What an arrival holds a place for: the body's announced length, never more than its kind's most. */
function reservation(c: Context, kind: keyof typeof BODY_MAX): number {
  // A body that declares no length (sent in chunks) holds its kind's most.
  const declared = declaredLength(c);
  return declared === null ? BODY_MAX[kind] : Math.min(declared, BODY_MAX[kind]);
}

/** The length a body declares (`Content-Length`), or null when it declares none or none that is a number. */
function declaredLength(c: Context): number | null {
  const header = c.req.header('content-length')?.trim();
  return header !== undefined && /^\d{1,15}$/.test(header) ? Number(header) : null;
}

/** The publish paths, before the API's sign-in check (api.ts), with the limit of every public path. */
export function registerPublishIntake(app: Hono<Env>, ctx: HubContext, guard: MiddlewareHandler<Env>): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { sources, publishes } = server;
  const perDay = ctx.config.publishBytesPerDay ?? 100 * 1024 * 1024;
  const usedToday = (user: string) => sources.bytesToday(user) + publishes.arrivingCountedBytes(user);

  app.use('/api/publish/*', guard);
  app.all('/api/publish/*', async (c) => {
    const target = publishPath(c.req.method, c.req.path);
    if (!target) return apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}: a source publishes with PUT on /api/publish/widgets/<name>, /api/publish/widgets/<name>/data or /api/publish/sites/<name>`);
    const token = tokenOf(c);
    const source = token ? sources.byToken(token) : null;
    // Nothing reaches a suspended account from outside.
    if (!source || server.accounts.suspended(source.user)) return invalidToken(c);
    const list = target.kind === 'site' ? source.sites : source.widgets;
    if (!list.includes(target.name)) {
      return apiError(c, 403, 'name_not_allowed', `this source may not publish a ${target.kind === 'site' ? 'site' : 'widget'} of that name; the account's person names what it may publish in Settings, Publishing`);
    }
    const user = source.user;
    if (target.kind === 'data') return publishData(c, source, target.name);
    const kind: PublishKind = target.kind === 'site' ? 'site' : 'widget';
    const counted: CountedKind = kind;

    // The workspace: one that neither runs nor sleeps takes nothing (a 200 and a 202 both need one); one
    // that sleeps is woken for a source's publish at most once in 10 minutes.
    const online = server.triggers.isOnline(user);
    if (!online && !server.sleep.sleeps(user)) return workspaceOffline(c, 'the workspace of this account is not running; publish again once it is');
    const asleep = !online || server.sleep.holds(user);
    if (asleep) {
      const may = server.sleep.publishMayWake(user, false);
      if (may !== true) return busy(c, may.retryAfterMs, 'the workspace of this account sleeps, and a publish wakes it at most once in 10 minutes; publish again later');
    }
    if (publishes.busy(user, kind, target.name)) return apiError(c, 409, 'publish_pending', 'the last publish of this name is still being taken; publish again when it is done');
    // A place for the body before a byte of it is read.
    const arriving = publishes.arrive(user, reservation(c, kind), true);
    if (!arriving.ok) return busy(c, arriving.retryAfterMs, 'the hub takes in as many publishes as it can at once; publish again in a moment');
    const arrival = arriving.arrival;
    let handedOver = false;
    try {
      // The account's day of what sources publish, widgets and sites together, before a byte of this one is read.
      if (usedToday(user) >= perDay) return dayFull(c, sources.bytesOpenInMs(user, perDay));
      const room = sources.take(source, counted);
      if (!room.ok) return tooMany(c, kind, room.retryAfterMs);
      const notYours = kind === 'site' ? await siteNotYours(server, source, target.name) : await widgetNotYours(server, source, target.name);
      if (notYours) return notYours(c);

      const pending = publishes.reserve(source, kind, target.name, '');
      if (!pending) return apiError(c, 409, 'publish_pending', 'the last publish of this name is still being taken; publish again when it is done');
      let stored: Response | null;
      try {
        stored =
          kind === 'site'
            ? await receiveSite(c, server, pending, arrival, () => usedToday(user) > perDay, (bytes) => sources.addBytes(source, bytes))
            : await receiveWidget(c, ctx, server, pending, arrival, () => usedToday(user) > perDay, (bytes) => sources.addBytes(source, bytes));
      } catch (error) {
        publishes.drop(pending);
        throw error;
      }
      if (stored) {
        publishes.drop(pending);
        return stored;
      }
      // The token must still work at the moment the publish goes on.
      if (!sources.holds(source)) {
        publishes.drop(pending);
        return invalidToken(c);
      }
      // A workspace that sleeps is woken quietly for it, at most once in 10 minutes.
      if (!server.triggers.isOnline(user) || server.sleep.holds(user)) {
        const may = server.sleep.publishMayWake(user, true);
        if (may !== true) {
          publishes.drop(pending);
          return busy(c, may.retryAfterMs, 'the workspace of this account sleeps, and a publish wakes it at most once in 10 minutes; publish again later');
        }
      }
      handedOver = true;
      publishes.arrived(arrival);
      sources.note(source, { kind, name: target.name, version: pending.version, outcome: 'waiting', commit: null, message: null });
      ctx.bus.publish(user, { event: 'sources', data: {} });
      publishes.ready(pending, pending.size);
      return deliver(c, server, pending);
    } finally {
      if (!handedOver) publishes.arrived(arrival);
    }
  });

  const tooMany = (c: Context, kind: PublishKind, retryAfterMs: number): Response => {
    c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    const limits =
      kind === 'site'
        ? `${PUBLISH_LIMITS.sitesPerHour} publishes of sites an hour for a source and ${PUBLISH_LIMITS.sitesPerDay} a day for an account`
        : `${PUBLISH_LIMITS.widgetsPerHour} publishes of widgets and their data an hour for a source and ${PUBLISH_LIMITS.widgetsPerDay} a day for an account`;
    return apiError(c, 429, 'too_many_publishes', `at most ${limits}; try again later (Retry-After)`);
  };

  /** The account's day of what sources publish is full; `Retry-After` says when there is room. */
  const dayFull = (c: Context, retryAfterMs: number): Response => {
    c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    return apiError(c, 429, 'day_full', `an account takes at most ${Math.round(perDay / (1024 * 1024))} MB a day of published widgets and sites together; try again later (Retry-After)`);
  };

  /** A widget's data, as a push address takes it, for a widget this source published. */
  const publishData = async (c: Context<Env>, source: SourceRecord, name: string): Promise<Response> => {
    const user = source.user;
    if (publishes.busy(user, 'widget', name)) return apiError(c, 409, 'publish_pending', 'the last publish of this widget is still being taken; publish its data when it is done');
    const declared = declaredLength(c);
    if (declared !== null && declared > MAX_DATA_BYTES) return apiError(c, 413, 'data_too_large', 'data may have at most 1 MB of JSON');
    const arriving = publishes.arrive(user, reservation(c, 'data'));
    if (!arriving.ok) return busy(c, arriving.retryAfterMs, 'the hub takes in as many publishes as it can at once; publish again in a moment');
    try {
      const room = sources.take(source, 'widget');
      if (!room.ok) return tooMany(c, 'widget', room.retryAfterMs);
      // What the latest commit has: a widget whose widget.json says this source published it.
      const mine = (): 'yes' | 'not_yours' | 'none' => {
        const widget = server.snapshots.current(user, 'published')?.snapshot.widgets[name];
        if (!widget) return 'none';
        return widget.manifest.published?.source === source.name ? 'yes' : 'not_yours';
      };
      // Read from disk if the hub does not hold it, and held for the check.
      let release = await server.snapshots.hold(user, 'published');
      let now: ReturnType<typeof mine>;
      try {
        now = mine();
      } finally {
        release();
      }
      if (now === 'not_yours') return apiError(c, 409, 'not_yours', 'this widget was not published by this source; a source publishes the data of its own widgets only');
      if (now === 'none') return apiError(c, 404, 'not_published', 'this source has not published a widget of this name yet: publish the widget first');
      const read = await readWithin(c.req.raw, MAX_DATA_BYTES, server.publishes.bodyMs('data'), new AbortController().signal, arriving.arrival);
      if (read === 'too_large') return apiError(c, 413, 'data_too_large', 'data may have at most 1 MB of JSON');
      if (read === 'late') return apiError(c, 408, 'too_slow', 'the body did not arrive within its time (60 seconds); nothing was stored');
      if (read === 'cut') return apiError(c, 400, 'incomplete', 'the body ended before it was whole; nothing was stored');
      let data: unknown;
      try {
        data = JSON.parse(Buffer.from(read).toString('utf8'));
      } catch {
        return apiError(c, 400, 'invalid_json', "the body must be JSON: the widget's new data");
      }
      let refused: Response | null = null;
      const dataVersion = await dataVersionOf(ctx, user, name, 'published');
      // Held again for the moment of the write: one that fell out of the cache while the body arrived is read again.
      release = await server.snapshots.hold(user, 'published');
      let result: ReturnType<typeof ctx.store.write>;
      try {
        result = ctx.store.write(user, name, JSON.stringify(data), {
          by: null,
          // Another system's data, as a push is.
          writer: { kind: 'push', person: null, run: null, dataVersion },
          // At the moment of the write: the token still works and the widget is still the source's.
          allowed: () => {
            if (!sources.holds(source)) refused = invalidToken(c);
            else if (mine() !== 'yes') refused = apiError(c, 409, 'not_yours', 'this widget was not published by this source; a source publishes the data of its own widgets only');
            return refused === null;
          },
        });
      } finally {
        release();
      }
      if (!result.ok) {
        if (result.reason === 'full') return apiError(c, 413, 'storage_full', `the account's widgets have reached the ${megabytes(result.limit)} this server keeps for them; nothing was stored`);
        return refused ?? apiError(c, 409, 'not_yours', 'this widget was not published by this source');
      }
      await dataChanged(ctx, user, name, data, result.updatedAt, null);
      sources.note(source, { kind: 'data', name, version: null, outcome: 'stored', commit: null, message: null });
      ctx.bus.publish(user, { event: 'sources', data: {} });
      return c.body(null, 204);
    } finally {
      publishes.arrived(arriving.arrival);
    }
  };

  // What a publish's end does at the hub: a widget's data stored, the outcome noted, the page told.
  publishes.onEnded(async (pending, end) => {
    const { source, user } = pending;
    // The hub's own record of whose page it is, by the source's id, at
    // once and while the publish still counts as on its way (the switch waits for it, originPending).
    if (end.ok && pending.kind === 'widget') server.people.noteOrigin(user, pending.name, { kind: 'source', ref: source.id, authorName: source.name, authorId: null });
    let dataOutcome: string | undefined;
    if (end.ok && pending.kind === 'widget' && pending.data) {
      const text = await fs.promises.readFile(publishes.files(pending).data, 'utf8').catch(() => null);
      if (text !== null) {
        // Nothing of a publish is stored once its source was ended.
        const dataVersion = await dataVersionOf(ctx, user, pending.name, 'published');
        const result = ctx.store.write(user, pending.name, text, { by: null, writer: { kind: 'push', person: null, run: null, dataVersion }, allowed: () => !pending.ended && sources.holds(source) });
        if (result.ok) {
          await dataChanged(ctx, user, pending.name, JSON.parse(text) as unknown, result.updatedAt, null);
          dataOutcome = 'stored';
        } else dataOutcome = result.reason === 'full' ? 'storage_full' : 'not_stored';
      }
    }
    const outcome = end.ok ? 'taken' : end.code;
    const message = end.ok ? (dataOutcome === 'storage_full' ? 'the data was not stored: the account\'s storage is full' : null) : end.message;
    sources.note(source, { kind: pending.kind, name: pending.name, version: pending.version, outcome, commit: end.ok ? end.commit : null, message });
    ctx.bus.publish(user, { event: 'sources', data: {} });
    return dataOutcome ? { ...end, data: dataOutcome } : end;
  });
}

/** Whether `name` holds a widget this source did not publish, by the draft and the latest commit the hub has. */
async function widgetNotYours(server: ServerParts, source: SourceRecord, name: string): Promise<((c: Context) => Response) | null> {
  for (const view of ['draft', 'published'] as const) {
    const widget = (await server.snapshots.get(source.user, view))?.snapshot.widgets[name];
    if (widget && widget.manifest.published?.source !== source.name) return notYours;
  }
  return null;
}

/** Whether `name` holds a site this source did not publish, or would be the account's sixth. */
async function siteNotYours(server: ServerParts, source: SourceRecord, name: string): Promise<((c: Context) => Response) | null> {
  const store = server.sites.store;
  let exists = false;
  for (const view of ['draft', 'published'] as const) {
    const index = await store.get(source.user, view, name);
    if (!index) continue;
    exists = true;
    if (index.manifest.from?.source !== source.name) return notYours;
  }
  if (!exists && (await store.names(source.user, 'draft')).length >= SITES_MAX) {
    return (c) => apiError(c, 409, 'too_many_sites', `an account has at most ${SITES_MAX} sites`);
  }
  return null;
}

function notYours(c: Context): Response {
  return apiError(c, 409, 'not_yours', 'this name holds something this source did not publish; a source replaces only what it published itself');
}

/**
 * A body read in pieces, each given to `take` as it comes, within its time from now: `late`
 * when the time ran out, `dropped` when `signal` was aborted (its source was ended), `cut` when the
 * connection went away. The reader is cancelled then.
 */
async function readPieces(request: Request, ms: number, signal: AbortSignal, take: (piece: Uint8Array) => Promise<boolean | void>): Promise<'whole' | 'stopped' | 'late' | 'dropped' | 'cut'> {
  const reader = request.body?.getReader();
  if (!reader) return 'whole';
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
    timer.unref();
  });
  const dropped = new Promise<'dropped'>((resolve) => {
    if (signal.aborted) resolve('dropped');
    signal.addEventListener('abort', () => resolve('dropped'), { once: true });
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late, dropped]);
      if (next === 'late' || next === 'dropped') {
        await reader.cancel().catch(() => {});
        return next;
      }
      if (next.done) return 'whole';
      if ((await take(next.value)) === false) {
        await reader.cancel().catch(() => {});
        return 'stopped';
      }
    }
  } catch {
    await reader.cancel().catch(() => {});
    return 'cut';
  } finally {
    clearTimeout(timer);
  }
}

/** A small body (a widget's data), at most `max` bytes, read within its time; its bytes, or why not. */
async function readWithin(request: Request, max: number, ms: number, signal: AbortSignal, arrival: Arrival): Promise<Uint8Array | 'too_large' | 'late' | 'cut'> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const how = await readPieces(request, ms, signal, (piece) => {
    size += piece.byteLength;
    arrival.received = size;
    if (size > max) return Promise.resolve(false);
    chunks.push(piece);
    return Promise.resolve(true);
  });
  if (how === 'stopped') return 'too_large';
  if (how === 'late') return 'late';
  if (how === 'cut' || how === 'dropped') return 'cut';
  return Buffer.concat(chunks, size);
}

/** What the source is told when its body did not come whole, as the route answers it. */
function notWhole(c: Context, how: 'late' | 'dropped' | 'cut', ms: number, signal?: AbortSignal): Response {
  if (how === 'late') return apiError(c, 408, 'too_slow', `the body did not arrive within its time (${Math.round(ms / 1000)} seconds); nothing was published`);
  // Dropped while it arrived: its source was ended, or the hub stops.
  if (how === 'dropped' && signal?.reason === 'hub_closing') return apiError(c, 503, 'hub_closing', RUNNER_REFUSALS.hub_closing!.sentence);
  if (how === 'dropped') return invalidToken(c);
  return apiError(c, 400, 'incomplete', 'the body ended before it was whole; nothing was published');
}

/**
 * A widget's body: written to disk as it arrives, never more than 8 MB, within its time, then
 * read and checked in a worker, which writes what the workspace fetches beside it; the main loop holds
 * neither the body nor its files.
 */
async function receiveWidget(c: Context<Env>, ctx: HubContext, server: ServerParts, pending: Pending, arrival: Arrival, dayFull: () => boolean, count: (bytes: number) => void): Promise<Response | null> {
  const declared = declaredLength(c);
  if (declared !== null && declared > PUBLISH_WIDGET_BODY_MAX_BYTES) return apiError(c, 413, 'too_large', 'the body of a widget\'s publish has at most 8 MB');
  const files = server.publishes.files(pending);
  const ms = server.publishes.bodyMs('widget');
  const handle = await fs.promises.open(files.part, 'wx', 0o600);
  let size = 0;
  let full = false;
  let how: Awaited<ReturnType<typeof readPieces>>;
  try {
    how = await readPieces(c.req.raw, ms, pending.abort.signal, async (piece) => {
      size += piece.byteLength;
      arrival.received = size;
      // A widget's bytes count toward the account's day as they arrive, as a site's do.
      if (dayFull()) {
        full = true;
        return false;
      }
      if (size > PUBLISH_WIDGET_BODY_MAX_BYTES) return false;
      await handle.write(piece);
      return true;
    });
  } finally {
    await handle.close().catch(() => {});
    count(arrival.received);
    arrival.received = 0;
  }
  try {
    if (full) return apiError(c, 429, 'day_full', 'an account takes at most so many bytes a day of published widgets and sites together; nothing was published');
    if (how === 'stopped') return apiError(c, 413, 'too_large', 'the body of a widget\'s publish has at most 8 MB');
    if (how !== 'whole') return notWhole(c, how, ms, pending.abort.signal);
    const checked = await ctx.workers.run<WidgetFileCheck>('publish', { body: files.part, source: pending.source.name, whole: files.whole, data: files.data });
    if (!checked.ok) return c.json({ error: { code: checked.code, message: checked.message }, ...(checked.problems ? { problems: checked.problems } : {}) }, checked.status);
    pending.version = checked.version;
    pending.data = checked.data;
    pending.size = checked.size;
    return null;
  } finally {
    await fs.promises.rm(files.part, { force: true });
  }
}

/**
 * A site's body, streamed: its first line read and checked as a site (no Markdown file, no unknown
 * field) before anything else is read, then the files' bytes written to disk as they come, never more than
 * the first line said and never all of them held in memory, within its time, and counted
 * toward the account's day as they arrive. A body that ends before its last byte, or
 * goes on past it, is refused and nothing of it stays: the site in the workspace is as it was.
 */
async function receiveSite(c: Context<Env>, server: ServerParts, pending: Pending, arrival: Arrival, dayFull: () => boolean, count: (bytes: number) => void): Promise<Response | null> {
  const declared = declaredLength(c);
  if (declared !== null && declared > PUBLISH_SITE_BODY_MAX_BYTES) return apiError(c, 413, 'site_too_large', 'a site has at most 16 MB');
  const files = server.publishes.files(pending);
  const ms = server.publishes.bodyMs('site');
  let handle: fs.promises.FileHandle | null = null;
  let head = Buffer.alloc(0);
  let checked: SiteHeaderCheck | null = null;
  let received = 0;
  let refusal: Response | null = null;
  let full = false;
  const take = async (piece: Uint8Array): Promise<boolean> => {
    arrival.received += piece.byteLength;
    if (dayFull()) {
      full = true;
      return false;
    }
    let rest: Uint8Array = piece;
    if (!checked) {
      head = Buffer.concat([head, piece]);
      const end = head.subarray(0, SITE_HEADER_MAX_BYTES + 1).indexOf(10);
      if (end < 0) {
        if (head.length > SITE_HEADER_MAX_BYTES) {
          refusal = apiError(c, 400, 'invalid_body', `the first line of the body has at most ${SITE_HEADER_MAX_BYTES} bytes`);
          return false;
        }
        return true;
      }
      const line = checkSiteHeader(head.subarray(0, end), pending.source.name);
      if (!line.ok) {
        refusal = apiError(c, line.status, line.code, line.message);
        return false;
      }
      checked = line;
      pending.version = line.version;
      handle = await fs.promises.open(files.part, 'wx', 0o600);
      await handle.write(`${line.header}\n`);
      rest = head.subarray(end + 1);
      head = Buffer.alloc(0);
    }
    received += rest.byteLength;
    if (received > (checked as { total: number }).total) {
      refusal = apiError(c, 400, 'invalid_body', "more bytes follow the first line than its files' sizes add up to");
      return false;
    }
    if (rest.byteLength > 0) await handle!.write(rest);
    return true;
  };
  let how: Awaited<ReturnType<typeof readPieces>>;
  try {
    how = await readPieces(c.req.raw, ms, pending.abort.signal, take);
  } finally {
    await (handle as fs.promises.FileHandle | null)?.close().catch(() => {});
    count(arrival.received);
    arrival.received = 0;
  }
  const done = checked as SiteHeaderCheck | null;
  const fail = async (answer: Response): Promise<Response> => {
    await fs.promises.rm(files.part, { force: true });
    return answer;
  };
  if (full) return fail(apiError(c, 429, 'day_full', 'an account takes at most so many bytes a day of published widgets and sites together; nothing was published'));
  if (refusal) return fail(refusal);
  if (how !== 'whole' && how !== 'stopped') return fail(notWhole(c, how, ms, pending.abort.signal));
  if (!done || !done.ok) return fail(apiError(c, 400, 'invalid_body', 'the body starts with one line of JSON, then the files\' bytes'));
  if (received < done.total) return fail(apiError(c, 400, 'incomplete', `the body ended after ${received} of the files' ${done.total} bytes; nothing was published`));
  await fs.promises.rename(files.part, files.whole);
  pending.size = Buffer.byteLength(done.header) + 1 + done.total;
  return null;
}

/** The publish goes to the runner now, or once the workspace has woken; the source hears 200 or 202. */
async function deliver(c: Context<Env>, server: ServerParts, pending: Pending): Promise<Response> {
  const user = pending.user;
  const kind = pending.kind;
  if (!server.triggers.isOnline(user) || server.sleep.holds(user)) {
    // A workspace that sleeps, or is getting ready to, is woken for it quietly,
    // and takes it then; a wake that fails drops it (Settings says `not_woken`).
    void server.sleep.awake(user, 'publish').then((awake) => {
      if (awake) server.publishes.dispatch(user);
      else server.publishes.notWoken(user, pending.id);
    });
    return c.json({ [kind]: pending.name, status: 'waking' }, 202);
  }
  const end = await server.publishes.wait(pending.id, PUBLISH_WAIT_MS);
  if (end === null) return c.json({ [kind]: pending.name, status: 'taking' }, 202);
  return endAnswer(c, kind, pending.name, end, (end as { data?: string }).data);
}

/** Settings' sources (session), and the runner's two paths. */
export function registerSourceRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { sources, publishes } = server;
  const changed = (user: string) => ctx.bus.publish(user, { event: 'sources', data: {} });

  app.get('/api/sources', (c) => c.json({ sources: sources.list(c.get('user')), limits: PUBLISH_LIMITS } satisfies SourcesResponse));

  app.post('/api/sources', bodyMax(16 * 1024, 'the body may have at most 16 KB'), async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const parsed = sourceSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
      return apiError(c, 400, 'invalid_body', `${where}${issue?.message ?? 'invalid body'}`);
    }
    const body = parsed.data;
    const widgets = [...new Set(body.widgets)];
    const sites = [...new Set(body.sites)];
    if (widgets.length === 0 && sites.length === 0) return apiError(c, 400, 'invalid_body', 'a source publishes at least one widget or site: name them');
    const user = c.get('user');
    const made = sources.make(user, { name: body.name, widgets, sites, place: body.place, ends: body.ends, by: c.get('actor') || user });
    if (!made.ok) {
      if (made.code === 'source_exists') return apiError(c, 409, 'source_exists', `there is a source "${body.name}" already: end it first, or choose another name`);
      if (made.code === 'too_many_sources') return apiError(c, 409, 'too_many_sources', `an account has at most ${PUBLISH_LIMITS.sourcesPerAccount} sources`);
      return apiError(c, 400, 'invalid_end', 'ends is a day that is still to come, YYYY-MM-DD, or null');
    }
    changed(user);
    return c.json({ source: made.source, token: made.token } satisfies MadeSourceResponse, 201);
  });

  app.delete('/api/sources/:id', (c) => {
    const user = c.get('user');
    const id = c.req.param('id') ?? '';
    if (!SOURCE_ID_PATTERN.test(id) || !sources.end(user, id)) return apiError(c, 404, 'unknown_source', 'there is no such source');
    // What it has on its way ends with it.
    publishes.dropSource(id);
    changed(user);
    return c.json({ ok: true });
  });

  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', "only the workspace's runner fetches and takes a publish");
  const unknown = (c: Context) => apiError(c, 404, 'unknown_publish', 'no publish with this id waits for this workspace');

  app.get('/api/workspace/publish/:id', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const opened = publishes.open(c.get('user'), c.req.param('id') ?? '');
    if (!opened) return unknown(c);
    // Nothing of a source that ended goes to the workspace, however it ended.
    if (!sources.holds(opened.pending.source)) {
      publishes.dropSource(opened.pending.source.id);
      return unknown(c);
    }
    let stream: fs.ReadStream;
    try {
      stream = fs.createReadStream(opened.file);
    } catch {
      return unknown(c);
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream.on('data', (chunk) => controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk)));
        stream.on('end', () => controller.close());
        stream.on('error', (error) => controller.error(error));
      },
      cancel() {
        stream.destroy();
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': opened.pending.kind === 'site' ? 'application/octet-stream' : 'application/json',
        'Content-Length': String(opened.pending.size),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // The runner is about to commit what it was sent; from now on it is taken. 410 `ended` when
  // it is not on its way any more (its source was ended): the runner then commits nothing.
  app.post('/api/workspace/publish/:id/take', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    if (!publishes.take(c.get('user'), c.req.param('id') ?? '', (source) => sources.holds(source))) return apiError(c, 410, 'ended', 'this publish is not on its way any more: its source was ended, or its time ran out; commit nothing of it');
    return c.json({ ok: true });
  });

  const doneSchema = z.object({
    ok: z.boolean({ error: 'ok must be true or false' }),
    code: z.enum(['not_yours', 'workspace_changes', 'too_many_sites', 'invalid', 'failed']).optional(),
    commit: z.string().regex(/^[0-9a-f]{40,64}$/, { error: 'commit is the full sha of the commit made' }).optional(),
    message: z
      .string()
      .optional()
      .transform((s) => (s ?? '').replace(CONTROL_OR_BIDI_ALL, ' ').trim().slice(0, 300)),
  });

  app.post('/api/workspace/publish/:id/done', async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const text = await readCapped(c.req.raw, 16 * 1024);
    if (text === null) return apiError(c, 413, 'too_large', 'at most 16 KB');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const parsed = doneSchema.safeParse(raw);
    if (!parsed.success) return apiError(c, 400, 'invalid_body', 'expected { "ok", "code", "commit", "message" }');
    const body = parsed.data;
    if (body.ok && !body.commit) return apiError(c, 400, 'invalid_body', 'a publish taken names its commit');
    const end: PublishEnd = body.ok ? { ok: true, commit: body.commit! } : { ok: false, code: body.code ?? 'failed', message: body.message || 'the workspace did not take it' };
    if (!(await publishes.end(c.get('user'), c.req.param('id') ?? '', end, true))) return unknown(c);
    return c.json({ ok: true });
  });
}

