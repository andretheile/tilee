// The notices panel, the hub's part: the list computed from the records (each kind appears with its
// record and goes with it), what an account saw and dismissed (a problem until it happens again, the
// page's own problems kept and capped, Clear all), the 30 days of New entries, the
// administrator's group for administrators alone, the keys of another account refused, the session
// alone, the terms and the mail address as the person's own and never while acting for a page
// account, and the `notices` event where a record changes. A newer version of a tile is tested in
// tile-updates, the gallery's proposals and account in gallery-proposals.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { LIBRARY_CONSENT_VERSION, NOTICE_PAGE_KEEP, type Notice, type NoticesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { createMailWorld } from './mail-world.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
const DAY = 24 * 60 * 60 * 1000;
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, jobSweepMs: 0, config: { admins: ['alice'] } });
  for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
});
afterEach(() => world.close());

const db = () => world.hub.context.server!.db;
const run = (sql: string, ...args: (string | number | null)[]) => db().prepare(sql).run(...args);

async function notices(as = 'bob'): Promise<Notice[]> {
  const res = await world.api<NoticesResponse>('GET', '/api/notices', { as });
  expect(res.status, res.text).toBe(200);
  return res.body.notices;
}
const kinds = async (as = 'bob') => (await notices(as)).map((n) => n.kind).sort();
const byKind = async (kind: string, as = 'bob') => (await notices(as)).filter((n) => n.kind === kind);

async function upload(handle: string, files: Record<string, string> = boardFiles()): Promise<void> {
  for (const view of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

/** alice makes a list with bob on it and shares her tile `notes` with it. */
async function shareNotes(): Promise<string> {
  await upload('alice');
  const list = await world.api<{ id: string }>('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } });
  expect(list.status).toBe(201);
  expect((await world.api('PUT', `/api/lists/${list.body.id}/members/bob`, { as: 'alice' })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [{ id: list.body.id }], instance: false } })).status).toBe(200);
  return list.body.id;
}

describe('the list', () => {
  it('is empty for an account with nothing going on, and only a session reads it', async () => {
    expect(await notices()).toEqual([]);
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'bob' })).body.waiting).toBe(0);
    const token = await world.api('GET', '/api/notices', { token: 'bob' });
    expect(token.status).toBe(403);
    expect((await world.api('GET', '/api/notices')).status).toBe(401);
  });

  it('a tile shared with the account is New, unread and dismissable, and goes with its record; the list it came through is not told', async () => {
    const list = await shareNotes();
    const entries = await notices();
    const share = entries.find((n) => n.kind === 'share')!;
    expect(share).toMatchObject({ key: `share:${idFor('alice')}/notes`, group: 'new', unread: true, dismissable: true, ref: '@alice/notes', owner: { handle: 'alice', name: 'Alice Example' }, tile: { widget: 'notes', title: 'Notes' } });
    // Neither the list's name nor that there is one.
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toMatch(/Family|list/);
    // Nobody else hears of it, and the owner neither.
    expect(await kinds('carol')).toEqual([]);
    expect((await kinds('alice')).includes('share')).toBe(false);
    // The share ends: the entry goes, and that bob is still on the list, or leaves it, says nothing.
    expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect(await kinds()).toEqual([]);
    expect((await world.api('DELETE', `/api/lists/${list}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect(await kinds()).toEqual([]);
  });

  it('a copy the builder prepared for others is New once per copy, until it is offered, for a tile on the board only', async () => {
    await upload('bob');
    const page = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Notes</p></body></html>\n';
    const copy = [
      { path: 'index.html', content: page },
      { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Notes', description: 'Short notes', size: { w: 3, h: 2 } })}\n` },
      { path: 'example.json', content: '{ "text": "Buy milk" }\n' },
    ];
    const prepare = async (widget: string, hash: string) =>
      expect((await world.api('PUT', `/api/workspace/offers/${widget}`, { token: 'bob', body: { commit: 'abc1234', files: copy, problems: [], hash } })).status).toBe(200);
    await prepare('notes', 'a'.repeat(64));
    // A folder of offers/ for a tile that is not on the board tells nothing.
    await prepare('gone', 'c'.repeat(64));
    expect(await byKind('copy-ready')).toMatchObject([{ key: `copy:notes:${'a'.repeat(16)}`, group: 'new', unread: true, dismissable: true, tile: { widget: 'notes', title: 'Notes' } }]);
    expect(await byKind('copy-ready', 'alice')).toEqual([]);
    // Offered: it is no news any more.
    const shown = await world.api<{ shown: string }>('GET', '/api/library/prepared/notes', { as: 'bob' });
    expect(shown.status, shown.text).toBe(200);
    const offered = await world.api('POST', '/api/library', { as: 'bob', body: { widget: 'notes', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(offered.status, offered.text).toBe(201);
    expect(await byKind('copy-ready')).toEqual([]);
    // The builder changes the copy afterwards: that one is news again, under its own key.
    run("UPDATE library_versions SET offered_at = ?", iso(-60_000));
    await prepare('notes', 'b'.repeat(64));
    expect((await byKind('copy-ready')).map((n) => n.key)).toEqual([`copy:notes:${'b'.repeat(16)}`]);
  });

  it('a share from before shares kept a time is no news, and one with everyone is news only to accounts older than it', async () => {
    await shareNotes();
    run('UPDATE audience_lists SET shared_at = NULL');
    expect(await kinds()).toEqual([]);
    expect((await world.api('PUT', '/api/shares/notes', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    expect((await byKind('share', 'carol')).map((n) => n.key)).toEqual([`share:${idFor('alice')}/notes`]);
    // An account made after the share does not count it as news.
    world.addUser('dora');
    run(`UPDATE users SET created_at = ? WHERE id = '${idFor('dora')}'`, iso(DAY));
    expect(await byKind('share', 'dora')).toEqual([]);
  });

  it('routines: a proposal and a question for more wait, a run that failed is a problem; each goes with its record', async () => {
    const insert = (id: string, approved: number, extra = '') =>
      run(
        `INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved, wants_writes, last_run) VALUES (?, '${idFor('bob')}', ?, 'p', '{"kind":"daily","times":["07:00"]}', 1, 0, ?, ?, ?, ?)`,
        id,
        `Routine ${id}`,
        iso(),
        approved,
        extra === 'wants' ? '["notes"]' : '[]',
        extra === 'failed' ? JSON.stringify({ at: '2026-12-01T07:00:00.000Z', ok: false, run: 'run_1', message: 'It broke.' }) : null,
      );
    insert('rt_proposed00000', 0);
    insert('rt_wants00000000', 1, 'wants');
    insert('rt_failed0000000', 1, 'failed');
    let entries = await notices();
    expect(entries.filter((n) => n.group === 'waiting').map((n) => n.key).sort()).toEqual(['routine-wants:rt_wants00000000', 'routine:rt_proposed00000']);
    // The number of what waits, the one on the bell, on the icon and in every notification.
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'bob' })).body.waiting).toBe(2);
    expect(await world.hub.context.server!.notices.waiting(world.hub.context, idFor('bob'), false)).toBe(2);
    // Who proposed it: nobody known without its run; the builder's run, or the assistant's (a tile chat's too).
    expect(entries.find((n) => n.kind === 'routine-proposed')).toMatchObject({ by: null });
    const proposedIn = async (conversation: string) => {
      run('DELETE FROM chat_runs WHERE id = ?', 'run_proposing');
      run(`INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation) VALUES ('run_proposing', '${idFor('bob')}', 'done', 'claude', 'm_p', 's', 0, ?, ?)`, iso(), conversation);
      run("UPDATE routines SET proposed_run = 'run_proposing' WHERE id = 'rt_proposed00000'");
      return (await notices()).find((n) => n.kind === 'routine-proposed');
    };
    expect(await proposedIn('builder')).toMatchObject({ by: 'builder' });
    expect(await proposedIn('assistant')).toMatchObject({ by: 'assistant' });
    expect(await proposedIn('assistant:weather')).toMatchObject({ by: 'assistant' });
    entries = await notices();
    expect(entries.find((n) => n.kind === 'routine-wants')).toMatchObject({ writes: ['notes'], onEvent: false, tell: [], dismissable: false });
    expect(entries.find((n) => n.kind === 'routine-failed')).toMatchObject({ group: 'problems', key: 'routine-failed:rt_failed0000000:2026-12-01T07:00:00.000Z', message: 'It broke.', skipped: null });
    expect(entries.every((n) => n.unread === undefined)).toBe(true);
    run("UPDATE routines SET approved = 1 WHERE id = 'rt_proposed00000'");
    run("UPDATE routines SET wants_writes = '[]' WHERE id = 'rt_wants00000000'");
    run(`UPDATE routines SET last_run = '{"at":"2026-12-02T07:00:00.000Z","ok":true,"run":"run_2"}' WHERE id = 'rt_failed0000000'`);
    expect(await kinds()).toEqual([]);
  });

  it('a routine that tells its results: the first line of its newest answer is New; one that tells nothing or ran in no chat is not', async () => {
    const routine = (id: string, tell: string) =>
      run(`INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved, tell) VALUES (?, '${idFor('bob')}', ?, 'p', '{}', 1, 0, ?, 1, ?)`, id, `Routine ${id}`, iso(), tell);
    const answer = (id: string, routineId: string, text: string, at: string) => {
      run(`INSERT INTO chat_messages (id, user_id, role, text, at, conversation) VALUES (?, '${idFor('bob')}', 'user', 'go', ?, 'assistant')`, `m_${id}`, at);
      run(`INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, ended_at, conversation, origin, routine_id) VALUES (?, '${idFor('bob')}', 'done', 'claude', ?, 's', 0, ?, ?, 'assistant', 'routine', ?)`, id, `m_${id}`, at, at, routineId);
      run(`INSERT INTO chat_messages (id, user_id, role, text, at, conversation, run) VALUES (?, '${idFor('bob')}', 'agent', ?, ?, 'assistant', ?)`, `a_${id}`, text, at, id);
    };
    routine('rt_told000000000', '["telegram"]');
    routine('rt_quiet00000000', '[]');
    answer('run_old', 'rt_told000000000', 'Yesterday was dry.', iso(-DAY));
    answer('run_new', 'rt_told000000000', '\n  Rain from 15:00 <b>today</b>.\nTake the umbrella.', iso(-60_000));
    answer('run_quiet', 'rt_quiet00000000', 'Nobody hears this.', iso(-60_000));
    expect(await byKind('routine-told')).toEqual([
      expect.objectContaining({ key: 'told:run_new', group: 'new', unread: true, dismissable: true, routine: { id: 'rt_told000000000', title: 'Routine rt_told000000000' }, run: 'run_new', excerpt: 'Rain from 15:00 <b>today</b>.' }),
    ]);
    // Older than the days New entries are listed: gone.
    run("UPDATE chat_runs SET ended_at = ? WHERE id = 'run_new'", iso(-31 * DAY));
    run("UPDATE chat_runs SET ended_at = ? WHERE id = 'run_old'", iso(-31 * DAY));
    expect(await byKind('routine-told')).toEqual([]);
  });

  it('jobs: a finished run is New, a failed one a problem, a request waits; putting away, a newer run and 24 hours end them', async () => {
    const job = (id: string, state: string, startedAt: string) =>
      run(`INSERT INTO jobs (id, user_id, widget, job, state, message, started_at, ended_at, limit_ms) VALUES (?, '${idFor('bob')}', 'todo', ?, ?, 'Done or not.', ?, ?, 60000)`, id, `job-${id}`, state, startedAt, startedAt);
    job('a', 'done', iso(-60_000));
    job('b', 'failed', iso(-60_000));
    run(`INSERT INTO job_requests (id, user_id, run_id, widget, job, state, created_at, digest, definition) VALUES ('rq', '${idFor('bob')}', 'run_x', 'todo', 'sync', 'waiting', ?, 'd', '{}')`, iso(-60_000));
    const entries = await notices();
    expect(entries.find((n) => n.kind === 'job-done')).toMatchObject({ key: 'job:a', group: 'new', unread: true, tile: { widget: 'todo', title: null } });
    expect(entries.find((n) => n.kind === 'job-failed')).toMatchObject({ key: 'job-failed:b', group: 'problems', message: 'Done or not.' });
    expect(entries.find((n) => n.kind === 'job-request')).toMatchObject({ key: 'job-request:rq', group: 'waiting' });
    run("UPDATE jobs SET put_away_at = ? WHERE id = 'a'", iso());
    // A newer run of the failed job ends its problem.
    run(`INSERT INTO jobs (id, user_id, widget, job, state, started_at, limit_ms) VALUES ('c', '${idFor('bob')}', 'todo', 'job-b', 'running', ?, 60000)`, iso());
    run("UPDATE job_requests SET created_at = ? WHERE id = 'rq'", iso(-DAY - 1000));
    expect(await kinds()).toEqual([]);
  });

  it('a project of packages, a table the assistant asks for and a tile that must run at home wait', async () => {
    run(`INSERT INTO project_requests (id, user_id, kind, name, source, lock_sha256, body, status, requested_at) VALUES ('pr', '${idFor('bob')}', 'add', 'garmin_sync', 'packages', 'x', '{\"package\":\"garmin-sync\"}', 'pending', ?)`, Date.now());
    run(`INSERT INTO assistant_db_grants (user_id, table_name, wants, requested_at) VALUES ('${idFor('bob')}', 'expenses', '[\"insert\"]', ?)`, iso());
    const entries = await notices();
    // Named for a person by its main package, never by the workspace's name for it.
    expect(entries.find((n) => n.kind === 'project-request')).toMatchObject({ key: 'project-request:pr', group: 'waiting', name: 'garmin_sync', title: 'garmin-sync', change: 'add' });
    expect(entries.find((n) => n.kind === 'table-grant')).toMatchObject({ group: 'waiting', table: 'expenses' });
    run("UPDATE project_requests SET status = 'applied'");
    run("UPDATE assistant_db_grants SET wants = NULL");
    expect(await kinds()).toEqual([]);
  });

  it('a refresh that failed or lacked a secret is a problem while the draft has the script', async () => {
    await upload('bob');
    const status = (ok: boolean, missing: string[] = []) => JSON.stringify({ ok, lastRun: '2026-12-01T07:00:00.000Z', lastSuccess: null, nextRun: null, message: '', ...(missing.length ? { missingSecrets: missing } : {}) });
    run(`INSERT INTO refresh_status (user_id, widget, status) VALUES ('${idFor('bob')}', 'todo', ?)`, status(true, ['WEATHER_KEY']));
    run(`INSERT INTO refresh_status (user_id, widget, status) VALUES ('${idFor('bob')}', 'gone', ?)`, status(false));
    expect(await byKind('refresh-failed')).toMatchObject([{ key: 'refresh:todo:secrets:WEATHER_KEY', group: 'problems', dismissable: true, tile: { widget: 'todo', title: 'Todo' }, failed: false, missingSecrets: ['WEATHER_KEY'] }]);
    run("UPDATE refresh_status SET status = ? WHERE widget = 'todo'", status(true));
    expect(await byKind('refresh-failed')).toEqual([]);
  });

  it('a refresh that fails run after run is one entry for the outage, and says whether it began with a change of the tile, from one reading of the history and only once a repair is offered', async () => {
    const files = boardFiles();
    await upload('bob', files);
    const every = (JSON.parse(files['widgets/todo/widget.json']!) as { refresh: { every: string } }).refresh.every;
    expect(every).toMatch(/m$/);
    const good = iso(-5 * 3600_000);
    const since = iso(-4 * 3600_000);
    const commit = (sha: string, at: string) => ({ sha, message: 'A change', at, author: 'agent', dataVersion: 1 });
    const history = async (...times: string[]) =>
      expect((await world.api('PUT', '/api/workspace/history', { token: 'bob', body: { head: 'abc1', commits: [], widgets: { todo: times.map((at, i) => commit(`abc${i + 1}`, at)) } } })).status).toBe(200);
    const report = async (times: number | null, lastRun: string) => {
      const failing = times === null ? {} : { failing: { times, since } };
      const res = await world.api('PUT', '/api/workspace/refresh-status', { token: 'bob', body: { widgets: { todo: { ok: false, lastRun, lastSuccess: good, message: 'no', ...failing } } } });
      expect(res.status, res.text).toBe(200);
    };
    const reads = vi.spyOn(world.hub.context.server!.records, 'historyBytes');
    // The builder committed ten minutes after the first failure what it had changed before it.
    await history(iso(-4 * 3600_000 + 10 * 60_000), iso(-30 * DAY));
    reads.mockClear();
    await report(2, iso(-3600_000));
    const [two] = await byKind('refresh-failed');
    expect(two).not.toHaveProperty('changed');
    expect(reads).not.toHaveBeenCalled();
    await report(3, iso(-60_000));
    const [three] = await byKind('refresh-failed');
    expect(three).toMatchObject({ key: two!.key, changed: true });
    expect(reads).toHaveBeenCalledTimes(1);
    // What waits for the person is counted without it.
    await world.hub.context.server!.notices.waiting(world.hub.context, idFor('bob'), false);
    expect(reads).toHaveBeenCalledTimes(1);
    // An older runner sends no count: the entry as it was.
    await report(null, iso());
    expect((await byKind('refresh-failed'))[0]).toEqual({ ...two, at: expect.any(String) });
    // A change before the last success, one long after the failing began, and a tile's only version are none.
    await report(9, iso());
    for (const times of [[iso(-6 * 3600_000), iso(-30 * DAY)], [iso(-3600_000), iso(-30 * DAY)], [since]]) {
      await history(...times);
      expect((await byKind('refresh-failed'))[0], times.join()).not.toHaveProperty('changed');
    }
  });

  it('the agent sign-in waits from three days before it ends; an offline workspace and one over its allowance are problems, the offline one saying who made the workspace', async () => {
    const report = (expiresAt: string) => ({ agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, expiresAt } } });
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: report(iso(10 * DAY)) })).status).toBe(200);
    expect(await byKind('signin')).toEqual([]);
    const soon = iso(2 * DAY);
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'bob', body: report(soon) })).status).toBe(200);
    expect(await byKind('signin')).toMatchObject([{ key: `signin:claude:${soon}`, group: 'waiting', agent: 'claude', expiresAt: soon, ended: false }]);
    run(`INSERT INTO workspace_state (user_id, last_seen_at) VALUES ('${idFor('bob')}', '2026-12-01T07:00:00.000Z') ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`);
    world.hub.context.server!.usage.set(idFor('bob'), { files: 2, database: 0, limit: 1, over: true });
    const problems = (await notices()).filter((n) => n.group === 'problems');
    expect(problems.map((n) => n.kind).sort()).toEqual(['storage-over', 'workspace-offline']);
    expect(problems.find((n) => n.kind === 'workspace-offline')).toMatchObject({ lastSeen: '2026-12-01T07:00:00.000Z', mode: 'provisioned' });
    run(`UPDATE users SET workspace_mode = 'byo' WHERE id = '${idFor('bob')}'`);
    expect(await byKind('workspace-offline')).toMatchObject([{ group: 'problems', lastSeen: '2026-12-01T07:00:00.000Z', mode: 'byo' }]);
  });
});

describe('the person\'s own', () => {
  it('the terms wait until accepted and again when they changed, the mail address until there is one or it is dismissed; neither while acting for a page account; the administrators count who has not accepted', async () => {
    const file = path.join(await tempDir('hub-notices-terms-'), 'terms.md');
    fs.writeFileSync(file, '# Terms of use\n\nBe kind.\n');
    const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const w = await createMailWorld({ config: { registration: 'invite', pages: true, admins: ['root'], termsFile: file } });
    try {
      await w.person('root');
      await w.person('quentin', 'quentin@example.org');
      w.session('root');
      w.session('quentin');
      const list = async (as: string) => {
        const res = await w.api<NoticesResponse>('GET', '/api/notices', { as });
        expect(res.status, res.text).toBe(200);
        return res.body.notices;
      };
      const root = await list('root');
      const waiting = root.filter((n) => n.group === 'waiting');
      expect(waiting).toHaveLength(2);
      expect(waiting.find((n) => n.kind === 'terms')).toMatchObject({ key: `terms:${hash}`, state: 'new', dismissable: false });
      expect(waiting.find((n) => n.kind === 'address')).toMatchObject({ key: 'address', dismissable: true });
      expect(root.find((n) => n.kind === 'admin-terms')).toMatchObject({ key: `admin-terms:${hash}`, group: 'admin', count: 2 });
      expect((await list('quentin')).map((n) => n.kind)).toEqual(['terms']);

      expect((await w.api('POST', '/api/me/terms', { as: 'quentin', body: { terms: hash } })).status).toBe(200);
      expect(await list('quentin')).toEqual([]);
      expect((await list('root')).find((n) => n.kind === 'admin-terms')).toMatchObject({ count: 1 });
      // The text changed since: it waits again, as changed.
      w.hub.context.server!.db.prepare(`UPDATE users SET terms_hash = 'an-older-text' WHERE id = '${idFor('quentin')}'`).run();
      expect(await list('quentin')).toMatchObject([{ key: `terms:${hash}`, state: 'changed' }]);

      // Acting for a page account, neither the terms nor the address are listed: they are the person's.
      expect((await w.api('POST', '/api/page-accounts', { as: 'root', body: { handle: 'rootclub', name: 'Root club' } })).status).toBe(201);
      expect((await w.api('POST', '/api/session/act-as', { as: 'root', body: { handle: 'rootclub' } })).status).toBe(200);
      expect((await list('root')).filter((n) => n.kind === 'terms' || n.kind === 'address')).toEqual([]);
      expect((await w.api('DELETE', '/api/session/act-as', { as: 'root' })).status).toBe(200);

      // The address nudge can be dismissed; an address ends it too.
      expect((await w.api('POST', '/api/notices/dismiss', { as: 'root', body: { key: 'address' } })).status).toBe(200);
      expect((await list('root')).some((n) => n.kind === 'address')).toBe(false);
      w.hub.context.server!.db.prepare(`DELETE FROM notice_seen WHERE user_id = '${idFor('root')}'`).run();
      expect((await list('root')).some((n) => n.kind === 'address')).toBe(true);
      expect(w.hub.context.server!.accounts.setAddress(idFor('root'), parseAddress('root@example.org')!)).toMatchObject({ ok: true });
      expect((await list('root')).some((n) => n.kind === 'address')).toBe(false);
    } finally {
      await w.close();
    }
  });
});

describe('the cost', () => {
  it('the list of an account with nothing going on takes a known number of statements', async () => {
    const server = world.hub.context.server!;
    const prepare = server.db.prepare.bind(server.db);
    const texts: string[] = [];
    server.db.prepare = ((sql: string) => {
      texts.push(sql);
      return prepare(sql);
    }) as typeof server.db.prepare;
    try {
      const asker = { account: idFor('bob'), person: idFor('bob'), admin: false };
      server.notices.shown(idFor('bob'), await server.notices.entries(world.hub.context, asker));
    } finally {
      server.db.prepare = prepare;
    }
    // 30 at the time of writing (the account's look-up for the contents proposed for its tiles, which are in its data.sqlite, the one for rules of what must fit that cannot be checked, the two of the questions about a tile and the one of those a routine prepared, the prepared copies' one, the one for instructions for the assistant that the hub switched off, the one for values proposed for a project's setting, and the one for somebody who wants to show it notes): the bound keeps it from growing unnoticed.
    expect(texts.length, texts.join('\n')).toBeLessThanOrEqual(30);
  });
});

describe('seen and dismissed', () => {
  it('seen keys are read, dismissed ones stay away, Waiting cannot be dismissed, and another account\'s keys are refused', async () => {
    await shareNotes();
    run(`INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved) VALUES ('rt_proposed00000', '${idFor('bob')}', 'Weather keeper', 'p', '{}', 1, 0, ?, 0)`, iso());
    const seen = await world.api<NoticesResponse>('POST', '/api/notices/seen', { as: 'bob', body: { keys: [`share:${idFor('alice')}/notes`, 'routine:rt_proposed00000', `share:${idFor('alice')}/elsewhere`] } });
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body.notices.find((n) => n.kind === 'share')?.unread).toBe(false);
    // Only the New key is stored; a Waiting one and one that is no entry are left out.
    expect(db().prepare(`SELECT key FROM notice_seen WHERE user_id = '${idFor('bob')}' ORDER BY key`).all().map((r) => r.key)).toEqual([`share:${idFor('alice')}/notes`]);

    expect((await world.api('POST', '/api/notices/dismiss', { as: 'bob', body: { key: 'routine:rt_proposed00000' } })).body.error.code).toBe('not_dismissable');
    expect((await world.api('POST', '/api/notices/dismiss', { as: 'bob', body: { key: `share:${idFor('alice')}/elsewhere` } })).status).toBe(404);
    // carol cannot dismiss or mark bob's entry: it is not one of hers.
    expect((await world.api('POST', '/api/notices/dismiss', { as: 'carol', body: { key: `share:${idFor('alice')}/notes` } })).status).toBe(404);
    expect((await world.api('POST', '/api/notices/seen', { as: 'carol', body: { keys: [`share:${idFor('alice')}/notes`] } })).status).toBe(200);
    expect(db().prepare(`SELECT COUNT(*) AS n FROM notice_seen WHERE user_id = '${idFor('carol')}'`).get()).toEqual({ n: 0 });

    const dismissed = await world.api<NoticesResponse>('POST', '/api/notices/dismiss', { as: 'bob', body: { key: `share:${idFor('alice')}/notes` } });
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.notices.map((n) => n.kind).sort()).toEqual(['routine-proposed']);
    expect((await kinds()).includes('share')).toBe(false);
    // Twice is once.
    expect((await world.api('POST', '/api/notices/dismiss', { as: 'bob', body: { key: `share:${idFor('alice')}/notes` } })).status).toBe(200);
  });

  it('refuses bodies that are not what it takes', async () => {
    for (const body of [{}, { keys: 'x' }, { keys: [''] }, { keys: ['x'.repeat(201)] }, { keys: Array.from({ length: 201 }, (_, i) => `k${i}`) }, { keys: [], more: 1 }]) {
      expect((await world.api('POST', '/api/notices/seen', { as: 'bob', body })).status).toBe(400);
    }
    expect((await world.api('POST', '/api/notices/dismiss', { as: 'bob', body: { keys: ['x'] } })).status).toBe(400);
    for (const body of [{}, { key: 'x' }, { keys: ['x'.repeat(201)] }, { keys: Array.from({ length: 201 }, (_, i) => `k${i}`) }]) {
      expect((await world.api('POST', '/api/notices/clear', { as: 'bob', body })).status).toBe(400);
    }
    expect((await world.api('POST', '/api/notices/clear', { token: 'bob', body: { keys: [] } })).status).toBe(403);
    expect((await world.api('POST', '/api/notices/seen', { token: 'bob', body: { keys: [] } })).status).toBe(403);
  });

  it('New entries are listed 30 days; rows of entries listed no more go 30 days after they were written, at the next mark', async () => {
    await shareNotes();
    expect((await world.api('POST', '/api/notices/seen', { as: 'bob', body: { keys: [`share:${idFor('alice')}/notes`] } })).status).toBe(200);
    run('UPDATE audience_lists SET shared_at = ?', iso(-31 * DAY));
    run('UPDATE list_members SET added_at = ?', iso(-31 * DAY));
    expect(await notices()).toEqual([]);
    run(`UPDATE notice_seen SET seen_at = ? WHERE user_id = '${idFor('bob')}'`, iso(-31 * DAY));
    // A dismissed entry still listed keeps its row, however old.
    run(`INSERT INTO notice_seen (user_id, key, dismissed_at) VALUES ('${idFor('bob')}', 'update:todo:en_x:v2', ?)`, iso(-40 * DAY));
    expect((await world.api('POST', '/api/notices/seen', { as: 'bob', body: { keys: [] } })).status).toBe(200);
    expect(db().prepare(`SELECT key FROM notice_seen WHERE user_id = '${idFor('bob')}'`).all().map((r) => r.key)).toEqual([]);
  });

  it('a problem put away stays away until it happens again: a new failed run, a new time offline, a refresh that fails again after it worked, over the allowance again', async () => {
    await upload('bob');
    const dismiss = async (key: string) => {
      const res = await world.api<NoticesResponse>('POST', '/api/notices/dismiss', { as: 'bob', body: { key } });
      expect(res.status, res.text).toBe(200);
      return res.body.notices;
    };
    const failed = (at: string) => JSON.stringify({ at, ok: false, run: 'run_1', message: 'It broke.' });
    run(`INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved, last_run) VALUES ('rt_failed0000000', '${idFor('bob')}', 'R', 'p', '{}', 1, 0, ?, 1, ?)`, iso(), failed('2026-12-01T07:00:00.000Z'));
    const status = (lastRun: string, lastSuccess: string | null = null) => JSON.stringify({ ok: false, lastRun, lastSuccess, nextRun: null, message: 'boom' });
    run(`INSERT INTO refresh_status (user_id, widget, status) VALUES ('${idFor('bob')}', 'todo', ?)`, status('2026-12-01T07:00:00.000Z'));
    run(`INSERT INTO workspace_state (user_id, last_seen_at) VALUES ('${idFor('bob')}', '2026-12-01T07:00:00.000Z') ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`);
    const usage = (over: boolean) => world.api('PUT', '/api/workspace/usage', { token: 'bob', body: { files: over ? 2 : 0, database: 0, limit: 1, over } });
    expect((await usage(true)).status).toBe(200);
    const problems = (await notices()).filter((n) => n.group === 'problems');
    expect(problems.map((n) => n.key).sort()).toEqual(['refresh:todo:since:', 'routine-failed:rt_failed0000000:2026-12-01T07:00:00.000Z', 'storage-over', 'workspace-offline:2026-12-01T07:00:00.000Z']);
    expect(problems.every((n) => n.dismissable)).toBe(true);
    for (const { key } of problems) await dismiss(key);
    expect(await notices()).toEqual([]);

    // A refresh that fails run after run is the same problem: it stays away.
    run("UPDATE refresh_status SET status = ? WHERE widget = 'todo'", status('2026-12-01T07:15:00.000Z'));
    expect(await notices()).toEqual([]);
    // Each happens again: each shows again (the refresh worked once in between).
    run("UPDATE routines SET last_run = ? WHERE id = 'rt_failed0000000'", failed('2026-12-02T07:00:00.000Z'));
    run("UPDATE refresh_status SET status = ? WHERE widget = 'todo'", status('2026-12-02T07:00:00.000Z', '2026-12-01T19:00:00.000Z'));
    run(`UPDATE workspace_state SET last_seen_at = '2026-12-02T07:00:00.000Z' WHERE user_id = '${idFor('bob')}'`);
    expect((await notices()).map((n) => n.key).sort()).toEqual(['refresh:todo:since:2026-12-01T19:00:00.000Z', 'routine-failed:rt_failed0000000:2026-12-02T07:00:00.000Z', 'workspace-offline:2026-12-02T07:00:00.000Z']);
    // Over the allowance has no time of its own: its dismissal ends when it ends, and being over again shows it.
    expect((await usage(false)).status).toBe(200);
    expect(db().prepare(`SELECT key FROM notice_seen WHERE user_id = '${idFor('bob')}' AND key = 'storage-over'`).all()).toEqual([]);
    expect((await usage(true)).status).toBe(200);
    expect((await byKind('storage-over')).map((n) => n.key)).toEqual(['storage-over']);
  });

  it('Clear all puts away the New entries and the problems among the keys it is given, and the page\'s own; what waits, the administrator\'s and what it was not given stay', async () => {
    await shareNotes();
    run(`INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved) VALUES ('rt_proposed00000', '${idFor('bob')}', 'Weather keeper', 'p', '{}', 1, 0, ?, 0)`, iso());
    run(`INSERT INTO jobs (id, user_id, widget, job, state, message, started_at, ended_at, limit_ms) VALUES ('b', '${idFor('bob')}', 'todo', 'sync', 'failed', 'No.', ?, ?, 60000)`, iso(-60_000), iso(-60_000));
    world.hub.context.server!.accounts.addWorkspaceRemoval({ handle: 'gone', deletedAt: iso(-DAY), until: iso(DAY), reason: 'r' });
    const before = await notices();
    expect(before.map((n) => n.key).sort()).toEqual(['job-failed:b', 'routine:rt_proposed00000', `share:${idFor('alice')}/notes`]);
    const keys = [`share:${idFor('alice')}/notes`, 'job-failed:b', 'routine:rt_proposed00000', `share:${idFor('alice')}/elsewhere`, 'page:problem:abc', 'page:error:def'];
    const res = await world.api<NoticesResponse>('POST', '/api/notices/clear', { as: 'bob', body: { keys } });
    expect(res.status, res.text).toBe(200);
    expect(res.body.notices.map((n) => n.kind).sort()).toEqual(['routine-proposed']);
    expect(res.body.pageDismissed).toEqual(['page:error:def', 'page:problem:abc']);
    // The job's result stays on its tile: putting the entry away is not putting the result away.
    expect(db().prepare("SELECT put_away_at FROM jobs WHERE id = 'b'").get()).toEqual({ put_away_at: null });
    // The administrator keeps their entries: Clear all does not touch them.
    const admin = await world.api<NoticesResponse>('POST', '/api/notices/clear', { as: 'alice', body: { keys: ['admin-removal:gone'] } });
    expect(admin.body.notices.filter((n) => n.group === 'admin').map((n) => n.key)).toEqual(['admin-removal:gone']);
    // Nothing to clear: an answer all the same.
    expect((await world.api('POST', '/api/notices/clear', { as: 'bob', body: { keys: [] } })).status).toBe(200);
  });

  it('the page\'s own problems are kept for the account, on every device and for no one else, the newest NOTICE_PAGE_KEEP, and not by the 30 days', async () => {
    const res = await world.api<NoticesResponse>('POST', '/api/notices/dismiss', { as: 'bob', body: { key: 'page:refresh:tr_1' } });
    expect(res.status, res.text).toBe(200);
    expect(res.body.pageDismissed).toEqual(['page:refresh:tr_1']);
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'bob' })).body.pageDismissed).toEqual(['page:refresh:tr_1']);
    expect((await world.api<NoticesResponse>('GET', '/api/notices', { as: 'carol' })).body.pageDismissed).toEqual([]);
    // Old, it stays: a problem of a tile's file that lasts stays away.
    run(`UPDATE notice_seen SET dismissed_at = ? WHERE user_id = '${idFor('bob')}'`, iso(-40 * DAY));
    // Beyond the cap, the oldest go.
    const keys = Array.from({ length: NOTICE_PAGE_KEEP }, (_, i) => `page:error:${String(i).padStart(3, '0')}`);
    const cleared = await world.api<NoticesResponse>('POST', '/api/notices/clear', { as: 'bob', body: { keys } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.pageDismissed).toEqual([...keys].sort());
    expect(db().prepare(`SELECT COUNT(*) AS n FROM notice_seen WHERE user_id = '${idFor('bob')}'`).get()).toEqual({ n: NOTICE_PAGE_KEEP });
  });

  it('the rows go with the account, and others\' rows of its shares with it', async () => {
    await shareNotes();
    expect((await world.api('POST', '/api/notices/seen', { as: 'bob', body: { keys: [`share:${idFor('alice')}/notes`] } })).status).toBe(200);
    run(`INSERT INTO notice_seen (user_id, key, seen_at) VALUES ('${idFor('alice')}', 'job:x', ?)`, iso());
    const deleted = world.hub.context.server!.accounts.beginDeletion(idFor('alice'), { by: 'admin', pageAccounts: 'all' });
    expect(deleted).toMatchObject({ ok: true });
    expect(db().prepare(`SELECT COUNT(*) AS n FROM notice_seen WHERE user_id = '${idFor('bob')}'`).get()).toEqual({ n: 0 });
    run(`DELETE FROM users WHERE id = '${idFor('alice')}'`);
    expect(db().prepare('SELECT COUNT(*) AS n FROM notice_seen').get()).toEqual({ n: 0 });
  });
});

describe('the administrator\'s group', () => {
  it('lists a workspace to remove by hand for an administrator and for no one else', async () => {
    world.hub.context.server!.accounts.addWorkspaceRemoval({ handle: 'gone', deletedAt: iso(-DAY), until: iso(DAY), reason: 'the provisioner did not answer' });
    expect(await notices('alice')).toMatchObject([{ key: 'admin-removal:gone', group: 'admin', kind: 'admin-removal', handle: 'gone', dismissable: false }]);
    expect(await notices('bob')).toEqual([]);
    world.hub.context.server!.accounts.endWorkspaceRemoval('gone');
    expect(await notices('alice')).toEqual([]);
  });
});

describe('the event', () => {
  it('goes to the account when a share begins and when a job ends, with nothing in it', async () => {
    const stream = await world.shell('bob');
    await shareNotes();
    await waitFor(() => stream.events.find((e) => e.event === 'notices'));
    expect(stream.events.find((e) => e.event === 'notices')?.data).toEqual({});
    const before = stream.events.filter((e) => e.event === 'notices').length;
    world.hub.context.server!.jobs.putAway(idFor('bob'), 'none');
    world.hub.context.server!.jobs.answer(idFor('bob'), 'none', 'declined');
    await waitFor(() => (stream.events.filter((e) => e.event === 'notices').length > before ? true : undefined));
  });
});
