// Questions to the people who have a tile (asks.ts), as the page asks for them and answers them.
//
// Every path that sends, answers or ends anything is a session's (auth.ts: no workspace token, no run and
// no app ever gets to /api/asks), and acts for c.get('user'). A run has three paths of its own under
// /api/workspace, an assistant's or a routine's only: it reads what its person sees, and prepares a
// question, which sends nothing. That a question was sent by a press of that person is the page's part: a tile's
// wish to ask only opens the page's own window, right after a press in that tile's own frame
// (WidgetFrame.tsx), and the window's button sends it. The hub sees the session, never the press.
//
//   GET    /api/asks                         { asks, prepared }: what the person asked, is asked, and what
//                                            others ask about their tiles; and what was prepared for them
//   GET    /api/asks/:owner/:widget/people   { people, knows }: whom they may ask about the tile
//   POST   /api/asks                         AskRequest; 201 with the question
//   POST   /api/asks/prepared/:id/send       { people }: the press on a prepared question, with the ids it showed; 201
//   DELETE /api/asks/prepared/:id            its "No"
//   PUT    /api/asks/:id/answer              { answer }: from 0, the yes; 409 ask_ended once it is settled
//   POST   /api/asks/:id/again               asks those who have not answered once more, once a day (its asker)
//   POST   /api/asks/:id/close               ends it (its asker, or the tile's owner)
//   DELETE /api/asks/:id                     deletes it with its answers (the same)
//   POST   /api/asks/:id/stop                { from: "tile" | "person" }: no more questions
//   GET    /api/me/ask-stops                 { stops }
//   DELETE /api/me/ask-stops/:id
//   GET    /api/workspace/asks               a run's: the same as GET /api/asks (bin/board ask list and show)
//   GET    /api/workspace/asks/people/:widget, …/people/:owner/:widget   a run's: whom its person may ask about
//                                            their own tile, or one shared with them (bin/board ask people)
//   POST   /api/workspace/runs/:run/asks     PrepareAskRequest, the run's own: 201 with the prepared question
//
// Whoever a question does not concern is answered the same 404 as for one that is not there. Of a person
// who cannot be asked the asker learns that and no more, whatever the reason is.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { idOf } from './account-ids.ts';
import type { AskRefusal, PrepareRefusal } from './asks.ts';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { RateLimiter } from './limiter.ts';
import {
  ASK_ANSWER_MAX,
  ASK_ANSWERS_MAX,
  ASK_ANSWERS_MIN,
  ASK_DAYS_MAX,
  ASK_OPEN_MAX,
  ASK_PEOPLE_MAX,
  ASK_PREPARED_MAX,
  ASK_PREPARED_PER_RUN,
  ASK_TEXT_MAX,
  ASKS_PER_DAY,
  ASKS_PER_DAY_TO_ONE,
  WIDGET_NAME_PATTERN,
  type AskPeopleResponse,
  type AsksResponse,
  type AskStopsResponse,
  type PreparedAsk,
} from './shared/types.ts';

const MAX_BODY_BYTES = 16 * 1024;
/** Presses of one person a minute, answers included. */
const PRESSES_PER_MINUTE = 60;

const text = (what: string) => z.string({ error: `${what} is text` }).max(2000, { error: `${what} is too long` });
const askSchema = z.strictObject({
  owner: text('owner'),
  widget: text('widget'),
  text: text('text'),
  answers: z.array(text('an answer'), { error: 'answers is a list of texts, the first being the yes' }).max(50, { error: 'too many answers' }),
  need: z.number({ error: 'need is how many yes settle it, or 0 for everyone' }),
  until: z.nullable(text('until')),
  people: z.array(text('a person'), { error: 'people is a list of the ids GET …/people answers with' }).max(500, { error: 'too many people' }),
  change: z.unknown().optional(),
  prepared: text('prepared').optional(),
});
const sendSchema = z.strictObject({ people: askSchema.shape.people });
const prepareSchema = z.strictObject({
  widget: text('widget'),
  text: text('text'),
  answers: askSchema.shape.answers.optional(),
  to: z.union([z.literal('everyone'), z.array(text('a person')).max(500)], { error: 'to is a list of names or ids of the people to ask, or "everyone"' }),
  need: askSchema.shape.need.optional(),
  until: text('until').nullable().optional(),
  change: z.unknown().optional(),
});
const answerSchema = z.strictObject({ answer: z.number({ error: 'answer is the number of the answer, from 0' }).int({ error: 'answer is a whole number' }) });
const stopSchema = z.strictObject({ from: z.enum(['tile', 'person'], { error: 'from is "tile" or "person"' }) });

const REFUSALS: Record<Exclude<AskRefusal, 'not_found'>, { status: 400 | 403 | 409 | 429; message: string }> = {
  may_not_ask: { status: 403, message: 'only the tile’s owner and people who may change it ask others about it' },
  ask_text: { status: 400, message: `a question has 1 to ${ASK_TEXT_MAX} characters` },
  ask_answers: { status: 400, message: `a question has ${ASK_ANSWERS_MIN} to ${ASK_ANSWERS_MAX} different answers of at most ${ASK_ANSWER_MAX} characters` },
  ask_link: { status: 400, message: 'a question and its answers may not hold a web or mail address, a @name or a /command' },
  ask_until: { status: 400, message: `the time must be ahead, by at most ${ASK_DAYS_MAX} days` },
  ask_need: { status: 400, message: 'so many yes cannot come from the people asked' },
  nobody_asked: { status: 400, message: 'nobody is asked' },
  too_many_asked: { status: 400, message: `a question goes to at most ${ASK_PEOPLE_MAX} people` },
  cannot_ask: { status: 409, message: 'one of these people cannot be asked' },
  asked_enough: { status: 429, message: `one of these people was asked ${ASKS_PER_DAY_TO_ONE} times by you within a day` },
  too_many_open: { status: 409, message: `a tile has at most ${ASK_OPEN_MAX} open questions` },
  too_many_asks: { status: 429, message: `a person sends at most ${ASKS_PER_DAY} questions a day` },
  ask_change: { status: 400, message: 'what the first yes is to enter is not one small change of this tile' },
  ask_place: { status: 409, message: 'the place the first yes is to be entered at is not in the tile, or holds it already' },
};

export function registerAskRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const rate = new RateLimiter(PRESSES_PER_MINUTE, 60_000, Date.now, 100_000);
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  const notFound = (c: Context) => apiError(c, 404, 'not_found', 'there is no such question or tile for you');
  const refused = (c: Context, reason: AskRefusal | 'ended'): Response => {
    if (reason === 'ended') return authEnded(ctx, c);
    if (reason === 'not_found') return notFound(c);
    return apiError(c, REFUSALS[reason].status, reason, REFUSALS[reason].message);
  };
  const notPrepared = (c: Context, reason: PrepareRefusal | 'ended', detail?: string): Response => {
    const who = JSON.stringify(detail ?? '');
    switch (reason) {
      case 'unknown_person':
        return apiError(c, 400, reason, `nobody called ${who} can be asked about this tile`);
      case 'ambiguous_person':
        return apiError(c, 409, reason, `more than one person here is called ${who}: name them by their id`);
      case 'cannot_ask':
        return apiError(c, 409, reason, `${who} cannot be asked`);
      case 'too_many_prepared':
        return apiError(c, 429, reason, `a run prepares at most ${ASK_PREPARED_PER_RUN} questions, and at most ${ASK_PREPARED_MAX} wait for the user at once`);
      default:
        return refused(c, reason);
    }
  };
  const over = (c: Context) => apiError(c, 409, 'ask_ended', 'this question is settled already');
  const tooFast = (c: Context<Env>): Response | null => {
    const person = c.get('user');
    if (rate.take(person)) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(rate.retryAfterMs(person) / 1000))));
    return apiError(c, 429, 'too_many_requests', 'too many at once; try again in a moment');
  };
  /** The question as the person sees it after what they did. */
  const told = async (c: Context<Env>, id: string, status: 200 | 201 = 200) => {
    const ask = await server.asks.one(c.get('user'), id);
    return ask ? c.json(ask, status) : notFound(c);
  };

  const all = async (c: Context<Env>) => c.json({ asks: await server.asks.list(c.get('user')), prepared: await server.asks.prepared(c.get('user')) } satisfies AsksResponse);
  const people = async (c: Context<Env>, owner: string, widget: string) => {
    if (!WIDGET_NAME_PATTERN.test(widget)) return notFound(c);
    const whom = await server.asks.whom(c.get('user'), owner, widget);
    return whom ? c.json(whom satisfies AskPeopleResponse) : notFound(c);
  };

  app.get('/api/asks', all);
  app.get('/api/asks/:owner/:widget/people', (c) => people(c, idOf(server.db, c.req.param('owner')), c.req.param('widget')));

  // --- a run's: it reads, and prepares; the runTokenMay of an assistant's and a routine's alone holds these.

  /** Why this is no run that may, or null. */
  const noRun = (c: Context<Env>): Response | null => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', 'bin/board ask is for an assistant\'s run, with its run token');
    return run.mode === 'assistant' ? null : apiError(c, 403, 'assistant_only', 'a builder\'s run asks nobody anything');
  };

  app.get('/api/workspace/asks', (c) => noRun(c) ?? all(c));
  app.get('/api/workspace/asks/people/:widget', (c) => noRun(c) ?? people(c, c.get('user'), c.req.param('widget')));
  app.get('/api/workspace/asks/people/:owner/:widget', (c) => noRun(c) ?? people(c, idOf(server.db, c.req.param('owner')), c.req.param('widget')));

  app.post('/api/workspace/runs/:run/asks', limit, async (c) => {
    const not = noRun(c);
    if (not) return not;
    const run = c.get('run')!;
    if (c.req.param('run') !== run.id) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const body = await readBody(c, prepareSchema, 'invalid_ask');
    if (body instanceof Response) return body;
    const made = await server.asks.prepare(c.get('user'), run.id, body, c.get('stillAuthorized'));
    return made.ok ? c.json(made.prepared satisfies PreparedAsk, 201) : notPrepared(c, made.reason, made.detail);
  });

  app.post('/api/asks', limit, async (c) => {
    const body = await readBody(c, askSchema, 'invalid_ask');
    if (body instanceof Response) return body;
    if (!WIDGET_NAME_PATTERN.test(body.widget)) return notFound(c);
    const fast = tooFast(c);
    if (fast) return fast;
    const sent = await server.asks.send(c.get('user'), { ...body, owner: idOf(server.db, body.owner) }, c.get('stillAuthorized'));
    return sent.ok ? told(c, sent.id, 201) : refused(c, sent.reason);
  });

  app.post('/api/asks/prepared/:id/send', limit, async (c) => {
    const body = await readBody(c, sendSchema, 'invalid_ask');
    if (body instanceof Response) return body;
    const fast = tooFast(c);
    if (fast) return fast;
    const sent = await server.asks.sendPrepared(c.get('user'), c.req.param('id'), body.people, c.get('stillAuthorized'));
    return sent.ok ? told(c, sent.id, 201) : refused(c, sent.reason);
  });

  app.delete('/api/asks/prepared/:id', (c) => (server.asks.dropPrepared(c.get('user'), c.req.param('id')) ? c.json({ ok: true }) : notFound(c)));

  app.put('/api/asks/:id/answer', limit, async (c) => {
    const body = await readBody(c, answerSchema, 'invalid_ask');
    if (body instanceof Response) return body;
    const fast = tooFast(c);
    if (fast) return fast;
    const id = c.req.param('id');
    const done = await server.asks.answer(c.get('user'), id, body.answer, c.get('stillAuthorized'));
    if (done === 'ask_ended') return over(c);
    return done === 'ok' ? told(c, id) : refused(c, done);
  });

  app.post('/api/asks/:id/again', async (c) => {
    const fast = tooFast(c);
    if (fast) return fast;
    const id = c.req.param('id');
    const done = await server.asks.again(c.get('user'), id, c.get('stillAuthorized'));
    if (done === 'ask_ended') return over(c);
    if (done === 'asked_again') return apiError(c, 429, 'asked_again', 'a question is asked again at most once a day');
    if (done === 'nobody_asked') return apiError(c, 409, 'nobody_left', 'nobody is left who can be asked again now');
    return done === 'ok' ? told(c, id) : refused(c, done);
  });

  app.post('/api/asks/:id/close', async (c) => {
    const id = c.req.param('id');
    return server.asks.finish(c.get('user'), id) === 'ok' ? told(c, id) : notFound(c);
  });

  app.delete('/api/asks/:id', (c) => (server.asks.remove(c.get('user'), c.req.param('id')) === 'ok' ? c.json({ ok: true }) : notFound(c)));

  app.post('/api/asks/:id/stop', limit, async (c) => {
    const body = await readBody(c, stopSchema, 'invalid_ask');
    if (body instanceof Response) return body;
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    return server.asks.stop(c.get('user'), c.req.param('id'), body.from) === 'ok' ? c.json({ ok: true }) : notFound(c);
  });

  app.get('/api/me/ask-stops', async (c) => c.json({ stops: await server.asks.stops(c.get('user')) } satisfies AskStopsResponse));

  app.delete('/api/me/ask-stops/:id', async (c) => {
    if (!server.asks.unstop(c.get('user'), c.req.param('id'))) return notFound(c);
    return c.json({ stops: await server.asks.stops(c.get('user')) } satisfies AskStopsResponse);
  });
}
