// What keeps a workspace from falling asleep: something that goes on or is due, and that it is none of the
// server's.

import { afterEach, describe, expect, test } from 'vitest';
import { boardFiles, haveClaude } from '../support/board.ts';
import { reportUsage, separates, upload } from '../support/database-world.ts';
import { jobsFiles } from '../support/jobs-world.ts';
import { looking, MINUTE, peopled, SLEEP_AFTER_MS } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

describe('it stays awake', () => {
  test('while its assistant has something to do, and while an agent is signed in', async () => {
    const { world, machine } = await peopled(['alice', 'bob', 'carol']);
    await haveClaude(world, 'alice', 'bob');
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'builder' } })).status).toBe(202);
    expect((await world.api('POST', '/api/agents/codex/login', { as: 'bob' })).status).toBe(202);
    await machine.idle();
    expect(['alice', 'bob', 'carol'].map((handle) => machine.asked(handle).length)).toEqual([0, 0, 1]);
  });

  test('while a routine is due within five minutes, or waits for its turn', async () => {
    const { world, machine } = await peopled(['alice', 'bob', 'carol']);
    await haveClaude(world, 'alice', 'bob');
    const every = async (as: string, minutes: number): Promise<string> => {
      const made = await world.api('POST', '/api/routines', { as, body: { title: 'Look', prompt: 'Look', schedule: { kind: 'every', minutes }, quiet: false } });
      expect(made.status, made.text).toBe(201);
      return made.body.id;
    };
    const his = await every('bob', 600);
    // It came due behind the run of another routine, which ended with the server.
    const at = new Date(await world.now()).toISOString();
    await machine.restarts(() => world.file('bob').patchRecord('routine', his, { waitingSince: at }, at));
    await machine.returns();
    for (const handle of ['alice', 'bob', 'carol']) await machine.runner(handle);
    await every('alice', 34);
    await machine.idle(SLEEP_AFTER_MS + MINUTE);
    expect(['alice', 'bob', 'carol'].map((handle) => machine.asked(handle).length)).toEqual([0, 0, 1]);
  });

  test('while something new is awaited for a tile, in the hours that its script names', async () => {
    const { world, machine } = await peopled(['alice'], { at: '2026-12-14T05:30:00Z' });
    const refresh = { command: './refresh.mjs', every: '6h', window: { from: '05:00', until: '10:00', every: '5m' } };
    await upload(world, 'alice', boardFiles({ 'widgets/night/index.html': '<p>night</p>', 'widgets/night/widget.json': JSON.stringify({ version: 1, title: 'Night', refresh }) }));
    const { code, out } = await looking(world, world.tryAdmin('sleep', 'alice'));
    expect([code, out.join()]).toEqual([3, expect.stringContaining('the refresh window of the tile night is open until 2026-12-14T10:00:00.000Z')]);
    expect(machine.asked('alice')).toEqual([]);
  });

  test('while a job runs, and while its runner is in the middle of something', async () => {
    const { world, machine } = await peopled(['alice']);
    await separates(world, 'alice');
    await reportUsage(world, 'alice');
    await upload(world, 'alice', jobsFiles());
    const job = await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice' });
    expect(job.status, job.text).toBe(202);
    await machine.idle();
    expect(machine.asked('alice')).toEqual([]);
    expect((await world.api('POST', `/api/workspace/jobs/${job.body.id}/events`, { token: 'alice', body: { done: true, ok: true, message: 'done' } })).status).toBe(200);
    await machine.idle();
    await machine.stays('alice');
    expect(machine.jobs('stop', 'alice')).toEqual([]);
    // The runner is asked again, and not at once.
    await machine.passes(4 * MINUTE);
    expect(machine.asked('alice')).toHaveLength(1);
    await machine.passes(MINUTE + 1000);
    expect(machine.asked('alice')).toHaveLength(2);
  });
});

/** Nothing waits for a workspace that the server cannot start: whoever asks something of it is answered at once. */
async function isAway(world: World, handle: string): Promise<void> {
  await waitFor(async () => !(await world.online(handle)));
  const refused = await world.api('POST', '/api/agents/codex/login', { as: handle });
  expect([refused.status, refused.body.error.code]).toEqual([409, 'workspace_offline']);
}

describe('one that the server does not run never sleeps', () => {
  test('on its person’s own computer', async () => {
    const { world, machine } = await peopled(['alice']);
    await world.addUser('carol');
    // An operator who makes a token makes it for a workspace on the server.
    await world.tokenFor('carol');
    await world.workspace('carol', 'byo');
    await machine.runner('carol');
    await machine.idle();
    expect(machine.asked('carol')).toEqual([]);
    expect(await machine.status('carol')).toMatchObject({ online: true, ownMachine: true, sleep: { possible: false } });
    expect(await machine.status('alice')).not.toHaveProperty('ownMachine');
    machine.runnerDown('carol');
    await isAway(world, 'carol');
    expect(await machine.status('carol')).toMatchObject({ online: false, ownMachine: true, sleep: { state: 'awake' } });
    expect([machine.jobs('start', 'carol'), machine.jobs('stop', 'carol')]).toEqual([[], []]);
  });

  test('on a server without machines', async () => {
    const world = await createWorld();
    await world.addUser('alice');
    const runner = await world.runner('alice');
    await world.round('sleep');
    await world.pass(2 * SLEEP_AFTER_MS);
    await world.round('sleep');
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.workspace).toEqual({ online: true, lastSeen: expect.any(String) });
    runner.close();
    await isAway(world, 'alice');
  });
});
