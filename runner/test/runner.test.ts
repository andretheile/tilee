// The runner against the mock hub, with real files, real git and real refresh scripts.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner, type RunnerTimings } from '../src/runner.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, until, write, writeWorkspace } from './helpers.ts';
import { pageEncryptMail } from './agents-helpers.ts';
import { MockHub } from './mock-hub.ts';

// streamIdleMs is longer than the mock hub's keep-alive (25 s), as in production; the test of a dead
// connection sets a short one of its own.
const FAST: Partial<RunnerTimings> = { pollMs: 200, retryMinMs: 50, retryMaxMs: 400, streamIdleMs: 60_000 };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

async function startHub(opts: ConstructorParameters<typeof MockHub>[0] = {}): Promise<MockHub> {
  const hub = new MockHub(opts);
  await hub.listen();
  cleanups.push(() => hub.close());
  return hub;
}

function workspace() {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  writeWorkspace(dir);
  const first = commitAll(dir, env, 'Initial board');
  return { dir, env, first };
}

async function startRunner(dir: string, env: NodeJS.ProcessEnv, hubUrl: string, token: string, timings: Partial<RunnerTimings> = {}) {
  const log = memoryLogger();
  const runner = new Runner({
    dir,
    git: new Git(dir, env),
    hub: new HubClient(hubUrl, token),
    log,
    launch: createLauncher({ ...env, BOARD_HUB_URL: hubUrl, BOARD_TOKEN: token }),
    timings: { ...FAST, ...timings },
  });
  await runner.start();
  cleanups.push(() => runner.stop());
  return { runner, log };
}

const count = (list: string[], kind: string) => list.filter((k) => k === kind).length;

describe('runner with a hub', () => {
  it('on start uploads both snapshots, the history and the refresh status, and holds the trigger stream', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env, first } = workspace();
    write(dir, 'AGENTS.md', 'not uploaded');
    await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.draft && user.snapshots.published && user.history && user.refresh, 5000, 'initial uploads');
    expect(hub.online('ann')).toBe(true);
    expect(user.snapshots.published!.commit).toBe(first);
    expect(user.snapshots.draft!.commit).toBe(first);
    expect(Object.keys(user.snapshots.draft!.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/notes/index.html', 'widgets/notes/widget.json']);
    // Each commit with the widgets it changed, and each widget's own history.
    const commit = { sha: first, message: 'Initial board', at: expect.any(String), author: 'Test' };
    expect(user.history).toEqual({
      head: first,
      commits: [{ ...commit, widgets: ['notes'] }],
      widgets: { notes: [{ ...commit, dataVersion: 1 }] },
      removedWidgets: {},
    });
    expect(user.refresh).toEqual({});
  });

  it('uploads the draft 400 ms after the last change, once for a burst, and ignores files that are not uploaded', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.draft, 5000, 'first draft');
    await new Promise((r) => setTimeout(r, 600));
    const before = count(user.uploads, 'draft');

    let last = 0;
    for (let i = 0; i < 5; i++) {
      write(dir, 'widgets/notes/index.html', `<p>edit ${i}</p>`);
      last = Date.now();
      await new Promise((r) => setTimeout(r, 60));
    }
    await hub.waitFor(() => user.snapshots.draft!.files['widgets/notes/index.html'] === '<p>edit 4</p>', 5000, 'draft with the last edit');
    const arrived = Date.now();
    expect(arrived - last).toBeGreaterThanOrEqual(380);
    await new Promise((r) => setTimeout(r, 800));
    expect(count(user.uploads, 'draft') - before).toBe(1);

    // Files that are not allowed paths change nothing on the hub.
    write(dir, 'widgets/notes/data.json', '{"x":1}');
    write(dir, 'node_modules/pkg/index.html', 'x');
    write(dir, 'notes.md', 'x');
    await new Promise((r) => setTimeout(r, 1200));
    expect(count(user.uploads, 'draft') - before).toBe(1);

    // A new widget folder is picked up.
    write(dir, 'widgets/fresh/widget.json', '{"title":"Fresh"}');
    write(dir, 'widgets/fresh/index.html', '<p>fresh</p>');
    await hub.waitFor(() => user.snapshots.draft!.files['widgets/fresh/index.html'], 5000, 'new widget in the draft');
  });

  it('notices a HEAD change and uploads the published snapshot and the history', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env, first } = workspace();
    await startRunner(dir, env, hub.url, token, { pollMs: 5000 }); // the file watches alone must catch it
    const user = hub.user('ann');
    await hub.waitFor(() => user.history?.head === first, 5000, 'first history');

    write(dir, 'widgets/notes/index.html', '<p>v2</p>');
    const second = commitAll(dir, env, 'Change the notes');
    await hub.waitFor(() => user.history?.head === second && user.snapshots.published?.commit === second, 5000, 'new head on the hub');
    expect(user.snapshots.published!.files['widgets/notes/index.html']).toBe('<p>v2</p>');
    expect(user.history!.commits.map((c) => c.message)).toEqual(['Change the notes', 'Initial board']);
    await hub.waitFor(() => user.snapshots.draft?.commit === second, 5000, 'draft names the new head');
    expect(user.events.some((e) => e.type === 'history')).toBe(true);
    expect(user.events.some((e) => e.type === 'widget' && e.data.view === 'published')).toBe(true);
  });

  it('reconnects the trigger stream after it drops, and uploads everything again', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    const { log } = await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.connections === 1 && user.refresh, 5000, 'connected');
    const uploadsBefore = user.uploads.length;

    hub.dropConnections('ann');
    await hub.waitFor(() => user.connections === 2 && hub.online('ann'), 5000, 'reconnected');
    await hub.waitFor(() => {
      const after = user.uploads.slice(uploadsBefore);
      return ['draft', 'published', 'history', 'status'].every((k) => after.includes(k));
    }, 5000, 're-upload after reconnect');
    expect(log.has('triggers.disconnected')).toBe(true);

    // A dead connection (no keep-alive) is noticed too.
    const quiet = await startHub({ heartbeatMs: 60_000 });
    const t2 = quiet.issueToken('bob');
    const ws2 = workspace();
    await startRunner(ws2.dir, ws2.env, quiet.url, t2, { streamIdleMs: 300 });
    await quiet.waitFor(() => quiet.user('bob').connections >= 2, 5000, 'reconnect after silence');
  });

  it('retries with backoff while the hub is unreachable, then connects and uploads', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const token = `bw_${'a'.repeat(43)}`;
    const { dir, env } = workspace();
    const { log } = await startRunner(dir, env, url, token);
    await until(() => log.events.filter((e) => e.event === 'triggers.connect-failed').length >= 3, 5000, 'failed attempts');
    // Each wait is drawn from the second half of 50, 100 and 200 ms.
    const delays = log.events.filter((e) => e.event === 'triggers.connect-failed').map((e) => e.fields.retryInMs as number);
    for (const [i, most] of [50, 100, 200].entries()) {
      expect(delays[i]).toBeGreaterThanOrEqual(most / 2);
      expect(delays[i]).toBeLessThanOrEqual(most);
    }

    const hub = await startHub({ port });
    hub.addToken('ann', token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.draft && user.snapshots.published && user.history && user.refresh, 5000, 'uploads once the hub is up');
    expect(hub.online('ann')).toBe(true);
  });

  it('waits as long as the hub says: all of it for a busy hub, only the history when that came too often', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    // Once each: the stream, the first draft and the first history are refused with a time.
    const refuse = new Map([
      ['GET /api/workspace/triggers', [503, 'busy']],
      ['PUT /api/workspace/snapshot/draft', [503, 'busy']],
      ['PUT /api/workspace/history', [429, 'too_many_requests']],
    ] as Array<[string, [number, string]]>);
    const refusedAt = new Map<string, number>();
    const cameAgain = new Map<string, number>();
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const what = `${init.method} ${new URL(url).pathname}`;
      const answer = refuse.get(what);
      if (answer) {
        refuse.delete(what);
        refusedAt.set(what, Date.now());
        return new Response(JSON.stringify({ error: { code: answer[1], message: 'in a moment' } }), { status: answer[0], headers: { 'retry-after': '1' } });
      }
      if (refusedAt.has(what) && !cameAgain.has(what)) cameAgain.set(what, Date.now());
      return fetch(url, init);
    }) as unknown as typeof fetch;
    const log = memoryLogger();
    const runner = new Runner({ dir, git: new Git(dir, env), hub: new HubClient(hub.url, token, fetchImpl), log, launch: createLauncher(env), timings: FAST });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => user.refresh, 10_000, 'everything but the history');
    expect(user.history).toBeUndefined();
    await hub.waitFor(() => user.history, 5000, 'the history, by itself');
    for (const [what, at] of refusedAt) {
      const waited = cameAgain.get(what)! - at;
      expect(waited, what).toBeGreaterThanOrEqual(990);
      expect(waited, what).toBeLessThan(3000);
    }
    expect(log.events.filter((e) => e.event === 'upload.held').map((e) => e.fields.kind)).toEqual(['history']);
  });

  it('carries out a restore trigger end to end', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env, first } = workspace();
    write(dir, 'widgets/notes/index.html', '<p>second</p>');
    write(dir, 'widgets/extra/widget.json', '{"title":"Extra"}');
    write(dir, 'widgets/extra/index.html', '<p>extra</p>');
    const second = commitAll(dir, env, 'Second');
    write(dir, 'theme.json', '{"version":1,"mode":"dark"}'); // uncommitted

    await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.history?.head === second && hub.online('ann'), 5000, 'history');

    const cookie = hub.createSession('ann');
    const res = await fetch(`${hub.url}/api/history/restore`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sha: first }) });
    expect(res.status).toBe(202);
    const { trigger } = (await res.json()) as { trigger: string };
    const outcome = await hub.waitFor(() => user.outcomes.find((o) => o.trigger.id === trigger), 10_000, 'restore result');
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toMatch(/^Restore the board from .* \([0-9a-f]{7}\)$/);

    const head = git(dir, env, 'rev-parse', 'HEAD');
    expect(git(dir, env, 'diff', first, 'HEAD')).toBe('');
    await hub.waitFor(() => user.history?.head === head && user.snapshots.published?.commit === head, 5000, 'restored head on the hub');
    expect(user.history!.commits.map((c) => c.message).slice(0, 4)).toEqual([outcome.message, 'Save changes before restore', 'Second', 'Initial board']);
    expect(Object.keys(user.snapshots.published!.files).sort()).toEqual(['board.json', 'theme.json', 'widgets/notes/index.html', 'widgets/notes/widget.json']);
    await hub.waitFor(() => !user.snapshots.draft?.files['widgets/extra/index.html'] && user.snapshots.draft?.commit === head, 5000, 'draft follows');

    // The hub refuses a commit it does not know; a token may not ask for a restore.
    const unknown = await fetch(`${hub.url}/api/history/restore`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ sha: 'f'.repeat(40) }) });
    expect(unknown.status).toBe(404);
    const byToken = await fetch(`${hub.url}/api/history/restore`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ sha: first }) });
    expect(byToken.status).toBe(403);
  });

  it('carries out a restore trigger of one widget, and refuses one whose widget is not a widget name', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env, first } = workspace();
    write(dir, 'widgets/notes/index.html', '<p>second</p>');
    write(dir, 'theme.json', '{"version":1,"mode":"dark"}');
    commitAll(dir, env, 'Second');
    write(dir, 'widgets/notes/index.html', '<p>uncommitted</p>');

    await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.history?.widgets?.notes?.length === 2 && hub.online('ann'), 5000, 'widget history');

    const bad = await hub.sendTrigger('ann', { type: 'restore', sha: first, widget: '../notes' }).outcome;
    expect(bad).toMatchObject({ ok: false, message: 'restore needs "widget" to be a widget name' });
    const { outcome } = hub.sendTrigger('ann', { type: 'restore', sha: first, widget: 'notes' });
    const done = await outcome;
    expect(done.ok).toBe(true);
    expect(done.message).toMatch(/^Restore Notes from .* \([0-9a-f]{7}\)$/);
    const head = git(dir, env, 'rev-parse', 'HEAD');
    expect(git(dir, env, 'diff', '--name-only', first, 'HEAD')).toBe('theme.json');
    await hub.waitFor(() => user.history?.head === head, 5000, 'restored head on the hub');
    expect(user.history!.commits.slice(0, 2).map((c) => c.message)).toEqual([done.message, 'Save changes before restore']);
    expect((user.history!.widgets!.notes![0] as { sha: string }).sha).toBe(head);
  });

  it('runs refresh scripts at start and on a refresh trigger, sends the token through bin/board, and reports the status', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin/board'), path.join(dir, 'bin/board'));
    fs.chmodSync(path.join(dir, 'bin/board'), 0o755);
    write(dir, 'widgets/clock/widget.json', JSON.stringify({ title: 'Clock', refresh: { command: './refresh.mjs', every: '1h' } }));
    write(dir, 'widgets/clock/index.html', '<p>clock</p>');
    write(dir, 'widgets/clock/refresh.mjs', `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'clock', '-'], { input: JSON.stringify({ at: Date.now() }), stdio: ['pipe', 'inherit', 'inherit'] });
`, 0o755);
    commitAll(dir, env, 'Add a clock');

    const { log } = await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    // The data API needs the widget in the draft, so the first run comes after the draft upload.
    await hub.waitFor(() => user.refresh?.clock?.lastRun, 5000, 'first run');
    expect(user.refresh!.clock!.ok).toBe(true);
    const order = log.events.map((e) => e.event);
    expect(order.indexOf('upload.draft')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('upload.draft')).toBeLessThan(order.indexOf('refresh.start'));
    const cookie = hub.createSession('ann');
    const res = await fetch(`${hub.url}/api/workspace/refresh/clock`, { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(202);
    const { trigger } = (await res.json()) as { trigger: string };
    const outcome = await hub.waitFor(() => user.outcomes.find((o) => o.trigger.id === trigger), 10_000, 'refresh result');
    expect(outcome).toMatchObject({ ok: true, message: '' });
    expect(user.data.get('clock')?.data).toEqual({ at: expect.any(Number) });
    const none = await fetch(`${hub.url}/api/workspace/refresh/notes`, { method: 'POST', headers: { cookie } });
    expect(none.status).toBe(409);
    await hub.waitFor(() => user.refresh?.clock?.ok === true && user.refresh.clock.lastSuccess, 5000, 'refresh status');
    expect(Date.parse(user.refresh!.clock!.nextRun!)).toBeGreaterThan(Date.now() + 59 * 60_000);

    // A sync trigger uploads everything again; an unknown trigger is answered as failed.
    const uploads = user.uploads.length;
    const sync = await hub.sendTrigger('ann', { type: 'sync' }).outcome;
    expect(sync).toMatchObject({ ok: true });
    expect(user.uploads.slice(uploads)).toEqual(expect.arrayContaining(['draft', 'published', 'history', 'status']));
    const odd = await hub.sendTrigger('ann', { type: 'dance' as 'sync' }).outcome;
    expect(odd).toMatchObject({ ok: false, message: 'unknown trigger type "dance"' });
  });

  it('reports a file left out as a problem with the draft, and does not publish a commit that has one', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env, first } = workspace();
    await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.published?.commit === first && user.snapshots.draft, 5000, 'first uploads');

    // In the working folder only: a problem with the draft.
    write(dir, 'widgets/huge/widget.json', '{"title":"Huge"}');
    write(dir, 'widgets/huge/index.html', 'x'.repeat(2 * 1024 * 1024));
    await hub.waitFor(() => user.problems.draft.length === 1, 5000, 'draft problem');
    expect(user.problems.draft).toEqual([{ level: 'error', file: 'widgets/huge/index.html', message: 'Not uploaded: larger than 1 MB (2.00 MB)' }]);
    expect(user.snapshots.draft!.files['widgets/huge/widget.json']).toBe('{"title":"Huge"}');
    const check = await fetch(`${hub.url}/api/check`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
    expect(check).toMatchObject({ ok: false, problems: user.problems.draft });

    // Committed: the commit is not published; the last good published snapshot stays.
    const second = commitAll(dir, env, 'Add a huge widget');
    await hub.waitFor(() => user.history?.head === second && user.problems.draft.length === 2, 5000, 'published withheld');
    expect(user.snapshots.published!.commit).toBe(first);
    expect(user.problems.draft[1]).toEqual({
      level: 'error',
      file: 'widgets/huge/index.html',
      message: `Commit ${second.slice(0, 7)} was not published because this file could not be uploaded (larger than 1 MB (2.00 MB)); viewers still see the last published version`,
    });
    expect(user.uploads.filter((k) => k === 'published')).toHaveLength(1);

    // Fixed and committed: published again, and the problems are gone.
    write(dir, 'widgets/huge/index.html', '<p>small now</p>');
    const third = commitAll(dir, env, 'Shrink it');
    await hub.waitFor(() => user.snapshots.published?.commit === third && user.problems.draft.length === 0 && user.snapshots.draft?.commit === third, 5000, 'published again');
    expect(user.snapshots.published!.files['widgets/huge/index.html']).toBe('<p>small now</p>');
  });

  it('a runner without mail answers the mailbox\'s triggers with a sentence of its own code', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    await startRunner(dir, env, hub.url, token);
    await hub.waitFor(() => hub.online('ann'), 5000, 'online');
    for (const type of ['mail-test', 'mail-delete']) {
      const outcome = await hub.sendTrigger('ann', { type } as never).outcome;
      expect(outcome).toMatchObject({ ok: false, message: 'This workspace is not set up to read mail; it needs an update by your administrator.', messageSaid: { code: 'mail.not_set_up' } });
    }
  });

  it('reports the mailbox it holds when it connects and after every change; a runner of a new token reports its file; a hub without mailboxes is no failure', async () => {
    const hub = await startHub({ mailboxes: true, secretsNeedProtection: false });
    const { dir, env } = workspace();
    const home = tmpDir('mail-home-');
    const start = async (token: string, on: MockHub = hub) => {
      const log = memoryLogger();
      const runner = new Runner({
        dir,
        git: new Git(dir, env),
        hub: new HubClient(on.url, token),
        log,
        launch: createLauncher({ ...env, BOARD_HUB_URL: on.url, BOARD_TOKEN: token }),
        timings: FAST,
        secretsFile: path.join(home, '.board', 'secrets.json'),
        mail: { file: path.join(home, '.board', 'mail.json'), withoutUsers: true },
      });
      await runner.start();
      cleanups.push(() => runner.stop());
      return { runner, log };
    };
    const first = await start(hub.issueToken('ann'));
    const ann = hub.user('ann');
    // At its connection: none.
    await hub.waitFor(() => ann.mailbox === null && ann.secrets, 5000, 'first report');
    const sealed = await pageEncryptMail(ann.secrets!.publicKey, 'imap.example.org', 'ann@example.org', 'made-up-password');
    expect(await hub.sendTrigger('ann', { type: 'mail-set', server: 'imap.example.org', ...sealed } as never).outcome).toMatchObject({ ok: true });
    await hub.waitFor(() => ann.mailbox?.server === 'imap.example.org', 5000, 'report after mail-set');
    expect(ann.mailbox).toEqual({ server: 'imap.example.org', setAt: expect.any(String), refused: false });
    expect(JSON.stringify(ann.mailbox)).not.toContain('made-up-password');
    const setAt = ann.mailbox!.setAt;
    await first.runner.stop();

    // A runner of a new token, with the same file: it reports what it holds, the hub forgot nothing on its own.
    await start(hub.issueToken('bea'));
    const bea = hub.user('bea');
    await hub.waitFor(() => bea.mailbox, 5000, 'report of the new runner');
    expect(bea.mailbox).toEqual({ server: 'imap.example.org', setAt, refused: false });
    expect(await hub.sendTrigger('bea', { type: 'mail-delete' } as never).outcome).toMatchObject({ ok: true });
    await hub.waitFor(() => bea.mailbox === null, 5000, 'report after mail-delete');

    // A hub without mailboxes has no such path: the other uploads go on.
    const plain = await startHub({ secretsNeedProtection: false });
    const third = await start(plain.issueToken('cai'), plain);
    const cai = plain.user('cai');
    await plain.waitFor(() => cai.secrets && cai.snapshots.draft && cai.history && third.log.has('upload.mailbox'), 5000, 'uploads without mailboxes');
    expect(cai.mailboxReports).toBe(0);
    expect(third.log.events.filter((e) => e.level !== 'info' && /upload/.test(e.event))).toEqual([]);
  });

  it('a bad file never stops it', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    const { runner, log } = await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.draft, 5000, 'first draft');

    write(dir, 'widgets/broken/widget.json', '{ not json');
    write(dir, 'widgets/broken/index.html', '<p>');
    fs.writeFileSync(path.join(dir, 'widgets/notes/index.html'), Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    write(dir, 'widgets/huge/widget.json', '{"title":"Huge"}');
    write(dir, 'widgets/huge/index.html', 'x'.repeat(2 * 1024 * 1024));
    write(dir, 'widgets/escape/widget.json', JSON.stringify({ title: 'E', refresh: { command: '../../../../bin/sh', every: '1m' } }));
    write(dir, 'widgets/escape/index.html', '<p>e</p>');
    fs.symlinkSync('/etc/hosts', path.join(dir, 'widgets/escape/link.html'));
    write(dir, 'board.json', '[1, 2');

    await hub.waitFor(() => user.snapshots.draft?.files['widgets/escape/index.html'] && user.refresh?.escape, 5000, 'draft with the bad files');
    const draft = user.snapshots.draft!;
    expect(draft.files['board.json']).toBe('[1, 2');
    expect(draft.files['widgets/broken/widget.json']).toBe('{ not json');
    expect(draft.files['widgets/huge/index.html']).toBeUndefined();
    expect(draft.files['widgets/notes/index.html']).toContain('A');
    expect(user.refresh!.escape).toMatchObject({ ok: false, nextRun: null, message: expect.stringContaining('inside widgets/escape/') });
    expect(log.events.some((e) => e.event === 'snapshot.file-skipped' && e.fields.path === 'widgets/huge/index.html')).toBe(true);

    // Still alive: a fix is picked up.
    write(dir, 'board.json', '{"version":1,"pinned":[]}');
    await hub.waitFor(() => user.snapshots.draft?.files['board.json'] === '{"version":1,"pinned":[]}', 5000, 'fixed board');
    await runner.stop();
  });
});
