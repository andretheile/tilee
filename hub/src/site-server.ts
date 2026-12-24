// Serving a site of an account from the widget origin, never from the page's:
//
//   /site/<user>/<name>/<view>/<version>.<expires>.<mac>/...  the owner's address, signed for one
//                                     state of the site in one view, valid 7 to 8 days; checked
//                                     on every request; shown in a frame only, like a widget
//   /sites/<handle>/<name>/...        the public address, while the account shows a tile of that
//                                     site on its page; a page of its own
//   https://<host>/...                a host name of its own, under the same rules
//
// Every file it serves carries the site's policy: it may load its own files and nothing else, and it
// has no origin at all (a sandbox in the policy, never same-origin), so it reads no cookie, reaches
// no API of the hub, and sees no other site and no widget. The policy names the site's own address
// as its only source: `'self'` would be the whole widget origin, every other site's files and every
// widget document included. That address is put together only from parts that were checked, and
// only once they were; every answer that refuses (400, 403, 404, 405, 421, 429, 500) carries one
// fixed policy instead, which names nothing of the request (a
// `%3B` decoded from an unchecked part would add directives, a `%0a` would make the hub throw and log).
//
// A document with no origin fetches its own module scripts, fonts, styles with `crossorigin` and
// its JSON as requests from another origin, so every answer allows any origin to read it (`*`).
// That gives no one more than a request of their own would: there are no credentials on the widget
// origin, a public site is public, and the owner's address is the secret that guards a private one,
// which works the same from anywhere; `null` would let in exactly as many, since anyone can make a
// document with no origin.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { handleOf, idOf, isAccountId } from './account-ids.ts';
import { clientKey } from './auth.ts';
import type { HubConfig } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { handed } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { VIA_PAGE, type Visitor } from './sharing.ts';
import { BOARD_VIEWS, SITE_FRAME_SANDBOX, SITE_PAGE_SANDBOX, type BoardView, type Problem, type SiteInfo, type WidgetManifest } from './shared/types.ts';
import { SiteHosts, type SiteHost } from './site-hosts.ts';
import { SITE_NAME_PATTERN, sitePathProblem } from '@tilee/rules/sites';
import { SiteStore, type SiteIndex } from './sites.ts';
import { problemOf, say } from './said.ts';
import { revisionOf, type WorkspaceSnapshot } from './workspace.ts';

/** The sandboxes of a site: of its frames and of the owner's address, and of a page of its own. */
export { SITE_FRAME_SANDBOX, SITE_PAGE_SANDBOX };

/** What a site may never use, as a widget may not. */
const SITE_PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), display-capture=()';

/** What search engines are told of a site whose page is not to be indexed, and of every owner's address. */
const ROBOTS = 'noindex, nofollow';

/**
 * Per client address, a site's page with its files many times over: for the public addresses and the
 * host names together, and for the owner's addresses in a table of their own.
 */
const SITE_REQUESTS_PER_MINUTE = 1200;
/** An account's sites are taken at most this often in an hour, both views and all sites together. */
export const SITE_UPLOADS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
/** The owner's address of a site is valid this long, rounded up to the day (so it is the same all day). */
const SITE_URL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The policy of a site whose files are under `base`. Its own files, inline scripts and
 * styles, pictures and fonts made in the page, workers made from what the page made (they keep this
 * policy); nothing from anywhere else, no frame that loads an address, no form sent, no plugin;
 * framed by the page only. `page`: where it may be a page of its own (the public address and a host
 * name of its own), which alone may save a file the site made; the owner's
 * address is never a page, and a frame's own sandbox takes downloads away anyway.
 * `base` must be made of checked parts only: it goes into a header as it is.
 */
export function siteCsp(base: string, publicOrigin: string, page: boolean): string {
  return [
    "default-src 'none'",
    `script-src ${base} 'unsafe-inline'`,
    `style-src ${base} 'unsafe-inline'`,
    `img-src ${base} data: blob:`,
    `font-src ${base} data:`,
    `connect-src ${base}`,
    `media-src ${base} data: blob:`,
    `manifest-src ${base}`,
    'worker-src blob:',
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    `base-uri ${base}`,
    `frame-ancestors ${publicOrigin}`,
    `sandbox ${page ? SITE_PAGE_SANDBOX : SITE_FRAME_SANDBOX}`,
  ].join('; ');
}

/**
 * The one policy of every answer on a site's paths that refuses: it lets nothing load and
 * nothing run, and names nothing of the request, whatever its path holds.
 */
function siteRefusalCsp(publicOrigin: string): string {
  return `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${publicOrigin}; sandbox`;
}

/** Addresses for the owner: an HMAC over the account, the site, the view, its state and an expiry. */
class SiteSigner {
  readonly #key: Buffer;
  readonly #now: () => number;

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#key = createHmac('sha256', secret).update('site addresses v1').digest();
    this.#now = now;
  }

  sign(user: string, name: string, view: BoardView, version: string): string {
    const expires = Math.ceil((this.#now() + SITE_URL_TTL_MS) / DAY_MS) * (DAY_MS / 1000);
    return `${version}.${expires}.${this.#mac(user, name, view, version, expires)}`;
  }

  /** The state of the site the token names, or null when it is not valid for these, or expired. */
  verify(token: string, user: string, name: string, view: BoardView): string | null {
    const match = /^([0-9a-f]{16})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match) return null;
    const [, version = '', expiresText = '', mac = ''] = match;
    const expires = Number(expiresText);
    const expected = Buffer.from(this.#mac(user, name, view, version, expires));
    const actual = Buffer.from(mac);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    return expires * 1000 > this.#now() ? version : null;
  }

  #mac(user: string, name: string, view: BoardView, version: string, expires: number): string {
    return createHmac('sha256', this.#key).update(`site\n${user}\n${name}\n${view}\n${version}\n${expires}`).digest('base64url');
  }
}

/** What the hub keeps of sites, in server mode. */
export interface SiteParts {
  store: SiteStore;
  signer: SiteSigner;
  hosts: SiteHosts;
  /** The runner's uploads per account. */
  uploads: RateLimiter;
}

export function createSiteParts(dataDir: string, secret: Buffer, now: () => number = Date.now): SiteParts {
  return { store: new SiteStore(dataDir), signer: new SiteSigner(secret), hosts: new SiteHosts(dataDir), uploads: new RateLimiter(SITE_UPLOADS_PER_HOUR, HOUR_MS, now, 100_000) };
}

function ownerSiteUrl(server: ServerParts, config: HubConfig, user: string, name: string, view: BoardView, index: SiteIndex): string {
  return `${config.widgetOrigin}/site/${user}/${name}/${view}/${server.sites.signer.sign(user, name, view, index.version)}/`;
}

/** `{WIDGET_ORIGIN}/sites/<handle>/<name>/`. */
function publicSiteUrl(config: HubConfig, handle: string, name: string): string {
  return `${config.widgetOrigin}/sites/${handle}/${name}/`;
}

/**
 * The published site `name` of `owner` while it is public, else null: the account's page
 * is on, and a widget of its published board that shows this site is on that page. Asked again on
 * every request, so a site whose tile leaves the page is gone at once.
 */
async function publicSite(ctx: HubContext, owner: string, name: string): Promise<SiteIndex | null> {
  const server = ctx.server;
  if (!server || !isAccountId(owner) || !SITE_NAME_PATTERN.test(name)) return null;
  if (!server.pages.isOn(owner)) return null;
  const published = await server.snapshots.get(owner, 'published');
  const anyone: Visitor = { kind: 'anonymous' };
  const shown = Object.entries(published?.snapshot.widgets ?? {}).some(
    ([widget, w]) => w.manifest.kind === 'site' && w.manifest.site === name && server.sharing.admission(anyone, owner, widget)?.via.includes(VIA_PAGE),
  );
  return shown ? server.sites.store.get(owner, 'published', name) : null;
}

/** A site's tile on its owner's board: the owner's address of this view, and the public one while there is one. */
export async function ownSiteInfo(
  ctx: HubContext,
  user: string,
  view: BoardView,
  manifest: WidgetManifest,
  revision: string,
): Promise<{ url: string; revision: string; site: SiteInfo }> {
  const server = ctx.server as ServerParts;
  const name = manifest.site ?? '';
  const index = await server.sites.store.get(user, view, name);
  const open = (await publicSite(ctx, user, name)) !== null;
  return {
    url: index ? ownerSiteUrl(server, ctx.config, user, name, view, index) : '',
    revision: revisionOf(`${revision}\n${index?.version ?? '-'}`),
    // The source that published it, for the tile's menu of the owner's board.
    site: { name, public: open ? publicSiteUrl(ctx.config, handleOf(server.db, user), name) : null, ...(index?.manifest.from ? { from: { ...index.manifest.from } } : {}) },
  };
}

/** A site's tile for anyone else (a page, a reference on another board): its public address, or none. */
export async function othersSiteInfo(ctx: HubContext, owner: string, manifest: WidgetManifest, revision: string): Promise<{ url: string; revision: string; site: SiteInfo }> {
  const name = manifest.site ?? '';
  const index = await publicSite(ctx, owner, name);
  const url = index && ctx.server ? publicSiteUrl(ctx.config, handleOf(ctx.server.db, owner), name) : '';
  return { url, revision: revisionOf(`${revision}\n${index?.version ?? '-'}`), site: { name, public: url || null } };
}

/** The problem of each site tile whose site the hub does not have in this view. */
export async function siteProblems(ctx: HubContext, user: string, view: BoardView, snapshot: WorkspaceSnapshot): Promise<Problem[]> {
  const server = ctx.server;
  if (!server) return [];
  const out: Problem[] = [];
  for (const [widget, w] of Object.entries(snapshot.widgets)) {
    if (w.manifest.kind !== 'site' || !w.manifest.site) continue;
    if (await server.sites.store.get(user, view, w.manifest.site)) continue;
    out.push(problemOf('error', `widgets/${widget}/widget.json`, say('problem.site_missing', { name: w.manifest.site })));
  }
  return out;
}

/** Whether a path of the widget origin belongs to a site, whose answers carry the site's own headers. */
export function isSitePath(pathname: string): boolean {
  return pathname.startsWith('/site/') || pathname.startsWith('/sites/');
}

/** Whether it is a public site's: a page of its own may be opened there. */
export function isPublicSitePath(pathname: string): boolean {
  return pathname.startsWith('/sites/');
}

interface Serving {
  user: string;
  view: BoardView;
  name: string;
  index: SiteIndex;
  /** Where the site's files are, as the browser sees it, with a slash at its end: of checked parts only. */
  base: string;
  /** The path asked for below `base`, as sent. */
  rest: string;
  cache: string;
  /** X-Robots-Tag; null for none. */
  robots: string | null;
  /** May be a page of its own: the public address and a host name. */
  page: boolean;
}

/** What every answer of a site carries, its own files' and refusals' alike, but the policy. */
function commonHeaders(c: Context): void {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Cross-Origin-Resource-Policy', 'cross-origin');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Permissions-Policy', SITE_PERMISSIONS_POLICY);
  c.header('X-DNS-Prefetch-Control', 'off');
}

/** A file of a site: its policy, with the base it was found under. */
function siteHeaders(c: Context, config: HubConfig, s: Serving): void {
  c.header('Content-Security-Policy', siteCsp(s.base, config.publicOrigin, s.page));
  commonHeaders(c);
  c.header('Cache-Control', s.cache);
  if (s.robots) c.header('X-Robots-Tag', s.robots);
}

/**
 * The headers of a refusal on a site's paths: one fixed policy, nothing kept, nothing
 * indexed. Set on an answer that is made already, too (`siteRefusals`), so any value is replaced.
 */
function refusalHeaders(c: Context, config: HubConfig): void {
  c.header('Content-Security-Policy', siteRefusalCsp(config.publicOrigin));
  commonHeaders(c);
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', ROBOTS);
}

/** A refusal with its words, which name nothing of the request either. */
function refuse(c: Context, config: HubConfig, status: 403 | 404 | 405 | 429, text: string): Response {
  refusalHeaders(c, config);
  if (status === 429) c.header('Retry-After', '60');
  return c.text(text, status);
}

const notFound = (c: Context, config: HubConfig): Response => refuse(c, config, 404, 'Not found');
const tooMany = (c: Context, config: HubConfig): Response => refuse(c, config, 429, 'Too many requests; try again in a minute.');

/** A path below a site's address, decoded part by part; null when it is not one a site can have. */
function relativePath(rest: string, entry: string): string | null {
  if (rest === '') return entry;
  // A folder's own address is the entry's only (rule: a directory's index.html only for the entry).
  if (rest.endsWith('/')) return null;
  const parts: string[] = [];
  for (const raw of rest.split('/')) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // One part of the address is one part of the path: an encoded slash is no separator.
    if (part.includes('/') || part.includes('\\')) return null;
    parts.push(part);
  }
  const rel = parts.join('/');
  return sitePathProblem(rel) === null ? rel : null;
}

function serve(c: Context, ctx: HubContext, s: Serving): Response {
  const server = ctx.server as ServerParts;
  const rel = relativePath(s.rest, s.index.manifest.entry);
  const file = rel === null ? null : server.sites.store.file(s.user, s.view, s.name, rel, s.index);
  if (!file) return notFound(c, ctx.config);
  siteHeaders(c, ctx.config, s);
  const tag = `"${file.tag}"`;
  c.header('ETag', tag);
  const wanted = c.req.header('if-none-match');
  if (wanted && wanted.split(',').some((t) => t.trim().replace(/^W\//, '') === tag)) return c.body(null, 304);
  c.header('Content-Type', file.type);
  return c.body(null, 200, handed(file.path));
}

/** The rest of the path after `prefix`, as sent (not decoded). */
function restOf(c: Context, prefix: string): string {
  return new URL(c.req.url).pathname.slice(prefix.length);
}

/** Whether search engines may index a public site: as its owner's page says. */
function publicRobots(server: ServerParts, user: string): string | null {
  return server.pages.settings(user).indexing ? null : ROBOTS;
}

/**
 * Requests for a host name of a site's own: answered here with that site and nothing else,
 * before anything of the widget origin looks at them. Without any such host, it does nothing.
 */
export function siteHostRequests(ctx: HubContext, limiter: RateLimiter): MiddlewareHandler {
  const config = ctx.config;
  const scheme = new URL(config.widgetOrigin).protocol;
  return async (c, next) => {
    const server = ctx.server;
    if (!server || !server.sites.hosts.any()) return next();
    const host = (c.req.header('host') ?? '').toLowerCase();
    const given: SiteHost | null = server.sites.hosts.lookup(host);
    if (!given) return next();
    // The administrator's host, as the CLI checked it: never the request's own spelling.
    const base = `${scheme}//${given.host}/`;
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return refuse(c, config, 405, 'Method not allowed');
    if (!limiter.take(clientKey(c, config))) return tooMany(c, config);
    const index = await publicSite(ctx, given.user, given.site);
    if (!index) return notFound(c, config);
    return serve(c, ctx, {
      user: given.user,
      view: 'published',
      name: given.site,
      index,
      base,
      rest: restOf(c, '/'),
      cache: 'no-cache',
      robots: publicRobots(server, given.user),
      page: true,
    });
  };
}

/**
 * Every refusal on a site's paths and at a host name of a site's own gets the fixed policy, whoever
 * made it: the host check's 421, the error handler's 500, a refusal of this file's own.
 * The first middleware of the widget origin, so that it sees every answer of these.
 */
export function siteRefusals(ctx: HubContext): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.res.status < 400) return;
    const server = ctx.server;
    if (!server) return;
    if (isSitePath(c.req.path) || (server.sites.hosts.any() && server.sites.hosts.lookup((c.req.header('host') ?? '').toLowerCase()))) refusalHeaders(c, ctx.config);
  };
}

/** The limiter of sites' requests, per client address: one for the public addresses and host names, one for the owner's. */
export function siteLimiter(now: () => number = Date.now): RateLimiter {
  return new RateLimiter(SITE_REQUESTS_PER_MINUTE, 60_000, now, 10_000, 'forget');
}

/** The routes of the widget origin for sites (server mode). */
export function registerSiteServing(app: Hono, ctx: HubContext, limiter: RateLimiter, ownLimiter: RateLimiter = siteLimiter()): void {
  const server = ctx.server;
  if (!server) return;
  const config = ctx.config;

  // The owner's address. Its limit first, as the public one's, then every part checked before
  // anything is looked up or put together: an address that is not valid for this account, site,
  // view and state answers 403 and reveals nothing.
  const own = async (c: Context): Promise<Response> => {
    if (!ownLimiter.take(clientKey(c, config))) return tooMany(c, config);
    const { user = '', name = '', view = '', token = '' } = c.req.param() as Record<string, string>;
    if (!isAccountId(user) || !SITE_NAME_PATTERN.test(name) || !(BOARD_VIEWS as readonly string[]).includes(view)) return notFound(c, config);
    // Checks the token's form as well, so that it is safe in an address.
    const version = server.sites.signer.verify(token, user, name, view as BoardView);
    if (!version) return refuse(c, config, 403, 'This address of a site is not valid or has expired.');
    // A suspended account's sites, its own address included, are as if they did not exist.
    // Nor a deleted account's, whatever this process still keeps of it.
    if (!server.accounts.servable(user)) return notFound(c, config);
    const index = await server.sites.store.get(user, view as BoardView, name);
    // Another state of the site by now: its board has the new address already.
    if (!index || index.version !== version) return notFound(c, config);
    const prefix = `/site/${user}/${name}/${view}/${token}/`;
    if (!new URL(c.req.url).pathname.startsWith(prefix)) return c.redirect(`${prefix}${new URL(c.req.url).search}`, 308);
    const base = `${config.widgetOrigin}${prefix}`;
    return serve(c, ctx, { user, view: view as BoardView, name, index, base, rest: restOf(c, prefix), cache: 'private, max-age=604800, immutable', robots: ROBOTS, page: false });
  };
  app.get('/site/:user/:name/:view/:token', own);
  app.get('/site/:user/:name/:view/:token/*', own);

  // The public address, a page of its own.
  const open = async (c: Context): Promise<Response> => {
    if (!limiter.take(clientKey(c, config))) return tooMany(c, config);
    const { handle = '', name = '' } = c.req.param() as Record<string, string>;
    // Of a handle that an account has and a name that a site can have, before either is put into an address.
    const user = idOf(server.db, handle);
    const index = await publicSite(ctx, user, name);
    if (!index) return notFound(c, config);
    const prefix = `/sites/${handle}/${name}/`;
    if (!new URL(c.req.url).pathname.startsWith(prefix)) return c.redirect(`${prefix}${new URL(c.req.url).search}`, 308);
    const base = `${config.widgetOrigin}${prefix}`;
    return serve(c, ctx, { user, view: 'published', name, index, base, rest: restOf(c, prefix), cache: 'no-cache', robots: publicRobots(server, user), page: true });
  };
  app.get('/sites/:handle/:name', open);
  app.get('/sites/:handle/:name/*', open);

  // Anything else under these paths is no site's, and is answered as nothing at all.
  const nothing = (c: Context): Response => notFound(c, config);
  app.all('/site/*', nothing);
  app.all('/sites/*', nothing);
}
