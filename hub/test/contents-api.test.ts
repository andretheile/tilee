// Undo for what is in a tile (contents-api.ts), refusals first: who may read and put back a tile's
// earlier contents, an editor's undo of what their own assistant changed, and that putting back is a
// write like any other. What is kept, and how long, is in earlier-data.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actEnv } from '../src/mcp-act.ts';
import { createHub } from '../src/hub.ts';
import type { EarlierContentsResponse, HubEvent, PostMessageResponse, PutDataResponse, Routine } from '../src/shared/types.ts';
import { boardFiles, copyFixture, removeTempDirs, tempDir, testConfig, type EventStream } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;
let runners: Record<string, EventStream>;
let family: string;

type Trigger = Record<string, any>;

const upload = async (handle: string, files = boardFiles()) => {
  for (const kind of ['published', 'draft']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } })).status).toBe(200);
  }
};
const share = async (access: 'view' | 'edit', widget = 'todo', more: Record<string, unknown> = {}) => {
  const res = await world.api('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [{ id: family, access }], instance: false, ...more } });
  expect(res.status, res.text).toBe(200);
};

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, config: { pages: true } });
  runners = {};
  for (const handle of ['alice', 'bob', 'carol']) {
    world.addUser(handle);
    await upload(handle);
  }
  for (const handle of ['alice', 'bob']) {
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    runners[handle] = await world.runner(handle);
  }
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  for (const who of ['bob', 'carol']) expect((await world.api('PUT', `/api/lists/${family}/members/${who}`, { as: 'alice' })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const OWN = '/api/data/todo';
const SHARED = '/api/shared/alice/todo/data';
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const put = async (init: Record<string, unknown>, data: unknown, at = OWN): Promise<string> => {
  const res = await world.api<PutDataResponse>('PUT', at, { ...init, body: data });
  expect(res.status, res.text).toBe(200);
  return res.body.updatedAt;
};
const now = async () => (await world.api('GET', OWN, { as: 'alice' })).body as { data: unknown; updatedAt: string; by: unknown };
const list = async (widget = 'todo') => {
  const res = await world.api<EarlierContentsResponse>('GET', `/api/widgets/${widget}/contents`, { as: 'alice' });
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const restore = (id: number, body: unknown, as = 'alice') => world.api('POST', `/api/widgets/todo/contents/${id}/restore`, { as, body });
const undo = (run: string, more: Record<string, unknown> = {}) => world.api('POST', '/api/widgets/todo/contents/undo', { as: 'alice', body: { run, ...more } });
const undoShared = (run: string, as = 'bob') => world.api('POST', '/api/shared/alice/todo/contents/undo', { as, body: { run } });
const code = (res: { body: any }) => res.body.error?.code as string | undefined;

/** A run of `handle`'s chat that is running, and its token. */
async function chatRun(handle = 'alice', conversation: 'assistant' | 'builder' = 'assistant'): Promise<{ run: string; token: string }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: handle, body: { text: 'Put milk on the list', conversation } });
  expect(sent.status, sent.text).toBe(202);
  return taken(handle, sent.body.run.id);
}
async function routineRun(): Promise<{ run: string; token: string }> {
  const made = (await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Lists', prompt: 'Keep the lists.', schedule: { kind: 'every', minutes: 60 } } })).body;
  const started = await world.api('POST', `/api/routines/${made.id}/run`, { as: 'alice' });
  expect(started.status).toBe(202);
  return taken('alice', started.body.run.id);
}
async function taken(handle: string, run: string): Promise<{ run: string; token: string }> {
  const trigger = (await runners[handle]!.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).run === run)).data as Trigger;
  await world.answer(handle, trigger.id, true);
  return { run, token: trigger.runToken };
}
const end = (run: string, handle = 'alice') =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token: handle, body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });

const items = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text, done: false })) });

describe('who learns of earlier contents', () => {
  it('the owner’s session alone: no viewer, no editor, no visitor, no token, no run and no app', async () => {
    await share('edit');
    await put({ as: 'alice' }, items('marmalade'));
    await put({ as: 'bob' }, items('bread'), SHARED);
    const [kept] = (await list()).earlier;
    const { token } = await chatRun();
    const paths: [string, string, unknown][] = [
      ['GET', '/api/widgets/todo/contents', undefined],
      ['DELETE', '/api/widgets/todo/contents', undefined],
      ['POST', '/api/widgets/todo/contents/undo', { run: 'run_x' }],
      ['POST', `/api/widgets/todo/contents/${kept!.id}/restore`, { base: (await now()).updatedAt }],
      ['POST', '/api/shared/alice/todo/contents/undo', { run: 'run_x' }],
    ];
    const app = actEnv({ user: 'alice', grant: 'g', client: 'c', scopes: ['board:read', 'board:write'], still: () => true });
    for (const [method, at, body] of paths) {
      expect((await world.api(method, at, { body })).status, `nobody ${at}`).toBe(401);
      for (const init of [{ token: 'alice' }, bearer(token)]) {
        const res = await world.api(method, at, { ...init, body });
        expect(res.status, `${method} ${at}`).toBe(403);
        expect(res.text).not.toContain('marmalade');
      }
      const called = await world.hub.shellApp.request(`${BASE}${at}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }, app);
      expect(called.status, `app ${at}`).toBe(403);
    }
    // Bob's own tile of that name is his; there is no way to ask for Alice's.
    expect((await world.api('GET', '/api/widgets/todo/contents', { as: 'bob' })).body).toMatchObject({ updatedAt: null, earlier: [] });
    expect(code(await restore(kept!.id, { base: '' }, 'bob'))).toBe('not_kept');
    for (const at of ['/api/shared/alice/todo/contents', `/api/shared/alice/todo/contents/${kept!.id}/restore`]) {
      const answers = [await world.api('GET', at, { as: 'bob' }), await world.api('POST', at, { as: 'bob', body: {} }), await world.api('DELETE', at, { as: 'bob' })];
      for (const res of answers) expect([404, 405], at).toContain(res.status);
    }
    expect((await now()).data).toEqual(items('bread'));
    expect((await list()).earlier).toHaveLength(1);
  });

  it('what was removed is in no answer to those the tile is shared with, nor in the owner’s download', async () => {
    await share('view');
    expect((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    const link = ((await world.api('GET', '/api/shares', { as: 'alice' })).body.widgets.todo.public.url as string).split('/').at(-1)!;
    await put({ as: 'alice' }, items('marmalade'));
    await put({ token: 'alice' }, items('bread'));
    for (const res of [
      await world.api('GET', SHARED, { as: 'bob' }),
      await world.api('GET', '/api/shared', { as: 'bob' }),
      await world.api('GET', `/api/public/${link}`),
      await world.api('GET', '/api/board', { as: 'alice' }),
    ]) {
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('marmalade');
    }
    expect(JSON.stringify(world.hub.context.store.exportUserData('alice'))).not.toContain('marmalade');
    // Only the names of what changed, to the owner; never the contents.
    expect(JSON.stringify(await list())).not.toContain('"done"');
  });

  it('a tile that is not there, and an id that is not one', async () => {
    expect(code(await world.api('GET', '/api/widgets/ghost/contents', { as: 'alice' }))).toBe('unknown_widget');
    expect(code(await world.api('GET', '/api/widgets/No!/contents', { as: 'alice' }))).toBe('invalid_widget_name');
    expect(code(await world.api('POST', '/api/widgets/todo/contents/1e3/restore', { as: 'alice', body: { base: '' } }))).toBe('not_kept');
    expect((await world.api('POST', '/api/widgets/todo/contents/1/restore', { as: 'alice', body: {} })).status).toBe(400);
  });
});

describe('the kind of writer comes from how the request signed in', () => {
  it('and never from what it says', async () => {
    await share('edit');
    const assistant = await chatRun();
    await put(bearer(assistant.token), { kind: 'person', n: 1 });
    await end(assistant.run);
    await put({ token: 'alice' }, { n: 2 });
    const builder = await chatRun('alice', 'builder');
    await put({ ...bearer(builder.token) }, { n: 3 }, `${OWN}?kind=person`);
    await end(builder.run);
    const bobs = await chatRun('bob');
    await put(bearer(bobs.token), { n: 4 }, SHARED);
    await put({ as: 'bob' }, { n: 5 }, SHARED);
    await share('edit', 'todo');
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    const routine = await routineRun();
    await put(bearer(routine.token), { n: 6 });
    const address = (await world.api('POST', '/api/widgets/todo/push-address', { as: 'alice' })).body.url as string;
    expect((await world.api('POST', new URL(address).pathname, { body: { n: 7 } })).status).toBe(204);
    await put({ as: 'alice' }, { n: 8 });
    const bob = { id: 'bob', name: 'Bob Example' };
    const alice = { id: 'alice', name: 'Alice Example' };
    expect((await list()).earlier.map((e) => e.change.writer).reverse()).toEqual([
      { kind: 'script', own: true, by: null },
      { kind: 'builder', own: true, by: null },
      { kind: 'assistant', own: false, by: bob },
      { kind: 'person', own: false, by: bob },
      { kind: 'routine', own: true, by: null },
      { kind: 'push', own: true, by: null },
      { kind: 'person', own: true, by: alice },
    ]);
    expect((await list()).earlier.at(-1)!.writer).toEqual({ kind: 'assistant', own: true, by: null });
  });
});

describe('putting earlier contents back', () => {
  it('is a change by the person: everyone who sees the tile hears of it, and it can be undone itself', async () => {
    await share('view');
    await put({ token: 'alice' }, items('Milk', 'Flour'));
    const at = await put({ as: 'alice' }, items('Milk'));
    const heard: HubEvent[] = [];
    for (const who of ['alice', 'bob']) world.hub.context.bus.subscribe(who, (event) => heard.push(event));
    const before = await list();
    expect(before).toMatchObject({ widget: 'todo', updatedAt: at, dataVersion: 1 });
    expect(before.earlier).toMatchObject([{ otherVersion: false, change: { changes: { lists: [{ list: 'items', removed: { count: 1, names: ['Flour'] } }], other: false } } }]);
    const back = await restore(before.earlier[0]!.id, { base: at });
    expect(back.status, back.text).toBe(200);
    expect(back.body).toEqual({ updatedAt: expect.any(String), by: { id: 'alice', name: 'Alice Example' } });
    expect((await now()).data).toEqual(items('Milk', 'Flour'));
    expect(heard.filter((e) => e.event === 'data' || e.event === 'shared-data')).toMatchObject([{ data: { data: items('Milk', 'Flour') } }, { data: { ref: '@alice/todo', data: items('Milk', 'Flour') } }]);
    const [newest] = (await list()).earlier;
    expect(newest!.change).toMatchObject({ putBack: before.earlier[0]!.storedAt, changes: { lists: [{ added: { names: ['Flour'] } }] } });
    expect((await restore(newest!.id, { base: back.body.updatedAt })).status).toBe(200);
    expect((await now()).data).toEqual(items('Milk'));
  });

  it('only over the version the person was looking at, and only while they are kept', async () => {
    await put({ token: 'alice' }, { n: 1 });
    const old = await put({ as: 'alice' }, { n: 2 });
    const at = await put({ token: 'alice' }, { n: 3 });
    const first = (await list()).earlier.at(-1)!;
    const late = await restore(first.id, { base: old });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ error: { code: 'changed' }, data: { n: 3 }, updatedAt: at });
    expect((await world.api('DELETE', '/api/widgets/todo/contents', { as: 'alice' })).body).toEqual({ deleted: 2 });
    expect((await list()).earlier).toEqual([]);
    expect(code(await restore(first.id, { base: at }))).toBe('not_kept');
    expect((await now()).data).toEqual({ n: 3 });
  });

  it('not over the owner’s storage', async () => {
    await world.close();
    world = await createWorld({ config: { dataLimitBytes: 3000 } });
    world.addUser('alice');
    await upload('alice');
    await put({ token: 'alice' }, { text: 'x'.repeat(2000) });
    await put({ as: 'alice' }, { n: 2 });
    await put({ as: 'alice' }, { text: 'y'.repeat(2000) }, '/api/data/notes');
    const body = await list();
    const res = await restore(body.earlier[0]!.id, { base: body.updatedAt });
    expect(res.status).toBe(413);
    expect(code(res)).toBe('storage_full');
    expect((await now()).data).toEqual({ n: 2 });
  });

  it('of another dataVersion only with a second yes, and they stay marked as what they are', async () => {
    const version = (n: number) => boardFiles({ 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', dataVersion: n }) });
    await put({ token: 'alice' }, { v1: true });
    await upload('alice', version(2));
    // The new page brings the contents into its form: what was there is still of the old one.
    await put({ as: 'alice' }, { v2: true });
    const body = await list();
    expect(body.dataVersion).toBe(2);
    expect(body.earlier).toMatchObject([{ dataVersion: 1, otherVersion: true }]);
    const { id } = body.earlier[0]!;
    const asked = await restore(id, { base: body.updatedAt });
    expect(asked.status).toBe(409);
    expect(code(asked)).toBe('other_version');
    expect((await now()).data).toEqual({ v2: true });
    expect((await restore(id, { base: body.updatedAt, otherVersion: true })).status).toBe(200);
    await put({ token: 'alice' }, { n: 3 });
    expect((await list()).earlier.map((e) => [e.dataVersion, e.otherVersion])).toEqual([[1, true], [2, false], [1, true]]);
  });

  it('works on a hub in local mode, where nobody is named', async () => {
    const hub = createHub(testConfig(await copyFixture(), await tempDir('contents-local-')));
    try {
      const call = async (method: string, at: string, body?: unknown) => {
        const res = await hub.shellApp.request(`${BASE}${at}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
        expect(res.status, at).toBe(200);
        return (await res.json()) as any;
      };
      await call('PUT', OWN, { n: 1 });
      await call('PUT', OWN, { n: 2 });
      const body = (await call('GET', '/api/widgets/todo/contents')) as EarlierContentsResponse;
      expect(body.earlier).toMatchObject([{ writer: { kind: 'unknown', own: true, by: null }, otherVersion: false }]);
      await call('POST', `/api/widgets/todo/contents/${body.earlier[0]!.id}/restore`, { base: body.updatedAt });
      expect((await call('GET', OWN)).data).toEqual({ n: 1 });
    } finally {
      hub.context.store.close();
    }
  });
});

describe('undoing what a run changed', () => {
  it('puts back what was there before its first write, once', async () => {
    await put({ as: 'alice' }, items('Milk', 'Flour'));
    const { run, token } = await chatRun();
    await put(bearer(token), items('Milk'));
    await put(bearer(token), items('Eggs'));
    await end(run);
    const res = await undo(run);
    expect(res.status, res.text).toBe(200);
    expect((await now()).data).toEqual(items('Milk', 'Flour'));
    const again = await undo(run);
    expect(again.status).toBe(409);
    expect(code(again)).toBe('changed');
    expect((await now()).data).toEqual(items('Milk', 'Flour'));
  });

  it('not once anybody changed the tile since, also when the run wrote after them', async () => {
    await put({ as: 'alice' }, { n: 0 });
    const { run, token } = await chatRun();
    await put(bearer(token), { n: 1 });
    await put({ as: 'alice' }, { n: 2 });
    expect(code(await undo(run))).toBe('changed');
    await put(bearer(token), { n: 3 });
    expect(code(await undo(run))).toBe('changed');
    expect((await now()).data).toEqual({ n: 3 });
  });

  it('but a page that saves the same again has changed nothing', async () => {
    await put({ as: 'alice' }, { n: 0 });
    const { run, token } = await chatRun();
    await put(bearer(token), { n: 1 });
    await put({ as: 'alice' }, { n: 1 });
    expect((await undo(run)).status).toBe(200);
    expect((await now()).data).toEqual({ n: 0 });
  });

  it('nothing for a run that changed nothing, one that filled an empty tile, and one that does not exist', async () => {
    const { run, token } = await chatRun();
    await put(bearer(token), { n: 1 });
    for (const id of [run, 'run_nothing']) {
      const res = await undo(id);
      expect(res.status).toBe(404);
      expect(code(res)).toBe('not_kept');
    }
    expect((await now()).data).toEqual({ n: 1 });
  });

  it('an editor undoes what their own assistant did, nobody else’s run, and only while they may edit', async () => {
    await share('edit');
    await put({ as: 'alice' }, { n: 0 });
    const alices = await chatRun('alice');
    await put(bearer(alices.token), { n: 1 });
    expect(code(await undoShared(alices.run))).toBe('not_kept');
    const bobs = await chatRun('bob');
    await put(bearer(bobs.token), { n: 2 }, SHARED);
    expect(code(await undoShared(bobs.run, 'carol'))).toBe('not_kept');
    await share('view');
    const viewer = await undoShared(bobs.run);
    expect(viewer.status).toBe(403);
    expect(code(viewer)).toBe('read_only');
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect((await undoShared(bobs.run)).status).toBe(404);
    expect((await now()).data).toEqual({ n: 2 });
    await share('edit');
    const res = await undoShared(bobs.run);
    expect(res.status, res.text).toBe(200);
    expect(res.body.by).toEqual({ id: 'bob', name: 'Bob Example' });
    expect((await now()).data).toEqual({ n: 1 });
  });

  it('a removed editor’s undo writes nothing, and the owner can still undo it', async () => {
    await share('edit');
    await put({ as: 'alice' }, { n: 0 });
    const bobs = await chatRun('bob');
    await put(bearer(bobs.token), { n: 1 }, SHARED);
    expect((await world.api('DELETE', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await undoShared(bobs.run)).status).toBe(404);
    expect((await now()).data).toEqual({ n: 1 });
    expect((await undo(bobs.run)).status).toBe(200);
    expect((await now()).data).toEqual({ n: 0 });
  });
});

describe('a tile that knows its people', () => {
  const CHORES = '/api/shared/alice/chores/data';
  const answer = (as: string, value: 'yes' | 'no') => world.api('PUT', '/api/people/alice/chores/answer', { as, body: { answer: value } });
  /** The bytes of Alice's data file and its log. */
  const bytes = () => {
    const file = path.join(world.dataDir, 'users', 'alice', 'data.sqlite');
    return [file, `${file}-wal`].filter((name) => fs.existsSync(name)).map((name) => fs.readFileSync(name).toString('latin1')).join('');
  };

  it('names an editor to the owner only with their yes, and forgets the name, in its bytes too, when it is taken back', async () => {
    await upload(
      'alice',
      boardFiles({ 'widgets/chores/index.html': '<!doctype html><p>chores</p>', 'widgets/chores/widget.json': JSON.stringify({ version: 1, title: 'Chores', people: true }) }),
    );
    await share('edit', 'chores', { people: true });
    await put({ as: 'alice' }, { n: 0 }, '/api/data/chores');
    await put({ as: 'bob' }, { n: 1 }, CHORES);
    expect((await list('chores')).earlier[0]!.change.writer).toEqual({ kind: 'person', own: false, by: null });
    expect(bytes()).not.toContain('bob');
    expect((await answer('bob', 'yes')).status).toBe(200);
    const bobs = await chatRun('bob');
    await put(bearer(bobs.token), { n: 2 }, CHORES);
    const named = (await list('chores')).earlier[0]!.change.writer;
    expect(named).toEqual({ kind: 'assistant', own: false, by: { id: expect.stringMatching(/^pp_/), name: 'Bob Example' } });
    expect(bytes()).toContain(bobs.run);
    expect((await answer('bob', 'no')).status).toBe(200);
    expect((await list('chores')).earlier.map((e) => e.change.writer.by)).toEqual([null, null]);
    for (const text of ['bob', bobs.run]) expect(bytes(), text).not.toContain(text);
    // A later yes does not bring it back.
    expect((await answer('bob', 'yes')).status).toBe(200);
    expect((await list('chores')).earlier.map((e) => e.change.writer.by)).toEqual([null, null]);
  });
});
