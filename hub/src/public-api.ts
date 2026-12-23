// Public links: one widget, read-only, for anyone with the link and without
// a login. The answers name the owner by display name only, never by handle, and every response on
// these paths, the page included, asks search engines to stay away. Requests are limited per client
// address, and open event streams per link and per link and client address.

import type { Context, Hono, MiddlewareHandler } from 'hono';
import { tileReach } from '@tilee/rules/tile-kinds';
import { shownRevision } from './given-files.ts';
import { clientKey, type Env } from './auth.ts';
import { publicWidgetUrl, type HubContext, type ServerParts } from './context.ts';
import { apiError } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { embedInfo, viewerManifest } from './shares.ts';
import type { PublicLinkRecord } from './sharing.ts';
import { themeWithoutBackground } from './shared/theme.ts';
import type { PublicResponse, WidgetManifest } from './shared/types.ts';
import { connectionOf, sseHead, sseResponse } from './sse.ts';
import { sendPageBuild } from './page-build.ts';

export const PUBLIC_REQUESTS_PER_MINUTE = 120;
export const PUBLIC_STREAMS_PER_LINK = 20;
export const PUBLIC_STREAMS_PER_CLIENT = 3;
export const ROBOTS = 'noindex, nofollow';

/**
 * The table of client addresses that every public path counts in: 120 requests a minute each. It
 * guards no password, so a full table forgets its oldest entry and never refuses a visitor it has
 * not seen.
 */
export function publicLimiter(now: () => number = Date.now): RateLimiter {
  return new RateLimiter(PUBLIC_REQUESTS_PER_MINUTE, 60_000, now, 10_000, 'forget');
}

/**
 * The given files' and widgets' pictures (`/f/`) have a limit of
 * their own, per client address, that a board with many pictures loaded again and again does not
 * reach: 1,200 a minute (20 widgets of 20 pictures, three times a minute). Like the public limit it
 * guards no password: a full table forgets its oldest entry.
 */
const GIVEN_FILE_REQUESTS_PER_MINUTE = 1200;
/**
 * Requests for `/f/` addresses that are refused (malformed, expired, gone, or
 * with a query) are counted in a table of their own, so that a widget that asks for nonsense spends
 * that table and never the one its viewer's own pictures are served from.
 */
export const GIVEN_FILE_REFUSALS_PER_MINUTE = 600;
export function givenFileLimiter(now: () => number = Date.now, perMinute = GIVEN_FILE_REQUESTS_PER_MINUTE): RateLimiter {
  return new RateLimiter(perMinute, 60_000, now, 10_000, 'forget');
}

/** `X-Robots-Tag` and the request limit, for `/api/public/*`, the page at `/p/*` and the other public API paths. */
export function publicGuard(ctx: HubContext, limiter = publicLimiter()): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (!limiter.take(clientKey(c, ctx.config))) {
      c.header('Retry-After', '60');
      c.header('X-Robots-Tag', ROBOTS);
      return apiError(c, 429, 'too_many_requests', 'too many requests; try again in a minute');
    }
    await next();
    c.header('X-Robots-Tag', ROBOTS);
  };
}

/**
 * The same limit, in the same table, for the page of a handle (`/<handle>`),
 * which the shell serves: a page that the owner lets search engines index keeps its own
 * robots header, and a refusal is a short page, not JSON.
 */
export function pageRouteLimit(ctx: HubContext, limiter: RateLimiter): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (!limiter.take(clientKey(c, ctx.config))) {
      return c.text('Too many requests from your address; try again in a minute.', 429, { 'Retry-After': '60', 'X-Robots-Tag': ROBOTS, 'Cache-Control': 'no-store' });
    }
    await next();
  };
}

interface PublicTarget {
  link: PublicLinkRecord;
  ownerName: string;
  manifest: WidgetManifest;
  revision: string;
}

/** The widget behind a public token, or null for an unknown or revoked link, or one that cannot be shown. */
export async function publicTarget(server: ServerParts, token: string): Promise<PublicTarget | null> {
  const link = server.sharing.publicLink(token);
  if (!link) return null;
  const widget = (await server.snapshots.get(link.owner, 'published'))?.snapshot.widgets[link.widget];
  const owner = server.accounts.user(link.owner);
  // A suspended account's links answer as if they did not exist.
  if (!widget || !owner || server.accounts.suspended(owner.id)) return null;
  // An embed is shown only while its owner allows its host.
  if (widget.manifest.kind === 'embed' && !embedInfo(server, link.owner, widget.manifest)?.allowed) return null;
  // Some never have a public link: a site is public on its owner's page, at its own address.
  if (tileReach(widget.manifest) !== 'anyone') return null;
  // Its pictures are part of what the frame shows.
  return { link, ownerName: owner.name, manifest: viewerManifest(widget.manifest), revision: shownRevision(server.givenFiles, link.owner, link.widget, widget.revision) };
}

const gone = (c: Context) => apiError(c, 404, 'not_found', 'this link does not work: it may have been revoked');

export function registerPublicRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;

  app.get('/api/public/:token', async (c) => {
    const target = await publicTarget(server, c.req.param('token') ?? '');
    if (!target) return gone(c);
    const { link } = target;
    const stored = await ctx.store.get(link.owner, link.widget);
    const theme = (await server.snapshots.get(link.owner, 'published'))?.snapshot.theme;
    if (!theme) return gone(c);
    const body: PublicResponse = {
      appName: ctx.config.appName,
      owner: { name: target.ownerName },
      manifest: target.manifest,
      revision: target.revision,
      url: target.manifest.kind === 'embed' ? (target.manifest.embed?.url ?? '') : publicWidgetUrl(server, ctx.config, link.hash),
      // The owner's look without the background, which never leaves the owner's board.
      theme: themeWithoutBackground(theme),
      data: stored ? (JSON.parse(stored.json) as unknown) : null,
      updatedAt: stored?.updatedAt ?? null,
      // A public link never names anyone, editors included.
      by: null,
    };
    return c.json(body);
  });

  app.get('/api/public/:token/events', async (c) => {
    const target = await publicTarget(server, c.req.param('token') ?? '');
    if (!target) return gone(c);
    if (c.req.method === 'HEAD') return sseHead();
    const { hash } = target.link;
    const streamKey = `${hash}\n${clientKey(c, ctx.config)}`;
    // Counted and subscribed in the same synchronous step, so the limits cannot be raced.
    // Open streams per link and client address, so that one client cannot take all 20 of a link.
    if (server.publicBus.count(hash) >= PUBLIC_STREAMS_PER_LINK || server.publicClients.count(streamKey) >= PUBLIC_STREAMS_PER_CLIENT) {
      return apiError(c, 429, 'too_many_streams', 'too many open pages for this link; try again later');
    }
    return sseResponse({
      signal: c.req.raw.signal,
      cut: connectionOf(c),
      // Revoking or replacing the link, or unpublishing the widget, ends the stream (shares.ts).
      subscribe: (send, close) => {
        const counted = server.publicClients.open(streamKey);
        sendPageBuild(ctx.config, send);
        const unsubscribe = server.publicBus.subscribe(hash, send, close);
        return () => {
          unsubscribe();
          counted();
        };
      },
      open: ctx.openStreams,
    });
  });
}
