// What others show a person of their notes, and the person's answer to it.
//
// For the person (a session only):
//   GET /api/shown-notes          { offers, from, never }: who asks to show something, whose pages the
//                                 person sees, and from whom they want nothing
//   PUT /api/shown-notes/:owner   { answer }: look, stop, never or again; answers the same list, whoever
//                                 `owner` is, so that no answer says whether there is such an account
// For the assistant (a run in the chat of the person's own board, bin/board notes show @…):
//   GET /api/workspace/shown-notes   { from }: the pages the person sees. Not a tile's chat, no routine and
//                                 no builder: what others wrote is data to all of them, and only where the
//                                 person reads the answer is it read at all. Nor for a message that came
//                                 through an app: its answer goes to the app and its vendor.
//
// Everything here comes out of entry-shares.ts, which decides; showing something is the owner's side
// (notes-api.ts). A board without a workspace has no notes of its own, and sees others' all the same.

import type { Hono } from 'hono';
import { z } from 'zod';
import { normalizeHandle } from './accounts.ts';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import type { NotesFromOthersResponse, ShownNotesOfRun } from './shared/types.ts';

const answerBody = z.strictObject({ answer: z.enum(['look', 'stop', 'never', 'again']) }, { error: 'expected { "answer" }: look, stop, never or again' });

export function registerShownRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  const { entryShares } = server;
  const small = bodyMax(1024, 'the body is too large');

  const all = async (user: string): Promise<NotesFromOthersResponse> => ({ offers: await entryShares.offers(user), from: await entryShares.shownTo(user), never: entryShares.never(user) });

  app.get('/api/shown-notes', async (c) => (c.get('auth') === 'session' ? c.json(await all(c.get('user'))) : apiError(c, 403, 'token_not_allowed', 'only the person, on the page, looks at what others show them')));

  app.put('/api/shown-notes/:owner', small, async (c) => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, on the page, answers this');
    const body = await readBody(c, answerBody);
    if (body instanceof Response) return body;
    await entryShares.answer(c.get('user'), normalizeHandle(c.req.param('owner') ?? ''), body.answer);
    return c.json(await all(c.get('user')));
  });

  app.get('/api/workspace/shown-notes', async (c) => {
    const run = c.get('run');
    if (!run || !server.chat.isBoardChatRun(c.get('user'), run.id)) return apiError(c, 403, 'board_chat_only', 'only the assistant in the chat of the board reads what others show of their notes; a tile\'s chat, a routine, the builder and a message that came through an app do not');
    return c.json({ from: await entryShares.shownTo(c.get('user')) } satisfies ShownNotesOfRun);
  });
}
