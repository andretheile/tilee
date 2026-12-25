// What a workspace sends is bounded, in how often it comes and in how much of it is kept, so that nobody's
// workspace takes the server from the others. What a board's upload must look like is in boards/snapshots.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { boardFiles, siteUploadBody } from '../support/board.ts';
import type { BoardView, ChatMessage } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
const start = async (env: Record<string, string> = {}) => {
  // The minute that is counted stands still.
  world = await createWorld({ env, at: '2026-12-24T12:00:00Z' });
  await world.addUsers('alice', 'bob');
};
afterEach(closeWorlds);

const KB = 1024;
const sends = (method: string, at: string, body: unknown, token = 'alice') => world.api(method, at, { token, body });
const board = (files: Record<string, string>, view: BoardView = 'draft', token?: string) => sends('PUT', `/api/workspace/snapshot/${view}`, { commit: 'abc1234', files }, token);
const ran = { ok: false, lastRun: null, lastSuccess: null, nextRun: null, message: 'x'.repeat(500) };

describe('how often', () => {
  const PATHS: [string, number, string, unknown, string][] = [
    ['its board', 30, '/api/workspace/snapshot/draft', { commit: 'abc1234', files: boardFiles() }, 'PUT'],
    ['its history', 10, '/api/workspace/history', { head: 'abcd1234', commits: [] }, 'PUT'],
    ['how its scripts ran', 30, '/api/workspace/refresh-status', { widgets: { todo: ran } }, 'PUT'],
    ['the room it takes', 30, '/api/workspace/usage', { files: 1, database: 0, databasePresent: false, limit: 1024, over: false }, 'PUT'],
    ["a tile's data", 120, '/api/data/todo', { n: 1 }, 'PUT'],
  ];
  it.each(PATHS)('%s %d times a minute, each account by itself', async (_, times, at, body, method) => {
    await start();
    for (const handle of ['alice', 'bob']) expect((await board(boardFiles(), 'draft', handle)).status).toBe(200);
    await world.pass(61_000);
    for (let i = 1; i <= times; i++) expect([i, (await sends(method, at, body)).status]).toEqual([i, 200]);
    const refused = await sends(method, at, body);
    expect([refused.status, refused.body.error.code, Number(refused.headers.get('retry-after')) > 0]).toEqual([429, 'too_many_requests', true]);
    expect((await sends(method, at, body, 'bob')).status).toBe(200);
    // What the person writes on their page is not the workspace's.
    if (at.startsWith('/api/data')) expect((await world.api(method, at, { as: 'alice', body })).status).toBe(200);
    await world.pass(61_000);
    expect((await sends(method, at, body)).status).toBe(200);
  });
});

it('two boards of an account may be on their way at once, and one of another account beside them', async () => {
  await start();
  await world.tokenFor('alice');
  const upload = JSON.stringify({ commit: 'abc1234', files: boardFiles() });
  /** An upload whose last byte comes when it is let go. */
  const onTheWay = (token: string) => {
    let go = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(to) {
        to.enqueue(Buffer.from(upload.slice(0, -1)));
        go = () => (to.enqueue(Buffer.from(upload.slice(-1))), to.close());
      },
    });
    const answer = world.api('PUT', '/api/workspace/snapshot/draft', { token, raw: body, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(upload)) } });
    return { go: () => (go(), answer) };
  };
  const [first, second] = [onTheWay('alice'), onTheWay('alice')];
  const status = async (handle: string) => (await board(boardFiles(), 'published', handle)).status;
  // Both have come once the server answered what was asked after them.
  for (let i = 0; i < 3; i++) await sends('GET', '/api/check', undefined);
  const refused = await board(boardFiles(), 'published');
  expect([refused.status, refused.body.error.code, Number(refused.headers.get('retry-after')) > 0, await status('bob')]).toEqual([503, 'busy', true, 200]);
  expect((await first.go()).status).toBe(200);
  expect(await status('alice')).toBe(200);
  expect((await second.go()).status).toBe(200);
});

it('how scripts ran is kept for the tiles of the draft only', async () => {
  await start();
  await board(boardFiles());
  const widgets = Object.fromEntries(['todo', 'notes', ...Array.from({ length: 198 }, (_, i) => `w${i}`)].map((name) => [name, ran]));
  expect((await sends('PUT', '/api/workspace/refresh-status', { widgets })).status).toBe(200);
  const kept = () => world.file('alice').records('refreshed').map(({ widget }) => widget).sort();
  expect(kept()).toEqual(['notes', 'todo']);
  await board(Object.fromEntries(Object.entries(boardFiles()).filter(([file]) => !file.startsWith('widgets/notes/'))));
  await world.settled();
  expect(kept()).toEqual(['todo']);
});

describe('how much, by UPLOADS_LIMIT_MB', () => {
  const sized = (kb: number) => boardFiles({ 'widgets/notes/index.html': `<p>${'n'.repeat(kb * KB)}</p>` });
  const answer = async (sent: ReturnType<typeof board>) => {
    const { status, body } = await sent;
    return status === 200 ? 'taken' : `${status} ${body.error.code}`;
  };

  it('both views of the board together; what is replaced does not count', async () => {
    await start({ UPLOADS_LIMIT_MB: '1' });
    expect([await answer(board(sized(400))), await answer(board(sized(400)))]).toEqual(['taken', 'taken']);
    expect(await answer(board(sized(800), 'published'))).toBe('413 workspace_uploads_full');
    expect(await answer(board(sized(500), 'published'))).toBe('taken');
  });

  it('what makes it less is always taken; the first that is refused is told on the board, and again after one was taken', async () => {
    await start({ UPLOADS_LIMIT_MB: '2' });
    expect(await answer(board(sized(700), 'published'))).toBe('taken');
    const files = [{ path: 'index.html', bytes: Buffer.alloc(900 * KB, 'x') }];
    const manifestText = JSON.stringify({ version: 1, title: 'Large', entry: 'index.html' });
    const site = siteUploadBody({ commit: 'abc1234', hash: 'a'.repeat(64), manifestText, files });
    expect((await world.api('PUT', '/api/workspace/sites/published/large', { token: 'alice', raw: site, headers: { 'content-type': 'application/octet-stream' } })).status).toBe(200);
    // Less is allowed from now on than is there.
    await world.restart(undefined, { UPLOADS_LIMIT_MB: '1' });
    const told = async () => {
      const { messages } = (await world.api<{ messages: ChatMessage[] }>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
      return messages.filter(({ textSaid }) => textSaid?.code === 'workspace.uploads_full').map(({ text }) => text);
    };
    expect([await answer(board(sized(400), 'published')), await told()]).toEqual(['taken', []]);
    for (const kb of [500, 600]) expect(await answer(board(sized(kb), 'published'))).toBe('413 workspace_uploads_full');
    expect(await told()).toEqual([expect.stringMatching(/would take \d+ MB on the server, and at most 1 MB may be kept/)]);
    expect([await answer(board(sized(300), 'published')), await answer(board(sized(500), 'published'))]).toEqual(['taken', '413 workspace_uploads_full']);
    expect(await told()).toHaveLength(2);
  });
});
