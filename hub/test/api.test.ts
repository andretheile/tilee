import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { BoardResponse, CheckResponse } from '../src/shared/types.ts';
import { copyFixture, removeTempDirs, tempDir, testConfig } from './helpers.ts';

const BASE = 'http://localhost:4400';
let hub: Hub;
let dataDir: string;

beforeEach(async () => {
  const workspace = await copyFixture();
  dataDir = await tempDir('hub-data-');
  hub = createHub(testConfig(workspace, dataDir));
  return () => hub.context.accountFiles.close();
});
afterAll(removeTempDirs);

const request = (urlPath: string, init?: RequestInit) => hub.shellApp.request(`${BASE}${urlPath}`, init);
const put = (urlPath: string, body: string, headers: Record<string, string> = {}) =>
  request(urlPath, { method: 'PUT', body, headers: { 'Content-Type': 'application/json', ...headers } });

describe('GET /api/board', () => {
  it('answers with everything the shell needs', async () => {
    const res = await request('/api/board');
    expect(res.status).toBe(200);
    const body = (await res.json()) as BoardResponse;
    expect(body.appName).toBe('Tilee');
    expect(body.mode).toBe('local');
    expect(body.user).toBe('local');
    // The server-mode fields are left out.
    expect(body.view).toBeUndefined();
    expect(body.workspace).toBeUndefined();
    expect(body.widgetOrigin).toBe('http://localhost:4401');
    expect(body.board.title).toBe('Fixture board');
    expect(body.theme.mode).toBe('auto');
    expect(body.widgets.todo?.url).toBe('http://localhost:4401/w/local/todo/');
    expect(body.widgets.todo?.manifest.title).toBe('Todo');
    expect(body.widgets.todo?.revision).toMatch(/^[0-9a-f]{12}$/);
    expect(body.widgets.broken).toBeUndefined();
    expect(body.problems).toContainEqual({ level: 'error', file: 'widgets/broken/widget.json', message: 'title is required' });
  });

  it('still answers when the workspace is gone', async () => {
    const missing = createHub(testConfig('/no/such/workspace', dataDir));
    const res = await missing.shellApp.request(`${BASE}/api/board`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as BoardResponse;
    expect(body.board.pinned).toEqual([]);
    expect(body.problems[0]?.message).toMatch(/workspace directory not found/);
  });
});

describe('data API', () => {
  it('returns null before anything is stored', async () => {
    const res = await request('/api/data/todo');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: null, updatedAt: null, by: null });
  });

  it('stores data, reads it back and publishes an event', async () => {
    const events: unknown[] = [];
    const unsubscribe = hub.context.bus.subscribe('local', (e) => events.push(e));
    const res = await put('/api/data/todo', JSON.stringify({ items: ['milk'] }));
    expect(res.status).toBe(200);
    const { updatedAt } = (await res.json()) as { updatedAt: string };
    expect(new Date(updatedAt).toISOString()).toBe(updatedAt);

    const get = await request('/api/data/todo');
    expect(await get.json()).toEqual({ data: { items: ['milk'] }, updatedAt, by: null });
    // Local mode cannot tell a browser from a script: nobody is named.
    expect(events).toEqual([{ event: 'data', data: { name: 'todo', data: { items: ['milk'] }, updatedAt, by: null } }]);
    unsubscribe();
  });

  it('accepts any JSON value, including null, and keeps update times strictly increasing', async () => {
    const times: string[] = [];
    for (const body of ['null', '42', '"text"', '[1,2]', '{"a":1}']) {
      const res = await put('/api/data/notes', body);
      expect(res.status).toBe(200);
      times.push(((await res.json()) as { updatedAt: string }).updatedAt);
    }
    expect([...times].sort()).toEqual(times);
    expect(new Set(times).size).toBe(times.length);
    expect(await (await request('/api/data/notes')).json()).toMatchObject({ data: { a: 1 } });
  });

  it('works for a widget whose manifest is broken', async () => {
    expect((await put('/api/data/broken', '{"ok":true}')).status).toBe(200);
  });

  it('writes the SQLite file under DATA_DIR/users/<user>/', async () => {
    await put('/api/data/todo', '{}');
    expect(fs.existsSync(path.join(dataDir, 'users', 'local', 'data.sqlite'))).toBe(true);
  });

  it('answers 404 for a widget that does not exist', async () => {
    const res = await put('/api/data/ghost', '{}');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'unknown_widget' } });
    expect((await request('/api/data/ghost')).status).toBe(404);
  });

  it('rejects invalid names and path traversal', async () => {
    for (const name of ['..%2F..%2Fetc', '..%2Fboard.json', 'Todo', 'a_b', `${'a'.repeat(41)}`, '-x', '%20']) {
      const res = await put(`/api/data/${name}`, '{}');
      expect(res.status, name).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'invalid_widget_name' } });
    }
    // Dot segments are resolved by the URL parser, so these never reach the handler.
    for (const urlPath of ['/api/data/%2E%2E', '/api/data/../board', '/api/data/./%2e']) {
      expect((await put(urlPath, '{}')).status, urlPath).toBe(404);
    }
  });

  it('rejects invalid JSON', async () => {
    const res = await put('/api/data/todo', '{nope');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'invalid_json' } });
  });

  it('enforces the 1 MB limit', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(1024 * 1024) });
    const res = await put('/api/data/todo', big);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'payload_too_large' } });

    const fits = JSON.stringify({ text: 'x'.repeat(1024 * 1024 - 100) });
    expect((await put('/api/data/todo', fits)).status).toBe(200);
  });

  it('refuses writes from other browser origins but allows tools without an Origin header', async () => {
    const evil = await put('/api/data/todo', '{}', { Origin: 'http://evil.example' });
    expect(evil.status).toBe(403);
    const shell = await put('/api/data/todo', '{}', { Origin: 'http://localhost:4400' });
    expect(shell.status).toBe(200);
    const widget = await put('/api/data/todo', '{}', { Origin: 'null' });
    expect(widget.status).toBe(403);
  });
});

describe('runtime errors and check', () => {
  it('collects widget errors for GET /api/check', async () => {
    const before = (await (await request('/api/check')).json()) as CheckResponse;
    expect(before.ok).toBe(false); // the fixture has a broken widget
    expect(before.runtimeErrors).toEqual([]);

    const res = await request('/api/widget-errors', {
      method: 'POST',
      body: JSON.stringify({ widget: 'todo', message: 'boom', stack: 'Error: boom\n  at x' }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);

    const after = (await (await request('/api/check')).json()) as CheckResponse;
    expect(after.runtimeErrors).toHaveLength(1);
    expect(after.runtimeErrors[0]).toMatchObject({ widget: 'todo', message: 'boom', stack: 'Error: boom\n  at x' });
    expect(after.problems.length).toBeGreaterThan(0);
  });

  it('drops a widget\'s runtime errors once its index.html changes', async () => {
    const report = (widget: string) =>
      request('/api/widget-errors', { method: 'POST', body: JSON.stringify({ widget, message: `${widget} failed` }) });
    await report('todo');
    await report('notes');
    const check = async () => ((await (await request('/api/check')).json()) as CheckResponse).runtimeErrors.map((e) => e.widget);
    expect(await check()).toEqual(['todo', 'notes']);
    fs.appendFileSync(path.join(hub.config.workspaces.local ?? '', 'widgets/todo/index.html'), '<!-- fixed -->');
    expect(await check()).toEqual(['notes']);
  });

  it('tells how many browsers have the board open', async () => {
    expect(((await (await request('/api/check')).json()) as CheckResponse).viewers).toBe(0);
    const stop = [hub.context.bus.subscribe('local', () => {}), hub.context.bus.subscribe('local', () => {})];
    expect(((await (await request('/api/check')).json()) as CheckResponse).viewers).toBe(2);
    for (const s of stop) s();
  });

  it('rejects malformed reports', async () => {
    const res = await request('/api/widget-errors', { method: 'POST', body: JSON.stringify({ widget: '../x' }) });
    expect(res.status).toBe(400);
  });
});

describe('everything else', () => {
  it('answers health, without a revision when the build named none', async () => {
    expect(await (await request('/api/health')).json()).toEqual({ ok: true });
  });

  it('names the commit of the build in health when REVISION is set, and refuses a REVISION that is no commit id', async () => {
    const commit = 'c0ffee'.padEnd(40, '0');
    expect(loadConfig({ REVISION: commit }, []).revision).toBe(commit);
    expect(loadConfig({ REVISION: '' }, []).revision).toBeNull();
    expect(loadConfig({}, []).revision).toBeNull();
    expect(() => loadConfig({ REVISION: 'main' }, [])).toThrow(/REVISION must be the whole id of a commit/);
    expect(() => loadConfig({ REVISION: commit.slice(0, 12) }, [])).toThrow(/REVISION must be/);
    const named = createHub({ ...testConfig(hub.config.workspaces.local ?? '', dataDir), revision: commit });
    try {
      expect(await (await named.shellApp.request(`${BASE}/api/health`)).json()).toEqual({ ok: true, revision: commit });
    } finally {
      await named.context.accountFiles.close();
    }
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('sends pages opened on another of its addresses to PUBLIC_ORIGIN, but not API calls', async () => {
    const page = await hub.shellApp.request('http://127.0.0.1:4400/widget/todo?from=test');
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toBe('http://localhost:4400/widget/todo?from=test');
    const root = await hub.shellApp.request('http://127.0.0.1:4400/');
    expect(root.headers.get('location')).toBe('http://localhost:4400/');
    const api = await hub.shellApp.request('http://127.0.0.1:4400/api/health');
    expect(api.status).toBe(200);
    // The canonical host itself is served (503 here only because the fixture has no built shell).
    expect((await request('/widget/todo')).status).toBe(503);
  });

  it('refuses unknown Host headers', async () => {
    const res = await hub.shellApp.request('http://attacker.example/api/health');
    expect(res.status).toBe(421);
  });

  it('explains when the shell is not built', async () => {
    const res = await request('/');
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/pnpm build/);
  });
});
