// Tiles between Tilee servers, only while SERVERS is on (docs/between-servers.md).
//
// For other servers, without a sign-in and judged by their signatures alone (registerServersIntake):
//
//   GET  /.well-known/tilee-server   this server's card
//   POST /api/servers/inbox          a message of another server
//
// For people, with a session alone (auth.ts), so that no agent, script or app shares anything with
// another server or takes anything from there:
//
//   GET    /api/other-servers                                  what the account gave, and what it was offered and took
//   POST   /api/other-servers/given                            the first step of sharing: what would be shared, and a code
//   POST   /api/other-servers/given/confirm                    the second step: the code, and nothing else
//   DELETE /api/other-servers/given/:share                     takes a share or an offer back
//   POST   /api/other-servers/received/:server/:share/accept   takes an offer
//   DELETE /api/other-servers/received/:server/:share          declines an offer, or gives a tile back

import { PERSON_ADDRESS_MAX, parsePersonAddress, parseServerName, personAddress } from '@tilee/rules/addresses';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, bodyMax, readBody, readCapped } from './http.ts';
import { RateLimiter } from './limiter.ts';
import type { ServerAnswer, ShareRefusal } from './native.ts';
import { CARD_PATH, givenAway, INBOX_PATH, travels, type OtherServers } from './other-servers.ts';
import { publicGuard } from './public-api.ts';
import { WIDGET_NAME_PATTERN, type OtherServersResponse, type ShareProposal, type WidgetManifest } from './shared/types.ts';

/** What one address may ask in a minute, whichever server it says to be. How much a server may say is the Rust part's to count. */
const REQUESTS_PER_MINUTE = 1200;
/** What another server says is short; the tiles are in the answers to what this one asks. */
const MESSAGE_MAX_BYTES = 64 * 1024;
/** How often an account may name somebody on another server: each time may ask that server for its card. */
const PROPOSALS_PER_HOUR = 60;

/** Registered before the API's sign-in check (api.ts): no cookie, token or Origin sent with a message is looked at. */
export function registerServersIntake(app: Hono<Env>, ctx: HubContext): void {
  const others = ctx.server?.others;
  if (!others) return;
  const guard = publicGuard(ctx, new RateLimiter(REQUESTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget'));
  const send = ({ status, headers, body }: ServerAnswer) => new Response(body, { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const only = (c: Context, method: string) => {
    c.header('Allow', method);
    return apiError(c, 405, 'method_not_allowed', `${c.req.path} takes ${method}`);
  };

  app.all(CARD_PATH, guard, async (c) => (c.req.method === 'GET' ? send(await others.card()) : only(c, 'GET')));
  app.all(INBOX_PATH, guard, async (c) => {
    if (c.req.method !== 'POST') return only(c, 'POST');
    const body = await readCapped(c.req.raw, MESSAGE_MAX_BYTES);
    if (body === null) return apiError(c, 413, 'too_large', 'a message has at most 64 KB');
    return send(await others.receive(c.req.header(), body));
  });
}

const proposalSchema = z.strictObject({ widget: z.string().regex(WIDGET_NAME_PATTERN), person: z.string().max(PERSON_ADDRESS_MAX + 10) }, { error: 'the body is { "widget", "person" }' });
const confirmSchema = z.strictObject({ code: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }, { error: 'the body is { "code" }' });
/** A share's id, as every server writes it. */
const SHARE = /^[A-Za-z0-9_-]{22}$/;

export function registerOtherServerRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  const others = server?.others;
  if (!server || !others) return;
  const limit = bodyMax(4 * 1024, 'the body is too large');
  const proposals = new RateLimiter(PROPOSALS_PER_HOUR, 60 * 60_000);

  app.get('/api/other-servers', async (c) => {
    const user = c.get('user');
    const [given, received] = await Promise.all([others.given(user), others.received(user)]);
    return c.json({ given: given.map(givenAway), received: await Promise.all(received.map((share) => others.takenIn(share))) } satisfies OtherServersResponse);
  });

  app.post('/api/other-servers/given', limit, async (c) => {
    const body = await readBody(c, proposalSchema);
    if (body instanceof Response) return body;
    const person = parsePersonAddress(body.person, others.name);
    if (!person?.server) return apiError(c, 400, 'no_address', 'name somebody on another server by their full address, such as mira@tilee.example');
    const owner = c.get('user');
    const manifest = await given(c, server, owner, body.widget);
    if (manifest instanceof Response) return manifest;
    if (!proposals.take(owner)) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(proposals.retryAfterMs(owner) / 1000))));
      return apiError(c, 429, 'too_many_requests', 'you named many people on other servers within an hour; try again later');
    }
    const answer = await others.propose(sessionOf(c), owner, body.widget, manifest, { handle: person.handle, server: person.server });
    if ('refused' in answer) return refused(c, answer.refused, person.server);
    const { code, until, widget, titles, standing } = answer.done;
    return c.json({ code, until: new Date(until).toISOString(), widget, title: titles, person: personAddress(person.handle, person.server), server: person.server, standing } satisfies ShareProposal, 201);
  });

  app.post('/api/other-servers/given/confirm', limit, async (c) => {
    const body = await readBody(c, confirmSchema);
    if (body instanceof Response) return body;
    const owner = c.get('user');
    const widget = await others.proposed(sessionOf(c), owner, body.code);
    if (widget === null) return refused(c, 'code');
    const manifest = await given(c, server, owner, widget);
    if (manifest instanceof Response) return manifest;
    const answer = await others.confirm(sessionOf(c), owner, body.code, manifest);
    return 'refused' in answer ? refused(c, answer.refused) : c.json(givenAway(answer.done), 201);
  });

  app.delete('/api/other-servers/given/:share', async (c) => {
    const share = c.req.param('share');
    if (!SHARE.test(share)) return refused(c, 'gone');
    const answer = await others.stop(c.get('user'), share);
    return 'refused' in answer ? refused(c, answer.refused) : c.json(givenAway(answer.done));
  });

  const received = (act: (person: string, from: string, share: string) => ReturnType<OtherServers['accept']>) => async (c: Context<Env>) => {
    const from = parseServerName(c.req.param('server') ?? '');
    const share = c.req.param('share') ?? '';
    if (from === null || !SHARE.test(share)) return refused(c, 'gone');
    const answer = await act(c.get('user'), from, share);
    return 'refused' in answer ? refused(c, answer.refused, from) : c.json(await others.takenIn(answer.done));
  };
  app.post('/api/other-servers/received/:server/:share/accept', received((...what) => others.accept(...what)));
  app.delete('/api/other-servers/received/:server/:share', received((...what) => others.leave(...what)));
}

/** What a code is bound to beside the person: this session, by its hash. */
const sessionOf = (c: Context<Env>): string => c.get('session') ?? '';

/** The published manifest of a tile that can go to another server, or why it cannot. */
async function given(c: Context, server: ServerParts, owner: string, widget: string): Promise<WidgetManifest | Response> {
  const manifest = (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[widget]?.manifest;
  if (!manifest) return apiError(c, 409, 'not_published', `"${widget}" is not in your published board: a widget can be shared once your agent has committed it`);
  return travels(manifest) ? manifest : apiError(c, 409, 'stays_here', `"${widget}" cannot be shared with another server: only a tile with a page of its own can`);
}

function refused(c: Context, why: ShareRefusal, server = 'that server'): Response {
  if (typeof why === 'object') {
    switch (why.server) {
      case 'unknown':
        return apiError(c, 404, 'server_unknown', `${server} did not answer as a Tilee server that shares with others`);
      case 'doubted':
        return apiError(c, 409, 'server_doubted', `${server} shows another key than before; the administrator has to look at it (hub admin servers)`);
      case 'changed':
        return apiError(c, 403, 'server_changed', `${server} runs a changed Tilee, which cannot take part between servers`);
      case 'blocked':
        return apiError(c, 403, 'server_blocked', `the administrator does not allow sharing with ${server}`);
    }
  }
  switch (why) {
    case 'own_build':
      return apiError(c, 403, 'own_build_changed', 'this server runs a changed Tilee, which cannot take part between servers');
    case 'already':
      return apiError(c, 409, 'already_shared', 'this tile is shared with that person or offered to them already');
    case 'full':
      return apiError(c, 409, 'too_many_far', 'this tile is shared with as many people on other servers as it can be');
    case 'code':
      return apiError(c, 409, 'confirm_late', 'this can no longer be confirmed; begin again');
    case 'different':
      return apiError(c, 409, 'confirm_changed', 'the tile or the other server changed meanwhile; look at it again and confirm that');
    case 'gone':
      return apiError(c, 404, 'not_found', 'there is no such share any more');
  }
}
