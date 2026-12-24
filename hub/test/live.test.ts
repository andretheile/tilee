// The hub as a running process: both listeners, the event stream and the workspace watcher.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Context } from 'hono';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { copyFixture, createInvite, freePort, idFor, openEvents, removeTempDirs, serverConfig, tempDir, testConfig, waitFor, writeJson } from './helpers.ts';

/** A request whose stream nobody reads and nobody has to carry. */
const NOBODY = {
  req: { method: 'GET', raw: new Request('http://localhost/') },
  env: { front: { peer: '', streams: { open: () => ({ headers: {}, write: () => {}, end: () => {} }) } } },
} as unknown as Context;

let hub: Hub;
let workspace: string;
let base: string;

beforeEach(async () => {
  workspace = await copyFixture();
  const config = testConfig(workspace, await tempDir('hub-data-'), { port: await freePort(), widgetPort: await freePort() });
  hub = createHub(config);
  await hub.start();
  base = config.publicOrigin;
});
afterEach(async () => {
  await hub.close();
});
afterAll(removeTempDirs);

describe('running hub', () => {
  it('listens on both origins', async () => {
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ ok: true });
    const widget = await fetch(`${hub.config.widgetOrigin}/w/local/todo/`);
    expect(widget.status).toBe(200);
    expect(await widget.text()).toContain('data-board-sdk');
  });

  it('pushes data changes to event-stream clients', async () => {
    const stream = await openEvents(`${base}/api/events`);
    await waitFor(() => (hub.context.bus.count('local') === 1 ? true : undefined));
    const res = await fetch(`${base}/api/data/todo`, { method: 'PUT', body: JSON.stringify({ items: ['a'] }) });
    const { updatedAt } = (await res.json()) as { updatedAt: string };
    const event = await stream.waitFor((e) => e.event === 'data');
    expect(event.data).toEqual({ name: 'todo', data: { items: ['a'] }, updatedAt, by: null });
    stream.close();
  });

  it('sends a widget event when index.html changes', async () => {
    const stream = await openEvents(`${base}/api/events`);
    const before = (await (await fetch(`${base}/api/board`)).json()) as { widgets: Record<string, { revision: string }> };
    const started = Date.now();
    await fs.appendFile(path.join(workspace, 'widgets/todo/index.html'), '\n<p>edited</p>');
    const event = await stream.waitFor((e) => e.event === 'widget');
    expect(Date.now() - started).toBeLessThan(1500);
    const data = event.data as { name: string; revision: string };
    expect(data.name).toBe('todo');
    expect(data.revision).not.toBe(before.widgets.todo?.revision);
    stream.close();
  });

  it('forgets runtime errors as soon as the widget changes', async () => {
    const stream = await openEvents(`${base}/api/events`);
    hub.context.runtimeErrors.add('local', { widget: 'todo', message: 'boom' });
    expect(hub.context.runtimeErrors.list('local')).toHaveLength(1);
    await fs.appendFile(path.join(workspace, 'widgets/todo/index.html'), '\n<!-- fixed -->');
    await stream.waitFor((e) => e.event === 'widget');
    expect(hub.context.runtimeErrors.list('local')).toEqual([]);
    stream.close();
  });

  it('sends a board event when board.json, theme.json or a manifest changes', async () => {
    const stream = await openEvents(`${base}/api/events`);
    await writeJson(workspace, 'theme.json', { version: 1, mode: 'dark' });
    await stream.waitFor((e) => e.event === 'board');
    const count = stream.events.length;

    await writeJson(workspace, 'widgets/notes/widget.json', { version: 1, title: 'Renamed' });
    await waitFor(() => (stream.events.length > count ? true : undefined));
    expect(stream.events.at(-1)?.event).toBe('board');

    // A new widget appears.
    await writeJson(workspace, 'widgets/fresh/widget.json', { version: 1, title: 'Fresh' });
    await writeJson(workspace, 'widgets/fresh/index.html', '<p>fresh</p>');
    await waitFor(async () => {
      const board = (await (await fetch(`${base}/api/board`)).json()) as { widgets: Record<string, unknown> };
      return board.widgets.fresh ? true : undefined;
    });
    stream.close();
  });

  it('survives a broken board.json and reports it', async () => {
    const stream = await openEvents(`${base}/api/events`);
    await writeJson(workspace, 'board.json', '{ broken');
    await stream.waitFor((e) => e.event === 'board');
    const res = await fetch(`${base}/api/board`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { problems: { file: string }[] };
    expect(body.problems.some((p) => p.file === 'board.json')).toBe(true);
    stream.close();
  });

  it('releases event-stream subscriptions when clients disconnect', async () => {
    const streams = await Promise.all([1, 2, 3].map(() => openEvents(`${base}/api/events`)));
    await waitFor(() => (hub.context.bus.count('local') === 3 ? true : undefined));
    expect(hub.context.live.size).toBe(3);
    for (const s of streams) s.close();
    await waitFor(() => (hub.context.bus.count('local') === 0 ? true : undefined));
    expect(hub.context.live.size).toBe(0);
  });

  it('closes open event streams on shutdown', async () => {
    await openEvents(`${base}/api/events`);
    await waitFor(() => (hub.context.bus.count('local') === 1 ? true : undefined));
    await hub.close();
    expect(hub.context.bus.count()).toBe(0);
    expect(hub.context.live.size).toBe(0);
  });

  it('tells the pages when to come back: at once where they are few, apart where they are many', async () => {
    /** The `retry` fields of a stream, in milliseconds, once it ended: what a browser waits is the last one. */
    const waitsOf = async (): Promise<number[]> => {
      const res = await fetch(`${base}/api/events`);
      const text = res.text();
      return new Promise((resolve) => void text.then((all) => resolve([...all.matchAll(/^retry: (\d+)$/gm)].map((m) => Number(m[1])))));
    };
    const few = Array.from({ length: 5 }, waitsOf);
    await waitFor(() => (hub.context.live.size === 5 ? true : undefined));
    await hub.close();
    for (const waits of await Promise.all(few)) expect(waits).toEqual([2000, 2000]);

    hub = createHub(hub.config);
    await hub.start();
    for (let i = 0; i < 10_000; i++) hub.context.live.answer(NOBODY, { subscribe: () => () => {} });
    // As many as one person may have open.
    const many = Array.from({ length: 12 }, waitsOf);
    await waitFor(() => (hub.context.live.size === 10_012 ? true : undefined));
    await hub.close();
    const waits = await Promise.all(many);
    // Should its stream break, a page comes back within ten seconds; when the hub ends them all, over two minutes.
    for (const [broken] of waits) expect(broken! >= 2000 && broken! <= 10_000).toBe(true);
    const last = waits.map((of) => of.at(-1)!).sort((a, b) => a - b);
    expect(waits.every((of) => of.length === 2)).toBe(true);
    expect(last[0]! >= 2000 && last.at(-1)! <= 120_000).toBe(true);
    // Twelve draws all lie in the first ten seconds once in 10^12 times.
    expect(last.at(-1)!).toBeGreaterThan(12_000);
    expect(new Set(last).size).toBeGreaterThan(1);
  });

  it('ends a page’s stream whole at shutdown, its last word included, also with a workspace connected', async () => {
    const config = serverConfig(await tempDir('hub-data-'), { port: await freePort(), widgetPort: await freePort() });
    const server = createHub(config, { routineTickMs: 0 });
    await server.start();
    const { accounts } = server.context.server!;
    expect(accounts.acceptInvite(createInvite(accounts, null), { handle: 'alice', name: 'Alice', password: 'not used' }).ok).toBe(true);
    const runner = await openEvents(`${config.publicOrigin}/api/workspace/triggers`, { authorization: `Bearer ${accounts.createWorkspaceToken(idFor('alice'))}` });
    const res = await fetch(`${config.publicOrigin}/api/events`, { headers: { cookie: `board_session=${accounts.createSession(idFor('alice'))}` } });
    // A connection cut in the middle of the answer makes this throw; a proxy may not tell the browser of one.
    const text = res.text();
    await waitFor(() => (server.context.live.size === 2 ? true : undefined));
    await server.close();
    expect((await text).endsWith('retry: 2000\n\n')).toBe(true);
    await runner.ended;
  });

  it('keeps data across a restart', async () => {
    await fetch(`${base}/api/data/notes`, { method: 'PUT', body: JSON.stringify({ text: 'kept' }) });
    await hub.close();
    hub = createHub(hub.config);
    await hub.start();
    expect(await (await fetch(`${base}/api/data/notes`)).json()).toMatchObject({ data: { text: 'kept' } });
  });
});
