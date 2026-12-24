// What wakes a workspace that sleeps, and what waits until it is awake: requests of its person, and their
// routines. And what they hear when it does not wake.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { haveClaude } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { reportUsage, separates, upload } from '../support/database-world.ts';
import { tempDir } from '../support/folders.ts';
import { jobsFiles } from '../support/jobs-world.ts';
import { closes, Machine, MINUTE, peopled, told } from '../support/machine.ts';
import { createMailWorld } from '../support/mail-world.ts';
import type { ChatResponse, PostMessageResponse, WorkspaceStatus } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, type Answer, type World } from '../support/world.ts';

let world: World;
let machine: Machine;

/** Alice's workspace sleeps. A runner has this long to come. */
async function asleep(wake?: number): Promise<void> {
  ({ world, machine } = await peopled(['alice'], wake === undefined ? {} : { waits: { 'sleep-wake': wake } }));
  await haveClaude(world, 'alice');
  await machine.fallAsleep('alice');
}
afterEach(closeWorlds);

const says = (text: string, more: object = {}) => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'builder', ...more } });
const signsIn = () => world.api('POST', '/api/agents/codex/login', { as: 'alice' });
const triesAgain = () => world.api<{ workspace: WorkspaceStatus }>('POST', '/api/wake', { as: 'alice' });
const sleepOf = async () => (await machine.status('alice')).sleep;
/** Long enough for a request to come to where it waits, or for a job to be given that must not be. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 150));
const nextRun = (runner: EventStream) => waitFor(() => triggers(runner, 'agent-run')[0]);

/** What the workspace was last woken for, as an operator reads it. */
async function wokenFor(): Promise<string | undefined> {
  return / woke for (\S+) at /.exec(await world.admin('workspaces'))?.[1];
}

describe('what its person asks for waits until it is awake', () => {
  beforeEach(() => asleep());

  test('and is done then, each thing once', async () => {
    // The page lost the first answer, and sends the message again.
    const message = [says('Hello', { key: 'the-same-message-1' })];
    await machine.nextJob('start', 'alice');
    message.push(says('Hello', { key: 'the-same-message-1' }));
    const signIn = signsIn();
    await aMoment();
    expect(machine.jobs('start', 'alice')).toHaveLength(1);
    const runner = await machine.wake('alice');
    const [first, again] = (await Promise.all(message)) as [Answer<PostMessageResponse>, Answer<PostMessageResponse>];
    expect([first.status, again.status, (await signIn).status]).toEqual([202, 202, 202]);
    expect([again.body.message.id, again.body.run.id]).toEqual([first.body.message.id, first.body.run.id]);
    expect(await nextRun(runner)).toMatchObject({ prompt: 'Hello', run: first.body.run.id });
    await world.settled();
    expect([triggers(runner, 'agent-run').length, triggers(runner, 'login-start').length]).toEqual([1, 1]);
    const { messages } = (await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'alice' })).body;
    expect(messages.filter(({ role }) => role === 'user')).toHaveLength(1);
  });

  test('but a file is taken at once', async () => {
    await machine.runner('alice');
    await separates(world, 'alice');
    await reportUsage(world, 'alice');
    await upload(world, 'alice', jobsFiles());
    await machine.fallAsleep('alice');
    const file = await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('date,km\n'), headers: { 'x-upload-name': 'runs.csv', 'content-type': 'text/csv' } });
    expect(file.status, file.text).toBe(201);
    await machine.nextJob('start', 'alice');
    const message = says('Import these', { attachments: [file.body.id] });
    const job = world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice' });
    await aMoment();
    expect(machine.jobs('start', 'alice')).toHaveLength(1);
    const runner = await machine.wake('alice');
    expect([(await message).status, (await job).status]).toEqual([202, 202]);
    expect((await nextRun(runner)).attachments).toEqual([expect.objectContaining({ id: file.body.id, name: 'runs.csv' })]);
    await waitFor(() => triggers(runner, 'job-start')[0]);
  });
});

describe('it does not wake', () => {
  test('because the machine cannot start it: what waited is refused, and can be asked for again', async () => {
    await asleep();
    const waits = signsIn();
    await machine.cannotStart('alice', 'start_failed');
    const refused = await waits;
    expect([refused.status, refused.body.error.code]).toEqual([409, 'workspace_offline']);
    expect(await sleepOf()).toMatchObject({ state: 'asleep', failed: 'start' });
    const again = signsIn();
    await machine.wake('alice');
    expect((await again).status).toBe(202);
  });

  test('in time: its runner comes later, and it is awake', async () => {
    await asleep(1500);
    const page = await world.shell('alice');
    await machine.carryOut('start', 'alice');
    await waitFor(() => told(page).at(-1)!.endsWith('start'));
    await machine.runner('alice');
    expect(await sleepOf()).toMatchObject({ state: 'awake', failed: null });
  });

  test('while the machine is away: it starts once that is back', async () => {
    await asleep(1500);
    await machine.leaves();
    const refused = await signsIn();
    expect([refused.status, refused.body.error.code]).toEqual([409, 'workspace_offline']);
    expect(await sleepOf()).toMatchObject({ failed: 'start' });
    await machine.returns();
    await machine.wake('alice');
    expect(await sleepOf()).toMatchObject({ failed: null });
  });

  test('while the machine holds its jobs: it starts once that goes on', async () => {
    await asleep(1500);
    const page = await world.shell('alice');
    const start = await machine.nextJob('start', 'alice');
    expect((await machine.provisioner.held(start.id, null)).status).toBe(200);
    await waitFor(() => told(page).at(-1) === 'waking start');
    // Its start is still to come: "Try again" waits for that one.
    expect((await triesAgain()).body.workspace.sleep).toMatchObject({ state: 'waking', failed: null });
    await aMoment();
    expect(machine.jobs('start', 'alice')).toHaveLength(1);
    await machine.wake('alice');
    expect(await sleepOf()).toMatchObject({ failed: null });
  });

  test('when the machine starts it no more', async () => {
    await asleep(1500);
    await machine.has([{ handle: 'alice', running: false, sleep: false }]);
    const page = await world.shell('alice');
    const failures = () => told(page).filter((status) => status === 'asleep start').length;
    // For as long as a wake takes the page says that it wakes.
    expect(await sleepOf()).toMatchObject({ state: 'asleep', failed: null, possible: false });
    await waitFor(() => failures() === 1);
    // The machine has it no more at all.
    await machine.has([]);
    const again = await triesAgain();
    expect([again.status, again.body.workspace.sleep]).toMatchObject([202, { failed: null }]);
    await waitFor(() => failures() === 2);
    expect(machine.jobs('start', 'alice')).toEqual([]);
    // It does so again while somebody waits.
    expect((await triesAgain()).status).toBe(202);
    await machine.has([{ handle: 'alice', running: false }]);
    await machine.wake('alice');
    expect(await sleepOf()).toMatchObject({ failed: null });
  });

  test('after the server started again meanwhile: its runner has the whole time anew', async () => {
    await asleep(1500);
    const page = await world.shell('alice');
    const start = await machine.nextJob('start', 'alice');
    expect((await machine.provisioner.step(start.id, 'accepted')).status).toBe(200);
    page.close();
    await machine.restarts(() => world.pass(MINUTE + 1000));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await sleepOf()).toMatchObject({ state: 'waking', failed: null });
    await waitFor(async () => (await sleepOf())?.failed === 'start');
    await machine.returns();
    expect((await machine.provisioner.done(start.id, true)).status).toBe(200);
    await machine.runner('alice');
    expect(await sleepOf()).toMatchObject({ state: 'awake', failed: null });
  });
});

test('what does not wake is told to its person, and once to those who run the server until it woke', async () => {
  const socket = `${await tempDir('tilee-machine-')}/hub.sock`;
  world = await createMailWorld({ env: { PROVISIONER_SOCKET: socket, SLEEP_AFTER: '30', ADMIN_MAIL: 'ops@example.org' }, waits: { 'sleep-young': 0 } });
  const mails = async () => (await (world as Awaited<ReturnType<typeof createMailWorld>>).mailsTo('ops@example.org')).map(({ subject }) => subject);
  await (world as Awaited<ReturnType<typeof createMailWorld>>).person('alice', 'alice@example.org');
  machine = await Machine.connect(world, 'alice');
  await haveClaude(world, 'alice');
  await machine.fallAsleep('alice');
  let page = await world.shell('alice');
  await machine.cannotStart('alice', 'start_failed');
  await waitFor(() => told(page).at(-1) === 'asleep start');
  const mail = 'Example: the workspace of @alice could not be woken';
  expect(await mails()).toEqual([mail]);

  // "Try again", when the server is full.
  const again = await triesAgain();
  expect([again.status, again.body.workspace.sleep]).toMatchObject([202, { state: 'waking', failed: null }]);
  await machine.cannotStart('alice', 'memory_budget');
  await waitFor(() => told(page).at(-1) === 'asleep full');
  await machine.restarts();
  expect(await sleepOf()).toMatchObject({ state: 'asleep', failed: 'full' });
  // The server starts again also while somebody tries once more.
  await machine.returns();
  await machine.has([{ handle: 'alice', running: false }]);
  await triesAgain();
  await machine.nextJob('start', 'alice');
  await machine.restarts();
  await machine.returns();
  await machine.has([{ handle: 'alice', running: false }]);
  page = await world.shell('alice');
  await machine.cannotStart('alice', 'start_failed');
  await waitFor(() => told(page).at(-1) === 'asleep start');
  expect(await mails()).toHaveLength(1);

  // Somebody started it by hand. The next time is told again, whoever it is that needs it.
  await machine.runner('alice');
  expect(await machine.status('alice')).toMatchObject({ online: true, sleep: { state: 'awake', failed: null } });
  await closes(world, page);
  await machine.fallAsleep('alice');
  page = await world.shell('alice');
  await machine.cannotStart('alice', 'start_failed');
  await waitFor(async () => (await mails()).length === 2);
  await closes(world, page);
  const routine = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Now', prompt: 'Look', schedule: { kind: 'every', minutes: 600 }, quiet: false } });
  expect((await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' })).status).toBe(202);
  await machine.passes(5 * MINUTE + 1000);
  await machine.cannotStart('alice', 'start_failed');
  await waitFor(async () => (await sleepOf())?.failed === 'start');
  expect(await mails()).toEqual([mail, mail]);
});

test('its runner comes although nobody woke it', async () => {
  await asleep();
  await machine.runner('alice');
  expect(await machine.state('alice')).toBe('awake');
  expect(machine.jobs('start', 'alice')).toEqual([]);
});

describe('a routine', () => {
  beforeEach(() => asleep());

  const every = async (minutes: number): Promise<string> => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Look', prompt: 'Look', schedule: { kind: 'every', minutes }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    return made.body.id;
  };
  const theRoutine = async () => (await world.api('GET', '/api/routines', { as: 'alice' })).body.routines[0];

  test('wakes it a minute before its time', async () => {
    await every(90);
    await machine.passes(88 * MINUTE);
    expect(machine.jobs('start', 'alice')).toEqual([]);
    await machine.passes(MINUTE + 5000);
    const runner = await machine.wake('alice');
    expect(await wokenFor()).toBe('routine');
    await world.pass(MINUTE);
    await world.round('routines');
    expect((await nextRun(runner)).origin).toBe('routine');
  });

  test('that is due while it sleeps begins, and its run waits', async () => {
    await every(90);
    await world.pass(90 * MINUTE + 1000);
    await world.round('routines');
    expect((await theRoutine()).lastRun).toMatchObject({ ok: null });
    expect((await nextRun(await machine.wake('alice'))).origin).toBe('routine');
  });

  test('wakes it when its turn comes', async () => {
    const id = await every(600);
    const at = new Date(await world.now()).toISOString();
    await machine.restarts(() => world.file('alice').patchRecord('routine', id, { waitingSince: at }, at));
    await machine.returns();
    await machine.has([{ handle: 'alice', running: false }]);
    expect(machine.jobs('start', 'alice')).toEqual([]);
    await world.round('routines');
    await machine.nextJob('start', 'alice');
    expect(await wokenFor()).toBe('routine');
    expect(await theRoutine()).toMatchObject({ waitingSince: null, lastRun: { ok: null } });
    expect((await nextRun(await machine.wake('alice'))).origin).toBe('routine');
  });

  test('tries again five minutes after a wake that failed, and not before', async () => {
    await every(30);
    await world.pass(27 * MINUTE);
    const page = await world.shell('alice');
    await machine.cannotStart('alice', 'start_failed');
    await waitFor(() => told(page).at(-1) === 'asleep start');
    await closes(world, page);
    // Its time is within a minute.
    await machine.passes(2 * MINUTE);
    await aMoment();
    expect(machine.jobs('start', 'alice')).toHaveLength(1);
    await machine.passes(3 * MINUTE + 1000);
    await machine.nextJob('start', 'alice');
    expect(await wokenFor()).toBe('routine');
  });
});
