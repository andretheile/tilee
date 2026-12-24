// Taking one's tiles along on the hub's paths:
//
//   POST /api/me/export                { } or { "from": "hub" }: the board's tiles as one zip file
//   PUT  /api/workspace/export/:id      the runner's files for it (export.ts says the body's form)
//
// The first is a session's, with the page's Origin (auth.ts refuses a workspace's and a run's token,
// and a session's request without the Origin), for the account it acts for: a page account's board
// while it acts for one. The second is the runner's, with the workspace token, and only while the hub
// waits for that id. What the person gets is made beside the main loop (the workers' `archive`
// kind) and sent as it is made, as a download no browser shows and nobody keeps.

import type { Hono } from 'hono';
import { z } from 'zod';
import { handleOf } from './account-ids.ts';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { EXPORT_FILES_MAX_BYTES, EXPORT_HEADER_MAX_BYTES, EXPORT_LEFT_MAX, exportPathProblem } from '@tilee/rules/export-names';
import {
  EXPORT_MAX_BYTES,
  exportDay,
  exportName,
  exportSendMs,
  exportReadme,
  parseExportUpload,
  tilesWithScripts,
  unpackableNames,
  type ExportLeft,
  type ExportSource,
  type UnreachableReason,
} from './export.ts';
import { isHubNativeBoard } from './hub-board.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { RUNNER_ARRIVING_RETRY_MS } from './runner-uploads.ts';
import { dosDay, zipEnd, type ZipEntry, type ZipPart } from './zip.ts';

/** The runner's body: the line that names the files, and the files. */
const EXPORT_BODY_MAX_BYTES = EXPORT_HEADER_MAX_BYTES + EXPORT_FILES_MAX_BYTES + 1;
/** One task of the workers' `archive` kind takes files of about this many bytes. */
const PART_BYTES = 8 * 1024 * 1024;
const BUSY_RETRY_S = 10;
/** The archive is handed to the reader in slices of this size, so that the rate it reads at is known. */
const SLICE_BYTES = 64 * 1024;
/** How often a wait for the runner looks whether the session still acts for the account (an account's deletion ends it). */
const STILL_MS = 1000;

const exportSchema = z.strictObject({ from: z.literal('hub', { error: 'from is "hub" or left out' }).optional() }, { error: 'the body is {} or { "from": "hub" }' });

/** What the page is told when the workspace's files cannot be had, so that it offers the hub's. */
const UNREACHABLE: Record<UnreachableReason, string> = {
  offline: 'the workspace is not connected',
  timeout: 'the workspace did not send its files in time',
  failed: 'the workspace could not give its files',
};

/** A file of the archive, read when its part is made. */
interface Item {
  path: string;
  read: () => Uint8Array | null | Promise<Uint8Array | null>;
  executable: boolean;
}

export function registerExportRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const exports = server.tileExports;

  app.post('/api/me/export', bodyMax(1024, 'the body is {} or { "from": "hub" }'), async (c) => {
    // auth.ts lets nothing but a session reach this path; said again here, where it matters.
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, signed in on the page, downloads their tiles');
    const body = await readBody(c, exportSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    // The hour is the person's, whichever account they act for, so that page accounts do not
    // multiply it.
    const person = c.get('actor') || user;
    const tooMany = () => {
      c.header('Retry-After', String(Math.max(1, Math.ceil(exports.perHour.retryAfterMs(person) / 1000))));
      return apiError(c, 429, 'too_many_exports', 'a person downloads tiles at most 6 times an hour, for every account they act for together; one whose workspace did not answer in time counts too; try again later');
    };
    const busy = (message: string) => {
      c.header('Retry-After', String(BUSY_RETRY_S));
      return apiError(c, 503, 'busy', message);
    };
    if (!exports.perHour.allows(person)) return tooMany();
    // The account's one place: all that a wait for its runner holds.
    const done = exports.begin(user);
    if (!done) return busy('a download of this account is being made right now; try again in a moment');
    let handedOver = false;
    try {
      const unreachable = (reason: UnreachableReason, detail?: string) =>
        c.json({ error: { code: 'workspace_unreachable', message: detail ? `${UNREACHABLE[reason]}: ${detail}` : UNREACHABLE[reason] }, reason }, 409);
      let source: ExportSource;
      let files: { path: string; bytes: Uint8Array; executable: boolean }[];
      let left: ExportLeft[] = [];
      let leftMore = 0;
      const onHub = isHubNativeBoard(server, user);
      if (onHub || body.from === 'hub') {
        // A board the hub keeps, or what the hub holds of a workspace's board that was not
        // reached: its published view, the files of the newest commit it was sent.
        if (!exports.perHour.take(person)) return tooMany();
        let view = await server.snapshots.readChecked(user, 'published');
        if (Object.keys(view.files).length === 0) view = await server.snapshots.readChecked(user, 'draft');
        files = Object.entries(view.files)
          .filter(([rel]) => exportPathProblem(rel) === null)
          .map(([rel, text]) => ({ path: rel, bytes: Buffer.from(text, 'utf8'), executable: false }));
        left = view.damaged.map((d) => ({ path: d.path, why: 'damaged' as const }));
        source = onHub ? { from: 'hub' } : { from: 'hub-instead', scripts: tilesWithScripts(view.files) };
      } else {
        // A board in a workspace: its runner reads the files at its newest commit.
        if (!server.triggers.isOnline(user)) return unreachable('offline');
        // Counted from here on: the runner is asked, and whatever it answers, nothing in time too, so
        // that a runner that never answers is not free to ask again and again.
        if (!exports.perHour.take(person)) return tooMany();
        // A session that ends meanwhile (signed out, or its account marked for deletion) stops the
        // wait within a second, and nothing of it stays. A look that fails (the database closing as
        // the hub stops) ends it too, and nothing is thrown.
        const still = c.get('stillAuthorized');
        const watch = setInterval(() => {
          let holds = false;
          try {
            holds = still();
          } catch {
            holds = false;
          }
          if (!holds) exports.end(user);
        }, STILL_MS);
        watch.unref?.();
        let answer: Awaited<ReturnType<typeof exports.ask>>;
        try {
          answer = await exports.ask(user, (id) => server.triggers.push(user, { type: 'export', id }));
        } finally {
          clearInterval(watch);
        }
        if (answer === 'closing') return busy('the server is stopping; try again in a moment');
        if (answer === 'ended') return authEnded(ctx, c);
        if (answer === 'offline') return unreachable('offline');
        if (answer === 'timeout') return unreachable('timeout');
        if (!answer.ok) return unreachable('failed', answer.message);
        files = answer.files;
        left = answer.left;
        leftMore = answer.leftMore;
        source = { from: 'workspace' };
      }
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);

      // What the archive holds: the board's files, then each tile's data; a name that
      // an unpacking on Windows or macOS would take otherwise is left out and named.
      files.sort((a, b) => order(a.path) - order(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const unpackable = unpackableNames(files);
      files = unpackable.kept;
      for (const out of unpackable.left) {
        if (left.length < EXPORT_LEFT_MAX) left.push(out);
        else leftMore++;
      }
      const tiles = [...new Set(files.flatMap((f) => (f.path.startsWith('widgets/') ? [f.path.split('/')[1]!] : [])))].sort();
      const filesBytes = files.reduce((sum, f) => sum + f.bytes.byteLength, 0);
      const dataBytes = (await ctx.store.usage(user)).used;
      if (filesBytes + dataBytes > EXPORT_MAX_BYTES) {
        return apiError(c, 413, 'export_too_large', 'the board holds more than one archive takes (1 GB with its data)');
      }
      // What it holds while it is sent counts toward the hub's room for all of them: its
      // files, and a part being made and one on its way. A download the hub has no room for is not counted.
      if (!exports.hold(user, filesBytes + 2 * Math.min(PART_BYTES, filesBytes + dataBytes + 64 * 1024))) {
        exports.perHour.giveBack(person);
        return busy('the server sends as many downloads as it can at once; try again in a moment');
      }
      const day = exportDay(Date.now(), server.accounts.timezone(user));
      const handle = handleOf(server.db, user);
      const name = exportName(handle, day);
      const readme = exportReadme({
        appName: ctx.config.appName,
        host: hostOf(ctx.config.publicOrigin),
        handle,
        day,
        source,
        left,
        leftMore,
      });
      const items: Item[] = [
        { path: 'README.txt', read: () => Buffer.from(readme, 'utf8'), executable: false },
        ...files.map((f) => ({ path: f.path, read: () => f.bytes, executable: f.executable })),
        ...tiles.map((tile) => ({
          path: `data/${tile}.json`,
          // Read when its part is made, a row at a time; a tile without data has no file.
          read: async () => {
            const stored = await ctx.store.get(user, tile);
            return stored ? Buffer.from(stored.json, 'utf8') : null;
          },
          executable: false,
        })),
      ];
      const parts = archiveParts(ctx, items, name, dosDay(day), (work) => exports.make(work));
      // Its time in all comes from its size.
      const sendMs = exportSendMs(exports.bounds, archiveBytesAtMost(name, items, Buffer.byteLength(readme) + filesBytes + dataBytes));
      // The first part before the answer, so that a refusal of the workers is still a refusal.
      const first = await parts.next();
      const bounds = exports.bounds;
      const still = c.get('stillAuthorized');
      const began = Date.now();
      // What the reader has taken (every slice before the one asked for now), and what was handed over.
      let given = 0;
      let queued = 0;
      let part: Uint8Array | null = first.done ? null : first.value;
      let at = 0;
      let deadline: NodeJS.Timeout | null = null;
      let check: NodeJS.Timeout | null = null;
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      const finish = () => {
        if (deadline) clearTimeout(deadline);
        if (check) clearInterval(check);
        deadline = null;
        check = null;
        done();
      };
      const cut = (why: string) => {
        finish();
        void parts.return(undefined);
        try {
          controller?.error(new Error(why));
        } catch {
          // Closed already.
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
          // In all within the time its size needs, at least a few minutes, and from the grace on at least
          // the least rate, so that a download nobody reads does not hold a place of the hub's for long,
          // and an honest reader of a large archive is not cut.
          deadline = setTimeout(() => cut('the download took too long'), sendMs);
          deadline.unref?.();
          check = setInterval(() => {
            const ms = Date.now() - began;
            if (ms >= bounds.graceMs && given < (bounds.minRate * ms) / 1000) cut('the download was read too slowly');
          }, bounds.checkMs);
          check.unref?.();
          // An account being deleted is sent nothing more; nor is anyone when the hub stops.
          exports.sending(user, () => cut('the download was stopped'));
        },
        async pull(c) {
          given = queued;
          try {
            if (part === null || at >= part.byteLength) {
              if (!still()) return cut('the session ended');
              const next = await parts.next();
              if (next.done) {
                finish();
                c.close();
                return;
              }
              part = next.value;
              at = 0;
            }
            // In slices, so that how much the reader took is known as it reads.
            const slice = part.subarray(at, at + SLICE_BYTES);
            at += slice.byteLength;
            queued += slice.byteLength;
            c.enqueue(slice);
          } catch (error) {
            finish();
            c.error(error);
          }
        },
        cancel() {
          finish();
          void parts.return(undefined);
        },
      });
      handedOver = true;
      return c.body(stream, 200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${name}.zip"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Export-From': source.from === 'workspace' ? 'workspace' : 'hub',
        'X-Export-Left': String(left.length + leftMore),
      });
    } finally {
      if (!handedOver) done();
    }
  });

  app.put('/api/workspace/export/:id', async (c) => {
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', "this path is the runner's own answer, with the workspace token");
    const id = c.req.param('id') ?? '';
    const user = c.get('user');
    // Before a byte of the body: only an id the hub waits for, of this account.
    if (!exports.waiting(user, id)) return apiError(c, 404, 'unknown_export', 'nothing waits for these files (the person may have stopped waiting)');
    const declared = Number(c.req.header('content-length'));
    const refuse = (status: 400 | 408 | 413, code: string, message: string) => {
      exports.answer(user, id, { ok: false, message: `the workspace sent what the server does not take: ${message}` });
      return apiError(c, status, code, message);
    };
    if (Number.isInteger(declared) && declared > EXPORT_BODY_MAX_BYTES) return refuse(413, 'export_too_large', 'the files have more than 32 MB together');
    // Within the hub's room for what runners send, at most 2 of an account's at once.
    const release = server.runnerUploads.arrive(user, Number.isInteger(declared) && declared >= 0 ? declared : EXPORT_BODY_MAX_BYTES);
    if (!release) {
      c.header('Retry-After', String(Math.ceil(RUNNER_ARRIVING_RETRY_MS / 1000)));
      return apiError(c, 503, 'busy', 'the hub takes in as many uploads as it can at once; send it again in a moment');
    }
    let body: Uint8Array | 'too_large' | 'late' | 'cut';
    try {
      // From here its answer arrives: it has the time of a runner's large upload, not of a body of JSON,
      // and one that trickles is cut there.
      if (!exports.arriving(user, id)) return apiError(c, 404, 'unknown_export', 'nothing waits for these files any more');
      body = await readWithin(c.req.raw, EXPORT_BODY_MAX_BYTES, exports.bounds.bodyMs);
    } finally {
      release();
    }
    if (body === 'too_large') return refuse(413, 'export_too_large', 'the files have more than 32 MB together');
    if (body === 'late') return refuse(408, 'too_slow', `the files did not arrive within ${Math.round(exports.bounds.bodyMs / 1000)} seconds`);
    if (body === 'cut') return refuse(400, 'incomplete', 'the body ended before it was whole');
    const parsed = parseExportUpload(body);
    if (!parsed.ok) return refuse(parsed.status, parsed.code, parsed.message);
    if (!exports.answer(user, id, parsed.answer)) return apiError(c, 404, 'unknown_export', 'nothing waits for these files any more');
    return c.json({ ok: true });
  });
}

/** The archive's size at most: every file stored, with its two headers, and the end (deflating only makes it smaller). */
function archiveBytesAtMost(name: string, items: readonly Item[], contentBytes: number): number {
  let bytes = contentBytes + 22;
  for (const item of items) bytes += 30 + 46 + 2 * Buffer.byteLength(`${name}/${item.path}`);
  return bytes;
}

/** board.json and theme.json first, then the tiles' folders. */
function order(rel: string): number {
  return rel === 'board.json' ? 0 : rel === 'theme.json' ? 1 : 2;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** The body as bytes within `ms`: `too_large` past `max` (read no further), `late` past the time, `cut` when the connection went. */
async function readWithin(request: Request, max: number, ms: number): Promise<Uint8Array | 'too_large' | 'late' | 'cut'> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
    timer.unref?.();
  });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late]);
      if (next === 'late') {
        await reader.cancel().catch(() => {});
        return 'late';
      }
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return 'too_large';
      }
      chunks.push(next.value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return 'cut';
  } finally {
    clearTimeout(timer);
  }
  return new Uint8Array(Buffer.concat(chunks, total));
}

/**
 * The archive in parts, each made by a worker: the records of about 8 MB of files at a
 * time, under the top folder `name`, then the central directory and its end. A tile's data that went
 * meanwhile is left out.
 */
async function* archiveParts(
  ctx: HubContext,
  items: readonly Item[],
  name: string,
  stamp: { time: number; date: number },
  make: (work: () => Promise<ZipPart>) => Promise<ZipPart>,
): AsyncGenerator<Uint8Array> {
  let offset = 0;
  let count = 0;
  const centrals: Uint8Array[] = [];
  let batch: ZipEntry[] = [];
  let batchBytes = 0;
  const flush = async (): Promise<Uint8Array> => {
    // One of the hub's places for parts, held only while the worker makes it.
    const entries = batch;
    const part = await make(() => ctx.workers.run<ZipPart>('archive', { entries, offset, stamp }));
    offset += part.records.byteLength;
    count += part.count;
    centrals.push(part.central);
    batch = [];
    batchBytes = 0;
    return part.records;
  };
  for (const item of items) {
    const bytes = await item.read();
    if (bytes === null) continue;
    batch.push({ path: `${name}/${item.path}`, bytes, executable: item.executable });
    batchBytes += bytes.byteLength;
    if (batchBytes >= PART_BYTES) yield await flush();
    // A row of data is read on the main loop: give it back between them.
    else await new Promise((resolve) => setImmediate(resolve));
  }
  if (batch.length > 0) yield await flush();
  const central = Buffer.concat(centrals);
  yield new Uint8Array(Buffer.concat([central, zipEnd(count, central.byteLength, offset)]));
}

