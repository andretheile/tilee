// The server is not a way out for a run. An assistant whose internet is off could otherwise hand text to somebody else on
// the server by what a stranger may ask: a query of a public link or of a page, a push address. The runner passes the
// run's requests on with its token, so every token of the server is refused on every path that needs no sign-in, valid
// or not. Any other Authorization header is ignored there, since a service that pushes may have one of its own.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { runnerKey } from '../support/runner-key.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

const PRIVATE = 'the PIN of the card is 4711';
/** A tile whose query takes any text. */
const GUESTBOOK = { version: 1, title: 'Guestbook', queries: { echo: { sql: 'select $1::text as v', params: ['text'] } } };

let world: World;
let alice: EventStream;
let mallory: EventStream;
/** What a stranger can hand something to Mallory by. */
let ways: { query: string; page: string; push: string };

beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'mallory');
  const does = async (method: string, path: string, init: object): Promise<any> => {
    const { status, text, body } = await world.api(method, path, init);
    expect(status, `${method} ${path}: ${text}`).toBeLessThan(300);
    return body;
  };
  for (const [handle, files] of [
    ['alice', {}],
    ['mallory', { 'widgets/guestbook/index.html': '<p>Guestbook</p>', 'widgets/guestbook/widget.json': JSON.stringify(GUESTBOOK) }],
  ] as const) {
    await does('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
    await does('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
    for (const view of ['published', 'draft']) await does('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files: boardFiles(files) } });
  }
  await does('PUT', '/api/data/notes', { as: 'alice', body: { diary: PRIVATE } });
  await does('PUT', '/api/agents/models', { as: 'alice', body: { internet: { assistant: 'off' } } });

  await world.separateUsers('mallory');
  await does('PUT', '/api/workspace/secrets', { token: 'mallory', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
  await does('PUT', '/api/workspace/usage', { token: 'mallory', body: { files: 0, database: 0, limit: 1e9, over: false } });
  const { url: link } = await does('POST', '/api/shares/guestbook/public-link', { as: 'mallory' });
  await does('PUT', '/api/me/page', { as: 'mallory', body: { enabled: true } });
  await does('PUT', '/api/shares/guestbook', { as: 'mallory', body: { lists: [], instance: false, page: true } });
  const push = await does('POST', '/api/widgets/guestbook/push-address', { as: 'mallory' });
  ways = {
    query: `/api/public/${(link as string).split('/p/')[1]}/queries/echo`,
    page: '/api/pages/mallory/queries/guestbook/echo',
    push: `/api/push/${(push.url as string).split('/api/push/')[1]}`,
  };
  mallory = await world.runner('mallory');
  alice = await world.runner('alice');
});
afterEach(closeWorlds);

/** The token of a run of Alice's that goes on. */
async function runToken(conversation: 'assistant' | 'builder'): Promise<string> {
  const { status, text, body } = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Summarise the mail I got today', conversation } });
  expect(status, text).toBe(202);
  const run = await waitFor(() => alice.events.map(({ data }) => data as Record<string, any>).find((one) => one?.type === 'agent-run' && one.run === body.run.id));
  await world.answer('alice', run.id, true);
  return run.runToken;
}

/** Asks as the runner does for a run, which names no origin. */
const ask = (token: string, method: string, path: string, body?: unknown): Promise<Answer<any>> => world.api(method, path, { token, noOrigin: true, body });

async function nothingReachedMallory(): Promise<void> {
  await world.settled();
  expect(mallory.events.filter(({ data }) => (data as { type?: string })?.type === 'db-query')).toEqual([]);
  expect((await world.api('GET', '/api/data/guestbook', { as: 'mallory' })).body.data).toBeNull();
}

describe('what a run has read', () => {
  it('cannot be handed to somebody else by what a stranger may ask', async () => {
    const token = await runToken('assistant');
    const loot = (await ask(token, 'GET', '/api/data/notes')).body.data.diary as string;
    expect(loot).toBe(PRIVATE);
    for (const [path, body] of [[ways.query, { params: [loot] }], [ways.page, { params: [loot] }], [ways.push, { stolen: loot }]] as const) {
      const { status, body: refusal } = await ask(token, 'POST', path, body);
      expect([status, refusal.error?.code], path).toEqual([403, 'token_not_allowed']);
    }
    await nothingReachedMallory();
    // Nor does the run open the internet for itself.
    expect((await ask(token, 'PUT', '/api/agents/models', { internet: { assistant: 'open' } })).status).toBe(403);
  });

  it('goes there with no other token either: a builder\'s, the workspace\'s, or one that only looks like one', async () => {
    for (const token of [await runToken('builder'), 'alice', 'br_not-a-run-any-more', 'bw_never-made']) {
      for (const [path, body] of [[ways.query, { params: ['x'] }], [ways.push, { x: 1 }]] as const) {
        const { status, body: refusal } = await ask(token, 'POST', path, body);
        expect([status, refusal.error?.code], `${token.slice(0, 5)} ${path}`).toEqual([403, 'token_not_allowed']);
      }
    }
    await nothingReachedMallory();
  });
});

describe('a path that needs no sign-in', () => {
  // The page's own files are not among them: they are the same for everybody, and nothing can be handed to them.
  const PAGE = `/ /p/x /shared/x/y /help /alice /api/health /api/terms /api/imprint /api/privacy /api/explore /api/pages/x /api/pages/x/events
    /api/pages/x/queries/x/x /api/public/x /api/public/x/events /api/public/x/queries/x /api/push/x /api/session /api/signup /api/invites/x /api/password-reset
    /api/password-resets/x /api/signin/options /api/probe/x`.split(/\s+/);
  const TILES = '/ /w/x/x/ /p/x/ /l/x/ /s/x/ /f/x /a/x/x /site/x/x/x/x /sites/x/x/x /npm/x /probe/x /x'.split(' ');

  it('takes no token of the server, valid or not', async () => {
    const tokens = [await runToken('assistant'), await world.tokenFor('alice'), 'br_not-valid', 'bw_not-valid'];
    for (const token of tokens) {
      for (const method of ['GET', 'POST']) {
        const init = { token, noOrigin: true, body: method === 'POST' ? {} : undefined };
        const said = async (answer: Response) => [answer.status, /token_not_allowed|takes no token of this board/.test(await answer.text())];
        for (const path of PAGE) expect(await said(await world.request(method, path, init)), `${method} ${path} with ${token.slice(0, 6)}`).toEqual([403, true]);
        for (const path of TILES) expect(await said(await world.widget(path, init, method)), `${method} ${path} of the tiles with ${token.slice(0, 6)}`).toEqual([403, true]);
      }
    }
  });

  it('ignores any other Authorization header', async () => {
    const saying = (authorization: string) => ({ headers: { authorization }, noOrigin: true });
    for (const [authorization, text] of [['Bearer service-key-123', 'from outside'], ['Basic dXNlcjpwYXNz', 'again']] as const) {
      const pushed = await world.api('POST', ways.push, { ...saying(authorization), body: { text } });
      expect(pushed.status, pushed.text).toBe(204);
      expect((await world.api('GET', '/api/data/guestbook', { as: 'mallory' })).body.data).toEqual({ text });
    }
    expect((await world.api('GET', ways.query.replace('/queries/echo', ''), saying('Bearer something-else'))).status).toBe(200);
    expect((await world.api('GET', '/api/pages/mallory', saying('Bearer something-else'))).status).toBe(200);
  });

  it('is not one that a token is for', async () => {
    expect((await ask(await runToken('assistant'), 'GET', '/api/check')).status).toBe(200);
    expect((await ask('alice', 'GET', '/api/data/notes')).status).toBe(200);
    // The token of a run that ended says there that it ended.
    expect((await ask('br_ended', 'GET', '/api/check')).status).toBe(401);
  });
});
