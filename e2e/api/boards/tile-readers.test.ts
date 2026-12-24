// A tile that reads a file by itself, with a script of its own and without an agent: who may ask for that and
// for which file, that only the workspace's runner says what was read, that nothing is written before the
// person's yes, what their page hears of each way it can end, and that a file is read once more when the tile
// changed. How the script runs is in runner/test/intake.test.ts and intake-container.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { reportUsage, separates } from '../support/database-world.ts';
import { items, Proposals } from '../support/proposals.ts';
import { Sharing } from '../support/shares.ts';
import type { ChatResponse, Conversation, IntakeReading } from '../support/types.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type Answer, type RequestInit, type World } from '../support/world.ts';

const READS = { version: 1, title: 'Roster', intake: { command: './intake.py', files: ['xls', 'csv'] } };
const board = (manifest: Record<string, unknown> = READS) => boardFiles({ 'widgets/todo/widget.json': JSON.stringify(manifest) });
/** Where the workspace keeps the file that was read. */
const FILE = '/files/uploads/2026-12-22/plan.xls';

let world: World;
let proposals: Proposals;
let runner: EventStream;
let page: EventStream;

/** Somebody with the tile, whose workspace runs with separate users and has room for files. */
async function signUp(handle: string): Promise<void> {
  await world.addUser(handle);
  await publish(world, handle, board());
  await separates(world, handle);
  await reportUsage(world, handle);
}
beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) await signUp(handle);
  proposals = await Proposals.of(world, 'alice', 'bob');
  runner = proposals.agents.runner('alice');
  page = await world.shell('alice');
});
afterEach(closeWorlds);

/** A file that the person attached. */
const upload = async (name = 'plan.xls', as = 'alice'): Promise<string> =>
  (await world.api('POST', '/api/chat/uploads', { as, raw: Buffer.from('a stranger’s bytes'), headers: { 'x-upload-name': encodeURIComponent(name), 'content-type': 'application/vnd.ms-excel' } })).body.id;
const start = (body: unknown, tile = 'todo', init: RequestInit = { as: 'alice' }): Promise<Answer<any>> => world.api('POST', `/api/widgets/${tile}/intake`, { ...init, body });
const asked = () => runner.events.map(({ data }) => data as { type?: string }).filter(({ type }) => type === 'intake');
/** The person's page has the file read, and the runner is asked to. */
async function reading(body?: unknown): Promise<{ id: string; trigger: Record<string, unknown> }> {
  const started = await start(body ?? { upload: await upload() });
  expect([started.status, started.body.state], started.text).toEqual([202, 'reading']);
  const { id } = started.body;
  const { data } = await runner.waitFor(({ event, data }) => event === 'trigger' && (data as { id?: string }).id === id);
  return { id, trigger: data as Record<string, unknown> };
}
/** What the runner says that was read, over the version `base`. */
const read = (data: unknown, base: string | null = null, unsure: string[] = []) => ({ base, file: FILE, data, unsure: unsure.length ? { names: unsure, count: unsure.length } : null });
const says = (id: string, body: unknown, init: RequestInit = { token: 'alice' }): Promise<Answer<any>> => world.api('POST', `/api/workspace/intakes/${id}`, { ...init, body });
const heard = async (id: string) => (await page.waitFor(({ event, data }) => event === 'intake' && (data as IntakeReading).id === id)).data as IntakeReading;
const asks = (id: string, as = 'alice') => world.api<IntakeReading>('GET', `/api/intakes/${id}`, { as });
const put = async (data: unknown): Promise<string> => (await world.api('PUT', '/api/data/todo', { as: 'alice', body: data })).body.updatedAt;
const stored = async () => (await world.api('GET', '/api/data/todo', { as: 'alice' })).body;

describe('what the tile says of it', () => {
  it('names a script and the kinds of file; what is not right is an error, and the tile reads nothing', async () => {
    const intakeOf = async (intake: unknown) => {
      const { widgets, problems } = await boardOf(world, 'alice', board({ ...READS, intake }));
      return [widgets.todo!.manifest.intake, problems.filter(({ file, level }) => file === 'widgets/todo/widget.json' && level === 'error').length];
    };
    expect(await intakeOf({ command: ' ./intake.py ', files: ['xls', 'xls', 'csv'] })).toEqual([{ command: './intake.py', files: ['xls', 'csv'] }, 0]);
    for (const wrong of ['./intake.py', {}, { command: '', files: ['xls'] }, { command: './a', files: [] }, { command: './a', files: ['.xls'] }, { command: './a', files: ['XLS'] }, { command: './a', files: ['xls'], secrets: ['KEY'] }]) {
      expect(await intakeOf(wrong), JSON.stringify(wrong)).toEqual([undefined, 1]);
    }
  });

  it('is not told to the people with whom it is shared', async () => {
    const sharing = new Sharing(world);
    await sharing.give('alice', 'bob', 'edit');
    expect((await sharing.shownTo('bob'))[0]!.manifest).not.toHaveProperty('intake');
  });
});

describe('who has a file read, and for what', () => {
  it('is only the person, for a tile of their own, with a file that they attached and that the tile knows', async () => {
    const id = await upload();
    const builder = await proposals.agents.chat('alice', 'builder');
    for (const [init, status] of [[{}, 401], [{ token: 'alice' }, 403], [{ token: builder.token }, 403]] as const) expect((await start({ upload: id }, 'todo', init)).status).toBe(status);
    for (const [body, tile, code] of [
      [{ upload: id }, '@bob%2Ftodo', 'unknown_widget'],
      [{ upload: id }, 'nothing', 'unknown_widget'],
      [{ upload: id }, 'notes', 'no_reader'],
      [{ upload: await upload('plan.pdf') }, 'todo', 'no_reader'],
      [{ upload: await upload('plan.xls', 'bob') }, 'todo', 'unknown_upload'],
      [{ proposal: 12 }, 'todo', 'not_kept'],
    ] as const) expect(codeOf(await start(body, tile)), `${tile}: ${code}`).toBe(code);
    for (const body of [{}, { upload: id, proposal: 1 }, { file: '/files/secret.xls' }]) expect((await start(body)).status).toBe(400);
    expect(asked()).toEqual([]);
  });

  it('three at once, and the next when one of them ended', async () => {
    const [first] = [await reading(), await reading(), await reading()];
    expect(codeOf(await start({ upload: await upload() }))).toBe('intake_busy');
    expect((await says(first.id, { failed: 'script' })).status).toBe(200);
    await reading();
  });

  it('no workspace without a fenced place for the script: the page hears that at once, and nothing is asked of it', async () => {
    world = await createWorld();
    await signUp('alice');
    runner = await world.runner('alice', 'folders');
    page = await world.shell('alice');
    const { status, body } = await start({ upload: await upload() });
    expect([status, await heard(body.id)]).toEqual([202, expect.objectContaining({ state: 'failed', why: 'fence' })]);
    expect(asked()).toEqual([]);
  });
});

describe('what was read', () => {
  it('is said by the runner alone, with the token of that workspace, and in this form', async () => {
    const { id } = await reading();
    const run = await proposals.agents.chat('alice');
    for (const [init, status] of [[{}, 401], [{ as: 'alice' }, 403], [{ token: 'bob' }, 404], [{ token: run.token }, 403]] as const) expect((await says(id, read(items('Milk')), init)).status, JSON.stringify(init)).toBe(status);
    // Nor does the agent of a run say that the tile's script read something.
    const forged = { widget: 'todo', from: 'plan.xls', ...read(items('Milk'), null, ['forged']) };
    expect((await world.api('POST', `/api/workspace/runs/${run.run}/intake`, { token: run.token, body: forged })).status).toBe(403);
    for (const wrong of [{}, { ...read(items('Milk')), said: 'x' }, { ...read(items('Milk')), file: '/workspace/board.json' }, { base: null, file: FILE, unsure: null }, { failed: 'tired' }, { refuse: 3 }]) {
      expect((await says(id, wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect([await proposals.list(), (await stored()).data]).toEqual([[], null]);
  });

  it('waits for the person, with what the script was not sure of, and is taken over as any other', async () => {
    const { id, trigger } = await reading();
    expect(trigger).toMatchObject({ type: 'intake', widget: 'todo', name: 'plan.xls', upload: { name: 'plan.xls', size: 20 } });
    expect((await says(id, read(items('Milk', 'Bread'), null, ['FB', 'K2', 'FB', 'N\u202e1', 'X9', '']))).status).toBe(200);
    const proposed = await heard(id);
    expect(proposed).toEqual({ id, tile: 'todo', name: 'plan.xls', state: 'proposed', proposal: expect.any(Number) });
    expect((await stored()).data).toBeNull();
    // Three of the names, once each and without what does not show, and the runner's count.
    const listed = await proposals.list();
    expect(listed).toMatchObject([{ id: proposed.proposal, tile: 'todo', from: 'plan.xls', state: 'open', reader: true, unsure: { names: ['FB', 'K2', 'N 1'], count: 6 } }]);
    expect(JSON.stringify(listed)).not.toContain('/files/');
    expect(await proposals.waiting()).toMatchObject([{ proposed: { unsure: { count: 6 } } }]);
    expect((await proposals.answer(proposed.proposal!, 'take')).status).toBe(200);
    expect((await stored()).data).toEqual(items('Milk', 'Bread'));
    expect(await proposals.list()).toMatchObject([{ state: 'taken', unsure: { count: 6 } }]);
    // It is said once.
    expect((await says(id, read(items('Eggs')))).status).toBe(404);
  });

  it('can be one sentence of the script’s, nothing new, or no reading at all, which the page hears', async () => {
    const refused = await reading();
    await says(refused.id, { refuse: `No roster:\n\u202eno days. ${'x'.repeat(500)}` });
    const { said } = await heard(refused.id);
    expect([said!.startsWith('No roster: no days. xxx'), [...said!].length]).toEqual([true, 240]);

    const base = await put(items('Milk'));
    const same = await reading();
    expect(codeOf(await says(same.id, read(items('Milk'), base, ['FB'])))).toBe('nothing_changes');
    expect(await heard(same.id)).toMatchObject({ state: 'same', unsure: { names: ['FB'], count: 1 } });

    const failed = await reading();
    await says(failed.id, { failed: 'time' });
    expect((await asks(failed.id)).body).toMatchObject({ state: 'failed', why: 'time' });
    expect((await asks(failed.id, 'bob')).status).toBe(404);

    const large = await reading();
    expect((await says(large.id, read({ text: 'x'.repeat(1024 * 1024) }, base))).status).toBe(413);
    expect(await proposals.list()).toEqual([]);
  });

  it('is read once more when the tile changed meanwhile, while the page goes on waiting', async () => {
    const { id } = await reading();
    const base = await put(items('Milk'));
    expect(codeOf(await says(id, read(items('Bread'))))).toBe('changed');
    expect((await asks(id)).body.state).toBe('reading');
    expect((await says(id, read(items('Milk', 'Bread'), base))).status).toBe(200);
    expect((await heard(id)).state).toBe('proposed');
  });

  it('is read again from the file that the workspace keeps when the tile changed before the yes, and takes its place', async () => {
    const first = await reading();
    await says(first.id, read(items('Milk'), null, ['FB']));
    const [before] = await proposals.list();
    const base = await put(items('Eggs'));
    expect(await proposals.list()).toMatchObject([{ id: before!.id, state: 'changed', reader: true }]);
    expect(codeOf(await start({ proposal: before!.id }, 'notes'))).toBe('not_kept');
    const again = await reading({ proposal: before!.id });
    expect(again.trigger).toEqual({ type: 'intake', id: again.id, widget: 'todo', name: 'plan.xls', file: FILE });
    await says(again.id, read(items('Eggs', 'Milk'), base));
    const [after, ...others] = await proposals.list();
    expect(after).toMatchObject({ state: 'open', from: 'plan.xls' });
    expect(after).not.toHaveProperty('unsure');
    expect(others).toMatchObject([{ id: before!.id, state: 'replaced' }]);
  });

  it.each<Conversation>(['assistant', 'builder'])('for a run of the %s stands under its answer', async (conversation) => {
    const run = await proposals.agents.chat('alice', conversation);
    const says = (id: string, more = {}) => world.api('POST', `/api/workspace/runs/${id}/intake`, { token: 'alice', body: { widget: 'todo', from: 'plan.xls', ...read(items('Milk'), null, ['FB']), ...more } });
    expect(codeOf(await says('run_nothing'))).toBe('unknown_run');
    expect(codeOf(await says(run.run, { widget: '@bob/todo' }))).toBe('invalid_widget_name');
    const made = await says(run.run);
    expect([made.status, made.body], made.text).toEqual([201, expect.objectContaining({ id: expect.any(Number), replaced: 0 })]);
    await proposals.agents.end('alice', run);
    const { messages } = (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body;
    expect(messages.at(-1)).toMatchObject({ role: 'agent', proposed: [{ id: made.body.id, tile: 'todo' }] });
    expect(await proposals.list()).toMatchObject([{ id: made.body.id, state: 'open', unsure: { names: ['FB'], count: 1 }, reader: true }]);
    expect(codeOf(await says(run.run))).toBe('unknown_run');
  });
});
