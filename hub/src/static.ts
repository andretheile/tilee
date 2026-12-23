// Serves the built shell (production mode) with a single-page fallback.
//
// The shell is one application, but its policy is made per page load: the
// frame sources are the widget origin and exactly the embed hosts that the page being opened needs,
// for the person opening it:
//
//   /<handle>        the embeds of that page this visitor may see (the one access check, pageFor)
//   /p/<token>       the public link's embed, when it is one
//   everything else  the signed-in account's own allowed embeds and the embeds of others it may see
//
// The hosts are also written into the page (`<meta name="board-frame-hosts">`), so the shell knows
// what its policy allows: a host that becomes needed later (a consent given, a page opened by a
// link) means a fresh load, which brings a fresh policy. The shell crosses between a page and the
// board with a full load for the same reason. A host of an account the page does not show is never
// listed.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Context } from 'hono';
import { idOf } from './account-ids.ts';
import { sessionUser } from './auth.ts';
import {
  compressPayload,
  etagFor,
  isCompressibleExt,
  isPrecompressedSidecar,
  matchesIfNoneMatch,
  negotiateEncoding,
  sidecarSuffix,
  SUPPORTED_ENCODINGS,
  type ContentEncoding,
} from './compress.ts';
import type { HubConfig } from './config.ts';
import type { HubContext } from './context.ts';
import { isInside } from './files.ts';
import { pageBuildOf, withPageBuild } from './page-build.ts';
import { pageVisitor } from './pages-api.ts';
import { publicTarget } from './public-api.ts';
import { boardFrameHosts, embedInfo, pageFor } from './shares.ts';
import { EMBED_HOST_PATTERN, isReservedHandle } from './shared/types.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const ROBOTS_NONE = 'noindex, nofollow';
const PAGE_ROUTE = /^\/([a-z0-9][a-z0-9_-]{0,39})\/?$/;

/** Whether a path of the shell is the page of a handle, `/<handle>`. */
export function isPageRoute(pathname: string): boolean {
  const page = PAGE_ROUTE.exec(pathname)?.[1];
  return page !== undefined && !isReservedHandle(page);
}
const PUBLIC_ROUTE = /^\/p\/([A-Za-z0-9_-]{1,100})\/?$/;

/**
 * Whether the document at `pathname` shows something of one person to anyone, a person's page or a
 * public link, rather than the app: added to a phone's home screen, it opens that page again under
 * its own title, so its document has neither the app's manifest nor its name (withHomeScreen).
 */
export function isPublicDocument(pathname: string): boolean {
  return isPageRoute(pathname) || PUBLIC_ROUTE.test(pathname);
}

const MANIFEST_LINK = /\s*<link rel="manifest" [^>]*>/;
const APP_TITLE_META = /(\s*<meta name="apple-mobile-web-app-title" content=")[^"]*("[^>]*>)/;

/**
 * The page's document (shell/index.html) as a phone's home screen reads it: the app's documents
 * carry the operator's app name as the name under the icon; a public document loses that name and
 * the manifest's link (isPublicDocument). The icon stays on both.
 */
export function withHomeScreen(html: string, appName: string, publicDocument: boolean): string {
  if (publicDocument) return html.replace(MANIFEST_LINK, '').replace(APP_TITLE_META, '');
  return html.replace(APP_TITLE_META, (_, before: string, after: string) => `${before}${escapeAttribute(appName)}${after}`);
}

function escapeAttribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The address of the web app manifest (for Android and desktop browsers), linked by shell/index.html. */
export const MANIFEST_PATH = '/manifest.webmanifest';

/**
 * The web app manifest: the same for everyone who asks, without a session. It starts at the board
 * (`/`), not at the address the app was added from, which may be a settings route or a one-time
 * link (an invitation, a password reset). The colours are the page's light ground (the theme-color
 * metas of shell/index.html); the icons lie in shell/public, each also usable as a maskable icon
 * (the mark keeps to the middle of the square).
 */
export function webManifest(appName: string): string {
  const icons = [192, 512].flatMap((size) =>
    (['any', 'maskable'] as const).map((purpose) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose })),
  );
  return JSON.stringify({
    name: appName,
    short_name: appName,
    // The installed app's identity, kept if its start address ever changes (its devices' notifications with it).
    id: '/',
    start_url: '/',
    display: 'standalone',
    background_color: '#f4f5f7',
    theme_color: '#f4f5f7',
    icons,
  });
}

/** Answers the manifest, like an unhashed file of the build: checked again on each use, by its ETag. */
export function serveManifest(config: HubConfig) {
  const body = webManifest(config.appName);
  const etag = etagFor(body);
  return (c: Context): Response => {
    const headers: Record<string, string> = {
      'Content-Type': TYPES['.webmanifest'] ?? 'application/manifest+json',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ETag: etag,
    };
    if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers });
    return c.body(body, 200, headers);
  };
}

/**
 * The shell loads nothing from third parties; this policy makes the browser enforce that. `frames`
 * are the embed hosts this load may frame, each checked again here.
 */
export function shellCsp(config: HubConfig, frames: readonly string[] = []): string {
  const hosts = frames.filter((host) => EMBED_HOST_PATTERN.test(host)).map((host) => `https://${host}`);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // The owner's background picture comes from the widget origin.
    `img-src 'self' data: ${config.widgetOrigin}`,
    "font-src 'self' data:",
    "connect-src 'self'",
    [`frame-src ${config.widgetOrigin}`, ...hosts].join(' '),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The bytes a `Range` header asks for: null for none, for several and for a header that is not one, which
 * all get the whole file (RFC 9110, 14.2); 'none' for one that begins after the file's end.
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'none' | null {
  const asked = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!asked || (!asked[1] && !asked[2])) return null;
  const last = size - 1;
  if (!asked[1]) {
    // "-500": the last 500.
    const count = Number(asked[2]);
    return count === 0 || size === 0 ? 'none' : { start: Math.max(0, size - count), end: last };
  }
  const start = Number(asked[1]);
  const end = asked[2] ? Number(asked[2]) : Infinity;
  if (end < start) return null;
  return start > last ? 'none' : { start, end: Math.min(end, last) };
}

async function readFileIfExists(file: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? await fs.readFile(file) : null;
  } catch {
    return null;
  }
}

/** What one load of the shell at `pathname` may frame, and whether search engines may index it. */
async function loadScope(ctx: HubContext, c: Context, pathname: string): Promise<{ frames: string[]; indexing: boolean }> {
  const server = ctx.server;
  if (!server) return { frames: [], indexing: false };
  const session = sessionUser(ctx, c);
  const page = PAGE_ROUTE.exec(pathname)?.[1];
  if (page && !isReservedHandle(page)) {
    // The same visitor and the same check as GET /api/pages/:handle. An unknown handle and a page
    // that is off get the same answer: no frames, not indexed.
    const owner = idOf(server.db, page);
    const who = pageVisitor(server, session?.user ?? '', owner, new URL(c.req.url).searchParams.get('as') ?? undefined);
    const built = who ? await pageFor(ctx, who.visitor, owner, who.viewer) : null;
    return { frames: built?.page.frameHosts ?? [], indexing: built?.page.indexing ?? false };
  }
  const token = PUBLIC_ROUTE.exec(pathname)?.[1];
  if (token) {
    const target = await publicTarget(server, token);
    const embed = target ? embedInfo(server, target.link.owner, target.manifest) : null;
    return { frames: embed?.allowed ? [embed.host] : [], indexing: false };
  }
  return { frames: session ? await boardFrameHosts(ctx, session.user) : [], indexing: false };
}

export function serveShell(ctx: HubContext) {
  const config = ctx.config;
  const root = config.shellDistDir;

  return async (c: Context): Promise<Response> => {
    const headers: Record<string, string> = {
      'Content-Security-Policy': shellCsp(config),
      // Kept by nobody, but a file of the build (below): a refusal and the page's HTML.
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      // No page of a board is for search engines, unless its owner says so.
      'X-Robots-Tag': ROBOTS_NONE,
    };

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('Bad request', 400, headers);
    }
    const file = path.resolve(root, `.${path.posix.normalize(pathname)}`);
    // A pre-compressed file of the build (.br, .gz, .zst) is never served by its
    // own address; judged by the file the address leads to, so that a slash after it changes nothing.
    if (isPrecompressedSidecar(file)) return c.text('Not found', 404, headers);
    if (isInside(root, file) && file !== root && pathname !== '/index.html') {
      const content = await readFileIfExists(file);
      if (content) {
        const ext = path.extname(file).toLowerCase();
        // Only /assets/ holds files whose names carry their content's hash (Vite's build): those, and
        // nothing else, may be kept for a year by anyone.
        const immutable = pathname.startsWith('/assets/');
        headers['Content-Type'] = TYPES[ext] ?? 'application/octet-stream';
        headers['Cache-Control'] = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';

        let body: Uint8Array = new Uint8Array(content);
        let encoding: ContentEncoding | null = null;
        if (isCompressibleExt(ext)) {
          headers['Vary'] = 'Accept-Encoding';
          const accept = c.req.header('accept-encoding');
          const preferred = negotiateEncoding(accept, SUPPORTED_ENCODINGS);
          if (preferred) {
            const sidecar = await readFileIfExists(`${file}${sidecarSuffix(preferred)}`);
            if (sidecar && sidecar.byteLength < content.byteLength) {
              body = new Uint8Array(sidecar);
              encoding = preferred;
            } else {
              // Without its pre-compressed file: compressed here only when small.
              const compressed = compressPayload(body, accept);
              body = compressed.body;
              encoding = compressed.encoding;
            }
          }
        }
        if (encoding) headers['Content-Encoding'] = encoding;

        const etag = etagFor(content, encoding);
        headers['ETag'] = etag;
        if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
          return new Response(null, { status: 304, headers });
        }
        // A film is asked for in pieces, and Safari plays none that does not come so.
        if (ext === '.mp4') {
          headers['Accept-Ranges'] = 'bytes';
          const condition = c.req.header('if-range');
          const range = condition === undefined || condition === etag ? byteRange(c.req.header('range'), content.byteLength) : null;
          if (range === 'none') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${content.byteLength}` } });
          if (range) {
            headers['Content-Range'] = `bytes ${range.start}-${range.end}/${content.byteLength}`;
            return c.body(body.slice(range.start, range.end + 1) as Uint8Array<ArrayBuffer>, 206, headers);
          }
        }
        return c.body(body as Uint8Array<ArrayBuffer>, 200, headers);
      }
    }
    // Missing files with an extension are real 404s; everything else is a shell route.
    if (path.extname(pathname)) return c.text('Not found', 404, headers);

    const index = await readFileIfExists(path.join(root, 'index.html'));
    if (!index) {
      return c.text(`The shell is not built yet (${root}). Run "pnpm build", or use "pnpm dev".`, 503, headers);
    }
    const scope = await loadScope(ctx, c, pathname);
    headers['Content-Security-Policy'] = shellCsp(config, scope.frames);
    // The id of the build, from the file as it is on disk (page-build.ts).
    let html = withPageBuild(index.toString('utf8'), pageBuildOf(index));
    html = withHomeScreen(html, config.appName, isPublicDocument(pathname));
    html = html.replace('<head>', `<head>\n    <meta name="board-frame-hosts" content="${scope.frames.join(' ')}" />`);
    if (scope.indexing) {
      delete headers['X-Robots-Tag'];
      html = html.replace(/<meta name="robots" content="[^"]*"\s*\/?>/, '<meta name="robots" content="all" />');
    }
    headers['Content-Type'] = TYPES['.html'] ?? 'text/html';
    // Made for this visitor (its policy's frame sources): kept by nobody, and never compressed.
    headers['Cache-Control'] = 'no-store';
    return c.body(html, 200, headers);
  };
}
