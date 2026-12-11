// The assistant and shared widgets: in a chat, an assistant's run may change the data its person may
// change, the person's own shared widgets and a widget another person shares with them to edit
// (/api/shared/:owner/:widget/data), with the person's right, recorded as the person. A routine's run
// writes the person's shared widgets only where the person let it, and never another person's; a
// builder's run never another person's. The workspace's writes to both paths are one count.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PostMessageResponse, Routine } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

type Trigger = Record<string, any>;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, config: { pages: true } });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
  }
  runner = await world.runner('alice');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const withRun = <T = any>(token: string, method: string, path: string, body?: unknown) =>
  world.api<T>(method, path, { headers: { authorization: `Bearer ${token}` }, body });
const share = (owner: string, widget: string, body: Record<string, unknown>) => world.api('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: [], instance: false, ...body } });
const end = (run: string) =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });

/** A run of Alice's chat that is running, and its token. */
async function chatRun(conversation: 'assistant' | 'builder' = 'assistant'): Promise<{ run: string; token: string }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Put milk on the list', conversation } });
  expect(sent.status).toBe(202);
  const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).run === sent.body.run.id)).data as Trigger;
  await world.answer('alice', trigger.id, true);
  return { run: trigger.run, token: trigger.runToken };
}

/** A run of an allowed routine of Alice's, with the widgets it may write. */
async function routineRun(writes: string[] = []): Promise<{ run: string; token: string }> {
  const made = (await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Lists', prompt: 'Keep the lists.', schedule: { kind: 'every', minutes: 60 } } })).body;
  if (writes.length) expect((await world.api('PATCH', `/api/routines/${made.id}`, { as: 'alice', body: { writes } })).status).toBe(200);
  const started = await world.api('POST', `/api/routines/${made.id}/run`, { as: 'alice' });
  expect(started.status).toBe(202);
  const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).run === started.body.run.id)).data as Trigger;
  await world.answer('alice', trigger.id, true);
  return { run: trigger.run, token: trigger.runToken };
}

describe("an assistant's run in a chat", () => {
  it("writes its person's own shared widget, for every kind of audience, and those it is shared with see it", async () => {
    const family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id as string;
    expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    const { token } = await chatRun();
    const audiences: [string, () => Promise<unknown>][] = [
      ['a list', () => share('alice', 'notes', { lists: [{ id: family, access: 'view' }] })],
      ['everyone on the server', () => share('alice', 'notes', { instance: 'view' })],
      ['a public link', async () => {
        await share('alice', 'notes', {});
        expect((await world.api('POST', '/api/shares/notes/public-link', { as: 'alice' })).status).toBe(201);
      }],
      ['the page', async () => {
        expect((await world.api('DELETE', '/api/shares/notes/public-link', { as: 'alice' })).status).toBe(200);
        expect((await share('alice', 'notes', { page: true })).status).toBe(200);
      }],
    ];
    for (const [audience, set] of audiences) {
      await set();
      const written = await withRun(token, 'PUT', '/api/data/notes', { text: `for ${audience}` });
      expect(written.status, audience).toBe(200);
      // The person's own widget: no name, as for any write of the workspace.
      expect(written.body.by, audience).toBeNull();
    }
    expect((await world.api('GET', '/api/data/notes', { as: 'alice' })).body.data).toEqual({ text: 'for the page' });
    // Bob, on the list, reads what the assistant wrote.
    await share('alice', 'notes', { lists: [{ id: family, access: 'view' }] });
    expect((await world.api('GET', '/api/shared/alice/notes/data', { as: 'bob' })).body.data).toEqual({ text: 'for the page' });
  });

  it('reads and writes a widget another person shares with its person to edit, recorded as that person; the owner sees it live', async () => {
    expect((await world.api('PUT', '/api/data/notes', { token: 'bob', body: { items: ['bread'] } })).status).toBe(200);
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    const owner = await world.shell('bob');
    const { token } = await chatRun();
    expect(await withRun(token, 'GET', '/api/shared/bob/notes/data')).toMatchObject({ status: 200, body: { data: { items: ['bread'] } } });
    const written = await withRun(token, 'PUT', '/api/shared/bob/notes/data', { items: ['bread', 'milk'] });
    expect(written).toMatchObject({ status: 200, body: { by: { id: 'alice' } } });
    await owner.waitFor((e) => e.event === 'data' && JSON.stringify(e.data).includes('milk'));
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body).toMatchObject({ data: { items: ['bread', 'milk'] }, by: { id: 'alice', name: 'Alice Example' } });
    // The check against a change meanwhile holds as for a person.
    const stale = await withRun(token, 'PUT', '/api/shared/bob/notes/data?base=2000-01-01T00:00:00.000Z', { items: [] });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: 'changed' } } });
  });

  it('is refused a widget shared to view (read_only), and one not shared, gone or its own (not_found, the one answer)', async () => {
    expect((await world.api('PUT', '/api/data/notes', { token: 'bob', body: { items: ['bread'] } })).status).toBe(200);
    expect((await share('bob', 'notes', { instance: 'view' })).status).toBe(200);
    const { token } = await chatRun();
    expect((await withRun(token, 'GET', '/api/shared/bob/notes/data')).status).toBe(200);
    expect(await withRun(token, 'PUT', '/api/shared/bob/notes/data', { items: [] })).toMatchObject({ status: 403, body: { error: { code: 'read_only' } } });
    for (const path of ['/api/shared/bob/todo/data', '/api/shared/carol/notes/data', '/api/shared/alice/notes/data', '/api/shared/bob/ghost/data']) {
      for (const method of ['GET', 'PUT']) {
        const res = await withRun(token, method, path, method === 'PUT' ? { items: [] } : undefined);
        expect(res, `${method} ${path}`).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
      }
    }
    expect((await share('bob', 'notes', {})).status).toBe(200);
    expect(await withRun(token, 'PUT', '/api/shared/bob/notes/data', { items: [] })).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body.data).toEqual({ items: ['bread'] });
  });

  it('writes nothing when the right is taken away between the read of the body and the write', async () => {
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    const { token } = await chatRun();
    const text = JSON.stringify({ items: ['written after the right ended'] });
    let started = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent === 0) {
          sent = 1;
          started = true;
          controller.enqueue(new TextEncoder().encode(text.slice(0, 5)));
          return;
        }
        await gate;
        controller.enqueue(new TextEncoder().encode(text.slice(5)));
        controller.close();
      },
    });
    const answer = world.request('PUT', '/api/shared/bob/notes/data', { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, raw: body });
    await waitFor(() => (started ? true : undefined));
    expect((await share('bob', 'notes', { instance: 'view' })).status).toBe(200);
    release();
    const res = await answer;
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('read_only');
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body.data).toBeNull();
  });

  it('uses nothing else under /api/shared, and the workspace token none of it', async () => {
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    const { token } = await chatRun();
    const refused: [string, string][] = [
      ['POST', '/api/shared/bob/notes/data'],
      ['PATCH', '/api/shared/bob/notes/data'],
      ['DELETE', '/api/shared/bob/notes/data'],
      ['GET', '/api/shared'],
      ['GET', '/api/shared/bob/notes'],
      ['PUT', '/api/shared/bob/notes'],
      ['PUT', '/api/shared/bob/notes/data/extra'],
      ['GET', '/api/shared/bob/notes/queries/latest'],
    ];
    for (const [method, path] of refused) {
      const res = await withRun(token, method, path, method === 'GET' ? undefined : {});
      expect(res, `${method} ${path}`).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    }
    for (const method of ['GET', 'PUT']) {
      const res = await world.api(method, '/api/shared/bob/notes/data', { token: 'alice', body: method === 'PUT' ? { planted: true } : undefined });
      expect(res, method).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    }
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body.data).toBeNull();
  });

  it("counts its writes to another person's widget and to its own in the one rate of the workspace", async () => {
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    const { token } = await chatRun();
    for (let i = 0; i < 60; i++) {
      expect((await withRun(token, 'PUT', '/api/data/todo', { i })).status).toBe(200);
      expect((await withRun(token, 'PUT', '/api/shared/bob/notes/data', { i })).status).toBe(200);
    }
    for (const path of ['/api/data/todo', '/api/shared/bob/notes/data']) {
      const res = await withRun(token, 'PUT', path, { i: 'one too many' });
      expect(res, path).toMatchObject({ status: 429, body: { error: { code: 'too_many_requests' } } });
    }
    // A person in a browser is not counted.
    expect((await world.api('PUT', '/api/shared/bob/notes/data', { as: 'alice', body: { by: 'alice' } })).status).toBe(200);
  });
});

describe("a routine's run and a builder's run", () => {
  it("a routine's run never reaches another person's widget, and writes its person's shared one only where the person let it", async () => {
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    expect((await share('alice', 'notes', { instance: 'view' })).status).toBe(200);
    const plain = await routineRun();
    for (const method of ['GET', 'PUT']) {
      const res = await withRun(plain.token, method, '/api/shared/bob/notes/data', method === 'PUT' ? { items: ['from a routine'] } : undefined);
      expect(res, method).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed', message: expect.stringContaining("a routine's run token") } } });
    }
    const own = await withRun(plain.token, 'PUT', '/api/data/notes', { text: 'from a routine' });
    expect(own).toMatchObject({ status: 403, body: { error: { code: 'shared_widget', message: expect.stringContaining('has not let the routine "Lists" write it') } } });
    await end(plain.run);
    const allowed = await routineRun(['notes']);
    expect((await withRun(allowed.token, 'PUT', '/api/data/notes', { text: 'from a routine' })).status).toBe(200);
    expect((await withRun(allowed.token, 'PUT', '/api/shared/bob/notes/data', { items: [] })).body).toMatchObject({ error: { code: 'token_not_allowed' } });
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body.data).toBeNull();
  });

  it("a builder's run never reaches another person's widget", async () => {
    expect((await share('bob', 'notes', { instance: 'edit' })).status).toBe(200);
    const builder = await chatRun('builder');
    for (const method of ['GET', 'PUT']) {
      const res = await withRun(builder.token, method, '/api/shared/bob/notes/data', method === 'PUT' ? { items: ['from the builder'] } : undefined);
      expect(res, method).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    }
    expect((await world.api('GET', '/api/data/notes', { as: 'bob' })).body.data).toBeNull();
  });
});
