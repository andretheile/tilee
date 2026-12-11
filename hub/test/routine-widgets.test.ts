// Routines and widgets: a routine that keeps a widget current, the user's
// consent before a routine's runs may write a shared widget, and what happens when the widget goes.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardResponse, Routine } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;

const every = { kind: 'every', minutes: 60 };

async function upload(kind: 'draft' | 'published', files: Record<string, string>) {
  const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files } });
  expect(res.status).toBe(200);
}

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  world.addUser('alice');
  world.addUser('bob');
  await upload('published', boardFiles());
  await upload('draft', boardFiles());
  runner = await world.runner('alice');
  await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
  // Notes is shared with everyone on the server.
  expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
});
afterEach(() => world.close());

const create = (body: Record<string, unknown>, as: { as?: string; token?: string } = { as: 'alice' }) =>
  world.api<Routine & { error: { code: string } }>('POST', '/api/routines', { ...as, body: { title: 'Notes keeper', prompt: 'Keep my notes tidy.', schedule: every, ...body } });

const patch = (id: string, body: Record<string, unknown>, as: { as?: string; token?: string } = { as: 'alice' }) =>
  world.api<Routine & { error: { code: string } }>('PATCH', `/api/routines/${id}`, { ...as, body });

/** Runs a routine now, and answers its trigger as the runner; the run token of the run. */
async function runNow(id: string): Promise<{ run: string; token: string }> {
  const res = await world.api('POST', `/api/routines/${id}/run`, { as: 'alice' });
  expect(res.status).toBe(202);
  const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === res.body.run.id)).data as { id: string; run: string; runToken: string };
  await world.answer('alice', trigger.id, true);
  return { run: trigger.run, token: trigger.runToken };
}

async function endRun(run: string) {
  await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: '', error: null, commit: null }] } });
}

const writeAs = (token: string, widget: string, data: unknown) =>
  world.hub.shellApp.request(`http://localhost:4400/api/data/${widget}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });

describe('a routine of a widget', () => {
  it('belongs to one widget of the draft, shows on the board, and runs from it', async () => {
    const made = await create({ widget: 'todo' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ widget: 'todo', writes: [], wantsWrites: [], orphaned: false });
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets.todo?.routine).toEqual({ id: made.body.id, title: 'Notes keeper', enabled: true, approved: true, lastRun: null, nextRun: made.body.nextRun });
    expect(board.widgets.notes?.routine).toBeUndefined();

    // A widget has one routine of its own; the workspace token may set it too.
    expect((await create({ widget: 'todo' })).body.error.code).toBe('widget_has_routine');
    expect((await create({ widget: 'ghost' })).status).toBe(404);
    const other = await create({ title: 'Notes', widget: 'notes' }, { token: 'alice' });
    expect(other.status).toBe(201);
    expect((await patch(other.body.id, { widget: 'todo' }, { token: 'alice' })).status).toBe(409);
    expect((await patch(other.body.id, { widget: null }, { token: 'alice' })).body.widget).toBeNull();
  });

  it('is switched off and marked orphaned when its widget leaves the draft, and never deleted for it', async () => {
    const shell = await world.shell('alice');
    const made = (await create({ widget: 'todo' })).body;
    const files = boardFiles();
    delete files['widgets/todo/index.html'];
    delete files['widgets/todo/widget.json'];
    files['board.json'] = JSON.stringify({ version: 1, title: 'B', pinned: [] });
    await upload('draft', files);
    await shell.waitFor((e) => e.event === 'routines');
    const after = (await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'alice' })).body.routines[0];
    expect(after).toMatchObject({ id: made.id, enabled: false, nextRun: null, orphaned: true, widget: 'todo' });
    // Back again, the user switches it on.
    await upload('draft', boardFiles());
    expect((await patch(made.id, { enabled: true })).body).toMatchObject({ enabled: true, orphaned: false });
  });
});

describe('writing a shared widget', () => {
  it('needs the user’s consent: asked with wantsWrites, answered in the page', async () => {
    // The agent makes a routine for the shared widget and asks to write it.
    const made = await create({ widget: 'notes', wantsWrites: ['notes'] }, { token: 'alice' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ writes: [], wantsWrites: ['notes'], approved: false });
    // A token can only ask, never grant.
    expect((await patch(made.body.id, { writes: ['notes'] }, { token: 'alice' })).body.error.code).toBe('writes_need_user');
    expect((await create({ title: 'Sneaky', writes: ['notes'] }, { token: 'alice' })).status).toBe(403);
    // An agent's routine runs only once the user allows it.
    expect((await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' })).body.error.code).toBe('not_approved');
    expect((await patch(made.body.id, { approved: true })).body).toMatchObject({ approved: true, wantsWrites: ['notes'] });

    // Before the user agrees, the routine's run is refused for the shared widget, and may write an unshared one.
    const first = await runNow(made.body.id);
    const refused = await writeAs(first.token, 'notes', { text: 'from the routine' });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: 'shared_widget', message: expect.stringMatching(/not let the routine "Notes keeper" write it/) });
    expect((await writeAs(first.token, 'todo', { items: [] })).status).toBe(200);
    await endRun(first.run);

    // The user agrees: the name moves from the requests to writes.
    const agreed = await patch(made.body.id, { writes: ['notes'] });
    expect(agreed.body).toMatchObject({ writes: ['notes'], wantsWrites: [] });
    const second = await runNow(made.body.id);
    expect((await writeAs(second.token, 'notes', { text: 'from the routine' })).status).toBe(200);
    expect((await world.api('GET', '/api/data/notes', { as: 'alice' })).body.data).toEqual({ text: 'from the routine' });
    await endRun(second.run);

    // An assistant run in the chat writes it as the user may; the consent is only the routine's.
    const chat = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Tidy my notes', conversation: 'assistant' } });
    const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === chat.body.run.id)).data as { id: string; runToken: string };
    await world.answer('alice', trigger.id, true);
    expect((await writeAs(trigger.runToken, 'notes', { text: 'from the chat' })).status).toBe(200);
  });

  it('lets the user decline, and an agent ask again', async () => {
    const made = (await create({ wantsWrites: ['notes', 'todo'] }, { token: 'alice' })).body;
    expect(made.wantsWrites).toEqual(['notes', 'todo']);
    // Declining one: the session's list replaces the requests.
    expect((await patch(made.id, { wantsWrites: ['todo'] })).body).toMatchObject({ wantsWrites: ['todo'], writes: [] });
    // An agent's request adds to them.
    expect((await patch(made.id, { wantsWrites: ['notes'] }, { token: 'alice' })).body.wantsWrites).toEqual(['todo', 'notes']);
    expect((await patch(made.id, { wantsWrites: ['ghost'] }, { token: 'alice' })).status).toBe(404);
    // Bob cannot see or answer Alice's routine.
    expect((await patch(made.id, { writes: ['notes'] }, { as: 'bob' })).status).toBe(404);
  });
});
