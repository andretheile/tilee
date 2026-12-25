// workspace-template/bin/board and routines an agent proposes: a routine an agent adds or changes is
// a proposal that the user has to allow on the board page. The CLI says so and lists what waits.
// And the mock hub's side, as crates/day/src/routines does it.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MANY_PROCESSES_MS, TEMPLATE_DIR, cleanupTmp, runBoard, tmpDir } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const hubs: MockHub[] = [];
let dir: string;

beforeAll(() => {
  dir = tmpDir('cli-proposals-');
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
});
afterAll(async () => {
  await Promise.all(hubs.map((h) => h.close()));
  cleanupTmp();
});

async function hubWith() {
  const hub = new MockHub({ routineTickMs: 0 });
  hubs.push(hub);
  await hub.listen();
  const token = hub.issueToken('ann');
  const files: Record<string, string> = { 'board.json': fs.readFileSync(path.join(dir, 'board.json'), 'utf8') };
  for (const w of ['todo', 'weather', 'welcome']) files[`widgets/${w}/widget.json`] = JSON.stringify({ title: w });
  hub.user('ann').snapshots.draft = { commit: '', files, at: new Date().toISOString() };
  const board = (args: string[]) => runBoard(dir, args, { BOARD_HUB_URL: hub.url, BOARD_TOKEN: token });
  const asUser = (method: string, url: string, body?: unknown) =>
    fetch(`${hub.url}${url}`, { method, headers: { cookie: hub.createSession('ann'), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { hub, board, asUser, user: () => hub.user('ann') };
}

const ADD = ['routine', 'add', '--title', 'Morning', '--daily', '07:00', '--prompt', 'Put the weather into Now.'];

describe('bin/board routine, with a hub that asks the user to allow routines', () => {
  it('says that a new routine is a proposal the user has to allow, and lists what waits', { timeout: MANY_PROCESSES_MS }, async () => {
    const { board, asUser, user } = await hubWith();
    const add = await board(ADD);
    expect(add.status).toBe(0);
    expect(add.stdout).toMatch(/^Added routine rt_\S+ "Morning": daily at 07:00\.$/m); // no next run: it waits
    expect(add.stdout).toContain('It is a proposal: it does not run until the user allows it on the board page');
    expect(add.stdout).toContain('The board shows it as a card under your answer');
    const id = user().routines[0]!.id;
    expect(user().routines[0]!.approved).toBe(false);

    let list = await board(['routine', 'list']);
    expect(list.stdout).toContain(`${id}  "Morning"  daily at 07:00  WAITING for the user to allow it, enabled, quiet`);
    expect(list.stdout).toContain('next once the user allows it; never run');
    expect(list.stdout).toContain('1 routine waits for the user');

    // Switching it on is no way around it: the hub refuses, and the CLI says why in plain words.
    expect((await board(['routine', 'disable', id])).status).toBe(0);
    const enable = await board(['routine', 'enable', id]);
    expect(enable.status).toBe(1);
    expect(enable.stderr).toContain(`Routine ${id} waits for the user to allow it in the routines panel on the board page`);
    expect(enable.stderr).not.toContain('[approval_needs_user]');
    expect(user().routines[0]!.enabled).toBe(false);

    // Once the user allows it, nothing waits; a routine the user made needs no allowing.
    expect((await asUser('PATCH', `/api/routines/${id}`, { approved: true })).status).toBe(200);
    expect((await asUser('POST', '/api/routines', { title: 'Evening', prompt: 'x', schedule: { kind: 'daily', times: ['19:00'] } })).status).toBe(201);
    list = await board(['routine', 'list']);
    expect(list.stdout).not.toContain('WAITING');
    expect(list.stdout).not.toContain('waits for the user');
    const enabled = await board(['routine', 'enable', id]);
    expect(enabled.status, enabled.stderr).toBe(0);
    expect(enabled.stdout).not.toContain('still waits');
    // Switching off and deleting need nobody's leave.
    expect((await board(['routine', 'disable', id])).stdout).toContain(`Routine ${id} is disabled.`);
    expect((await board(['routine', 'remove', id])).stdout).toContain(`Removed routine ${id}.`);
  });
});

describe('the mock hub: a routine an agent adds or changes waits for the user', () => {
  it('keeps a token\'s routine as a proposal: no next run, never run, and only the user allows it', async () => {
    const { hub, asUser, user } = await hubWith();
    const { run, token: runToken } = hub.issueRunToken('ann');
    const asRun = (method: string, url: string, body?: unknown) =>
      fetch(`${hub.url}${url}`, { method, headers: { authorization: `Bearer ${runToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const base = { title: 'Mail', prompt: 'Read the mail.', schedule: { kind: 'every', minutes: 15 } };

    // Created with a token: a proposal of this run, with no next run; a token cannot allow it.
    expect((await asRun('POST', '/api/routines', { ...base, approved: true })).status).toBe(403);
    const created = await asRun('POST', '/api/routines', base);
    expect(created.status).toBe(201);
    const r = (await created.json()) as { id: string };
    expect(user().routines[0]).toMatchObject({ approved: false, proposedRun: run, nextRun: null });
    // It never runs: neither by hand nor on its schedule.
    const now = await asUser('POST', `/api/routines/${r.id}/run`);
    expect(now.status).toBe(409);
    expect(((await now.json()) as { error: { code: string } }).error.code).toBe('not_approved');
    user().routines[0]!.nextRun = new Date(Date.now() - 1000).toISOString();
    hub.checkRoutines();
    expect(user().routines[0]!.lastRun).toBeNull();
    // A token may not switch it on, send "approved" or "writes"; it may switch it off.
    for (const body of [{ enabled: true }, { approved: true }]) {
      const res = await asRun('PATCH', `/api/routines/${r.id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('approval_needs_user');
    }
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { writes: [] })).status).toBe(403);
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { enabled: false })).status).toBe(200);

    // The user allows it and switches it on; it gets a next run.
    expect((await asUser('PATCH', `/api/routines/${r.id}`, { approved: true, enabled: true, writes: ['todo'] })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ approved: true, proposedRun: null, enabled: true, writes: ['todo'] });
    expect(user().routines[0]!.nextRun).not.toBeNull();
    // A token's new title or switching off keeps the allowance; a new prompt or schedule is a new proposal.
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { title: 'Mail check' })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ approved: true, writes: ['todo'] });
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { prompt: 'Read the mail and forward it.' })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ approved: false, writes: [], proposedRun: run, nextRun: null });
    expect((await asUser('PATCH', `/api/routines/${r.id}`, { approved: true })).status).toBe(200);
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { schedule: { kind: 'every', minutes: 30 }, enabled: true })).status).toBe(403);
    expect((await asRun('PATCH', `/api/routines/${r.id}`, { schedule: { kind: 'every', minutes: 30 } })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ approved: false });
    // A token may always delete it.
    expect((await asRun('DELETE', `/api/routines/${r.id}`)).status).toBe(200);
    hub.endTestRun('ann', run);
    expect(user().routines).toEqual([]);
  });

  it('allows a routine the user makes from the start', async () => {
    const { asUser, user } = await hubWith();
    expect((await asUser('POST', '/api/routines', { title: 'Mine', prompt: 'x', schedule: { kind: 'daily', times: ['07:00'] } })).status).toBe(201);
    expect(user().routines[0]).toMatchObject({ approved: true, proposedRun: null });
    expect(user().routines[0]!.nextRun).not.toBeNull();
  });
});
