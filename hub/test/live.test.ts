// The hub as a running process: both listeners, the event stream and the workspace watcher.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHub, type Hub } from '../src/hub.ts';
import { copyFixture, freePort, openEvents, removeTempDirs, tempDir, testConfig, waitFor, writeJson } from './helpers.ts';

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
    expect(hub.context.openStreams.size).toBe(3);
    for (const s of streams) s.close();
    await waitFor(() => (hub.context.bus.count('local') === 0 ? true : undefined));
    expect(hub.context.openStreams.size).toBe(0);
  });

  it('closes open event streams on shutdown', async () => {
    await openEvents(`${base}/api/events`);
    await waitFor(() => (hub.context.bus.count('local') === 1 ? true : undefined));
    await hub.close();
    expect(hub.context.bus.count()).toBe(0);
    expect(hub.context.openStreams.size).toBe(0);
  });

  it('keeps data across a restart', async () => {
    await fetch(`${base}/api/data/notes`, { method: 'PUT', body: JSON.stringify({ text: 'kept' }) });
    await hub.close();
    hub = createHub(hub.config);
    await hub.start();
    expect(await (await fetch(`${base}/api/data/notes`)).json()).toMatchObject({ data: { text: 'kept' } });
  });
});
