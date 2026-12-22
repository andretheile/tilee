// A tile that knows its people: what the page asks for one of a tile's people, and what that
// person says.
//
// Every path is a session's (auth.ts: no workspace token and no run token ever gets here), and acts
// for c.get('user'), the person; nothing of a request names another person. The tile is
// `:owner/:widget`, the owner's own included. Whether the tile knows its people now, and whether the
// session's person is one of them, is tilePeople() (people.ts), asked again at the moment of a change;
// every refusal of that kind is the same 404.
//
// A mark is set only by its person, for themself. That it was the person's own press, on that
// tile, is the page's part: the page passes a tile's wish on only right after a press on that tile's
// own frame (WidgetFrame.tsx). The hub cannot see a press; it sees the session.

import { ASCII_CONTROL } from '@tilee/rules/text';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { USER_ID_PATTERN } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { keyMarks, namedPeople, notifyPeople, peopleState, tilePeople, yesFingerprint } from './people.ts';
import {
  manifestTitle,
  MARK_CLEAR_KEYS_MAX,
  MARK_KEY_MAX_LENGTH,
  MARK_KEYS_MAX,
  MARK_MAX_BYTES,
  MARKS_PER_MINUTE,
  PEOPLE_ANSWERS,
  WIDGET_NAME_PATTERN,
  type PeopleAnswer,
  type PeopleAnswersResponse,
  type PeopleState,
  type TileMark,
} from './shared/types.ts';

const MAX_BODY_BYTES = 4 * 1024;

/** A key the tile chose, 1 to 120 characters, without control characters. */
const keySchema = z
  .string({ error: 'key is the text the tile chose for what is marked, such as a to-do’s id' })
  .refine((key) => key.length > 0 && [...key].length <= MARK_KEY_MAX_LENGTH, { error: `key has 1 to ${MARK_KEY_MAX_LENGTH} characters` })
  .refine((key) => !ASCII_CONTROL.test(key), { error: 'key may not contain control characters' });

const answerSchema = z.strictObject({
  answer: z.enum(PEOPLE_ANSWERS as [PeopleAnswer, ...PeopleAnswer[]], { error: 'answer is "yes" (show my name) or "no" (without my name)' }),
});
const setSchema = z.strictObject({ key: keySchema, value: z.unknown().optional() });
const clearSchema = z.union([
  z.strictObject({ key: keySchema, all: z.literal(true).optional() }),
  z.strictObject({ keys: z.array(keySchema).min(1).max(MARK_CLEAR_KEYS_MAX), all: z.literal(true).optional() }),
]);

export function registerPeopleRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  // The marks' limit per person, sets and clears together; each hub process counts its own, as every limiter of the hub does.
  const rate = new RateLimiter(MARKS_PER_MINUTE, 60_000, Date.now, 100_000);
  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');

  const notFound = (c: Context) => apiError(c, 404, 'not_found', 'this tile does not know its people, or you are not one of them');

  /** The tile of the path, when it knows its people now and the session's person is one of them. */
  async function tileOf(c: Context<Env>): Promise<{ owner: string; widget: string; person: string; people: string[] } | Response> {
    const owner = c.req.param('owner') ?? '';
    const widget = c.req.param('widget') ?? '';
    if (!USER_ID_PATTERN.test(owner) || !WIDGET_NAME_PATTERN.test(widget)) return notFound(c);
    // Read from disk once; from then on the hub holds it, and tilePeople() needs no waiting.
    await server.snapshots.get(owner, 'published');
    const person = c.get('user');
    const people = tilePeople(ctx, owner, widget);
    if (!people || !people.includes(person)) return notFound(c);
    return { owner, widget, person, people };
  }

  /** Asked again once the body has arrived: the session, the tile, the person. */
  const stillThere = (c: Context<Env>, owner: string, widget: string, person: string): Response | null => {
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const people = tilePeople(ctx, owner, widget);
    return people && people.includes(person) ? null : notFound(c);
  };

  const told = (c: Context, owner: string, widget: string, person: string) => {
    const state = peopleState(ctx, owner, widget, person);
    return state ? c.json(state satisfies PeopleState) : notFound(c);
  };

  /** A person's sets and clears of marks, 60 a minute. */
  const tooFast = (c: Context, person: string): Response | null => {
    if (rate.take(person)) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(rate.retryAfterMs(person) / 1000))));
    return apiError(c, 429, 'too_many_marks', `a person sets at most ${MARKS_PER_MINUTE} marks a minute; try again in a moment`);
  };

  const markChanged = (owner: string, widget: string, key: string): TileMark[] => {
    const marks = keyMarks(ctx, owner, widget, key);
    notifyPeople(ctx, owner, widget, tilePeople(ctx, owner, widget) ?? [], { key, marks });
    return marks;
  };

  // What the tile is given for this person.
  app.get('/api/people/:owner/:widget', async (c) => {
    const tile = await tileOf(c);
    if (tile instanceof Response) return tile;
    return told(c, tile.owner, tile.widget, tile.person);
  });

  // The person's answer, given in the step before the tile or changed in the settings. It may
  // be changed while the tile does not know its people for a time (more than 30 of them): it is kept
  // for every person the tile is shared with by name while its switch is on.
  app.put('/api/people/:owner/:widget/answer', limit, async (c) => {
    const owner = c.req.param('owner') ?? '';
    const widget = c.req.param('widget') ?? '';
    const person = c.get('user');
    if (!USER_ID_PATTERN.test(owner) || !WIDGET_NAME_PATTERN.test(widget)) return notFound(c);
    const body = await readBody(c, answerSchema);
    if (body instanceof Response) return body;
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const people = namedPeople(ctx, owner, widget);
    if (!server.people.switched(owner, widget) || !people.includes(person)) return notFound(c);
    // The others hear of an answer only when the people the tile is given change, so that a "no"
    // cannot be told from "not asked" by when something happened.
    await server.snapshots.get(owner, 'published');
    const before = yesFingerprint(ctx, owner, widget);
    if (!server.people.setAnswer(owner, widget, person, body.answer)) return notFound(c);
    notifyPeople(ctx, owner, widget, yesFingerprint(ctx, owner, widget) === before ? [person] : people);
    // Whom an editor asked by the name the tile gave them is taken off the question with a no.
    server.asks.settle(owner);
    return c.json({ answer: body.answer });
  });

  // The person's own mark under a key, set from the tile by their own press.
  app.put('/api/people/:owner/:widget/marks', limit, async (c) => {
    const tile = await tileOf(c);
    if (tile instanceof Response) return tile;
    const body = await readBody(c, setSchema, 'invalid_mark');
    if (body instanceof Response) return body;
    const { owner, widget, person } = tile;
    const ended = stillThere(c, owner, widget, person);
    if (ended) return ended;
    if (server.people.answer(owner, widget, person) !== 'yes') {
      return apiError(c, 403, 'unnamed', 'a mark is a person’s own, by name: this tile does not show your name, so you have no marks here; you can change that in your settings');
    }
    const value = JSON.stringify(body.value === undefined ? true : body.value);
    if (Buffer.byteLength(value, 'utf8') > MARK_MAX_BYTES) return apiError(c, 413, 'mark_too_large', `a mark holds at most ${MARK_MAX_BYTES} bytes of JSON`);
    const fast = tooFast(c, person);
    if (fast) return fast;
    const result = server.people.setMark(owner, widget, body.key, person, value);
    if (result === 'off') return notFound(c);
    if (result === 'too_many_keys') return apiError(c, 409, 'too_many_keys', `a tile has marks under at most ${MARK_KEYS_MAX} keys; its owner can clear some`);
    return c.json({ marks: markChanged(owner, widget, body.key) });
  });

  // The person clears their own marks (from the tile, or from Settings); with `all`,
  // the owner clears everyone's, whether or not they said yes. One key, or several as one
  // change. One's own marks are cleared while the switch is on, also while the tile does not know its
  // people for a time; everyone's only while it does.
  app.post('/api/people/:owner/:widget/marks/clear', limit, async (c) => {
    const owner = c.req.param('owner') ?? '';
    const widget = c.req.param('widget') ?? '';
    const person = c.get('user');
    if (!USER_ID_PATTERN.test(owner) || !WIDGET_NAME_PATTERN.test(widget)) return notFound(c);
    await server.snapshots.get(owner, 'published');
    const body = await readBody(c, clearSchema, 'invalid_mark');
    if (body instanceof Response) return body;
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (!server.people.switched(owner, widget) || !namedPeople(ctx, owner, widget).includes(person)) return notFound(c);
    if (body.all) {
      if (!tilePeople(ctx, owner, widget)) return notFound(c);
      if (person !== owner) return apiError(c, 403, 'not_owner', 'only the tile’s owner clears everyone’s marks of a key');
    }
    const fast = tooFast(c, person);
    if (fast) return fast;
    const keys = 'keys' in body ? [...new Set(body.keys)] : [body.key];
    const changed = body.all ? server.people.clearKeys(owner, widget, keys) : server.people.clearMarks(owner, widget, keys, person);
    if ('key' in body) return c.json({ marks: changed.length > 0 ? markChanged(owner, widget, body.key) : keyMarks(ctx, owner, widget, body.key) });
    // Several keys: everyone of the tile asks again once, rather than hearing each key.
    if (changed.length > 0) notifyPeople(ctx, owner, widget, namedPeople(ctx, owner, widget));
    return c.json({ keys: Object.fromEntries(keys.map((key) => [key, keyMarks(ctx, owner, widget, key)])) });
  });

  // Every answer the person gave, with the tile's title and owner, for the settings.
  app.get('/api/me/people', async (c) => {
    const person = c.get('user');
    const answers: PeopleAnswersResponse['answers'] = [];
    const lang = server.accounts.language(person) ?? 'en';
    for (const row of server.people.answersOf(person)) {
      const owner = server.accounts.user(row.owner);
      // What a suspended account shares is shown to nobody, its tiles' answers too.
      if (!owner || server.accounts.suspended(row.owner)) continue;
      const manifest = (await server.snapshots.get(row.owner, 'published'))?.snapshot.widgets[row.widget]?.manifest;
      const title = manifest ? manifestTitle(manifest, lang) : row.widget;
      // The person's own marks there, to see what was marked in their name and to clear it.
      const marks = server.people.marks(row.owner, row.widget, undefined, person).map((m) => ({ key: m.key, value: JSON.parse(m.value) as unknown, at: m.at }));
      answers.push({ owner: { id: owner.id, name: owner.name }, widget: row.widget, title, answer: row.answer, at: row.at, marks });
    }
    return c.json({ answers } satisfies PeopleAnswersResponse);
  });
}
