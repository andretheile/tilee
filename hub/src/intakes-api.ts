// A tile's own reader of a file (`intake` in its widget.json, rules/intake.ts): the workspace runs the
// tile's script, fenced and without AI, and what it read is proposed to the person as anything read in a
// file is (proposed-api.ts). Nothing here writes a tile, and nothing of the file or its name is logged.
//
//   POST /api/widgets/:widget/intake        { upload } a file the page put at the hub (uploads-api.ts), or
//                                           { proposal } one made from a file the workspace keeps, to be
//                                           read again as the tile changed: 202, the reading
//   GET  /api/intakes/:id                   the reading as it stands, for a page that missed an event
//   POST /api/workspace/intakes/:id         the runner's answer to it: { base, file, data, unsure },
//                                           { refuse } or { failed }
//   POST /api/workspace/runs/:run/intake    what the tile's reader read for a run (bin/board data propose
//                                           --file): { widget, base, file, from, data, unsure }
//
// The first two are a session's, for the person's own tiles: a tile somebody shares has its script, and its
// files, in their workspace. The last two are the runner's, with the workspace token and never a run's: only
// the runner knows that the tile's script read the file, and not an agent, and the card says so.
//
// A reading is kept in memory, for as long as its page may ask. After a restart of the hub it is unknown,
// and the page says that nothing came back. One waits for a sleeping workspace, which is woken for it.

import { randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { INTAKE_FAILURES, readUnsure, refusalLine } from '@tilee/rules/intake';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { apiError, bodyMax, MAX_DATA_BYTES, readBody, readCapped } from './http.ts';
import { proposeContents, proposeInRun } from './proposed-api.ts';
import { intakeTakes, type IntakeReading, type Unsure } from './shared/types.ts';
import { refuseUpload, uploadRefusal } from './uploads-api.ts';

const MAX_BODY_BYTES = 1024;
/** The contents, and room for what else an answer says. */
const MAX_ANSWER_BYTES = MAX_DATA_BYTES + 32 * 1024;
/** At most this many files of an account are read for its pages at once: the workspace reads one after the other. */
const READING_MAX = 3;
/** What does not come back within this is given up: the wait for the workspace, the file's way there, those before it and its own minute. */
const READING_MS = 6 * 60_000;
/** How long a page may still ask how one ended, and how many of an account's are kept. */
const KEPT_MS = 10 * 60_000;
const KEPT_MAX = 20;

const startSchema = z.union([z.strictObject({ upload: z.string().max(100) }), z.strictObject({ proposal: z.number().int().positive() })], {
  error: 'expected { "upload" }, a file attached before, or { "proposal" }, one to be read again',
});
const filePath = z.string().max(4096).regex(/^\/files\/[^\0]+$/, { error: 'file is a path of the file space' });
const madeFields = {
  base: z.union([z.string().max(40), z.null()]),
  file: filePath,
  data: z.unknown(),
  unsure: z.union([z.null(), z.strictObject({ names: z.array(z.string().max(200)).max(100), count: z.number().int().min(1).max(1_000_000) })]),
};
const answerSchema = z.union([z.strictObject(madeFields), z.strictObject({ refuse: z.string().max(2000) }), z.strictObject({ failed: z.enum(INTAKE_FAILURES) })], {
  error: 'expected { "base", "file", "data", "unsure" }, { "refuse" } or { "failed" }',
});
const runSchema = z.strictObject({ widget: z.string().max(200), from: z.string().max(1000), ...madeFields }, { error: 'expected { "widget", "base", "file", "from", "data", "unsure" }' });

interface Kept {
  user: string;
  reading: IntakeReading;
  timer: NodeJS.Timeout;
}

/** What a runner says was not known, held to the same form here. */
function unsureOf(said: Unsure | null): Unsure | null {
  const read = readUnsure(said?.names);
  return 'unsure' in read && read.unsure ? { names: read.unsure.names, count: Math.max(read.unsure.names.length, said!.count) } : null;
}

/** `workspaceWriteRate` counts what a reader made for a run with the workspace's writes of data (api.ts). */
export function registerIntakeRoutes(app: Hono<Env>, ctx: HubContext, workspaceWriteRate: (c: Context<Env>) => Response | null): void {
  if (!ctx.server) return;
  const server = ctx.server;
  const readings = new Map<string, Kept>();
  const unknown = (c: Context) => apiError(c, 404, 'unknown_intake', 'this file is no longer being read');
  const of = (user: string): Kept[] => [...readings.values()].filter((one) => one.user === user);
  const named = (c: Context<Env>): Kept | null => {
    const kept = readings.get(c.req.param('id') ?? '');
    return kept && kept.user === c.get('user') ? kept : null;
  };

  /** It ended: its page hears how, and may still ask for a while. */
  const end = (kept: Kept, how: Omit<IntakeReading, 'id' | 'tile' | 'name'>): void => {
    if (kept.reading.state !== 'reading') return;
    clearTimeout(kept.timer);
    kept.reading = { id: kept.reading.id, tile: kept.reading.tile, name: kept.reading.name, ...how };
    kept.timer = setTimeout(() => readings.delete(kept.reading.id), KEPT_MS);
    kept.timer.unref();
    ctx.bus.publish(kept.user, { event: 'intake', data: kept.reading });
  };

  app.post('/api/widgets/:widget/intake', bodyMax(MAX_BODY_BYTES, 'the body is too large'), async (c) => {
    const user = c.get('user');
    const widget = c.req.param('widget') ?? '';
    const body = await readBody(c, startSchema);
    if (body instanceof Response) return body;
    const { widgets } = await ctx.boards.load(user, 'draft');
    const manifest = Object.hasOwn(widgets, widget) ? widgets[widget]!.manifest : null;
    if (!manifest) return apiError(c, 404, 'unknown_widget', `there is no widget "${widget.slice(0, 40)}" on your board`);
    const own = await server.accountRecords.of(user);
    const refusal = uploadRefusal(server, own);
    if (refusal) return refuseUpload(c, refusal);
    let name: string;
    let from: { upload: { id: string; name: string; size: number; type: string } } | { file: string };
    if ('upload' in body) {
      const upload = server.uploads.unnamed(own, [body.upload])?.[0];
      if (!upload) return apiError(c, 404, 'unknown_upload', 'this file is no longer here; choose it again');
      name = upload.name;
      from = { upload };
    } else {
      const made = await ctx.store.proposedContents(user, body.proposal);
      if (!made?.read || made.tile !== widget || made.state !== 'open') return apiError(c, 404, 'not_kept', 'this proposed change is no longer kept');
      name = made.from;
      from = { file: made.read.file };
    }
    // The kind of a file is its name's end; one read before is known by where it lies, since its name may be cut.
    if (!manifest.intake || !intakeTakes(manifest.intake, 'file' in from ? from.file : name)) return apiError(c, 409, 'no_reader', 'this tile does not read a file of this kind by itself');
    const waiting = of(user);
    if (waiting.filter((one) => one.reading.state === 'reading').length >= READING_MAX) return apiError(c, 409, 'intake_busy', `${READING_MAX} files are being read already; try again when they are done`);
    for (const old of waiting.slice(0, Math.max(0, waiting.length - KEPT_MAX + 1))) {
      if (old.reading.state === 'reading') continue;
      clearTimeout(old.timer);
      readings.delete(old.reading.id);
    }

    const reading: IntakeReading = { id: `in_${randomBytes(16).toString('base64url')}`, tile: widget, name, state: 'reading' };
    const kept: Kept = { user, reading, timer: setTimeout(() => end(kept, { state: 'failed', why: 'away' }), READING_MS) };
    kept.timer.unref();
    readings.set(reading.id, kept);
    // The page has its answer now; a workspace that sleeps is woken meanwhile.
    void server.sleep
      .awake(user, 'upload')
      .then(() => {
        if (server.triggers.isOnline(user) && !server.triggers.knows(user, 'intake')) return end(kept, { state: 'failed', why: 'fence' });
        if (!server.triggers.push(user, { type: 'intake', id: reading.id, widget, name, ...from })) end(kept, { state: 'failed', why: 'away' });
      })
      .catch(() => end(kept, { state: 'failed', why: 'away' }));
    return c.json(kept.reading, 202);
  });

  app.get('/api/intakes/:id', (c) => {
    const kept = named(c);
    return kept ? c.json(kept.reading) : unknown(c);
  });

  // --- the runner's side --------------------------------------------------------------------

  /** The body of an answer, or the refusal; never a run's, whose word is an agent's. */
  const answered = async <T>(c: Context<Env>, schema: z.ZodType<T>): Promise<T | Response> => {
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', 'only the workspace runner says what a tile read in a file');
    const text = await readCapped(c.req.raw, MAX_ANSWER_BYTES);
    if (text === null) return apiError(c, 413, 'payload_too_large', 'data must be at most 1 MB of JSON');
    try {
      const parsed = schema.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
      return apiError(c, 400, 'invalid_body', parsed.error.issues[0]?.message ?? 'invalid body');
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
  };

  app.post('/api/workspace/intakes/:id', async (c) => {
    const body = await answered(c, answerSchema);
    if (body instanceof Response) return body;
    const kept = named(c);
    if (!kept || kept.reading.state !== 'reading') return unknown(c);
    if ('failed' in body) end(kept, { state: 'failed', why: body.failed });
    else if ('refuse' in body) {
      const said = refusalLine(body.refuse);
      end(kept, said === '' ? { state: 'failed', why: 'script' } : { state: 'refused', said });
    } else {
      const unsure = unsureOf(body.unsure);
      const { id, tile, name } = kept.reading;
      const made = await proposeContents(ctx, c, { run: `intake:${id}`, routine: null, conversation: 'assistant' }, { widget: tile, base: body.base, from: name, data: body.data, read: { file: body.file, unsure } });
      if (made instanceof Response) {
        const code = ((await made.clone().json()) as { error?: { code?: string } }).error?.code;
        // The runner reads it once more against the tile as it is now, and answers again.
        if (code === 'changed') return made;
        end(kept, code === 'nothing_changes' ? { state: 'same', ...(unsure ? { unsure } : {}) } : { state: 'failed', why: code === 'payload_too_large' ? 'size' : 'script' });
        return made;
      }
      end(kept, { state: 'proposed', proposal: made.id });
    }
    return c.json({ ok: true });
  });

  app.post('/api/workspace/runs/:run/intake', async (c) => {
    const body = await answered(c, runSchema);
    if (body instanceof Response) return body;
    const run = c.req.param('run') ?? '';
    const by = server.chat.proposer(c.get('user'), run, true);
    if (!by) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const tooMany = workspaceWriteRate(c);
    if (tooMany) return tooMany;
    const { file, unsure, ...made } = body;
    if (made.widget.startsWith('@')) return apiError(c, 400, 'invalid_widget_name', "a tile's own reader reads for the user's own tiles only");
    return proposeInRun(ctx, c, { run, ...by }, { ...made, read: { file, unsure: unsureOf(unsure) } });
  });
}
