// Files and pictures handed from a workspace to its person:
//
//   POST   /api/workspace/files       the runner gives a file or a widget's picture (workspace token)
//   GET    /api/workspace/files       a run lists what was given (`bin/board file list`)
//   DELETE /api/workspace/files/:id   a run removes one (`bin/board file remove`)
//   GET    /api/files                 the page's list, under Settings, Database (session)
//   DELETE /api/files/:id             the person deletes one there (session)
//
// The order of a giving, so that a refusal costs nothing more than it must: the token, the headers,
// the declared length (required, at most 20 MB), the widget, the account's room and a widget's 20
// pictures, the account's day, a place among the bodies arriving; only then the body, to disk as it
// comes, within its 60 seconds. A picture is then decoded and encoded anew in a worker, from disk to
// disk: the main loop holds neither the body nor the picture. A runner may be a stranger's: none of
// this believes it more than the headers and the bytes it sends.

import fs from 'node:fs';
import type { Context, Hono } from 'hono';
import { authEnded, runTokenMayWriteShared, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { cleanGivenName, formatMb, type GiveRefusal, type KeptPicture, type StoredGivenFile } from './given-files.ts';
import { apiError } from './http.ts';
import { LaneBusyError } from './picture-lane.ts';
import { refusalSentence, sniffPicture, type PictureOutcome, type PictureRefusal } from './picture-rules.ts';
import { picturesChanged } from './given-shown.ts';
import { isEmptyAudience } from './sharing.ts';
import { GIVEN_FILE_ID_PATTERN, PICTURE_KEY_PATTERN, WIDGET_NAME_PATTERN, type GiveFileResponse, type GivenFilesResponse } from './shared/types.ts';

/** 503 `busy` with when to try again: nothing of the file was kept. */
function busy(c: Context, retryAfterMs: number, why: string): Response {
  c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return apiError(c, 503, 'busy', why);
}

/** The length a body declares (`Content-Length`), or null when it declares none that is a number. */
function declaredLength(c: Context): number | null {
  const header = c.req.header('content-length')?.trim();
  return header !== undefined && /^\d{1,15}$/.test(header) ? Number(header) : null;
}

/** The code a widget's picture is refused with, by the bound or fault. */
const REFUSAL_CODES: Record<PictureRefusal, string> = {
  not_picture: 'unsupported_image',
  invalid: 'invalid_image',
  parts: 'invalid_image',
  frame_pixels: 'image_too_large',
  frames: 'image_too_large',
  total_pixels: 'image_too_large',
  size: 'image_too_large',
  time: 'image_too_costly',
  memory: 'image_too_costly',
  unavailable: 'pictures_unavailable',
};

/**
 * The body, to the file `to` as it arrives, never more than `declared` bytes, within `ms` from now:
 * `whole`, or `late` (its time ran out), `cut` (the connection went away or it ended short), `over`
 * (more bytes than it declared). The reader is cancelled when it is not whole.
 */
async function receive(request: Request, to: string, declared: number, ms: number): Promise<{ how: 'whole' | 'late' | 'cut' | 'over'; size: number }> {
  const handle = await fs.promises.open(to, 'wx', 0o600);
  const reader = request.body?.getReader();
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
    timer.unref();
  });
  try {
    if (!reader) return { how: declared === 0 ? 'whole' : 'cut', size };
    for (;;) {
      const next = await Promise.race([reader.read(), late]);
      if (next === 'late') {
        await reader.cancel().catch(() => {});
        return { how: 'late', size };
      }
      if (next.done) return { how: size === declared ? 'whole' : 'cut', size };
      size += next.value.byteLength;
      if (size > declared) {
        await reader.cancel().catch(() => {});
        return { how: 'over', size };
      }
      await handle.write(next.value);
    }
  } catch {
    await reader?.cancel().catch(() => {});
    return { how: 'cut', size };
  } finally {
    clearTimeout(timer);
    await handle.close().catch(() => {});
  }
}

/** The first bytes of a file: enough to tell a picture's kind. */
async function headOf(file: string): Promise<Uint8Array> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const head = new Uint8Array(16);
    const { bytesRead } = await handle.read(head, 0, 16, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function refused(c: Context, refusal: GiveRefusal): Response {
  return apiError(c, refusal.status, refusal.code, refusal.message);
}

/** What a run and the page see of a given file. */
function answerOf(file: StoredGivenFile): GiveFileResponse {
  return {
    id: file.id,
    ref: file.kind === 'chat' ? `file:${file.id}` : null,
    name: file.name,
    size: file.size,
    picture: file.picture,
    type: file.type,
    ...(file.widget ? { widget: file.widget } : {}),
    ...(file.key ? { key: file.key } : {}),
    ...(file.picture && file.width !== null && file.height !== null ? { width: file.width, height: file.height, frames: file.frames ?? 1 } : {}),
  };
}

export function registerGivenFileRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const store = server.givenFiles;

  app.post('/api/workspace/files', async (c) => {
    // Only the runner, with the account's workspace token, gives; a run asks it through its socket,
    // and a script of one widget cannot give for another (the runner checks that).
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', 'given files are uploaded through the workspace runner');
    const user = c.get('user');
    const widget = c.req.header('x-file-widget')?.trim() || '';
    const key = c.req.header('x-file-key')?.trim() || '';
    if ((widget && !key) || (!widget && key)) return apiError(c, 400, 'invalid_body', 'x-file-widget and x-file-key must be provided together');
    if (widget && !WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    if (widget && !PICTURE_KEY_PATTERN.test(key)) return apiError(c, 400, 'invalid_key', 'picture keys are lowercase letters, digits, dots, hyphens and underscores, at most 64 characters');
    const kind = widget ? 'widget' : 'chat';
    const rawName = c.req.header('x-file-name');
    const name = rawName ? cleanGivenName(rawName, true) : widget ? cleanGivenName(key) : 'file';

    // Everything that can refuse it is looked at before a byte of the body is read.
    const declared = declaredLength(c);
    if (declared === null) return apiError(c, 411, 'length_required', 'a given file declares its length (Content-Length)');
    if (declared > store.maxFileBytes) return apiError(c, 413, 'file_too_large', `the file is ${formatMb(declared)}; a given file has at most ${formatMb(store.maxFileBytes)}`);
    if (widget) {
      const [draft, published] = await Promise.all([server.snapshots.get(user, 'draft'), server.snapshots.get(user, 'published')]);
      if (!draft?.snapshot.widgetDirs.includes(widget) && !published?.snapshot.widgetDirs.includes(widget)) {
        return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace`);
      }
    }
    const before = await store.refusalBefore(user, kind, declared, widget || undefined, key || undefined);
    if (before) return refused(c, before);
    // The account's day, counted as bytes arrive.
    if (store.bytesToday(user) + store.arrivingOf(user) + declared > store.bytesPerDay) {
      c.header('Retry-After', String(Math.ceil(store.dayOpensInMs(user, declared) / 1000)));
      return apiError(c, 429, 'day_full', `an account gives at most ${formatMb(store.bytesPerDay)} of files a day; try again later (Retry-After)`);
    }
    const arriving = store.arrive(user, declared);
    if (!arriving.ok) return busy(c, arriving.retryAfterMs, 'the hub takes in as many given files as it can at once; give it again in a moment');

    const body = store.arrivingPath('part');
    let output: string | null = null;
    try {
      const received = await receive(c.req.raw, body, declared, store.bodyMs);
      // A body that does not come whole costs the account's day what it
      // declared, so that holding the room for arriving bodies is never free.
      store.addBytes(user, received.how === 'late' || received.how === 'cut' ? Math.max(received.size, declared) : received.size);
      if (received.how === 'late') return apiError(c, 408, 'too_slow', `the file did not arrive within ${Math.round(store.bodyMs / 1000)} seconds; nothing was kept, and its declared length counts toward the account's day`);
      if (received.how === 'over') return apiError(c, 400, 'invalid_body', 'the body is longer than its Content-Length; nothing was kept');
      if (received.how === 'cut') return apiError(c, 400, 'incomplete', "the body ended before it was whole; nothing was kept, and its declared length counts toward the account's day");
      // The token must still work at the moment the file is kept.
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);

      // A picture is what the hub encodes anew from its pixels, in a process of its own (the
      // lane, picture-lane.ts); never the bytes that came.
      const kindOf = sniffPicture(await headOf(body));
      let picture: KeptPicture | null = null;
      let keepFrom = body;
      let size = received.size;
      let why: { refusal: PictureRefusal; sentence: string } | null = null;
      if (kindOf) {
        output = store.arrivingPath('picture');
        let outcome: PictureOutcome;
        try {
          outcome = await server.pictures.draw(user, { input: body, output, maxBytes: store.maxFileBytes });
        } catch (error) {
          if (error instanceof LaneBusyError) return busy(c, 10_000, error.message);
          throw error;
        }
        if (outcome.ok) {
          picture = { type: outcome.type, width: outcome.width, height: outcome.height, frames: outcome.frames };
          keepFrom = output;
          size = outcome.size;
        } else why = { refusal: outcome.refusal, sentence: refusalSentence(outcome.refusal, outcome.found, store.maxFileBytes) };
      } else if (widget) why = { refusal: 'not_picture', sentence: refusalSentence('not_picture') };
      // A widget keeps pictures only; a file of the chat that is no picture is a download.
      if (widget && !picture) {
        const refusal = why ?? { refusal: 'invalid' as const, sentence: refusalSentence('invalid') };
        return apiError(c, refusal.refusal === 'unavailable' ? 503 : 400, REFUSAL_CODES[refusal.refusal], `not kept as a picture of "${widget}": ${refusal.sentence}`);
      }

      const kept = await store.keep(user, { kind, name, from: keepFrom, size, picture, ...(widget ? { widget, key } : {}) });
      if (!kept.ok) return refused(c, kept);
      if (widget) await picturesChanged(ctx, user, widget);
      ctx.bus.publish(user, { event: 'given-files', data: {} });
      const answer: GiveFileResponse = { ...answerOf(kept.file), ...(why ? { notPicture: `kept as a download, not shown as a picture: ${why.sentence}` } : {}) };
      return c.json(answer, 201);
    } finally {
      // The account's place among the arriving bodies, and its bytes in the
      // hub's room, are given back only now: once its picture is drawn, not when its body arrived.
      store.arrived(arriving.arrival);
      await fs.promises.rm(body, { force: true });
      if (output) await fs.promises.rm(output, { force: true });
    }
  });

  // A run's `bin/board file list` and `remove` (auth.ts, runTokenMay: both kinds of run).
  const runOnly = (c: Context<Env>): Response | null => (c.get('auth') === 'run' || c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', 'the page lists and deletes given files at /api/files'));
  app.get('/api/workspace/files', async (c) => runOnly(c) ?? c.json((await store.list(c.get('user'))) satisfies GivenFilesResponse));
  app.delete('/api/workspace/files/:id', async (c) => {
    const refusal = runOnly(c);
    if (refusal) return refusal;
    return removeOne(c);
  });

  // The page's (Settings, Database): only a session's.
  const sessionOnly = (c: Context<Env>): Response | null => (c.get('auth') === 'session' ? null : apiError(c, 403, 'session_only', 'a run lists and removes given files with bin/board file list and remove'));
  app.get('/api/files', async (c) => sessionOnly(c) ?? c.json((await store.list(c.get('user'))) satisfies GivenFilesResponse));
  app.delete('/api/files/:id', async (c) => {
    const refusal = sessionOnly(c);
    if (refusal) return refusal;
    return removeOne(c);
  });

  async function removeOne(c: Context<Env>): Promise<Response> {
    const raw = c.req.param('id') ?? '';
    const id = raw.startsWith('file:') ? raw.slice(5) : raw;
    if (!GIVEN_FILE_ID_PATTERN.test(id)) return apiError(c, 404, 'not_found', 'there is no such file');
    const user = c.get('user');
    // A run removes a widget's picture only where it may write that widget's data: a builder's run
    // and an assistant's in a chat always, a routine's of a shared widget only where the user let the
    // routine write it (auth.ts, runTokenMayWriteShared).
    const found = store.get(user, id);
    if (found?.kind === 'widget' && found.widget && c.get('auth') === 'run' && !isEmptyAudience(server.sharing.audience(user, found.widget))) {
      const run = c.get('run');
      const routine = run?.routine ? server.routines.get(await server.accountRecords.of(user), run.routine) : null;
      if (!run || !runTokenMayWriteShared(run, routine, found.widget)) {
        return apiError(c, 403, 'shared_widget', `"${found.widget}" is shared, and the user has not let this routine write it, so it may not remove its pictures`);
      }
    }
    const removed = await store.remove(user, id);
    if (!removed) return apiError(c, 404, 'not_found', 'there is no such file');
    if (removed.kind === 'widget' && removed.widget) await picturesChanged(ctx, user, removed.widget);
    ctx.bus.publish(user, { event: 'given-files', data: {} });
    return c.json({ ok: true });
  }
}
