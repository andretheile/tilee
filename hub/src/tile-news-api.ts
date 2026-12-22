// What the page tells the hub for the line "Mira added 3 things" at a tile (tile-news.ts); what changed
// comes with the board (GET /api/board?visit=1).
//
//   POST /api/tile-news/looked   { tiles }: the person looked at these tiles, by their names or @owner/name
//   PUT  /api/tile-news/switch   { tile, on }: whether the person wants to be told what others changed there
//   PUT  …/data?looked=1         a change made in the tile itself, whose writer has looked at it
//
// Both are a session's (auth.ts), and the person's own: a session that acts for a page account is refused,
// since what one of its managers saw says nothing of the others. A tile that is not shared with the
// person is passed over by the first without a word, and is the same 404 as one that does not exist to
// the second.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { WIDGET_NAME_PATTERN, WIDGET_REF_PATTERN } from './shared/types.ts';

const MAX_BODY_BYTES = 32 * 1024;
/** More than a board has tiles in view at once. */
const TILES_MAX = 100;
/** The page tells of what is in view at most every few seconds. */
const PER_MINUTE = 120;

const tile = z.string({ error: 'a tile is its name, or @owner/name' }).refine((name) => WIDGET_NAME_PATTERN.test(name) || WIDGET_REF_PATTERN.test(name), { error: 'a tile is its name, or @owner/name' });
const lookedSchema = z.strictObject({ tiles: z.array(tile, { error: 'tiles is a list of tiles' }).max(TILES_MAX, { error: `at most ${TILES_MAX} tiles at once` }) });
const switchSchema = z.strictObject({ tile, on: z.boolean({ error: 'on must be true or false' }) });

/** Whether the request is by the person whose board it is, in a browser. */
export const byThemself = (c: Context<Env>): boolean => c.get('auth') === 'session' && c.get('actor') === c.get('user');

/**
 * After a write of a tile's data by its page: whoever changed something in it has looked at it, as the
 * page says with `?looked=1` (a wall, where anybody may stand, does not).
 */
export function lookedToo(ctx: HubContext, c: Context<Env>, tile: string, updatedAt: string): void {
  if (c.req.query('looked') === '1' && byThemself(c)) ctx.server?.tileNews.looked(c.get('user'), [tile], updatedAt);
}

export function registerTileNewsRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const rate = new RateLimiter(PER_MINUTE, 60_000, Date.now, 100_000);
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  const refused = (c: Context<Env>): Response | null => {
    if (!byThemself(c)) return apiError(c, 409, 'acting_as_page', 'what others changed is told to a person on their own board: stop acting for the page account first');
    if (rate.take(c.get('user'))) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(rate.retryAfterMs(c.get('user')) / 1000))));
    return apiError(c, 429, 'too_many_requests', 'too many at once; try again in a moment');
  };

  app.post('/api/tile-news/looked', limit, async (c) => {
    const no = refused(c);
    if (no) return no;
    const body = await readBody(c, lookedSchema);
    if (body instanceof Response) return body;
    server.tileNews.looked(c.get('user'), body.tiles);
    return c.body(null, 204);
  });

  app.put('/api/tile-news/switch', limit, async (c) => {
    const no = refused(c);
    if (no) return no;
    const body = await readBody(c, switchSchema);
    if (body instanceof Response) return body;
    if (!server.tileNews.setOn(c.get('user'), body.tile, body.on)) return apiError(c, 404, 'not_found', 'there is no such tile that others may change');
    return c.json({ on: body.on });
  });
}
