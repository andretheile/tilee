// Push addresses.
//
//   POST   /api/widgets/:widget/push-address  makes the address, replacing one (session)
//   DELETE /api/widgets/:widget/push-address  revokes it (session)
//   GET    /api/push-addresses                 the user's addresses (session)
//   POST   /api/push/<token>                   the widget's new data, from anyone with the address
//
// Only a session makes, revokes or reads an address (auth.ts): a workspace token and a run token
// are refused, and learn only that a widget has one (`push` in GET /api/workspace/shares).
//
// The push path is a public path and follows what every public path follows (public-api.ts): the
// limit per client address before anything is looked at, X-Robots-Tag on every
// answer, no cookies read or set, and one answer, 404, for every address that does not work, so
// that nothing tells which tokens exist. It runs before the API's own sign-in check, and is judged
// by its token alone: a cookie, a bearer token or an Origin header sent with it changes nothing.
// A push is a data change like any other, and nothing more: it never starts a run, never reaches
// a chat and can change no widget but the address's own.

import type { Context, Hono, MiddlewareHandler } from 'hono';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { megabytes, writeData } from './data-write.ts';
import { apiError } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { WIDGET_NAME_PATTERN, type PushAddressesResponse } from './shared/types.ts';

/** At most this many pushes per minute to one address. */
export const PUSHES_PER_MINUTE = 60;

/** The address of a widget's push token. */
function pushUrl(publicOrigin: string, token: string): string {
  return `${publicOrigin}/api/push/${token}`;
}

/**
 * The push path itself, registered before the API's sign-in check (api.ts), with the public guard.
 * Push addresses are counted in a table of their own: 60 a minute
 * per address, keyed by addresses that exist, so it never fills with a stranger's keys; like the
 * public table it guards no password, and forgets rather than refuses when full.
 */
export function registerPushIntake(
  app: Hono<Env>,
  ctx: HubContext,
  guard: MiddlewareHandler<Env>,
  limiter = new RateLimiter(PUSHES_PER_MINUTE, 60_000, Date.now, 10_000, 'forget'),
): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  // The same answer for a token that never existed, one that was revoked or replaced, and one whose
  // widget left the published board.
  const notFound = (c: Context) => apiError(c, 404, 'not_found', 'this push address does not work: it may have been revoked');

  app.use('/api/push/*', guard);
  app.all('/api/push/*', async (c) => {
    if (c.req.method !== 'POST' && c.req.method !== 'PUT') {
      c.header('Allow', 'POST, PUT');
      return apiError(c, 405, 'method_not_allowed', 'send the new data with POST or PUT');
    }
    const token = /^\/api\/push\/([^/]+)$/.exec(c.req.path)?.[1] ?? '';
    const record = server.push.byToken(token);
    // Nothing reaches a suspended account from outside.
    if (!record || server.accounts.suspended(record.owner)) return notFound(c);
    // Belt and braces: an address is deleted when its widget leaves the published board (shares.ts).
    const widget = (await server.snapshots.get(record.owner, 'published'))?.snapshot.widgets[record.widget];
    if (!widget || !hasOwnPage(widget.manifest)) return notFound(c);
    if (!limiter.take(record.hash)) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(limiter.retryAfterMs(record.hash) / 1000))));
      return apiError(c, 429, 'too_many_pushes', `at most ${PUSHES_PER_MINUTE} pushes a minute to one address; try again in a minute`);
    }
    // The address must still work at the moment of the write: one
    // revoked, replaced or whose widget left the published board while the body was on its way
    // writes nothing, and gets the same 404.
    const right = (): Response | null => {
      const now = server.push.byToken(token);
      const shown = server.snapshots.current(record.owner, 'published')?.snapshot.widgets[record.widget];
      const same = now !== null && now.hash === record.hash && now.owner === record.owner && now.widget === record.widget;
      return same && shown && hasOwnPage(shown.manifest) ? null : notFound(c);
    };
    // Written as a script's or an agent's change is: nobody is recorded as the one who made it. The
    // owner's board, the people it is shared with and its public page follow along.
    const written = await writeData(ctx, c, {
      owner: record.owner,
      widget: record.widget,
      by: null,
      writer: { kind: 'push', run: null },
      named: false,
      right,
      snapshot: { user: record.owner, view: 'published' },
      full: ({ limit }) => `the owner's widgets have reached the ${megabytes(limit)} this server keeps for them; nothing was stored until they make room`,
      tooLarge: 'the data may have at most 1 MB of JSON',
      notJson: () => "the body must be JSON: the widget's new data",
    });
    if (written instanceof Response) return written;
    server.push.used(record, written.answer.updatedAt);
    return c.body(null, 204);
  });
}

export function registerPushRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { bus } = ctx;

  const widgetName = (c: Context<Env>): string | Response => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    }
    return name;
  };

  app.get('/api/push-addresses', (c) => {
    const widgets: PushAddressesResponse['widgets'] = {};
    for (const record of server.push.list(c.get('user'))) {
      widgets[record.widget] = { url: pushUrl(ctx.config.publicOrigin, record.token), createdAt: record.createdAt, lastUsed: record.lastUsed };
    }
    return c.json({ widgets } satisfies PushAddressesResponse);
  });

  app.post('/api/widgets/:widget/push-address', async (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const owner = c.get('user');
    // Like a share: only for a widget in the published board, which is also
    // what keeps the address alive. An embed has no data to push.
    const widget = (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[name];
    if (!widget) {
      return apiError(c, 409, 'not_published', `"${name}" is not in your published board: a push address can be made once your agent has committed the widget`);
    }
    if (widget.manifest.kind === 'embed') return apiError(c, 409, 'no_data', `"${name}" shows another site and has no data, so it cannot have a push address`);
    if (widget.manifest.kind === 'site') return apiError(c, 409, 'no_data', `"${name}" shows a site of sites/ and has no data, so it cannot have a push address`);
    if (!hasOwnPage(widget.manifest)) return apiError(c, 409, 'no_data', `"${name}" has no data of its own, so it cannot have a push address`);
    const { record } = server.push.create(owner, name);
    bus.publish(owner, { event: 'push-addresses', data: {} });
    return c.json({ url: pushUrl(ctx.config.publicOrigin, record.token) }, 201);
  });

  app.delete('/api/widgets/:widget/push-address', (c) => {
    const name = widgetName(c);
    if (typeof name !== 'string') return name;
    const owner = c.get('user');
    if (server.push.revoke(owner, name)) bus.publish(owner, { event: 'push-addresses', data: {} });
    return c.json({ ok: true });
  });
}
