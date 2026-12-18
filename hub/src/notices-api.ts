// The notices panel's paths (notices.ts), server mode only, a session's alone (auth.ts): no token and
// no run reads or marks a person's notices.
//
//   GET  /api/notices              { notices }: the account's entries, computed now
//   POST /api/notices/seen         { "keys": [...] }: the New entries the open panel had in view are
//                                  seen; keys that are not among the account's New entries now are
//                                  left out. { notices }; 400 invalid_body
//   POST /api/notices/dismiss      { "key" }: a New entry, a problem, or the mail-address nudge stays
//                                  away; so does one of the page's own problems (a `page:` key, which
//                                  the hub keeps without listing it, NOTICE_PAGE_KEEP at most).
//                                  { notices }; 404 unknown_notice (not one of the account's entries
//                                  now, also any key of another account's), 409 not_dismissable
//   POST /api/notices/clear        { "keys": [...] }: Clear all. Those of the keys the panel showed
//                                  that can go stay away; the others are left out. { notices }
//
// Every answer is { notices, pageDismissed, waiting } (NoticesResponse): `waiting` is how many entries
// wait for the person, the number on the bell and on the icon, and the one every notification carries.
//
// While a session acts for a page account, the entries are the page account's and so is what is
// marked; the administrator's group is the person's (notices.ts).

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { noticesChanged } from './notice-events.ts';
import type { NoticeAsker } from './notices.ts';
import { NOTICE_KEY_MAX, NOTICE_SEEN_MAX, type NoticesResponse } from './shared/types.ts';

/** A body of marking: at most NOTICE_SEEN_MAX keys of NOTICE_KEY_MAX characters, with room for the JSON around them. */
const MARK_BODY_MAX = 64 * 1024;

const keySchema = z.string({ error: 'a key is text' }).min(1, { error: 'a key is not empty' }).max(NOTICE_KEY_MAX, { error: `a key has at most ${NOTICE_KEY_MAX} characters` });
const seenSchema = z.strictObject(
  { keys: z.array(keySchema, { error: 'keys is a list of keys' }).max(NOTICE_SEEN_MAX, { error: `keys has at most ${NOTICE_SEEN_MAX} keys` }) },
  { error: 'expected { "keys": [...] } and nothing else' },
);
const dismissSchema = z.strictObject({ key: keySchema }, { error: 'expected { "key" } and nothing else' });

export function registerNoticeRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const limit = bodyMax(MARK_BODY_MAX, 'the body may have at most 64 KB');

  const askerOf = (c: Context<Env>): NoticeAsker => {
    const account = c.get('user');
    const person = c.get('actor') || account;
    return { account, person, admin: server.invitations.isAdmin(person) };
  };

  app.get('/api/notices', async (c) => {
    const asker = askerOf(c);
    const entries = await server.notices.entries(ctx, asker);
    return c.json(server.notices.shown(asker.account, entries) satisfies NoticesResponse);
  });

  app.post('/api/notices/seen', limit, async (c) => {
    const body = await readBody(c, seenSchema);
    if (body instanceof Response) return body;
    const asker = askerOf(c);
    const entries = await server.notices.entries(ctx, asker);
    // The account's other pages take the dot away too.
    if (server.notices.markSeen(asker.account, entries, body.keys) > 0) noticesChanged(ctx.bus, asker.account);
    return c.json(server.notices.shown(asker.account, entries) satisfies NoticesResponse);
  });

  app.post('/api/notices/dismiss', limit, async (c) => {
    const body = await readBody(c, dismissSchema);
    if (body instanceof Response) return body;
    const asker = askerOf(c);
    const entries = await server.notices.entries(ctx, asker);
    switch (server.notices.dismiss(asker.account, entries, body.key)) {
      case 'unknown':
        return apiError(c, 404, 'unknown_notice', 'that is not one of your notices now');
      case 'fixed':
        return apiError(c, 409, 'not_dismissable', 'this notice stays until what it is about is done');
    }
    noticesChanged(ctx.bus, asker.account);
    return c.json(server.notices.shown(asker.account, entries) satisfies NoticesResponse);
  });

  app.post('/api/notices/clear', limit, async (c) => {
    const body = await readBody(c, seenSchema);
    if (body instanceof Response) return body;
    const asker = askerOf(c);
    const entries = await server.notices.entries(ctx, asker);
    if (server.notices.clear(asker.account, entries, body.keys) > 0) noticesChanged(ctx.bus, asker.account);
    return c.json(server.notices.shown(asker.account, entries) satisfies NoticesResponse);
  });
}
