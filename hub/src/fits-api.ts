// A person's rules of what must fit (fits.ts), server mode only.
//
//   GET    /api/rules        their rules and an assistant's proposals, with what does not fit now
//   POST   /api/rules        { rule, replaces }   an assistant's run in a chat proposes one (bin/board rule add)
//   PATCH  /api/rules/:id    { watch: true } the person watches a proposal; { on } switches a rule of theirs
//   DELETE /api/rules/:id    the person deletes one, or says "No" to a proposal
//
// Nothing an agent sends is ever watched: a rule begins, stops and goes by the person's press alone
// (auth.ts lets a run's token reach the first two only). Every route acts for c.get('user'); an id from
// the request only narrows a lookup keyed by that user.

import { fitRuleOf } from '@tilee/rules/fits';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import type { FitRefusal } from './fits.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { FIT_RULES_MAX, type FitRulesResponse } from './shared/types.ts';

export function registerFitRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server = ctx.server;
  const limit = bodyMax(8 * 1024, 'the body may have at most 8 KB');

  const refused = (c: Context<Env>, { reason, detail }: FitRefusal): Response => {
    switch (reason) {
      case 'unknown':
        return apiError(c, 404, 'unknown_rule', 'there is no such rule');
      case 'too_many':
        return apiError(c, 409, 'too_many_rules', `there are ${FIT_RULES_MAX} rules already, the most a person can have; one of them has to go first (Settings, What must fit)`);
      case 'already_watched':
        return apiError(c, 409, 'rule_watched', 'this very rule is watched already');
      case 'unchecked':
        return apiError(c, 409, 'rule_unchecked', detail === undefined ? 'this rule cannot be checked as the tiles are now' : `this rule cannot be checked: ${detail}`);
    }
  };

  const ownOf = (c: Context<Env>) => server.accountRecords.of(c.get('user'));

  app.get('/api/rules', async (c) => c.json({ rules: await server.fits.list(await ownOf(c)) } satisfies FitRulesResponse));

  app.post('/api/rules', limit, async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'assistant_only', 'a rule is said to the assistant, which proposes it');
    const body = await readBody(c, z.object({ rule: z.unknown(), replaces: z.string({ error: 'replaces is the id of a rule' }).max(60).nullable().optional() }));
    if (body instanceof Response) return body;
    const checked = fitRuleOf(body.rule);
    if ('error' in checked) return apiError(c, 400, 'invalid_rule', checked.error);
    const own = await ownOf(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const made = await server.fits.propose(own, checked.rule, run.id, body.replaces ?? null);
    return 'refused' in made ? refused(c, made.refused) : c.json(made.info, 201);
  });

  app.patch('/api/rules/:id', limit, async (c) => {
    const body = await readBody(c, z.union([z.object({ watch: z.literal(true) }).strict(), z.object({ on: z.boolean() }).strict()], { error: 'the body is { "watch": true } or { "on": true or false }' }));
    if (body instanceof Response) return body;
    const [own, id] = [await ownOf(c), c.req.param('id')];
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if ('on' in body) {
      const info = await server.fits.set(own, id, body.on);
      return info ? c.json(info) : refused(c, { reason: 'unknown' });
    }
    const watched = await server.fits.watch(own, id);
    return 'refused' in watched ? refused(c, watched.refused) : c.json(watched.info);
  });

  app.delete('/api/rules/:id', async (c) => {
    const own = await ownOf(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    return (await server.fits.delete(own, c.req.param('id'))) ? c.json({}) : refused(c, { reason: 'unknown' });
  });
}
