// A widget's own history and its restore on the hub: what the runner reports,
// the two paths with their errors, who may call them, another account, the trigger and the event.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HistoryResponse, WidgetHistoryResponse } from '../src/shared/types.ts';
import { boardFiles, idFor } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 60_000 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
});
afterEach(() => world.close());

const sha = (c: string) => c.repeat(40);
const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`;
const commit = (c: string, message: string, day: number) => ({ sha: sha(c), message, at: at(day), author: 'agent' });

/** Alice's board: todo changed by c and a, weather by c and b, notes removed by d. */
const HISTORY = {
  head: sha('d'),
  commits: [
    { ...commit('d', 'Remove the notes', 24), widgets: ['notes'] },
    { ...commit('c', 'Change the todo list and the weather', 23), widgets: ['todo', 'weather'] },
    { ...commit('b', 'Add the weather', 22), widgets: ['weather'] },
    { ...commit('a', 'Add the todo list and notes', 21), widgets: ['notes', 'todo'] },
  ],
  widgets: {
    todo: [
      { ...commit('c', 'Change the todo list and the weather', 23), dataVersion: 2 },
      { ...commit('a', 'Add the todo list and notes', 21), dataVersion: 1 },
    ],
    weather: [
      { ...commit('c', 'Change the todo list and the weather', 23), dataVersion: 1 },
      { ...commit('b', 'Add the weather', 22), dataVersion: 1 },
    ],
    notes: [
      { ...commit('d', 'Remove the notes', 24), dataVersion: null },
      { ...commit('a', 'Add the todo list and notes', 21), dataVersion: 1 },
    ],
  },
  removedWidgets: { notes: { removed: sha('d'), title: 'My notes' } },
};

const files = boardFiles({
  'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', dataVersion: 2, de: { title: 'Aufgaben' } }),
  'widgets/weather/index.html': '<!doctype html><p>weather</p>',
  'widgets/weather/widget.json': JSON.stringify({ version: 1, title: 'Weather' }),
});
delete files['widgets/notes/index.html'];
delete files['widgets/notes/widget.json'];

async function report(handle = 'alice', body: unknown = HISTORY) {
  for (const kind of ['draft', 'published']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: sha('d'), files } })).status).toBe(200);
  }
  expect((await world.api('PUT', '/api/workspace/history', { token: handle, body })).status).toBe(200);
}

const history = (name: string, as = 'alice') => world.api<WidgetHistoryResponse & { error?: { code: string } }>('GET', `/api/widgets/${name}/history`, { as });
const restore = (name: string, body: unknown, as = 'alice') => world.api<{ trigger: string; error?: { code: string } }>('POST', `/api/widgets/${name}/history/restore`, { as, body });

describe('what the runner reports', () => {
  it('keeps each widget\'s commits and the removed widgets, and the board\'s history shows which widgets each commit changed', async () => {
    const events = await world.shell('alice');
    await report();
    await events.waitFor((e) => e.event === 'history');
    const board = (await world.api<HistoryResponse>('GET', '/api/history', { as: 'alice' })).body;
    expect(board.commits.map((c) => c.widgets)).toEqual([['notes'], ['todo', 'weather'], ['weather'], ['notes', 'todo']]);
    expect(board.removedWidgets).toEqual({ notes: { removed: sha('d'), title: 'My notes' } });

    expect((await history('todo')).body).toEqual({
      widget: 'todo',
      title: 'Todo',
      onBoard: true,
      dataVersion: 2,
      commits: HISTORY.widgets.todo,
    });
    // A widget.json without dataVersion means 1.
    expect((await history('weather')).body).toMatchObject({ title: 'Weather', onBoard: true, dataVersion: 1 });
    expect((await history('notes')).body).toEqual({ widget: 'notes', title: 'My notes', onBoard: false, dataVersion: null, commits: HISTORY.widgets.notes });
    // A tile on the board by its title in the account's language.
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    expect((await history('todo')).body.title).toBe('Aufgaben');
  });

  it('a new report tells an open history to load again; the same report again does not', async () => {
    await report();
    const events = await world.shell('alice');
    await world.api('PUT', '/api/workspace/history', { token: 'alice', body: HISTORY });
    const changed = { ...HISTORY, widgets: { ...HISTORY.widgets, todo: [{ ...commit('e', 'Restore Todo from 2026-11-21 12:00 UTC (aaaaaaa)', 25), dataVersion: 1 }, ...HISTORY.widgets.todo] } };
    await world.api('PUT', '/api/workspace/history', { token: 'alice', body: changed });
    await events.waitFor((e) => e.event === 'history');
    expect(events.events.filter((e) => e.event === 'history')).toHaveLength(1);
    expect((await history('todo')).body.commits[0]?.sha).toBe(sha('e'));
  });

  it('a history without the widgets of each commit, when the runner could not work them out: no widget has a history', async () => {
    await report('alice', { head: HISTORY.head, commits: HISTORY.commits.map(({ widgets: _, ...c }) => c) });
    expect((await world.api<HistoryResponse>('GET', '/api/history', { as: 'alice' })).body.removedWidgets).toEqual({});
    expect((await history('todo')).body.error?.code).toBe('unknown_widget');
  });

  it('refuses what is over the limits or not a widget name', async () => {
    const put = (body: unknown) => world.api('PUT', '/api/workspace/history', { token: 'alice', body });
    const many = Array.from({ length: 51 }, (_, i) => ({ ...commit('a', `m${i}`, 21), dataVersion: 1 }));
    expect((await put({ ...HISTORY, widgets: { todo: many } })).status).toBe(400);
    expect((await put({ ...HISTORY, widgets: { '../todo': HISTORY.widgets.todo } })).status).toBe(400);
    // "__proto__" is dropped; "constructor" is a widget name like any other, never Object's.
    expect((await put({ ...HISTORY, widgets: JSON.parse(`{"__proto__": ${JSON.stringify(HISTORY.widgets.todo)}}`) })).status).toBe(200);
    expect((await history('__proto__')).status).toBe(400);
    expect((await history('constructor')).body.error?.code).toBe('unknown_widget');
    expect((await restore('constructor', { sha: sha('a') })).body.error?.code).toBe('unknown_widget');
    expect((await put({ ...HISTORY, removedWidgets: { 'Not A Name': { removed: sha('d'), title: 'x' } } })).status).toBe(400);
    expect((await put({ ...HISTORY, removedWidgets: { notes: { removed: 'not a sha', title: 'x' } } })).status).toBe(400);
    expect((await put({ ...HISTORY, commits: [{ ...HISTORY.commits[0], widgets: ['../x'] }] })).status).toBe(400);
    const tooMany = Object.fromEntries(Array.from({ length: 401 }, (_, i) => [`w${i}`, HISTORY.widgets.todo]));
    expect((await put({ ...HISTORY, widgets: tooMany })).status).toBe(400);
    expect((await put({ ...HISTORY, widgets: { todo: [{ ...HISTORY.widgets.todo[0], dataVersion: 0 }] } })).status).toBe(400);
    // Fifty commits each for 400 widgets is what the runner may send.
    const full = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`w${i}`, many.slice(0, 50)]));
    expect((await put({ ...HISTORY, widgets: full })).status).toBe(200);
    // A removed widget without commits of its own is not listed.
    await put({ ...HISTORY, widgets: { todo: HISTORY.widgets.todo } });
    expect((await world.api<HistoryResponse>('GET', '/api/history', { as: 'alice' })).body.removedWidgets).toEqual({});
  });
});

describe('GET /api/widgets/:name/history', () => {
  it('400 for a name that is not a widget name, 404 unknown_widget for a name with no history', async () => {
    await report();
    for (const name of ['Todo', 'a_b', '-x', '@bob%2Ftodo', '%2E%2E%2Fx', 'x'.repeat(41)]) {
      const res = await history(name);
      expect(res.status, name).toBe(400);
      expect(res.body.error?.code).toBe('invalid_widget_name');
    }
    const unknown = await history('clock');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe('unknown_widget');
  });

  it('is the owner\'s session only: no token, no run token, nobody signed out', async () => {
    await report();
    const byToken = await world.api('GET', '/api/widgets/todo/history', { token: 'alice' });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.code).toBe('token_not_allowed');
    expect((await world.api('GET', '/api/widgets/todo/history', {})).status).toBe(401);
    expect((await world.api('POST', '/api/widgets/todo/history/restore', { token: 'alice', body: { sha: sha('a') } })).status).toBe(403);
    expect((await world.api('POST', '/api/widgets/todo/history/restore', { body: { sha: sha('a') } })).status).toBe(401);

    // A run's token, of the builder and of the assistant.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const runner = await world.runner('alice');
    for (const conversation of ['builder', 'assistant']) {
      const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Undo the todo list', conversation } });
      const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as { id: string; runToken: string };
      await world.answer('alice', trigger.id, true);
      const headers = { authorization: `Bearer ${trigger.runToken}` };
      expect((await world.api('GET', '/api/widgets/todo/history', { headers })).status, conversation).toBe(403);
      expect((await world.api('POST', '/api/widgets/todo/history/restore', { headers, body: { sha: sha('a') } })).status, conversation).toBe(403);
      await world.api('POST', `/api/workspace/runs/${sent.body.run.id}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
    }
    expect(world.hub.context.server!.triggers.pending(idFor('alice')).filter((t) => t.type === 'restore')).toEqual([]);
  });

  it('never serves one account\'s history to another, also not to someone the widget is shared with', async () => {
    await report();
    // Alice shares the todo list with Bob, who can edit it.
    const list = await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } });
    expect((await world.api('PUT', `/api/lists/${list.body.id}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [{ id: list.body.id, access: 'edit' }], instance: false } })).status).toBe(200);
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).status).toBe(200);

    // Bob's own history has no todo list; his name for Alice's is not a widget name.
    expect((await history('todo', 'bob')).body.error?.code).toBe('unknown_widget');
    expect((await history('%40alice%2Ftodo', 'bob')).status).toBe(400);
    expect((await restore('todo', { sha: sha('a') }, 'bob')).body.error?.code).toBe('unknown_widget');
    expect((await world.api('GET', '/api/history', { as: 'bob' })).body.commits).toEqual([]);
    for (const path of ['/api/shared/alice/todo/history', '/api/shared/alice/todo/history/restore']) {
      expect((await world.api('GET', path, { as: 'bob' })).status).not.toBe(200);
    }
    // With a history of his own, Bob sees only his.
    const bobs = { head: sha('f'), commits: [commit('f', 'Bob adds a todo list', 25)], widgets: { todo: [{ ...commit('f', 'Bob adds a todo list', 25), dataVersion: 1 }] } };
    await world.api('PUT', '/api/workspace/history', { token: 'bob', body: bobs });
    expect((await history('todo', 'bob')).body.commits.map((c) => c.sha)).toEqual([sha('f')]);
    expect((await restore('todo', { sha: sha('a') }, 'bob')).body.error?.code).toBe('unknown_commit');
    expect((await history('todo', 'alice')).body.commits.map((c) => c.sha)).toEqual([sha('c'), sha('a')]);
  });

  it('a session that acts for a page account sees that account\'s widgets, never its own', async () => {
    await report();
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    const cookie = `board_session=${world.hub.context.server!.accounts.createSession(idFor('alice'))}`;
    const call = (method: string, path: string, body?: unknown) =>
      world.hub.shellApp.request(`${BASE}${path}`, { method, headers: { cookie, origin: BASE, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await call('POST', '/api/session/act-as', { handle: 'projectx' })).status).toBe(200);
    expect((await call('GET', '/api/widgets/todo/history')).status).toBe(404);
    const projects = { head: sha('9'), commits: [commit('9', 'Add the project page', 25)], widgets: { site: [{ ...commit('9', 'Add the project page', 25), dataVersion: 1 }] } };
    await world.api('PUT', '/api/workspace/history', { token: 'projectx', body: projects });
    expect(((await (await call('GET', '/api/widgets/site/history')).json()) as WidgetHistoryResponse).commits[0]?.sha).toBe(sha('9'));
    expect((await call('GET', '/api/pages/projectx')).status).not.toBe(500);
  });
});

describe('POST /api/widgets/:name/history/restore', () => {
  it('404 for a commit of another widget or none, 409 while offline; online a restore trigger for that widget only', async () => {
    await report();
    // b changed the weather only; e is in nobody's history.
    for (const s of [sha('b'), sha('e'), 'bbbbbbb']) {
      const res = await restore('todo', { sha: s });
      expect(res.status, s).toBe(404);
      expect(res.body.error?.code).toBe('unknown_commit');
    }
    expect((await restore('todo', { sha: 'not hex' })).status).toBe(400);
    expect((await restore('todo', {})).status).toBe(400);
    expect((await restore('Todo', { sha: sha('a') })).body.error?.code).toBe('invalid_widget_name');
    expect((await restore('clock', { sha: sha('a') })).body.error?.code).toBe('unknown_widget');
    const offline = await restore('todo', { sha: sha('a') });
    expect(offline.status).toBe(409);
    expect(offline.body.error?.code).toBe('workspace_offline');

    const events = await world.shell('alice');
    const runner = await world.runner('alice');
    const res = await restore('todo', { sha: sha('a').slice(0, 7) });
    expect(res.status).toBe(202);
    const id = res.body.trigger;
    const received = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === id);
    expect(received.data).toEqual({ id, type: 'restore', sha: sha('a'), widget: 'todo' });
    expect(await world.answer('alice', id, false, 'Version aaaaaaa did not change the tile todo')).toBe(200);
    const outcome = await events.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === id);
    expect(outcome.data).toEqual({ id, type: 'restore', ok: false, message: 'Version aaaaaaa did not change the tile todo', widget: 'todo', sha: sha('a') });
  });

  it('"Bring back" restores a removed widget from the commit that removed it', async () => {
    await report();
    const runner = await world.runner('alice');
    const res = await restore('notes', { sha: sha('d') });
    expect(res.status).toBe(202);
    const received = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === res.body.trigger);
    expect(received.data).toMatchObject({ type: 'restore', sha: sha('d'), widget: 'notes' });
  });

  it('the board\'s own restore still takes any commit and sends no widget', async () => {
    await report();
    const runner = await world.runner('alice');
    const res = await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: sha('b') } });
    expect(res.status).toBe(202);
    const received = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { id: string }).id === res.body.trigger);
    expect(received.data).toEqual({ id: res.body.trigger, type: 'restore', sha: sha('b') });
  });
});
