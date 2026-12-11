// Editing the board from the page: the layout and the theme go to the runner
// as a `board-edit` trigger, checked like board.json and theme.json, and only from a session.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHub } from '../src/hub.ts';
import { DEFAULT_THEME } from '../src/shared/theme.ts';
import { boardFiles, copyFixture, removeTempDirs, tempDir, testConfig } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const FILES = boardFiles({
  'board.json': JSON.stringify({ version: 1, title: 'Edit board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
});

describe('PUT /api/layout and PUT /api/theme', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ triggerTimeoutMs: 400 });
    world.addUser('alice');
    world.addUser('bob');
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: FILES } });
      expect(res.status).toBe(200);
    }
  });
  afterEach(() => world.close());

  it('sends the whole pinned list to the runner and passes its answer on', async () => {
    const runner = await world.runner('alice');
    const shell = await world.shell('alice');
    const pinned = [
      { widget: 'notes', x: 0, y: 0, w: 6, h: 2 },
      { widget: 'todo', x: 6, y: 0, w: 6, h: 4 },
    ];
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ trigger: expect.any(String) });
    const trigger = await runner.waitFor((e) => e.event === 'trigger');
    expect(trigger.data).toEqual({ id: res.body.trigger, type: 'board-edit', layout: { pinned } });

    expect(await world.answer('alice', res.body.trigger, true)).toBe(200);
    const outcome = await shell.waitFor((e) => e.event === 'trigger');
    expect(outcome.data).toEqual({ id: res.body.trigger, type: 'board-edit', edit: 'layout', ok: true, message: '' });
  });

  it('refuses what board.json would not accept, and a widget that is not in the draft', async () => {
    await world.runner('alice');
    const refused = async (pinned: unknown, pattern: RegExp) => {
      const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_layout');
      expect(res.body.error.message).toMatch(pattern);
    };
    await refused([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 2, y: 1, w: 4, h: 2 }], /overlaps/);
    await refused([{ widget: 'ghost', x: 0, y: 0, w: 4, h: 3 }], /unknown widget "ghost"/);
    await refused([{ widget: 'todo', x: 10, y: 0, w: 4, h: 3 }], /x \+ w must be at most 12/);
    await refused([{ widget: 'todo', x: 0, y: 0, w: 4, h: 0 }], /h must be at least 1/);
    await refused([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, css: 'x' }], /css is not a known field/);
    await refused([{ widget: '../etc', x: 0, y: 0, w: 4, h: 3 }], /must be a widget name/);
    await refused([{ widget: '@bob/shopping', x: 0, y: 0, w: 4, h: 3 }], /@bob\/shopping is not shared with you/);
    const shape = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [], title: 'x' } });
    expect(shape.status).toBe(400);
    const many = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: Array.from({ length: 201 }, (_, i) => ({ widget: 'todo', x: 0, y: i, w: 1, h: 1 })) } });
    expect(many.status).toBe(400);
    // An empty board is a layout too: every tile taken off.
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [] } })).status).toBe(202);
  });

  it('sends a validated theme, and refuses an invalid one or CSS', async () => {
    const runner = await world.runner('alice');
    const theme = { ...DEFAULT_THEME, style: 'neon', accent: '#ff00aa', background: { kind: 'gradient', preset: 'dusk', dim: 0.3 }, tileOpacity: 0.8 };
    const res = await world.api('PUT', '/api/theme', { as: 'alice', body: theme });
    expect(res.status).toBe(202);
    const trigger = await runner.waitFor((e) => e.event === 'trigger');
    expect(trigger.data).toEqual({ id: res.body.trigger, type: 'board-edit', theme });

    for (const bad of [{ ...theme, style: 'glitter' }, { ...theme, css: 'body{display:none}' }, { ...theme, background: { kind: 'image', url: 'x' } }, 'nope', null]) {
      const answer = await world.api('PUT', '/api/theme', { as: 'alice', body: bad });
      expect(answer.status).toBe(400);
      expect(answer.body.error.code).toBe('invalid_theme');
    }
  });

  it('says so when the workspace is offline, and when the runner fails or does not answer', async () => {
    const layout = { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] };
    const offline = await world.api('PUT', '/api/layout', { as: 'alice', body: layout });
    expect(offline.status).toBe(409);
    expect(offline.body.error.code).toBe('workspace_offline');
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: DEFAULT_THEME })).status).toBe(409);

    await world.runner('alice');
    const shell = await world.shell('alice');
    const failed = await world.api('PUT', '/api/theme', { as: 'alice', body: DEFAULT_THEME });
    await world.answer('alice', failed.body.trigger, false, 'theme.json is not writable');
    expect((await shell.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === failed.body.trigger)).data).toMatchObject({
      type: 'board-edit',
      edit: 'theme',
      ok: false,
      message: 'theme.json is not writable',
    });
    const silent = await world.api('PUT', '/api/layout', { as: 'alice', body: layout });
    expect((await shell.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === silent.body.trigger)).data).toMatchObject({ ok: false, edit: 'layout' });
  });

  it('is for the user in the page only: no workspace token, no run token, no other origin', async () => {
    await world.runner('alice');
    const layout = { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] };
    expect((await world.api('PUT', '/api/layout', { token: 'alice', body: layout })).status).toBe(403);
    expect((await world.api('PUT', '/api/theme', { token: 'alice', body: DEFAULT_THEME })).status).toBe(403);
    expect((await world.api('PUT', '/api/layout', { body: layout })).status).toBe(401);
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: layout, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    // Bob's layout names his own draft, which has nothing; and it never reaches Alice's runner.
    expect((await world.api('PUT', '/api/layout', { as: 'bob', body: layout })).status).toBe(400);
  });

  it('keeps a widget someone shares where it is on the board', async () => {
    const files = boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: '@bob/list', x: 4, y: 0, w: 4, h: 3 }] }),
    });
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1235', files } });
    await world.runner('alice');
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: '@bob/list', x: 0, y: 0, w: 4, h: 3 }, { widget: 'todo', x: 4, y: 0, w: 4, h: 3 }] } });
    expect(res.status).toBe(202);
  });
});

describe('local mode', () => {
  it('has no editing paths: the folder is edited directly', async () => {
    const hub = createHub(testConfig(await copyFixture(), await tempDir()));
    try {
      const res = await hub.shellApp.request(`${BASE}/api/layout`, { method: 'PUT', headers: { origin: BASE, 'content-type': 'application/json' }, body: '{"pinned":[]}' });
      expect(res.status).toBe(404);
    } finally {
      await hub.close();
    }
  });
});
