// The widget origin: serves widget documents with the SDK inlined. In server
// mode a document is only served with a valid address made by the hub:
//
//   /w/<user>/<name>/?v=<view>&t=<token>  the owner's own document, signed
//   /s/<sealed>/                         someone else's published document, sealed for one viewer,
//                                        whose access is checked again on every request
//   /p/<sealed>/                         a public link's document; it names no user
//   /v/<sealed>/                         a document on someone's page, sealed for one visitor (signed
//                                        in or not), checked again on every request
//   /l/<sealed>/                         a preview of the library: an entry, a starter or the owner's
//                                        prepared copy, sealed for one signed-in viewer and their
//                                        session, checked again on every request
//   /gallery/<kind>/<id>/<version>/
//                                        a visitor's preview of a starter or a followed gallery's idea,
//                                        the same for everyone, only on a hub with open registration
//                                        (visitors-gallery.ts)
//
// An address that is malformed, tampered with or expired answers 403 before anything is looked up.
// A valid address whose share has ended answers 404, like a widget that does not exist.
//
// A widget document is never a page of its own: a request the
// browser makes to show a top-level page or a new tab (`Sec-Fetch-Dest: document`) is refused with
// 403 on every path, and every document's policy carries `sandbox allow-scripts allow-forms`, so
// that it stays sandboxed however it is loaded, also in a browser that sends no Sec-Fetch-Dest. In
// the shell's frames, whose sandbox attribute is the same, the two combine to exactly that.
//
// The scripts a tile names at the two code hosts are served here too, at the
// hosts' own paths (`/npm/…` and `/gh/…` of jsDelivr, `/ajax/libs/…` of cdnjs; tile-library-rules.ts),
// and a document is sent with the tiles' origin in place of the host's wherever its page names one.
// What is served there is a script and never a document: its type is fixed, it is never sniffed,
// it carries a policy that lets it do nothing as a document and be framed nowhere, and a request for
// it as a document, a frame or a worker is refused.

import { Hono, type Context } from 'hono';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { boardTokenGuard, clientKey, sourceTokenGuard } from './auth.ts';
import { CompressedBodies, etagOf, heldVersion, negotiateEncoding } from './compress.ts';
import { USER_ID_PATTERN } from './config.ts';
import { visitorFromCode, type HubContext, type ServerParts } from './context.ts';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { contentDispositionAttachment, GIVEN_FILE_PURPOSE, type StoredGivenFile } from './given-files.ts';
import { allowedHosts, hostGuard } from './hosts.ts';
import { GIVEN_FILE_REFUSALS_PER_MINUTE, givenFileLimiter, publicLimiter, ROBOTS } from './public-api.ts';
import { BusyError, transferOf } from './workers.ts';
import { RateLimiter } from './limiter.ts';
import type { LoadedSnapshot } from './snapshots.ts';
import { injectSdk, sdkScriptTag } from './sdk.ts';
import { readCopy } from './library-check.ts';
import { PREVIEW_PURPOSE } from './library-api.ts';
import { VISITOR_PREVIEW_MAX_AGE_S, visitorPreviewPage, visitorsWelcome } from './visitors-gallery.ts';
import { pageTheme, sharedWidget } from './shares.ts';
import { DEFAULT_THEME, themeForAnotherAccount, themeTokenSet, themeWithoutBackground } from './shared/theme.ts';
import { BOARD_VIEWS, frameLanguage, WIDGET_NAME_PATTERN, type BoardView, type ThemeFile } from './shared/types.ts';
import { renderTolerant } from '../../gallery/render.mjs';
import { isPublicSitePath, isSitePath, registerSiteServing, siteHostRequests, siteLimiter, siteRefusals } from './site-server.ts';
import { connectionOf } from './caller.ts';
import { MIRROR_REQUESTS_PER_MINUTE } from './tile-libraries.ts';
import { isMirrorPath, MIRROR_TYPE, replaceHosts, scriptSources, type TileLibrariesMode } from './tile-library-rules.ts';

/**
 * The widget documents one account may ask for in a minute with its own
 * addresses (`/w/`, `/s/`, `/l/`): six loads of a board at its largest (200 tiles), or 50 searches of
 * the gallery with 24 previews each. A revalidation whose inputs are unchanged costs the main loop
 * next to nothing (the version is remembered, nothing is rendered or hashed); a first request for a
 * document of 1 MB a few milliseconds.
 */
export const DOCUMENT_REQUESTS_PER_MINUTE = 1200;

/** A widget's page in a loaded snapshot, as `snapshotBoards().html` gives it: none for an embed or a site. */
function documentOf(loaded: LoadedSnapshot | null, name: string): string | null {
  if (!hasOwnPage(loaded?.snapshot.widgets[name]?.manifest)) return null;
  return loaded?.html.get(name) ?? null;
}

/** The sandbox of every widget document: the same as the shell's frames. */
const WIDGET_SANDBOX = 'allow-scripts allow-forms';

/**
 * The policy of every widget document. `img-src` names the widget origin's path
 * of given files, `{WIDGET_ORIGIN}/f/`, and nothing else of that origin: a source
 * with a path that ends in `/` admits that path and what lies under it, and nothing under `/f/` ever
 * answers with a redirect (after which a browser would no longer compare the path). `script-src`
 * names the mirror's three paths of the widget origin in the same way, or with
 * TILE_LIBRARIES=direct the two code hosts.
 */
export function widgetCsp(publicOrigin: string, widgetOrigin: string, libraries: TileLibrariesMode = 'hub'): string {
  const imgSrc = `img-src data: blob: ${widgetOrigin}/f/;`;
  return (
    `default-src 'none'; script-src 'unsafe-inline' ${scriptSources(widgetOrigin, libraries)}; ` +
    `style-src 'unsafe-inline'; ${imgSrc} media-src data: blob:; font-src data:; connect-src 'none'; ` +
    `form-action 'none'; base-uri 'none'; frame-ancestors ${publicOrigin}; sandbox ${WIDGET_SANDBOX}`
  );
}

/** What a widget document may never use. */
export const WIDGET_PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), display-capture=()';

/**
 * What every answer of the mirror carries: never sniffed; as a
 * document it may do nothing and be framed nowhere; any page may load it as a script, a classic one
 * (no-cors: Cross-Origin-Resource-Policy) or a module from a tile's frame, which has no origin (CORS:
 * any origin, never with credentials, of which the widget origin has none); no referrer onward.
 */
const MIRROR_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Access-Control-Allow-Origin': '*',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': ROBOTS,
});

/**
 * What a library's preview says at its foot when a script it names was not fetched for it: the day's
 * budget of an account's previews is spent, or the hub's bounds hold. In the language of the one looking, as sealed in the preview's address.
 */
const PREVIEW_NOTICE: Readonly<Record<'en' | 'de', string>> = Object.freeze({
  en: 'Some scripts of this tile are not fetched for previews at the moment, so this preview shows it without them.',
  de: 'Einige Skripte dieser Kachel werden für Vorschauen gerade nicht geholt, darum fehlen sie in dieser Vorschau.',
});

/** `html` with the notice of PREVIEW_NOTICE before its last `</body>`, or at its end. */
function withPreviewNotice(html: string, lang: 'en' | 'de'): string {
  const notice =
    '<div role="status" data-tilee-preview-notice style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;margin:0;' +
    'padding:4px 8px;font:12px/1.4 system-ui,sans-serif;background:#fff8d6;color:#3a3000;border-top:1px solid #e0c860">' +
    `${PREVIEW_NOTICE[lang]}</div>`;
  const ends = [...html.matchAll(/<\/body\s*>/gi)];
  const at = ends.length > 0 ? ends[ends.length - 1]!.index : html.length;
  return html.slice(0, at) + notice + html.slice(at);
}

/** The mirror sends a file in pieces of this size, each read from the disk when its reader asks for it. */
const MIRROR_PIECE = 64 * 1024;

/**
 * Whom the mirror's sending places are counted for (`sendingPerClient`): an IPv6 client by its /48,
 * an IPv4 client by its address. Not by the /64 that the request limit and every other limit per
 * address count (proxies.ts, addressKey; `client` is its key): 8 readers in each of 16 /64s of one
 * /56 would hold all 128 places, and a /48 is free from a tunnel broker.
 */
function sendingKey(client: string): string {
  const net = /^([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/.exec(client);
  return net ? `${net[1]}:${net[2]}:${net[3]}::/48` : client;
}

/** The requests a script of the mirror is loaded by: a script (classic or module) or a modulepreload; none of another kind. */
const MIRROR_DESTINATIONS = new Set(['script', 'empty']);

/** Destinations where a non-picture given file may never be embedded. */
const FRAME_DESTINATIONS = new Set(['iframe', 'frame', 'object', 'embed']);

/**
 * How the widget origin logs an error it did not expect: by its kind and where it was thrown, never
 * its message, which can carry the path or a header it was made from; and at most 10 lines a minute,
 * with the count of the rest, so that nobody fills the hub's log from outside. A malformed address throws nowhere (hub/test/sites.test.ts).
 */
export function widgetErrorLog(write: (line: string) => void = (line) => console.error(line), now: () => number = Date.now): (error: unknown) => void {
  let since = -Infinity;
  let written = 0;
  let held = 0;
  return (error) => {
    const at = now();
    if (at - since >= 60_000) {
      if (held > 0) write(`widget.errors-not-logged count=${held}`);
      since = at;
      written = 0;
      held = 0;
    }
    if (written >= 10) {
      held++;
      return;
    }
    written++;
    const e = error instanceof Error ? error : null;
    const code = typeof (e as { code?: unknown } | null)?.code === 'string' ? ` code=${(e as unknown as { code: string }).code.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)}` : '';
    const where = (e?.stack ?? '')
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .slice(0, 6)
      .map((line) => line.trim().replace(/[^\x20-\x7e]/g, '?').slice(0, 200))
      .join(' | ');
    write(`widget.error ${(e?.name ?? typeof error).replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)}${code}${where ? ` ${where}` : ''}`);
  };
}

/** The widget origin's app, with what it compressed (for the tests and the measurements). */
export type WidgetApp = Hono & { readonly compressedBodies: CompressedBodies };

export function createWidgetApp(ctx: HubContext): WidgetApp {
  const { config } = ctx;
  const app = new Hono();
  const libraries: TileLibrariesMode = config.tileLibraries ?? 'hub';
  const csp = widgetCsp(config.publicOrigin, config.widgetOrigin, libraries);

  // Every refusal of a site's paths carries one fixed policy.
  app.use('*', siteRefusals(ctx));
  // A host name of a site's own is answered with that site alone.
  const sites = siteLimiter();
  app.use('*', siteHostRequests(ctx, sites));
  app.use('*', hostGuard(allowedHosts(config.widgetOrigin, config.widgetPort, config.host)));
  // Every path here needs no sign-in, so none takes a token of this board.
  app.use('*', boardTokenGuard(ctx, (c, message) => c.text(message, 403)));
  // A source's token opens nothing on this origin.
  app.use('*', sourceTokenGuard((c, message) => c.text(message, 403)));
  // The target of a check's redirect. Before the rule that refuses a document
  // of its own, so that being asked for counts however it is asked for; the public paths' limit.
  const probeLimiter = publicLimiter();
  app.get('/probe/:token', (c) => {
    if (!probeLimiter.take(clientKey(c, config))) return c.text('Too many requests; try again in a minute.', 429, { 'Retry-After': '60' });
    const seen = ctx.server?.checks.probeRedirected(c.req.param('token') ?? '') ?? false;
    return c.text(seen ? 'ok' : 'not found', seen ? 200 : 404, { 'Cache-Control': 'no-store', 'X-Robots-Tag': ROBOTS });
  });
  // Never a page of its own: not a widget, not a picture, not an error page.
  // A public site is one, under its own policy; `/f/` downloads
  // are handled by `/f/:sealed` with attachment disposition and frame refusal.
  app.use('*', async (c, next) => {
    if (c.req.header('sec-fetch-dest')?.trim().toLowerCase() === 'document' && !isPublicSitePath(c.req.path) && !c.req.path.startsWith('/f/')) {
      c.header('Content-Security-Policy', `default-src 'none'; sandbox`);
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'no-referrer');
      c.header('X-Robots-Tag', ROBOTS);
      return c.text('A widget is shown on its board or page, not on its own.', 403);
    }
    await next();
  });
  app.use('*', async (c, next) => {
    await next();
    // A site's answers carry its own policy and headers (site-server.ts).
    if (ctx.server && isSitePath(c.req.path)) return;
    // Given files and widget pictures (`/f/:sealed`) set their own strict headers.
    if (c.req.path.startsWith('/f/')) return;
    // The mirror of a tile's libraries sets every header of its own, on every answer.
    if (isMirrorPath(c.req.path)) return;
    if (c.req.path.startsWith('/a/') && c.res.status === 200) {
      // A picture: it may do nothing, and the owner's browser may keep it an hour.
      // A policy counts only for a document; should a browser ever show the picture as one, it is sandboxed too.
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('Cache-Control', 'private, max-age=3600');
      // The shell may be on another site than the widget origin; the signed address is what guards it.
      c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    } else {
      c.header('Content-Security-Policy', csp);
      // A widget document, the owner's, a
      // shared one, a public link's and a page's, may be kept by the browser that asked, which asks
      // again before each use (304 while unchanged), and by no shared cache. Everything else here,
      // a library's preview and every refusal included, is kept by nobody.
      const document = (c.res.status === 200 || c.res.status === 304) && /^\/[wspv]\//.test(c.req.path);
      // A visitor's preview is the same for everyone and names its version: anyone may keep it a day.
      const visitors = (c.res.status === 200 || c.res.status === 304) && c.req.path.startsWith('/gallery/');
      c.header('Cache-Control', visitors ? `public, max-age=${VISITOR_PREVIEW_MAX_AGE_S}, immutable` : document ? 'private, no-cache' : 'no-store');
    }
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', WIDGET_PERMISSIONS_POLICY);
    if (!c.res.headers.has('Cross-Origin-Resource-Policy')) c.header('Cross-Origin-Resource-Policy', 'same-site');
    // A widget document is never for search engines; a public one least of all.
    c.header('X-Robots-Tag', ROBOTS);
  });
  // The mirror of the two code hosts. Only GET and HEAD, only as a script, at
  // most MIRROR_REQUESTS_PER_MINUTE per client address; a file that is kept, or 404. It never makes
  // the hub fetch anything (tile-libraries.ts), and with TILE_LIBRARIES=direct it answers 404. A 304
  // comes from the kept hash before anything of the file is read; the file streams from the disk a
  // piece at a time, as the given files under /f/ do, at most MIRROR_SENDING answers at once (then
  // 503); every refusal is `no-store`. At most `sendingPerClient` of those places for one client (an
  // IPv6 client by its /48: sendingKey), and a send its reader takes slower than the least rate is
  // cut, its connection too (as a download of one's tiles: 16 KB a second, from 30 s on). The rate is
  // that of the last `sendGraceMs`, not the average since the start: the connection's buffers in the
  // kernel take several MB of a file at once, and on that average a reader who never reads would hold
  // its place for minutes (8 MB at 16 KB a second: over 8 minutes); so it goes about 35 s after it stopped.
  const mirrorLimiter = new RateLimiter(MIRROR_REQUESTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const sending = new Map<string, number>();
  let sendingAll = 0;
  const mirror = async (c: Context): Promise<Response> => {
    const refuse = (status: number, text: string, extra: Record<string, string> = {}): Response =>
      new Response(c.req.method === 'HEAD' ? null : text, { status, headers: { ...MIRROR_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return refuse(405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const destination = c.req.header('sec-fetch-dest')?.trim().toLowerCase();
    if ((destination !== undefined && !MIRROR_DESTINATIONS.has(destination)) || c.req.header('service-worker') !== undefined) {
      return refuse(403, "A tile's library is loaded by a tile, as a script.");
    }
    const client = clientKey(c, config);
    if (!mirrorLimiter.take(client)) return refuse(429, 'Too many requests; try again in a minute.', { 'Retry-After': '60' });
    const url = new URL(c.req.url);
    if (url.search) return refuse(404, 'Not found');
    const found = await ctx.libraries.answer(url.pathname);
    if (found === 'busy') return refuse(503, 'Busy, try again in a moment', { 'Retry-After': '5' });
    if (!found) return refuse(404, 'Not found');
    const etag = `"${found.sha256}"`;
    // An exact version never changes: any browser, and a proxy in front, may keep it for a year.
    const headers = { ...MIRROR_HEADERS, 'Content-Type': MIRROR_TYPE, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag };
    const held = (c.req.header('if-none-match') ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
    if (held) return new Response(null, { status: 304, headers });
    const sized = { ...headers, 'Content-Length': String(found.size) };
    if (c.req.method === 'HEAD') {
      const stat = await fs.promises.stat(found.file).catch(() => null);
      return stat?.isFile() && stat.size === found.size ? new Response(null, { status: 200, headers: sized }) : refuse(404, 'Not found');
    }
    const b = ctx.libraries.bounds;
    const sender = sendingKey(client);
    if (sendingAll >= b.sendingAtOnce || (sending.get(sender) ?? 0) >= b.sendingPerClient) return refuse(503, 'Busy, try again in a moment', { 'Retry-After': '5' });
    // The place is taken before anything is awaited (requests that come together are counted as they
    // come), until the file was handed over whole, the reader went, or the send was cut.
    sendingAll++;
    sending.set(sender, (sending.get(sender) ?? 0) + 1);
    let ended = false;
    let file: fs.promises.FileHandle | null = null;
    let check: NodeJS.Timeout | null = null;
    const end = (): void => {
      if (ended) return;
      ended = true;
      if (check) clearInterval(check);
      sendingAll--;
      const left = (sending.get(sender) ?? 1) - 1;
      if (left > 0) sending.set(sender, left);
      else sending.delete(sender);
      void file?.close().catch(() => {});
    };
    file = await fs.promises.open(found.file, 'r').catch(() => null);
    const stat = await file?.stat().catch(() => null);
    if (!file || !stat?.isFile() || stat.size !== found.size) {
      end();
      return refuse(404, 'Not found');
    }
    const handle = file;
    const began = Date.now();
    let given = 0;
    let queued = 0;
    // What the reader had taken at each look, the last `sendGraceMs` of them: the rate is over that stretch.
    const looks: { ms: number; given: number }[] = [{ ms: 0, given: 0 }];
    const cut = connectionOf(c);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        check = setInterval(() => {
          const ms = Date.now() - began;
          looks.push({ ms, given });
          while (looks.length > 2 && looks[1]!.ms <= ms - b.sendGraceMs) looks.shift();
          const since = looks[0]!;
          if (ms < b.sendGraceMs || given - since.given >= (b.sendMinRate * (ms - since.ms)) / 1000) return;
          end();
          // The connection goes: what waits in its buffers is let go, and the reader gets the answer short
          // of its length. A request without a connection (a test's) ends in an error instead.
          if (cut()) return;
          try {
            controller.error(new Error('the script was read too slowly'));
          } catch {
            // Closed already.
          }
        }, b.sendCheckMs);
        check.unref?.();
      },
      async pull(controller) {
        // What the reader has taken: every piece before the one it asks for now.
        given = queued;
        if (ended) return;
        try {
          const piece = Buffer.allocUnsafe(Math.min(MIRROR_PIECE, found.size - queued));
          const { bytesRead } = piece.byteLength > 0 ? await handle.read(piece, 0, piece.byteLength, queued) : { bytesRead: 0 };
          if (ended) return;
          if (bytesRead > 0) {
            queued += bytesRead;
            controller.enqueue(new Uint8Array(piece.buffer, piece.byteOffset, bytesRead));
          }
          if (bytesRead === 0 || queued >= found.size) {
            end();
            controller.close();
          }
        } catch (error) {
          end();
          controller.error(error);
        }
      },
      cancel() {
        end();
      },
    });
    return new Response(body, { status: 200, headers: sized });
  };
  app.all('/npm/*', mirror);
  app.all('/gh/*', mirror);
  app.all('/ajax/libs/*', mirror);
  // The document of a public page is reachable without a login, like the page: the same limit, in a
  // table of this listener's own that forgets when full.
  const limiter = publicLimiter();
  const limitPublic = async (c: Context, next: () => Promise<void>) => {
    if (!limiter.take(clientKey(c, config))) {
      c.header('Retry-After', '60');
      return c.text('Too many requests; try again in a minute.', 429);
    }
    await next();
  };
  app.use('/p/*', limitPublic);
  // A page's documents are reachable without a login too.
  app.use('/v/*', limitPublic);
  // The documents asked for with an account's own addresses (its widgets, what
  // is shared with it, the library's previews) have a limit of that account's, taken once the address
  // is known to be the hub's and before anything is looked up.
  const accountLimiter = new RateLimiter(DOCUMENT_REQUESTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const tooMany = (c: Context, account: string): Response | null => {
    if (accountLimiter.take(account)) return null;
    c.header('Retry-After', '60');
    // Shown inside the tile, whose frame does not load again by itself.
    return c.text('This board asked for its tiles too often in the last minute. Reload the page in a minute to see this one.', 429);
  };
  // What was compressed, per version and encoding; a large one in a worker.
  const bodies = new CompressedBodies({
    compressBeside: (bytes, encoding) => ctx.workers.run<Uint8Array>('compress', { bytes, encoding }, transferOf(bytes)),
  });

  const notFound = (c: Context): Response =>
    c.html('<!doctype html><meta charset="utf-8"><title>Not found</title><p>Widget not found.</p>', 404);
  const forbidden = (c: Context): Response =>
    c.html('<!doctype html><meta charset="utf-8"><title>Forbidden</title><p>This widget address is not valid or has expired.</p>', 403);

  /**
   * A widget document for `account` (whose document it is: its owner, or for a
   * library's preview the one looking). `source` names the stored page exactly (a snapshot's digest),
   * or is null where no such name is at hand. `pictures` are the widget's given pictures
   * at the addresses sealed for this viewer, settled before the version: they go into the document,
   * so they are part of what its version is remembered by, and a document never comes from what was
   * kept with a picture's address that is no longer its own.
   */
  const serve = (c: Context, html: string, name: string, theme: ThemeFile, account: string, source: string | null, pictures: Record<string, string> = {}): Response => {
    // The version is the document as sent. Known from what it is made of (the
    // snapshot, the widget, the theme as it goes in), a request whose inputs are unchanged is answered
    // without rendering or hashing it. A browser that holds the version, in any encoding, is answered
    // 304 before anything is compressed; otherwise the body comes from what was compressed before, or
    // is compressed now when small, or goes as it is while a worker compresses it.
    const tokens = themeTokenSet(theme);
    const hasPictures = Object.keys(pictures).length > 0;
    // The language of the page the frame is on, from its address (`locale=`, which the page's frame
    // address puts in): it goes to the SDK and fills a page's strings block. Only the language, so that
    // a document is at most two versions however many regions are asked for; the SDK reads the locale
    // from its own address. A document asked for without one gets no language (the SDK then follows the
    // browser) and its strings in English.
    const given = c.req.query('locale');
    const lang = given === undefined ? null : frameLanguage(given);
    // A picture's address stays the same for an hour (Sealer.sealSteady), so that it can be
    // part of the inputs and a revalidation within the hour is still answered 304.
    const inputs =
      source === null
        ? null
        : `${source}\n${name}\n${JSON.stringify(tokens)}\n${lang ?? '-'}${hasPictures ? `\n${JSON.stringify(pictures)}` : ''}`;
    let rendered: Buffer | null = null;
    const render = (): Buffer => {
      // A page that holds both languages, in the viewer's; then the tiles' origin in place of a code
      // host's, in the page as it is sent, so that its version, its ETag and what is kept compressed
      // are of the page as sent.
      if (rendered) return rendered;
      const page = renderTolerant(html, lang ?? 'en').html;
      const sdk = sdkScriptTag({ name, shellOrigin: config.publicOrigin, theme: tokens, ...(hasPictures ? { pictures } : {}), ...(lang ? { lang } : {}) });
      rendered = Buffer.from(injectSdk(replaceHosts(page, config.widgetOrigin, libraries), sdk), 'utf8');
      return rendered;
    };
    const digest = bodies.version(inputs, render);
    // One address per language: two viewers of one public link in two languages do not take turns
    // dropping what the other's was compressed to, and a region names no address of its own.
    const address = `${c.req.path.startsWith('/w/') ? `${c.req.path}?v=${c.req.query('v') ?? ''}` : c.req.path}${lang ? `#${lang}` : ''}`;
    const held = heldVersion(c.req.header('if-none-match'), digest);
    if (held) {
      bodies.serves(address, digest);
      return new Response(null, { status: 304, headers: { ETag: held, Vary: 'Accept-Encoding' } });
    }
    const { body, encoding } = bodies.body(account, address, digest, render, negotiateEncoding(c.req.header('accept-encoding')));
    const headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8', Vary: 'Accept-Encoding', ETag: etagOf(digest, encoding) };
    if (encoding) headers['Content-Encoding'] = encoding;
    return c.body(body as Uint8Array<ArrayBuffer>, 200, headers);
  };

  const SEALED = /^[A-Za-z0-9_-]{1,800}$/;
  /** Whose the visitors' previews are counted as where compressed bodies are kept: no account's name (handles have no `@`). */
  const VISITORS = '@visitors';
  app.get('/w/:user/:name', (c) => {
    const user = c.req.param('user');
    const name = c.req.param('name');
    if (!USER_ID_PATTERN.test(user) || !WIDGET_NAME_PATTERN.test(name)) return notFound(c);
    const search = new URL(c.req.url).search;
    return c.redirect(`/w/${user}/${name}/${search}`, 308);
  });
  for (const prefix of ['s', 'p', 'v', 'l']) {
    app.get(`/${prefix}/:sealed`, (c) => {
      const sealed = c.req.param('sealed');
      return SEALED.test(sealed) ? c.redirect(`/${prefix}/${sealed}/`, 308) : notFound(c);
    });
  }

  app.get('/w/:user/:name/', async (c) => {
    const user = c.req.param('user');
    const name = c.req.param('name');
    if (!USER_ID_PATTERN.test(user) || !WIDGET_NAME_PATTERN.test(name)) return notFound(c);
    let view: BoardView = 'draft';
    if (ctx.server) {
      // Checked before anything is looked up, so an invalid address reveals nothing.
      const v = c.req.query('v') ?? '';
      const token = c.req.query('t') ?? '';
      if (!(BOARD_VIEWS as readonly string[]).includes(v) || !ctx.server.signer.verify(token, user, name, v as BoardView)) {
        return forbidden(c);
      }
      // A suspended account's documents are as if they did not exist,
      // also at an address made before (before a 304 or a kept body); and a deleted
      // account's, whatever this process still keeps of it.
      if (!ctx.server.accounts.servable(user)) return notFound(c);
      const refused = tooMany(c, user);
      if (refused) return refused;
      view = v as BoardView;
    }
    // In server mode the page and the snapshot's digest come from the same snapshot, so that the
    // version remembered for them is this page's.
    const loaded = ctx.server ? await ctx.server.snapshots.get(user, view) : undefined;
    const html = loaded === undefined ? await ctx.boards.html(user, name, view) : documentOf(loaded, name);
    if (html === null) return notFound(c);
    // In local mode the folder's page as it is shown names what the hub fetches.
    if (!ctx.server) ctx.libraries.shown(user, html);
    const pictures = ctx.server ? ctx.server.givenFiles.sealWidgetPictures(user, name, ctx.server.sealer, config.widgetOrigin, { kind: 'owner', view }) : {};
    return serve(c, html, name, await ctx.boards.theme(user, view), user, loaded ? `${view}:${loaded.digest}` : null, pictures);
  });

  app.notFound(notFound);
  const logError = widgetErrorLog();
  app.onError((error, c) => {
    // A stored snapshot could not be read beside the main loop in time.
    if (error instanceof BusyError) return c.text('Busy, try again in a moment', 503);
    logError(error);
    return c.text('Internal error', 500);
  });
  const widgetApp: WidgetApp = Object.assign(app, { compressedBodies: bodies });
  if (!ctx.server) return widgetApp;
  const server: ServerParts = ctx.server;
  // The accounts' sites: the owner's addresses with a limit of their own.
  registerSiteServing(app, ctx, sites, siteLimiter());

  // Someone else's widget, for the viewer the address was sealed for. The
  // viewer's light or dark, style and text size are used, so the widget matches the board it sits on,
  // and nothing else of their theme, which would tell its owner who looks (themeForAnotherAccount).
  app.get('/s/:sealed/', async (c) => {
    const fields = server.sealer.open('shared', c.req.param('sealed'));
    if (!fields?.o || !fields.w || !fields.u) return forbidden(c);
    const refused = tooMany(c, fields.u);
    if (refused) return refused;
    const look = themeForAnotherAccount(await ctx.boards.theme(fields.u, 'draft'));
    // From another server: the copy this one holds, for whoever took the tile.
    const received = await server.others?.tile(fields.u, fields.o, fields.w);
    if (received) {
      const html = await server.others!.page(received);
      if (html === null) return notFound(c);
      ctx.libraries.shown(fields.u, html);
      const { server: from, share } = received.share;
      return serve(c, html, fields.w, look, fields.u, JSON.stringify([from, share, received.revision]));
    }
    const target = await sharedWidget(ctx, fields.u, fields.o, fields.w);
    if (!target) return notFound(c);
    const loaded = await server.snapshots.get(target.owner.id, 'published');
    const html = documentOf(loaded, target.name);
    if (html === null) return notFound(c);
    const pictures = server.givenFiles.sealWidgetPictures(target.owner.id, target.name, server.sealer, config.widgetOrigin, { kind: 'shared', viewer: fields.u });
    return serve(c, html, target.name, look, target.owner.id, `published:${loaded!.digest}`, pictures);
  });

  // The owner's background picture: only at an address signed for its owner,
  // with its own type, never sniffed, and allowed to do nothing at all. Widgets never get this address.
  app.get('/a/:user/:name', async (c) => {
    const user = c.req.param('user');
    const name = c.req.param('name');
    const version = c.req.query('v') ?? '';
    const token = c.req.query('t') ?? '';
    if (!USER_ID_PATTERN.test(user) || name !== 'background' || !/^[A-Za-z0-9_-]{1,40}$/.test(version) || !server.signer.verifyAsset(token, user, name, version)) {
      return forbidden(c);
    }
    // A deleted account's picture is not served, whatever is still on the disk.
    if (!server.accounts.exists(user)) return notFound(c);
    const asset = await server.assets.read(user, name);
    if (!asset || asset.info.version !== version) return notFound(c);
    const response = c.body(new Uint8Array(asset.bytes), 200, { 'Content-Type': asset.info.type });
    return response;
  });

  // A widget on someone's page, for the visitor the address was sealed for, with the page's look.
  // The page must still be on, and the one check must still admit the visitor.
  app.get('/v/:sealed/', async (c) => {
    const fields = server.sealer.open('page', c.req.param('sealed'));
    const visitor = visitorFromCode(fields?.v);
    if (!fields?.o || !fields.w || !fields.v || !visitor) return forbidden(c);
    if (!server.pages.isOn(fields.o)) return notFound(c);
    const target = await sharedWidget(ctx, visitor, fields.o, fields.w);
    if (!target || !hasOwnPage(target.manifest)) return notFound(c);
    const published = await server.snapshots.get(fields.o, 'published');
    const html = published?.html.get(target.name);
    if (!published || html === undefined) return notFound(c);
    const picture = server.pages.settings(fields.o).background && (await server.assets.info(fields.o, 'background')) !== null;
    const pictures = server.givenFiles.sealWidgetPictures(fields.o, target.name, server.sealer, config.widgetOrigin, { kind: 'page', visitorCode: fields.v });
    return serve(c, html, target.name, pageTheme(published.snapshot.theme, picture), fields.o, `published:${published.digest}`, pictures);
  });

  // A preview of the library: for the viewer and the session it was
  // sealed for, while that session still acts for that account, and only while what it shows is
  // still there as it was (an entry's version, a starter not hidden, a prepared copy's hash). It is
  // served like every widget document (its policy and its sandbox) with the viewer's
  // theme; the page answers its messages with the example and nothing of the viewer.
  app.get('/l/:sealed/', async (c) => {
    const fields = server.sealer.open(PREVIEW_PURPOSE, c.req.param('sealed'));
    const { u: viewer, s: session, k: kind, i: id, v: version, l: lang } = fields ?? {};
    if (!viewer || !session || !kind || !id || !version || (lang !== 'en' && lang !== 'de')) return forbidden(c);
    if (server.accounts.sessionActs(session)?.account !== viewer) return forbidden(c);
    const refused = tooMany(c, viewer);
    if (refused) return refused;
    const library = server.library;
    let html: string | null = null;
    let name = '';
    if (kind === 'e') {
      const entry = library.visibleEntry(id);
      if (entry && String(entry.version) === version) {
        html = entry.files.find((f) => f.path === 'index.html')?.content ?? null;
        name = entry.widget;
      }
    } else if (kind === 's') {
      // The page a take writes, which holds both languages: serve() fills it in the frame's.
      const starter = library.visibleStarter(id);
      if (starter && String(starter.version) === version) {
        html = starter.files.find((f) => f.path === 'index.html')?.content ?? null;
        name = starter.name;
      }
    } else if (kind === 'g') {
      // An idea of a gallery the hub follows: only while it is listed in the version sealed.
      const idea = server.galleries.store.idea(id);
      if (idea && String(idea.version) === version) {
        html = idea.files.find((f) => f.path === 'index.html')?.content ?? null;
        name = idea.name;
      }
    } else if (kind === 'q') {
      // A proposal to the gallery, for the administrators and its person: only while its files are those sealed.
      const proposal = server.proposals?.one(id);
      if (proposal && proposal.hash.slice(0, 16) === version && (proposal.user === viewer || server.invitations.isAdmin(viewer))) {
        html = proposal.files.find((f) => f.path === 'index.html')?.content ?? null;
        name = proposal.name;
      }
    } else if (kind === 'p' && WIDGET_NAME_PATTERN.test(id)) {
      // The owner's own copy, as the tile's Share dialog shows it: only while it is the copy it was sealed for.
      const prepared = library.prepared(viewer, id);
      const page = prepared?.files.find((f) => f.path === 'index.html');
      if (prepared && page && readCopy(prepared.files, prepared.problems, id, (project) => server.projects.standing(viewer, project)).shown === version) {
        html = page.content;
        name = id;
      }
    }
    if (html === null) return notFound(c);
    // A page stored here, shown to a signed-in person, names what is fetched for
    // them, within a day's budget of their previews; what is not
    // fetched for a bound, the preview says.
    const { held } = ctx.libraries.shown(viewer, html);
    // A preview is kept by nobody (no-store), so it is never revalidated: no version is remembered.
    return serve(c, held ? withPreviewNotice(html, lang) : html, name, await ctx.boards.theme(viewer, 'draft'), viewer, null);
  });

  // A visitor's preview of a starter or an idea of a followed gallery, on a hub with open
  // registration: the same document for everyone, with the standard look (the page tells the tile the
  // look it shows, as it does a signed-in preview), and answered by the page with its made-up example
  // alone. Its address names kind, id and version; the frame's `locale`, its only query, gives its language.
  // Nothing is fetched for it: only an account's own action fetches a tile's libraries.
  if (visitorsWelcome(config)) {
    app.use('/gallery/*', limitPublic);
    app.get('/gallery/:kind/:id/:version/', (c) => {
      const query = new URL(c.req.url).searchParams;
      if ([...query.keys()].some((key) => key !== 'locale')) return notFound(c);
      const found = visitorPreviewPage(server, c.req.param('kind'), c.req.param('id'), c.req.param('version'));
      if (!found) return notFound(c);
      const { kind, id, version } = c.req.param();
      return serve(c, found.html, found.name, DEFAULT_THEME, VISITORS, `visitors:${kind}:${id}:${version}`);
    });
  }

  // A public link's widget, with the owner's theme.
  app.get('/p/:sealed/', async (c) => {
    const fields = server.sealer.open('public', c.req.param('sealed'));
    if (!fields?.h) return forbidden(c);
    // A suspended account's public links are as if they did not exist.
    const found = server.sharing.publicLinkByHash(fields.h);
    const link = found && !server.accounts.suspended(found.owner) ? found : null;
    const published = link ? await server.snapshots.get(link.owner, 'published') : null;
    const html = link ? published?.html.get(link.widget) : undefined;
    const shown = link ? published?.snapshot.widgets[link.widget] : undefined;
    if (!link || !published || !shown || !hasOwnPage(shown.manifest) || html === undefined) {
      return notFound(c);
    }
    const pictures = server.givenFiles.sealWidgetPictures(link.owner, link.widget, server.sealer, config.widgetOrigin, { kind: 'public', linkHash: fields.h });
    return serve(c, html, link.widget, themeWithoutBackground(published.snapshot.theme), link.owner, `published:${published.digest}`, pictures);
  });

  // Files and pictures handed from a workspace to its person: only
  // here, at an address sealed for one viewer and checked at every request. A picture is shown, in a
  // frame of the board or in the chat, never as a page of its own:
  // `Sec-Fetch-Dest: document` is 403 for it as for every widget path. A file that is no picture is a
  // download: a top-level navigation is how a download starts, so that is the one destination it
  // answers, and never inside a frame, an object or an embed. The bytes stream from disk: the main
  // loop holds a piece at a time, never the file.
  const fileFail = (c: Context, status: 403 | 404, message: string): Response =>
    c.text(message, status, {
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': ROBOTS,
    });
  const fileLimiter = givenFileLimiter();
  const refusedLimiter = givenFileLimiter(Date.now, GIVEN_FILE_REFUSALS_PER_MINUTE);
  const fileBody = (file: { path: string; size: number }): ReadableStream<Uint8Array> => Readable.toWeb(fs.createReadStream(file.path)) as ReadableStream<Uint8Array>;
  const serveFile = (c: Context, found: { file: StoredGivenFile; path: string }, dest: string): Response => {
    const { file } = found;
    const answers = server.givenFiles.answers;
    if (file.picture) {
      if (dest === 'document') {
        answers.notValid++;
        return fileFail(c, 403, 'A picture is shown on its board or in the chat, not on its own.');
      }
      answers.served++;
      return new Response(fileBody({ path: found.path, size: file.size }), {
        status: 200,
        headers: {
          'Content-Type': file.type,
          'Content-Length': String(file.size),
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          // A widget's frame has an opaque origin, which is no site's: only `cross-origin` lets it show a picture.
          'Cross-Origin-Resource-Policy': 'cross-origin',
          // The address names this file: what it answers never changes, so the browser keeps
          // it for good, and a widget that shows it again costs the hub nothing.
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Referrer-Policy': 'no-referrer',
          'X-Robots-Tag': ROBOTS,
        },
      });
    }
    if (FRAME_DESTINATIONS.has(dest)) {
      answers.notValid++;
      return fileFail(c, 403, 'A file cannot be shown inside a frame.');
    }
    answers.served++;
    return new Response(fileBody({ path: found.path, size: file.size }), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(file.size),
        'Content-Disposition': contentDispositionAttachment(file.name),
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': ROBOTS,
      },
    });
  };

  app.get('/f/:sealed', async (c) => {
    const client = clientKey(c, config);
    // Each answer counted by what it was, for the metrics (fixed labels).
    const answers = server.givenFiles.answers;
    const tooMany = (): Response => {
      answers.tooMany++;
      c.header('Retry-After', '60');
      return c.text('Too many requests; try again in a minute.', 429);
    };
    // An address that is refused is counted apart from those that are served, so that
    // nonsense a widget asks for cannot spend what its viewer's own pictures need.
    const refuse = (status: 403 | 404, message: string): Response => {
      if (!refusedLimiter.take(client)) return tooMany();
      if (status === 403) answers.notValid++;
      else answers.notFound++;
      return fileFail(c, status, message);
    };
    // An address with a query is none (it would make the browser fetch an unchanging picture again).
    if (c.req.url.includes('?')) return refuse(404, 'File not found.');
    const fields = server.sealer.open(GIVEN_FILE_PURPOSE, c.req.param('sealed'));
    if (!fields?.k || !fields.o) return refuse(403, 'This file address is not valid or has expired.');
    // A suspended account's files and pictures are as if they did not
    // exist, also at an address made before.
    if (!server.accounts.servable(fields.o)) return refuse(404, 'File not found.');
    const dest = c.req.header('sec-fetch-dest')?.trim().toLowerCase() ?? '';

    if (fields.k === 'cf') {
      const { o: owner, id, s: session } = fields;
      if (!id || !session) return refuse(403, 'This file address is not valid.');
      // Only while the session it was made for still acts for the account: signing out ends it.
      if (server.accounts.sessionActs(session)?.account !== owner) return refuse(403, 'This file address is no longer valid.');
      const found = server.givenFiles.file(owner, id);
      if (!found || found.file.kind !== 'chat') return refuse(404, 'File not found or expired.');
      // A limit of its own, so that a board with many pictures is not refused its own.
      if (!fileLimiter.take(client)) return tooMany();
      return serveFile(c, found, dest);
    }

    if (fields.k === 'wp') {
      const { o: owner, w: widget, p: key, i: id, a: access } = fields;
      if (!widget || !key || !id || !access) return refuse(403, 'This picture address is not valid.');
      if (access === 'o') {
        const view = fields.bv === 'published' ? 'published' : fields.bv === 'draft' ? 'draft' : null;
        if (!view) return refuse(403, 'This picture address is not valid.');
        const snap = await server.snapshots.get(owner, view);
        if (!snap?.snapshot.widgetDirs.includes(widget)) return refuse(404, 'Picture not found.');
      } else if (access === 's') {
        if (!fields.u) return refuse(403, 'This picture address is not valid.');
        if (!(await sharedWidget(ctx, fields.u, owner, widget))) return refuse(404, 'Picture not found.');
      } else if (access === 'v') {
        const visitor = visitorFromCode(fields.v);
        if (!visitor) return refuse(403, 'This picture address is not valid.');
        if (!server.pages.isOn(owner)) return refuse(404, 'Picture not found.');
        const target = await sharedWidget(ctx, visitor, owner, widget);
        if (!target || !hasOwnPage(target.manifest)) return refuse(404, 'Picture not found.');
      } else if (access === 'p') {
        if (!fields.h) return refuse(403, 'This picture address is not valid.');
        const link = server.sharing.publicLinkByHash(fields.h);
        if (!link || link.owner !== owner || link.widget !== widget) return refuse(404, 'Picture not found.');
        const info = (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[widget];
        if (!info || !hasOwnPage(info.manifest)) return refuse(404, 'Picture not found.');
      } else {
        return refuse(403, 'This picture address is not valid.');
      }
      // The address names the file it was made for; one replaced under its key is gone.
      const now = server.givenFiles.getWidgetPicture(owner, widget, key);
      if (!now || now.id !== id) return refuse(404, 'Picture not found.');
      const found = server.givenFiles.file(owner, id);
      if (!found || !found.file.picture || found.file.kind !== 'widget') return refuse(404, 'Picture not found.');
      // A limit of its own, so that a board with many pictures is not refused its own.
      if (!fileLimiter.take(client)) return tooMany();
      return serveFile(c, found, dest);
    }

    return refuse(403, 'This file address is not valid.');
  });

  return widgetApp;
}
