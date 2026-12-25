// Serves the document of the built shell (production mode), one for every address of the application. The
// files of the build are the web front's (crates/front/src/files.rs): what comes here with a file's name is
// no file.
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
import { etagFor, matchesIfNoneMatch } from './etag.ts';
import type { HubConfig } from './config.ts';
import type { HubContext } from './context.ts';
import type { ShellFiles } from './front.ts';
import { escapeHtml } from './http.ts';
import { pageBuildOf, withPageBuild } from './page-build.ts';
import { pageVisitor } from './pages-api.ts';
import { publicTarget } from './public-api.ts';
import { findablePage, withFindablePage, withLeave, type FindablePage } from './search-engines.ts';
import { boardFrameHosts, embedInfo, pageFor } from './shares.ts';
import { EMBED_HOST_PATTERN, isReservedHandle } from './shared/types.ts';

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
  return html.replace(APP_TITLE_META, (_, before: string, after: string) => `${before}${escapeHtml(appName)}${after}`);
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
function webManifest(appName: string): string {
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
      'Content-Type': 'application/manifest+json',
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

async function readFileIfExists(file: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? await fs.readFile(file) : null;
  } catch {
    return null;
  }
}

/**
 * What one load of the shell at `pathname` may frame, and whether search engines may index it: `indexing` a
 * person's page whose owner says so, `own` one of the hub's own pages (search-engines.ts).
 */
async function loadScope(ctx: HubContext, c: Context, pathname: string): Promise<{ frames: string[]; indexing: boolean; own?: FindablePage | null }> {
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
  // Signed in, `/` is a board and `/gallery` the person's own.
  if (!session) return { frames: [], indexing: false, own: findablePage(ctx.config, pathname) };
  return { frames: await boardFrameHosts(ctx, session.user), indexing: false };
}

/** What every answer for the shell carries, a file of the build as well as the document and a refusal. */
function shellHeaders(config: HubConfig): Record<string, string> {
  return {
    'Content-Security-Policy': shellCsp(config),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    // No page is for search engines, unless its owner says so, or whoever runs the hub for the hub's own.
    'X-Robots-Tag': ROBOTS_NONE,
  };
}

/** What the web front needs to answer the files of the build: nothing in development, where Vite has them. */
export function shellFiles(config: HubConfig): ShellFiles | null {
  if (config.dev) return null;
  // On another address of the hub a file redirects or is refused like the page (shellDecision).
  const hosts = [new URL(config.publicOrigin).host, ...config.extraHosts];
  return { folder: config.shellDistDir, hosts, headers: Object.entries(shellHeaders(config)) };
}

export function serveShell(ctx: HubContext) {
  const config = ctx.config;
  const root = config.shellDistDir;

  return async (c: Context): Promise<Response> => {
    // Kept by nobody.
    const headers: Record<string, string> = { ...shellHeaders(config), 'Cache-Control': 'no-store' };

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('Bad request', 400, headers);
    }
    // The front has every file there is; everything else is a shell route.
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
    if (scope.indexing || scope.own) {
      delete headers['X-Robots-Tag'];
      html = scope.own ? withFindablePage(html, scope.own, config) : withLeave(html);
    }
    headers['Content-Type'] = 'text/html; charset=utf-8';
    // Made for this visitor (its policy's frame sources), and so never compressed.
    return c.body(html, 200, headers);
  };
}
