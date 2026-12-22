// A tile's own reader of a file, the hub's part (intakes-api.ts), refusals first: who may start one and
// for which file, that only the runner says what was read, that nothing is written before the press, what
// the page hears for each way it can end, and that a file is read again against the tile as it is now.
// How the script runs is in runner/test/intake.test.ts and intake-container.test.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatResponse, IntakeReading, NoticesResponse, ProposedContents, ProposedResponse, PutDataResponse } from '../src/shared/types.ts';
import { viewerManifest } from '../src/shares.ts';
import { validateManifest } from '../src/validate.ts';
import { boardFiles, removeTempDirs, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;
let page: EventStream;

const MANIFEST = { version: 1, title: 'Roster', intake: { command: './intake.py', files: ['xls', 'csv'] } };
const FILES = boardFiles({ 'widgets/todo/widget.json': JSON.stringify(MANIFEST) });

async function setUp(knows?: string): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: FILES } })).status).toBe(200);
    world.separateUsers(handle);
    await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    await world.api('PUT', '/api/workspace/usage', { token: handle, body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } });
  }
  runner = await world.runner('alice', knows);
  await world.runner('bob');
  page = await world.shell('alice');
}
beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

const code = (res: { body: any }) => res.body.error?.code as string | undefined;
const items = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text })) });
const upload = async (name = 'plan.xls', as = 'alice') =>
  (await world.api('POST', '/api/chat/uploads', { as, raw: Buffer.from('a stranger’s bytes'), headers: { 'x-upload-name': encodeURIComponent(name), 'content-type': 'application/vnd.ms-excel' } })).body.id as string;
const start = (body: unknown, widget = 'todo', init: Record<string, unknown> = { as: 'alice' }) => world.api<IntakeReading>('POST', `/api/widgets/${widget}/intake`, { ...init, body });
/** Starts one from the page and gives it with the trigger the runner got for it. */
async function started(body?: unknown): Promise<{ id: string; trigger: Record<string, any> }> {
  const res = await start(body ?? { upload: await upload() });
  expect(res.status, res.text).toBe(202);
  expect(res.body.state).toBe('reading');
  const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { id?: string }).id === res.body.id)).data as Record<string, any>;
  return { id: res.body.id, trigger };
}
const answer = (id: string, body: unknown, init: Record<string, unknown> = { token: 'alice' }) => world.api('POST', `/api/workspace/intakes/${id}`, { ...init, body });
const FILE = '/files/uploads/2026-12-22/plan.xls';
const made = (data: unknown, base: string | null = null, unsure: string[] = []) => ({ base, file: FILE, data, unsure: unsure.length ? { names: unsure, count: unsure.length } : null });
const reading = async (id: string, as = 'alice') => world.api<IntakeReading>('GET', `/api/intakes/${id}`, { as });
const heard = async (id: string) => (await page.waitFor((e) => e.event === 'intake' && (e.data as IntakeReading).id === id)).data as IntakeReading;
const list = async (): Promise<ProposedContents[]> => (await world.api<ProposedResponse>('GET', '/api/proposed', { as: 'alice' })).body.proposed;
const put = async (data: unknown) => (await world.api<PutDataResponse>('PUT', '/api/data/todo', { as: 'alice', body: data })).body.updatedAt;
const stored = async () => (await world.api('GET', '/api/data/todo', { as: 'alice' })).body as { data: unknown; updatedAt: string | null };

async function run(conversation: 'assistant' | 'builder'): Promise<{ run: string; token: string }> {
  const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Read it.', conversation } });
  const id = sent.body.run.id as string;
  const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === id)).data as { id: string; runToken: string };
  await world.answer('alice', trigger.id, true);
  return { run: id, token: trigger.runToken };
}

describe('widget.json', () => {
  const read = (intake: unknown) => {
    const problems: Parameters<typeof validateManifest>[2] = [];
    return { manifest: validateManifest({ version: 1, title: 'T', intake }, 'widget.json', problems)!, problems };
  };
  it('names the script and the kinds of file; one that is not right is an error and reads nothing', () => {
    expect(read({ command: ' ./intake.py ', files: ['xls', 'xls', 'csv'] })).toEqual({ manifest: expect.objectContaining({ intake: { command: './intake.py', files: ['xls', 'csv'] } }), problems: [] });
    for (const wrong of ['./intake.py', {}, { command: '', files: ['xls'] }, { command: './a', files: [] }, { command: './a', files: ['.xls'] }, { command: './a', files: ['XLS'] }, { command: './a', files: ['xls'], secrets: ['KEY'] }]) {
      const { manifest, problems } = read(wrong);
      expect(manifest.intake, JSON.stringify(wrong)).toBeUndefined();
      expect(problems).toMatchObject([{ level: 'error' }]);
    }
  });
  it('is not told to the people a tile is shared with', () => {
    expect(viewerManifest(read({ command: './intake.py', files: ['xls'] }).manifest)).not.toHaveProperty('intake');
  });
});

describe('who starts one, and for what', () => {
  it('only the person, for their own tile, with a file it knows that they attached', async () => {
    const id = await upload();
    expect((await start({ upload: id }, 'todo', {})).status).toBe(401);
    expect((await start({ upload: id }, 'todo', { token: 'alice' })).status).toBe(403);
    const builder = await run('builder');
    expect((await start({ upload: id }, 'todo', { headers: { authorization: `Bearer ${builder.token}` } })).status).toBe(403);
    expect(code(await start({ upload: id }, '@bob%2Ftodo'))).toBe('unknown_widget');
    expect(code(await start({ upload: id }, 'nothing'))).toBe('unknown_widget');
    expect(code(await start({ upload: id }, 'notes'))).toBe('no_reader');
    expect(code(await start({ upload: await upload('plan.pdf') }))).toBe('no_reader');
    expect(code(await start({ upload: await upload('plan.xls', 'bob') }))).toBe('unknown_upload');
    expect(code(await start({ proposal: 12 }))).toBe('not_kept');
    for (const body of [{}, { upload: id, proposal: 1 }, { file: '/files/secret.xls' }]) expect((await start(body)).status).toBe(400);
    expect(runner.events.some((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'intake')).toBe(false);
  });

  it('at most three at once', async () => {
    const first = await started();
    await started();
    await started();
    expect(code(await start({ upload: await upload() }))).toBe('intake_busy');
    expect((await answer(first.id, { failed: 'script' })).status).toBe(200);
    await started();
  });

  it('a runner that has no fenced place for it is asked nothing', async () => {
    await world.close();
    await setUp('folders');
    const res = await start({ upload: await upload() });
    expect(res.status).toBe(202);
    expect(await heard(res.body.id)).toMatchObject({ state: 'failed', why: 'fence' });
    expect(runner.events.some((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'intake')).toBe(false);
  });
});

describe('what the runner says of it', () => {
  it('only the runner, with the workspace token of the same account, and in this form', async () => {
    const { id } = await started();
    const mine = await run('assistant');
    for (const init of [{}, { as: 'alice' }, { token: 'bob' }, { headers: { authorization: `Bearer ${mine.token}` } }]) {
      expect([401, 403, 404]).toContain((await answer(id, made(items('Milk')), init)).status);
    }
    const at = `/api/workspace/runs/${mine.run}/intake`;
    const body = { widget: 'todo', from: 'plan.xls', ...made(items('Milk'), null, ['forged']) };
    expect((await world.api('POST', at, { headers: { authorization: `Bearer ${mine.token}` }, body })).status).toBe(403);
    for (const wrong of [{}, { ...made(items('Milk')), said: 'x' }, { ...made(items('Milk')), file: '/workspace/board.json' }, { base: null, file: FILE, unsure: null }, { failed: 'tired' }, { refuse: 3 }]) {
      expect((await answer(id, wrong)).status, JSON.stringify(wrong)).toBeGreaterThanOrEqual(400);
    }
    expect(await list()).toEqual([]);
    expect((await stored()).data).toBeNull();
  });

  it('new contents wait for the person, with what was not known first, and are taken over as any other', async () => {
    const { id, trigger } = await started();
    expect(trigger).toMatchObject({ type: 'intake', widget: 'todo', name: 'plan.xls', upload: { name: 'plan.xls', size: 20 } });
    expect((await answer(id, made(items('Milk', 'Bread'), null, ['FB', 'K2', 'FB', 'N\u202e1', 'X9', '']))).status).toBe(200);
    const proposed = await heard(id);
    expect(proposed).toEqual({ id, tile: 'todo', name: 'plan.xls', state: 'proposed', proposal: expect.any(Number) });
    expect((await stored()).data).toBeNull();
    const [one] = await list();
    // The count is the runner's, never below what it names; what does not show is gone.
    expect(one).toMatchObject({ id: proposed.proposal, tile: 'todo', from: 'plan.xls', state: 'open', reader: true, unsure: { names: ['FB', 'K2', 'N 1'], count: 6 } });
    expect(JSON.stringify(await list())).not.toContain('/files/');
    const notices = (await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body.notices.filter((n) => n.kind === 'proposed-data');
    expect(notices).toMatchObject([{ proposed: { unsure: { count: 6 } } }]);
    expect((await world.api('POST', `/api/proposed/${one!.id}/take`, { as: 'alice' })).status).toBe(200);
    expect((await stored()).data).toEqual(items('Milk', 'Bread'));
    // Told of the one that was taken over too; an answer comes once.
    expect(await list()).toMatchObject([{ state: 'taken', unsure: { count: 6 } }]);
    expect((await answer(id, made(items('Eggs')))).status).toBe(404);
  });

  it('the script’s sentence, as one line of plain text; nothing new; and each way it can fail', async () => {
    const refused = await started();
    await answer(refused.id, { refuse: `No roster:\n\u202eno days. ${'x'.repeat(500)}` });
    const said = (await heard(refused.id)).said!;
    expect(said.startsWith('No roster: no days. xxx')).toBe(true);
    expect([...said].length).toBe(240);
    await put(items('Milk'));
    const same = await started();
    expect(code(await answer(same.id, made(items('Milk'), (await stored()).updatedAt, ['FB'])))).toBe('nothing_changes');
    expect(await heard(same.id)).toMatchObject({ state: 'same', unsure: { names: ['FB'], count: 1 } });
    const failed = await started();
    await answer(failed.id, { failed: 'time' });
    expect((await reading(failed.id)).body).toMatchObject({ state: 'failed', why: 'time' });
    const large = await started();
    expect((await answer(large.id, made({ text: 'x'.repeat(1024 * 1024) }, (await stored()).updatedAt))).status).toBe(413);
    expect(await list()).toEqual([]);
    expect((await reading(failed.id, 'bob')).status).toBe(404);
  });

  it('a tile that changed meanwhile is read against once more: the runner is told, the page still waits', async () => {
    const { id } = await started();
    const now = await put(items('Milk'));
    expect(code(await answer(id, made(items('Bread'))))).toBe('changed');
    expect((await reading(id)).body.state).toBe('reading');
    expect((await answer(id, made(items('Milk', 'Bread'), now))).status).toBe(200);
    expect((await heard(id)).state).toBe('proposed');
  });

  it('one that waits is read again from the file the workspace keeps, and takes its place', async () => {
    const first = await started();
    await answer(first.id, made(items('Milk'), null, ['FB']));
    const [before] = await list();
    const now = await put(items('Eggs'));
    expect(await list()).toMatchObject([{ id: before!.id, state: 'changed', reader: true }]);
    expect(code(await start({ proposal: before!.id }, 'notes'))).toBe('not_kept');
    const again = await started({ proposal: before!.id });
    expect(again.trigger).toEqual({ type: 'intake', id: again.id, widget: 'todo', name: 'plan.xls', file: FILE });
    await answer(again.id, made(items('Eggs', 'Milk'), now));
    const after = await list();
    expect(after).toMatchObject([{ state: 'open', from: 'plan.xls' }, { id: before!.id, state: 'replaced' }]);
    expect(after[0]).not.toHaveProperty('unsure');
  });
});

describe('for a run', () => {
  const propose = (at: string, more: Record<string, unknown> = {}) =>
    world.api('POST', `/api/workspace/runs/${at}/intake`, { token: 'alice', body: { widget: 'todo', from: 'plan.xls', ...made(items('Milk'), null, ['FB']), ...more } });

  it.each(['assistant', 'builder'] as const)('the card stands under the answer of the %s’s run', async (conversation) => {
    const mine = await run(conversation);
    expect(code(await propose('run_nothing'))).toBe('unknown_run');
    expect(code(await propose(mine.run, { widget: '@bob/todo' }))).toBe('invalid_widget_name');
    const res = await propose(mine.run);
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({ id: expect.any(Number), replaced: 0 });
    await world.api('POST', `/api/workspace/runs/${mine.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } });
    const messages = (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.messages;
    expect(messages.at(-1)).toMatchObject({ role: 'agent', proposed: [{ id: res.body.id, tile: 'todo' }] });
    expect(await list()).toMatchObject([{ id: res.body.id, state: 'open', unsure: { names: ['FB'], count: 1 }, reader: true }]);
    expect(code(await propose(mine.run))).toBe('unknown_run');
  });
});
