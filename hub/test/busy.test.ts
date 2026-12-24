// `hub admin busy` and `hub admin agents`, as scripts/update-workspaces asks them: the admin CLI on
// the hub's data beside a running hub of the tests, which writes what is in progress only in its
// memory (sign-ins, connections, takes) to busy-now.json (busy.ts).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/admin-commands.ts';
import { AGENT_ACCESS } from '../src/agent-access.ts';
import { BUSY_FILE, busyNow, busyRound, readInProgress, recordsInUse } from '../src/busy.ts';
import { type EventStream, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { PROJECT_REQUEST } from '../src/projects.ts';
import { ROUTINE } from '../src/routines.ts';
import { aProjectRequest, patchRecord, putRecords } from './records.ts';
import { createWorld, REPORT, RUNS_WITH, type World } from './world.ts';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

async function admin(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCommand(args, world.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err: err.join('\n') };
}
const server = () => world.hub.context.server!;
/** The file is written once the turn of the hub's loop is over. */
const settled = () => new Promise((r) => setImmediate(r));

describe('busy <handle>', () => {
  it('says nothing and ends with 0 for a workspace that is not in use', async () => {
    expect(await admin('busy', 'alice')).toEqual({ code: 0, out: [], err: '' });
    expect(await admin('busy', 'bob')).toEqual({ code: 0, out: [], err: '' });
  });

  it('an agent run that runs, and one that waits behind it, until they end', async () => {
    const first = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Add a widget', conversation: 'builder' } });
    expect(first.status).toBe(202);
    const second = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'And another', conversation: 'builder' } });
    const busy = await admin('busy', 'alice');
    expect(busy.code).toBe(3);
    expect(busy.out).toEqual([
      expect.stringMatching(new RegExp(`^an agent run runs \\(${first.body.run.id}, the builder's run, since \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\dZ\\)$`)),
      expect.stringMatching(new RegExp(`^an agent run waits \\(${second.body.run.id}, the builder's run, since `)),
    ]);
    expect((await admin('busy', 'bob')).code).toBe(0);
    for (const run of [first.body.run.id, second.body.run.id]) {
      await waitFor(() => (runner.events.some((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run) ? true : undefined));
      expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }] } })).status).toBe(200);
    }
    expect(await admin('busy', 'alice')).toEqual({ code: 0, out: [], err: '' });
  });

  it('a job that runs', async () => {
    const own = await world.records('alice');
    expect(server().jobs.start(own, 'garmin', 'import', 60_000, 'digest').ok).toBe(true);
    await own.saved();
    const busy = await admin('busy', 'alice');
    expect(busy.code).toBe(3);
    expect(busy.out).toEqual([expect.stringMatching(/^a job runs \([0-9a-f-]{36}, until \d{4}-.*Z at the latest\)$/)]);
  });

  it('a sign-in in progress, from the running hub\'s memory, until it ends', async () => {
    const started = await world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    expect(started.status).toBe(202);
    await settled();
    expect(await admin('busy', 'alice')).toMatchObject({ code: 3, out: [expect.stringMatching(/^a sign-in is in progress \(codex, since \d{4}-/)] });
    expect((await world.api('POST', `/api/agents/logins/${started.body.login}/cancel`, { as: 'alice' })).status).toBe(202);
    await settled();
    expect((await admin('busy', 'alice')).code).toBe(0);
  });

  it('a connection in progress and a take that waits, from the running hub\'s memory', async () => {
    expect(server().connects.start(idFor('alice'), 'strava')).toMatchObject({ ok: true });
    server().takes.add('trigger-1', { user: idFor('alice'), entry: 'st_weather', version: 1, lang: 'en' });
    await settled();
    const busy = await admin('busy', 'alice');
    expect(busy.code).toBe(3);
    expect(busy.out).toEqual([expect.stringMatching(/^a connection is in progress \(widget strava, since /), expect.stringMatching(/^a take waits for the workspace's answer \(st_weather, since /)]);
    server().takes.answered(idFor('alice'), { id: 'trigger-1', ok: true, message: '' } as never);
    world.hub.context.server!.connects.workspaceOffline(idFor('alice'));
    await settled();
    expect((await admin('busy', 'alice')).code).toBe(0);
  });

  it('a routine due within the next 2 minutes, when it is switched on and allowed', async () => {
    const fields = { title: 'Morning', prompt: 'Say hello', quiet: false, widget: null, writes: [], wantsWrites: [], proposedRun: null, internet: null };
    const later = server().routines.create(await world.records('alice'), { ...fields, schedule: { kind: 'every', minutes: 5 }, enabled: true, approved: true })!;
    expect((await admin('busy', 'alice')).code).toBe(0);
    server().routines.create(await world.records('alice'), { ...fields, schedule: { kind: 'every', minutes: 1 }, enabled: false, approved: true });
    server().routines.create(await world.records('alice'), { ...fields, schedule: { kind: 'every', minutes: 1 }, enabled: true, approved: false });
    expect((await admin('busy', 'alice')).code).toBe(0);
    const own = await world.records('alice');
    const soon = server().routines.create(own, { ...fields, schedule: { kind: 'every', minutes: 1 }, enabled: true, approved: true })!;
    await own.saved();
    const busy = await admin('busy', 'alice');
    expect(busy).toMatchObject({ code: 3, out: [expect.stringMatching(new RegExp(`^a routine is due at \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\dZ \\(${soon.id}\\)$`))] });
    expect(busy.out.join()).not.toContain(later.id);
    // Never what the person wrote.
    expect(busy.out.join()).not.toMatch(/Morning|hello/);
  });

  it('without a handle: one line for each account that is in use', async () => {
    expect(await admin('busy')).toEqual({ code: 0, out: [], err: '' });
    const own = await world.records('alice');
    server().jobs.start(own, 'garmin', 'import', 60_000, 'digest');
    await own.saved();
    await world.runner('bob');
    expect(server().connects.start(idFor('bob'), 'strava')).toMatchObject({ ok: true });
    await settled();
    const all = await admin('busy');
    expect(all.code).toBe(0);
    expect(all.out).toEqual([expect.stringMatching(/^alice: a job runs \(/), expect.stringMatching(/^bob: a connection is in progress \(widget strava, /)]);
  });

  it('a whole round finds of each account what is asked of it alone', async () => {
    const { accountRecords, jobs, routines, connects } = server();
    for (const text of ['Add a widget', 'And another']) expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'builder' } })).status).toBe(202);
    await world.runner('bob');
    for (const handle of ['alice', 'bob']) {
      const own = await accountRecords.of(idFor(handle));
      expect(jobs.start(own, 'garmin', 'import', 60_000, 'digest').ok).toBe(true);
      expect(connects.start(idFor(handle), 'strava')).toMatchObject({ ok: true });
      await putRecords(own, PROJECT_REQUEST, aProjectRequest({ id: `pr_${handle}`, name: 'shop', status: 'applying', answeredAt: new Date().toISOString() }));
      const fields = { title: 'Morning', prompt: 'Say hello', quiet: false, widget: null, writes: [], wantsWrites: [], proposedRun: null, internet: null, enabled: true, approved: true };
      routines.create(own, { ...fields, schedule: { kind: 'every', minutes: 1 } });
      const waits = routines.create(own, { ...fields, schedule: { kind: 'every', minutes: 600 } })!;
      await patchRecord(own, ROUTINE, waits.id, { waitingSince: new Date().toISOString() });
    }
    world.addUser('carol');
    await settled();
    const now = Date.now();
    const inProgress = readInProgress(world.dataDir);
    const busy = busyRound(now, inProgress, await recordsInUse(accountRecords, now + 2 * 60_000));
    for (const handle of ['alice', 'bob', 'carol']) expect(busy(idFor(handle))).toEqual((await busyNow(accountRecords, world.dataDir, now, idFor(handle)))(idFor(handle)));
    const kinds = (handle: string) => busy(idFor(handle)).map((reason) => reason.replace(/ \(.*| at \d.*| since \d.*/, ''));
    expect(kinds('alice')).toEqual(['a job runs', 'a project is being changed', 'an agent run runs', 'an agent run waits', 'a connection is in progress', 'a routine waits for its turn', 'a routine is due']);
    expect(kinds('bob')).toEqual(['a job runs', 'a project is being changed', 'a connection is in progress', 'a routine waits for its turn', 'a routine is due']);
    expect(busy(idFor('carol'))).toEqual([]);
  });

  it('refuses an account that does not exist, and more than one handle', async () => {
    expect(await admin('busy', 'nobody')).toMatchObject({ code: 1, err: 'Failed: there is no user "nobody"' });
    expect((await admin('busy', 'alice', 'bob')).code).toBe(2);
  });
});

describe('the file of what is in progress', () => {
  it('is the hub\'s own, names its process, and goes when the hub closes', async () => {
    const file = path.join(world.dataDir, BUSY_FILE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid, inProgress: [] });
    expect(server().connects.start(idFor('alice'), 'strava')).toMatchObject({ ok: true });
    await settled();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).inProgress).toEqual([{ user: idFor('alice'), kind: 'connection', what: 'strava', since: expect.any(String) }]);
    await world.close();
    expect(fs.existsSync(file)).toBe(false);
    // For afterEach, which closes the world of each test.
    world = await createWorld();
  });

  it('is not believed when the process that wrote it is gone', async () => {
    expect(server().connects.start(idFor('alice'), 'strava')).toMatchObject({ ok: true });
    await settled();
    expect((await admin('busy', 'alice')).code).toBe(3);
    // As a hub that was killed leaves it: the same file, of a process that ended.
    const file = path.join(world.dataDir, BUSY_FILE);
    const ended = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...content, pid: Number(ended.stdout.trim()) }));
    expect(await admin('busy', 'alice')).toEqual({ code: 0, out: [], err: '' });
  });

  it('the admin CLI as its own process reads it, as `docker exec` runs it beside the hub', async () => {
    expect(server().connects.start(idFor('alice'), 'strava')).toMatchObject({ ok: true });
    await settled();
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'admin.ts');
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, 'busy', 'alice'], { encoding: 'utf8', env: { PATH: process.env.PATH, MODE: 'server', DATA_DIR: world.dataDir } });
    expect(r.status, r.stderr).toBe(3);
    expect(r.stdout).toMatch(/^a connection is in progress \(widget strava, since .*\)\n$/);
  });
});

describe('agents <handle>', () => {
  it('says when the runner last reported, and each agent it reported', async () => {
    const lines = await admin('agents', 'alice');
    expect(lines.code).toBe(0);
    expect(lines.out).toEqual([expect.stringMatching(/^reported \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), 'claude signed-in', 'codex signed-out', 'grok not-installed']);
    expect(await admin('agents', 'bob')).toEqual({ code: 0, out: ['reported never'], err: '' });
    const unknown = { ...REPORT.agents, antigravity: { installed: true, version: '1.5.17', signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH } };
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: unknown } })).status).toBe(200);
    expect((await admin('agents', 'alice')).out.slice(1)).toEqual(['claude signed-in', 'codex signed-out', 'grok not-installed', 'antigravity unknown']);
  });

  it('marks an agent whose chosen time is up, and one that is paused', async () => {
    expect((await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: 1 } })).status).toBe(200);
    expect((await admin('agents', 'alice')).out).toContain('claude signed-in paused');
    expect((await world.api('POST', '/api/agents/claude/resume', { as: 'alice' })).status).toBe(200);
    // A sign-in whose time ended a moment ago, as the hub keeps it.
    await patchRecord(await world.records('alice'), AGENT_ACCESS, 'claude', { signedInUntil: new Date(Date.now() - 1000).toISOString(), counting: true });
    expect((await admin('agents', 'alice')).out).toContain('claude signed-in time-up');
  });

  it('needs exactly one handle of an account', async () => {
    expect((await admin('agents')).code).toBe(2);
    expect((await admin('agents', 'nobody')).code).toBe(1);
  });
});
