// What stands in the bell: each entry comes with the thing it is about, says what that is, and goes with it. What the page
// does with them is in bell.test.ts, and what a phone hears of them in waiting.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { madeRoutine, withAssistant, type Assistant } from '../support/assistant.ts';
import { boardFiles, publish, REPORT } from '../support/board.ts';
import { tempDir } from '../support/folders.ts';
import { sha256 } from '../support/hash.ts';
import { Workspace } from '../support/jobs-world.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import type { Notice, NoticeGroup, NoticeKind, NoticesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, DAY_MS, type World } from '../support/world.ts';

const NOON = '2026-12-10T12:00:00.000Z';
const HOUR_MS = 60 * 60_000;

let world: World;
beforeEach(async () => {
  world = await createWorld({ at: NOON });
  await world.addUsers('alice', 'bob', 'carol');
});
afterEach(closeWorlds);

async function notices(as = 'bob', on = world): Promise<Notice[]> {
  const bell = await on.api<NoticesResponse>('GET', '/api/notices', { as });
  expect(bell.status, bell.text).toBe(200);
  expect(bell.body.waiting).toBe(bell.body.notices.filter(({ group }) => group === 'waiting').length);
  return bell.body.notices;
}
const kinds = async (as = 'bob', on = world) => (await notices(as, on)).map(({ kind }) => kind).sort();
const ofKind = async (kind: NoticeKind, as = 'bob', on = world) => (await notices(as, on)).filter((notice) => notice.kind === kind);
/** The time so long after noon, as it is written. */
const iso = (ms = 0) => new Date(Date.parse(NOON) + ms).toISOString();

describe('what others share', () => {
  /** Alice's tile is shown to a list of hers that Bob is on. */
  async function sharesWithFamily(): Promise<string> {
    await publish(world, 'alice');
    const list = await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } });
    expect((await world.api('PUT', `/api/lists/${list.body.id}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [{ id: list.body.id }], instance: false } })).status).toBe(200);
    return list.body.id;
  }

  it('is news to who sees the tile, without a word of the list that it came through, as long as they see it', async () => {
    const list = await sharesWithFamily();
    const entries = await notices();
    expect(entries).toEqual([
      expect.objectContaining({ key: `share:${idFor('alice')}/notes`, kind: 'share', group: 'new', unread: true, dismissable: true, ref: '@alice/notes', owner: { handle: 'alice', name: 'Alice Example' }, tile: { widget: 'notes', title: 'Notes' } }),
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/Family|list/);
    expect([await kinds('carol'), await ofKind('share', 'alice')]).toEqual([[], []]);
    expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect(await kinds()).toEqual([]);
    expect((await world.api('DELETE', `/api/lists/${list}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect(await kinds()).toEqual([]);
  });

  it('with everyone is news to the accounts that were there; a share that has no time, from before there was one, is none', async () => {
    await sharesWithFamily();
    world.db.exec('UPDATE audience_lists SET shared_at = NULL');
    expect(await kinds()).toEqual([]);
    await world.pass(1000);
    expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    expect(await kinds('carol')).toEqual(['share']);
    await world.pass(HOUR_MS);
    await world.addUser('dora');
    expect(await kinds('dora')).toEqual([]);
  });
});

it('a copy that the builder prepared for others is news once, until it is offered, and only for a tile on the board', async () => {
  await publish(world, 'bob');
  const files = [
    { path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Notes</p></body></html>\n' },
    { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Notes', description: 'Short notes', size: { w: 3, h: 2 } })}\n` },
    { path: 'example.json', content: '{ "text": "Buy milk" }\n' },
  ];
  const prepares = async (widget: string, hash: string) =>
    expect((await world.api('PUT', `/api/workspace/offers/${widget}`, { token: 'bob', body: { commit: 'abc1234', files, problems: [], hash } })).status).toBe(200);
  await world.runner('bob');
  await prepares('notes', 'a'.repeat(64));
  await prepares('gone', 'c'.repeat(64));
  expect(await notices()).toEqual([expect.objectContaining({ key: `copy:notes:${'a'.repeat(16)}`, kind: 'copy-ready', group: 'new', unread: true, dismissable: true, tile: { widget: 'notes', title: 'Notes' } })]);
  expect(await kinds('alice')).toEqual([]);
  const { shown } = (await world.api('GET', '/api/library/prepared/notes', { as: 'bob' })).body;
  expect((await world.api('POST', '/api/library', { as: 'bob', body: { widget: 'notes', consent: '1', shown } })).status).toBe(201);
  expect(await kinds()).toEqual([]);
  // One that is prepared after that is news again.
  await world.pass(HOUR_MS);
  await prepares('notes', 'b'.repeat(64));
  expect((await notices()).map(({ key }) => key)).toEqual([`copy:notes:${'b'.repeat(16)}`]);
});

describe('routines', () => {
  let assistant: Assistant;
  beforeEach(async () => (assistant = await withAssistant(world, 'bob')));
  const proposes = async ({ runToken }: Record<string, any>, title: string): Promise<string> => {
    const made = await world.api('POST', '/api/routines', { token: runToken, body: { title, prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] } } });
    expect(made.status, made.text).toBe(201);
    return made.body.id;
  };

  it('one that an agent proposes waits for a yes, and says whose idea it was; so does one that wants to do more', async () => {
    await publish(world, 'bob');
    const by = async () => ((await ofKind('routine-proposed')) as (Notice & { by: string | null })[]).map((notice) => notice.by);
    const builder = await assistant.asked('build', 'builder');
    const morning = await proposes(builder, 'Morning');
    expect(await notices()).toEqual([expect.objectContaining({ key: `routine:${morning}`, kind: 'routine-proposed', group: 'waiting', dismissable: false, routine: { id: morning, title: 'Morning' }, by: 'builder' })]);
    expect((await notices())[0]).not.toHaveProperty('unread');
    expect((await world.api('PATCH', `/api/routines/${morning}`, { as: 'bob', body: { approved: true } })).status).toBe(200);
    expect(await kinds()).toEqual([]);

    expect((await world.api('PATCH', `/api/routines/${morning}`, { token: builder.runToken, body: { wantsWrites: ['notes'] } })).status).toBe(200);
    expect(await notices()).toEqual([expect.objectContaining({ key: `routine-wants:${morning}`, kind: 'routine-wants', group: 'waiting', dismissable: false, writes: ['notes'], onEvent: false, tell: [] })]);
    expect((await world.api('PATCH', `/api/routines/${morning}`, { as: 'bob', body: { writes: ['notes'], wantsWrites: [] } })).status).toBe(200);
    expect(await kinds()).toEqual([]);
    await assistant.answers(builder, 'Done.');

    const evening = await proposes(await assistant.asked('plan'), 'Evening');
    expect(await by()).toEqual(['assistant']);
    // A run that nobody knows any more.
    world.file('bob').patchRecord('routine', evening, { proposedRun: 'run_long_gone' });
    expect(await by()).toEqual([null]);
  });

  it('one that failed is a problem until it works again', async () => {
    const routine = await madeRoutine(world, 'bob', 'Morning');
    const ends = async (number: number, end: { ok: boolean; text: string; error: { kind: string; message: string } | null }) => {
      expect((await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'bob' })).status).toBe(202);
      const run = await assistant.run(number);
      await world.answer('bob', run.id, true);
      expect((await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'bob', body: { events: [{ type: 'end', commit: null, ...end }] } })).status).toBe(200);
    };
    await ends(0, { ok: false, text: '', error: { kind: 'crash', message: 'It broke.' } });
    expect(await notices()).toEqual([expect.objectContaining({ key: `routine-failed:${routine.id}:${NOON}`, kind: 'routine-failed', group: 'problems', dismissable: true, message: 'It broke.', skipped: null })]);
    await world.pass(HOUR_MS);
    await ends(1, { ok: true, text: 'It works.', error: null });
    expect(await kinds()).toEqual([]);
  });

  it('what one has to tell is news, with the first line of its last answer; one that tells nothing is quiet', async () => {
    const [rain, quiet] = [await madeRoutine(world, 'bob', 'Rain'), await madeRoutine(world, 'bob', 'Quiet')];
    world.file('bob').patchRecord('routine', rain.id, { tell: ['telegram'] });
    await assistant.reports(rain, 'Last month was dry.');
    expect(await kinds()).toEqual(['routine-told']);
    await world.pass(31 * DAY_MS);
    await world.session('bob');
    expect(await kinds()).toEqual([]);
    await assistant.reports(rain, 'Yesterday was dry.');
    await world.pass(HOUR_MS);
    await assistant.reports(rain, '\n  Rain from 15:00 <b>today</b>.\nTake the umbrella.');
    const last = assistant.runs().at(-1)!.run;
    await assistant.reports(quiet, 'Nobody hears this.');
    expect(await notices()).toEqual([
      expect.objectContaining({ key: `told:${last}`, kind: 'routine-told', group: 'new', unread: true, dismissable: true, routine: { id: rain.id, title: 'Rain' }, run: last, excerpt: 'Rain from 15:00 <b>today</b>.' }),
    ]);
  });
});

describe('jobs', () => {
  it('one that is done is news and one that failed a problem, until it is put away or runs again; one that an agent asks for waits a day', async () => {
    const workspace = await Workspace.of(world, 'bob');
    const tile = { widget: 'runs', title: 'Runs' };
    const done = await workspace.starts('sync');
    await workspace.says(done, { done: true, ok: true, message: 'Imported 3 runs.' });
    expect(await notices()).toEqual([expect.objectContaining({ key: `job:${done}`, kind: 'job-done', group: 'new', unread: true, tile, job: 'sync' })]);
    expect((await workspace.asks(done, 'put-away')).status).toBe(200);
    expect(await kinds()).toEqual([]);

    const failed = await workspace.starts('sync');
    await workspace.says(failed, { done: true, ok: false, message: 'No luck.' });
    expect(await notices()).toEqual([expect.objectContaining({ key: `job-failed:${failed}`, kind: 'job-failed', group: 'problems', tile, message: 'No luck.' })]);
    // To put the entry away is not to put the job's result away.
    expect((await world.api('POST', '/api/notices/clear', { as: 'bob', body: { keys: [`job-failed:${failed}`] } })).body.notices).toEqual([]);
    expect(await workspace.run('sync')).toMatchObject({ id: failed, state: 'failed', putAway: false });
    const again = await workspace.starts('sync');
    expect(await kinds()).toEqual([]);
    await workspace.says(again, { done: true, ok: true, message: 'Imported 1 run.' });
    await workspace.asks(again, 'put-away');

    world.file('bob').putRecord('job-request', 'rq', { id: 'rq', run: 'run_x', widget: 'runs', job: 'sync', state: 'waiting', createdAt: NOON, digest: 'd', definition: { command: './sync.mjs', secrets: [], limit: '30m' }, input: null });
    expect(await notices()).toEqual([expect.objectContaining({ key: 'job-request:rq', kind: 'job-request', group: 'waiting', tile, job: 'sync' })]);
    await world.pass(DAY_MS + 1000);
    expect(await kinds()).toEqual([]);
  });

  it('a project, by the name of its package, and a table that the assistant asks for wait for a yes', async () => {
    const file = world.file('bob');
    const request = {
      ...{ id: 'pr', kind: 'add', name: 'garmin_sync', source: 'packages', package: 'garmin-sync', version: '1.0.0', packages: [{ name: 'garmin-sync', version: '1.0.0' }], hosts: [], purpose: 'Counts' },
      ...{ lock: `garmin-sync==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`, lockSha256: 'b'.repeat(64), fromLockSha256: null, status: 'pending', message: null, requestedAt: NOON, answeredAt: null },
    };
    const facts = { table: 'expenses', exists: true, oid: 16401, shape: 'a'.repeat(64) };
    const table = { table: 'expenses', allowed: null, before: null, decidedAt: null, held: null, question: { privileges: ['insert'], facts, at: NOON } };
    // Bob's board, which brings the file of his account with it.
    await publish(world, 'bob');
    await world.runner('bob');
    file.putRecord('project-request', 'pr', request);
    file.putRecord('assistant-table', 'expenses', table);
    expect(await ofKind('project-request')).toEqual([expect.objectContaining({ key: 'project-request:pr', group: 'waiting', name: 'garmin_sync', title: 'garmin-sync', change: 'add' })]);
    expect(await ofKind('table-grant')).toEqual([expect.objectContaining({ group: 'waiting', table: 'expenses' })]);
    file.patchRecord('project-request', 'pr', { status: 'applied' });
    file.patchRecord('assistant-table', 'expenses', { question: null });
    expect(await kinds()).toEqual([]);
  });
});

describe('refreshes', () => {
  const reports = async (todo: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<void> => {
    const status = { ok: false, lastRun: NOON, lastSuccess: null, message: '' };
    const said = await world.api('PUT', '/api/workspace/refresh-status', { token: 'bob', body: { widgets: { todo: { ...status, ...todo }, ...more } } });
    expect(said.status, said.text).toBe(200);
  };
  beforeEach(async () => {
    await publish(world, 'bob');
    await world.runner('bob');
  });

  it('one that lacks a secret or failed is a problem while its tile is there', async () => {
    await reports({ ok: true, missingSecrets: ['WEATHER_KEY'] }, { gone: { ok: false, lastRun: NOON, lastSuccess: null, message: '' } });
    expect(await notices()).toEqual([
      expect.objectContaining({ key: 'refresh:todo:secrets:WEATHER_KEY', kind: 'refresh-failed', group: 'problems', dismissable: true, tile: { widget: 'todo', title: 'Todo' }, failed: false, missingSecrets: ['WEATHER_KEY'] }),
    ]);
    await reports({ ok: true });
    expect(await kinds()).toEqual([]);
  });

  it('those that failed for want of internet are one problem, as long as none of them worked again', async () => {
    const offline = (lastRun: string, lastSuccess: string | null) => ({ ok: false, lastRun, lastSuccess, message: 'No internet connection: no', messageSaid: { code: 'refresh.no_internet', values: { error: 'no' } } });
    const script = (title: string) => JSON.stringify({ version: 1, title, refresh: { command: './refresh.sh', every: '1h' } });
    await publish(world, 'bob', { ...boardFiles(), 'widgets/todo/widget.json': script('Todo'), 'widgets/notes/widget.json': script('Notes') });
    await reports(offline(NOON, iso(-HOUR_MS)), { notes: offline(iso(-60_000), iso(-2 * HOUR_MS)) });
    const [entry, ...others] = await notices();
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ kind: 'no-internet', group: 'problems', at: NOON, tiles: [{ widget: 'notes', title: 'Notes' }, { widget: 'todo', title: 'Todo' }] });
    await reports(offline(iso(60_000), iso(-HOUR_MS)), { notes: offline(iso(60_000), iso(-2 * HOUR_MS)) });
    expect(await notices()).toEqual([expect.objectContaining({ key: entry!.key })]);
    // One that lacks a secret, too, or fails by itself, has an entry of its own.
    await reports({ ...offline(NOON, null), missingSecrets: ['WEATHER_KEY'] }, { notes: { ok: false, lastRun: NOON, lastSuccess: null, message: 'no' } });
    expect(await kinds()).toEqual(['refresh-failed', 'refresh-failed']);
  });

  it('one that fails again and again is one problem, and from the third time says whether a change of the tile came before it', async () => {
    const [good, since] = [iso(-5 * HOUR_MS), iso(-4 * HOUR_MS)];
    const changedAt = async (...times: string[]): Promise<void> => {
      const commits = times.map((at, n) => ({ sha: `abc${n + 1}`, message: 'A change', at, author: 'agent', dataVersion: 1 }));
      expect((await world.api('PUT', '/api/workspace/history', { token: 'bob', body: { head: 'abc1', commits: [], widgets: { todo: commits } } })).status).toBe(200);
    };
    const fails = (times: number | null, lastRun: string) => reports({ lastRun, lastSuccess: good, message: 'no', ...(times === null ? {} : { failing: { times, since } }) });
    const entry = async () => (await ofKind('refresh-failed'))[0]!;
    // The builder committed ten minutes after the first failure what it had changed before it.
    await changedAt(iso(-4 * HOUR_MS + 10 * 60_000), iso(-30 * DAY_MS));
    await fails(2, iso(-HOUR_MS));
    const twice = await entry();
    expect(twice).not.toHaveProperty('changed');
    await fails(3, iso(-60_000));
    expect(await entry()).toMatchObject({ key: twice.key, changed: true });
    // An older runner does not count.
    await fails(null, NOON);
    expect(await entry()).toEqual({ ...twice, at: expect.any(String) });
    // A change before it worked last, one long after it began to fail, and the first version of a tile are none.
    await fails(9, NOON);
    for (const times of [[iso(-6 * HOUR_MS), iso(-30 * DAY_MS)], [iso(-HOUR_MS), iso(-30 * DAY_MS)], [since]]) {
      await changedAt(...times);
      expect(await entry(), times.join()).not.toHaveProperty('changed');
    }
  });
});

describe('the workspace', () => {
  it('an agent has to sign in again from three days before its time is over', async () => {
    const until = async (expiresAt: string) =>
      expect((await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, expiresAt } } } })).status).toBe(200);
    await until(iso(10 * DAY_MS));
    expect(await ofKind('signin')).toEqual([]);
    await until(iso(2 * DAY_MS));
    expect(await ofKind('signin')).toEqual([expect.objectContaining({ key: `signin:claude:${iso(2 * DAY_MS)}`, group: 'waiting', agent: 'claude', expiresAt: iso(2 * DAY_MS), ended: false })]);
    await world.pass(3 * DAY_MS);
    expect(await ofKind('signin')).toEqual([expect.objectContaining({ ended: true })]);
  });

  it('one that is away, with who runs it, and one that has more than it may, are problems', async () => {
    const runner = await world.runner('bob');
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'bob', body: { files: 2, database: 0, limit: 1, over: true } })).status).toBe(200);
    expect(await notices()).toEqual([expect.objectContaining({ kind: 'storage-over', group: 'problems' })]);
    runner.close();
    await waitFor(async () => !(await world.online('bob')));
    expect(await kinds()).toEqual(['storage-over', 'workspace-offline']);
    expect(await ofKind('workspace-offline')).toEqual([expect.objectContaining({ group: 'problems', lastSeen: NOON, mode: 'provisioned' })]);
    world.db.prepare("UPDATE users SET workspace_mode = 'byo' WHERE id = ?").run(idFor('bob'));
    expect(await ofKind('workspace-offline')).toEqual([expect.objectContaining({ mode: 'byo' })]);
  });
});

describe('the person themselves', () => {
  it('the terms wait until they are agreed to, and again when they changed; a mail address until there is one or it is put away; neither for a page account', async () => {
    const [terms, other] = ['# Terms of use\n\nBe kind.\n', '# Terms of use\n\nBe kinder.\n'];
    const file = path.join(await tempDir('tilee-terms-'), 'terms.md');
    fs.writeFileSync(file, terms);
    const mail = await createMailWorld({ env: { REGISTRATION: 'invite', ADMINS: 'ruth', TERMS_FILE: file } });
    await mail.person('ruth');
    await mail.person('quentin', 'quentin@example.org');
    const [hash, otherHash] = [sha256(terms), sha256(other)];
    const agrees = async (as: string, what: string) => expect((await mail.api('POST', '/api/me/terms', { as, body: { terms: what } })).status).toBe(200);
    const mine = async (as: string, group: NoticeGroup = 'waiting') => (await notices(as, mail)).filter((notice) => notice.group === group);

    expect(await mine('ruth')).toEqual(expect.arrayContaining([expect.objectContaining({ key: `terms:${hash}`, kind: 'terms', state: 'new', dismissable: false }), expect.objectContaining({ key: 'address', kind: 'address', dismissable: true })]));
    expect(await mine('ruth')).toHaveLength(2);
    expect(await kinds('quentin', mail)).toEqual(['terms']);
    // Who runs the server sees how many have not agreed yet.
    expect(await mine('ruth', 'admin')).toEqual([expect.objectContaining({ key: `admin-terms:${hash}`, kind: 'admin-terms', count: 2 })]);
    await agrees('quentin', hash);
    expect(await kinds('quentin', mail)).toEqual([]);
    expect(await mine('ruth', 'admin')).toEqual([expect.objectContaining({ count: 1 })]);

    expect((await mail.api('POST', '/api/page-accounts', { as: 'ruth', body: { handle: 'ruthclub', name: 'Ruth club' } })).status).toBe(201);
    expect((await mail.api('POST', '/api/session/act-as', { as: 'ruth', body: { handle: 'ruthclub' } })).status).toBe(200);
    expect(await mine('ruth')).toEqual([]);
    expect((await mail.api('DELETE', '/api/session/act-as', { as: 'ruth' })).status).toBe(200);
    expect((await mail.api('POST', '/api/notices/dismiss', { as: 'ruth', body: { key: 'address' } })).status).toBe(200);
    expect((await mine('ruth')).map(({ kind }) => kind)).toEqual(['terms']);

    await mail.restart(() => fs.writeFileSync(file, other));
    expect(await mine('quentin')).toEqual([expect.objectContaining({ key: `terms:${otherHash}`, state: 'changed' })]);
  });
});

it('a workspace that somebody has to remove by hand is for the administrators alone, and stays until it is gone', async () => {
  const on = await createWorld({ at: NOON, env: { ADMINS: 'alice' } });
  await on.addUsers('alice', 'bob');
  const removals = (as: string) => ofKind('admin-removal', as, on);
  on.db.prepare("INSERT INTO workspace_removals (handle, deleted_at, until, reason, since) VALUES ('gone', ?, ?, 'the provisioner did not answer', ?)").run(iso(-DAY_MS), iso(DAY_MS), NOON);
  expect(await removals('alice')).toEqual([expect.objectContaining({ key: 'admin-removal:gone', group: 'admin', handle: 'gone', dismissable: false })]);
  expect(await removals('bob')).toEqual([]);
  const cleared = await on.api<NoticesResponse>('POST', '/api/notices/clear', { as: 'alice', body: { keys: ['admin-removal:gone'] } });
  expect(cleared.body.notices.map(({ key }) => key)).toContain('admin-removal:gone');
});
