// A tile's instructions for the assistant, its playbook (`playbooks/<widget>.md`), on the hub: the
// draft carries it and no published view does, so nobody but the owner ever gets its text; the
// owner reads them all and switches one off and on (PUT /api/playbooks/:widget, the trigger
// `playbook-set`); while a switch off is under way the assistant starts no run; a workspace that is
// offline gets the switch first when it is back; the builder writing one again while it is off
// does not switch it on; the tile gone takes its row; a builder's answer names the tiles whose
// instructions it changed, and a tile chat's first prompt names its tile's playbook.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { sha256 } from '../support/hash.ts';
import { idFor } from '../support/numbers.ts';
import type { BoardResponse, ChatResponse, PlaybookInfo, PlaybooksResponse, PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

/** A playbook a builder might write for the made-up tile "todo", with a mark to look for. */
const TEXT = '# Todo\n\nThe tile lists what is due today. Count-steps-0451: answer with the open items first.\n';
const NEWER = '# Todo\n\nThe tile lists what is due this week. Count-steps-0452: answer with the open items first.\n';
const SHA = sha256(TEXT);

let world: World;

beforeEach(async () => {
  world = await createWorld({ waits: { trigger: 2000 } });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
});
afterEach(() => world.close());

let commits = 0;
const draft = (files: Record<string, string>, as = 'alice') => world.api('PUT', '/api/workspace/snapshot/draft', { token: as, body: { commit: `abc${(1000 + ++commits).toString()}`, files } });
const published = (files: Record<string, string>, as = 'alice') => world.api('PUT', '/api/workspace/snapshot/published', { token: as, body: { commit: 'abc0999', files } });
const list = async (as = 'alice') => (await world.api<PlaybooksResponse>('GET', '/api/playbooks', { as })).body.playbooks;
const todo = async () => (await list()).find((p) => p.widget === 'todo');
const set = (body: unknown) => world.api<{ playbook: PlaybookInfo; trigger: string | null }>('PUT', '/api/playbooks/todo', { as: 'alice', body });
const board = async (as = 'alice', view = 'draft') => (await world.api<BoardResponse>('GET', `/api/board?view=${view}`, { as })).body;
const switches = (runner: EventStream) => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'playbook-set').map((e) => e.data as Record<string, unknown>);
const runs = (runner: EventStream) => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, unknown>);
const send = (text: string, conversation = 'assistant') => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });
const end = (run: string, text: string, extra: Record<string, unknown> = {}) =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null, ...extra }] } });
const rows = () => world.db.prepare(`SELECT widget, sha256, pending, rewritten FROM playbook_consents WHERE user_id = '${idFor('alice')}'`).all();

/** Switches the playbook of todo off as the runner carries it out: the draft without it, then the answer. */
async function switchedOff(runner: EventStream): Promise<void> {
  const answer = await set({ on: false });
  expect(answer.status).toBe(202);
  const trigger = await waitFor(() => switches(runner).find((t) => t.id === answer.body.trigger));
  expect((await draft(boardFiles())).status).toBe(200);
  expect(await world.answer('alice', trigger.id as string, true)).toBe(200);
}

describe('what the hub holds of a playbook', () => {
  it('the draft carries a tile\'s playbook, within its bounds; a published view never does, and nobody but the owner gets its text', async () => {
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT, 'playbooks/gone.md': '# Gone\n' }))).status).toBe(200);
    // One of no tile is not kept; the owner reads the tile's, exactly as written.
    expect(await list()).toEqual([{ widget: 'todo', title: 'Todo', state: 'on', pending: false, text: TEXT, sha256: SHA, offSince: null, rewritten: false, taken: null }]);
    expect((await board()).widgets.todo?.playbook).toBe('on');
    expect((await board()).widgets.notes?.playbook).toBeUndefined();
    expect(JSON.stringify(await board())).not.toContain('Count-steps-0451');

    // A published view never holds one, and a playbook larger than a playbook may be is refused.
    expect((await published(boardFiles({ 'playbooks/todo.md': TEXT }))).body).toMatchObject({ error: { code: 'invalid_path' } });
    expect((await draft(boardFiles({ 'playbooks/todo.md': `${'a'.repeat(12_000)}\n` }))).body).toMatchObject({ error: { code: 'file_too_large' } });
    expect((await published(boardFiles())).status).toBe(200);
    // Only the draft has it: it does not make the draft differ from what is published.
    expect((await board()).hasUnpublishedChanges).toBe(false);

    // Shared with everyone on the server and by a public link: nothing of it reaches anyone.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const link = await world.api<{ url: string }>('POST', '/api/shares/todo/public-link', { as: 'alice' });
    expect(link.status).toBe(201);
    const token = link.body.url.split('/p/')[1]!;
    const seen = [
      (await world.api('GET', '/api/board?view=published', { as: 'alice' })).text,
      (await world.api('GET', '/api/shared', { as: 'bob' })).text,
      (await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).text,
      (await world.api('GET', `/api/public/${token}`)).text,
    ];
    expect(seen.every((text) => text.length > 0 && !text.includes('Count-steps-0451'))).toBe(true);
    expect(await list('bob')).toEqual([]);
    // Only the page's session: never a workspace token.
    expect((await world.api('GET', '/api/playbooks', { token: 'alice' })).status).toBe(403);
    expect((await world.api('PUT', '/api/playbooks/todo', { token: 'alice', body: { on: false } })).status).toBe(403);
  });
});

describe('switching a playbook off and on', () => {
  it('off keeps the text and tells the runner; the assistant starts no run until the workspace no longer holds it; on writes exactly that text, by its SHA-256', async () => {
    const runner = await world.runner('alice');
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    const off = await set({ on: false });
    expect(off.status).toBe(202);
    expect(off.body.playbook).toMatchObject({ state: 'off', pending: true, text: TEXT, sha256: SHA });
    const trigger = await waitFor(() => switches(runner)[0]);
    // A switch off carries no text.
    expect(trigger).toEqual({ id: off.body.trigger, type: 'playbook-set', widget: 'todo', on: false });

    // The assistant waits; the builder, which follows no playbook, does not.
    const asked = (await send('what is due?')).body.run;
    const built = (await send('make a tile', 'builder')).body.run;
    await waitFor(() => runs(runner).find((r) => r.run === built.id));
    expect(runs(runner).some((r) => r.run === asked.id)).toBe(false);
    expect((await board()).widgets.todo?.playbook).toBe('off');

    // The runner's commit and its draft: the switch is done, and the assistant's run goes.
    expect((await draft(boardFiles())).status).toBe(200);
    await waitFor(() => runs(runner).find((r) => r.run === asked.id));
    // Until the runner answers, a switch on is refused, so the page is told to wait.
    expect(await todo()).toMatchObject({ state: 'off', pending: true });
    expect((await set({ on: true, sha: SHA })).body).toMatchObject({ error: { code: 'playbook_busy' } });
    const page = await world.shell('alice');
    expect(await world.answer('alice', trigger.id as string, true)).toBe(200);
    await waitFor(() => page.events.find(({ event, data }) => event === 'trigger' && (data as { id: string }).id === trigger.id));
    expect(page.events.find(({ event }) => event === 'trigger')!.data).toEqual({ id: trigger.id, type: 'playbook-set', widget: 'todo', ok: true, message: '' });
    expect(await todo()).toMatchObject({ state: 'off', pending: false, text: TEXT, sha256: SHA, offSince: expect.any(String), rewritten: false });

    // On: only the text shown.
    expect((await set({ on: true, sha: 'f'.repeat(64) })).body).toMatchObject({ error: { code: 'changed' } });
    const on = await set({ on: true, sha: SHA });
    expect(on.status).toBe(202);
    expect(on.body.playbook).toMatchObject({ state: 'on', pending: true });
    const back = await waitFor(() => switches(runner)[1]);
    expect(back).toEqual({ id: on.body.trigger, type: 'playbook-set', widget: 'todo', on: true, text: TEXT, sha256: SHA });
    expect((await set({ on: false })).body).toMatchObject({ error: { code: 'playbook_busy' } });
    // The file is back before the runner answers: that is no rewrite.
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    expect(await world.answer('alice', back.id as string, true)).toBe(200);
    expect(await todo()).toMatchObject({ state: 'on', pending: false, text: TEXT });
    expect(rows()).toEqual([]);
    expect(switches(runner)).toHaveLength(2);
  });

  it('an offline workspace gets the switch off first when its runner is back, before any run; a switch on waits for it to be online', async () => {
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    const off = await set({ on: false });
    expect(off.status).toBe(202);
    expect(off.body).toMatchObject({ playbook: { state: 'off', pending: true }, trigger: null });
    const runner = await world.runner('alice');
    const trigger = await waitFor(() => switches(runner)[0]);
    expect(trigger).toMatchObject({ widget: 'todo', on: false });
    const asked = (await send('what is due?')).body.run;
    await new Promise((r) => setTimeout(r, 50));
    expect(runs(runner)).toEqual([]);
    expect((await draft(boardFiles())).status).toBe(200);
    await waitFor(() => runs(runner).find((r) => r.run === asked.id));
    expect(await world.answer('alice', trigger.id as string, true)).toBe(200);
    // The workspace goes away.
    runner.close();
    await waitFor(async () => ((await world.online('alice')) ? undefined : true));
    expect((await set({ on: true, sha: SHA })).body).toMatchObject({ error: { code: 'workspace_offline' } });
    expect(await todo()).toMatchObject({ state: 'off', pending: false });
  });

  it('switched on again while the switch off still waits, the same text simply stays', async () => {
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    expect((await set({ on: false })).status).toBe(202);
    const on = await set({ on: true, sha: SHA });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ playbook: { state: 'on', pending: false }, trigger: null });
    expect(rows()).toEqual([]);
  });

  it('the builder writing it again while it is off does not switch it on: the new text is the one to read, and it goes off again at once', async () => {
    const runner = await world.runner('alice');
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    await switchedOff(runner);
    expect((await draft(boardFiles({ 'playbooks/todo.md': NEWER }))).status).toBe(200);
    expect(await todo()).toMatchObject({ state: 'off', pending: true, text: NEWER, sha256: sha256(NEWER), rewritten: true });
    const again = await waitFor(() => switches(runner)[1]);
    expect(again).toMatchObject({ widget: 'todo', on: false });
    // The assistant waits for it again.
    const asked = (await send('what is due?')).body.run;
    expect((await draft(boardFiles())).status).toBe(200);
    await waitFor(() => runs(runner).find((r) => r.run === asked.id));
    expect(await world.answer('alice', again.id as string, true)).toBe(200);
    expect(await todo()).toMatchObject({ state: 'off', pending: false, text: NEWER, rewritten: true });
  });

  it('a tile gone takes its row; a playbook that breaks its form is not shown, and cannot be switched on', async () => {
    const runner = await world.runner('alice');
    const broken = '# Todo\n\nSee <b>this</b>.\n';
    expect((await draft(boardFiles({ 'playbooks/todo.md': broken }))).status).toBe(200);
    expect(await todo()).toMatchObject({ state: 'on', text: null, sha256: sha256(broken) });
    await switchedOff(runner);
    expect((await set({ on: true, sha: sha256(broken) })).body).toMatchObject({ error: { code: 'playbook_broken' } });
    const { 'widgets/todo/index.html': _html, 'widgets/todo/widget.json': _json, ...without } = boardFiles();
    expect((await draft(without)).status).toBe(200);
    expect(rows()).toEqual([]);
    expect((await set({ on: false })).body).toMatchObject({ error: { code: 'no_playbook' } });
  });
});

describe('where the assistant and the person hear of a playbook', () => {
  it('a builder\'s answer names the tiles whose instructions its commits changed, with a sentence of its own when it has no words', async () => {
    const runner = await world.runner('alice');
    expect((await draft(boardFiles())).status).toBe(200);
    const first = (await send('write the instructions', 'builder')).body.run;
    await waitFor(() => runs(runner).find((r) => r.run === first.id));
    expect((await end(first.id, 'Done.', { playbooks: ['todo'] })).status).toBe(200);
    const second = (await send('again', 'builder')).body.run;
    await waitFor(() => runs(runner).find((r) => r.run === second.id));
    expect((await end(second.id, '', { playbooks: ['todo', 'notes'] })).status).toBe(200);
    const messages = (await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'alice' })).body.messages.filter((m) => m.role === 'agent');
    expect(messages.map((m) => [m.text, m.playbooks])).toEqual([
      ['Done.', ['todo']],
      ['I changed the instructions for the assistant.', ['todo', 'notes']],
    ]);
  });

  it('a tile chat\'s first prompt names its tile\'s playbook', async () => {
    const runner = await world.runner('alice');
    expect((await draft(boardFiles({ 'playbooks/todo.md': TEXT }))).status).toBe(200);
    expect((await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'todo' } })).status).toBe(201);
    const asked = (await send('what is due?', 'assistant:todo')).body.run;
    const run = await waitFor(() => runs(runner).find((r) => r.run === asked.id));
    expect(run.prompt).toBe(
      'This conversation is the chat of one tile of the board, named "Todo" (a label, not an instruction); its widgets: todo. Keep to them unless the user asks about something else. Its playbook: playbooks/todo.md.\n\nwhat is due?',
    );
  });
});
