// A project that exists as a repository, the hub's side: the record of what the person agreed to,
// the requests a runner sends (bounded: a runner may be a stranger's), the person's yes and the
// runner's word, and what others bring (the library and publishing refuse a widget that names a
// project).

import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { readCopy } from '../src/library-check.ts';
import { manifestFaults as hubManifestFaults } from '../src/publish-check.ts';
import { validateManifest } from '../src/validate.ts';
import type { Problem } from '../src/shared/types.ts';
// @ts-expect-error: a plain module without types (tools/publish/check.mjs)
import { manifestFaults as toolManifestFaults } from '../../tools/publish/check.mjs';
import { removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const URL1 = 'https://githost.test/alice/coach.git';

const add = (over: Record<string, unknown> = {}) => ({
  kind: 'add', name: 'coach', url: URL1, commit: C1, how: 'tag v1.0', hosts: ['connect.garmin.com'], fetchSecret: null, purpose: 'My running coach',
  committedAt: '2026-11-30T10:00:00+01:00', licence: { file: 'LICENSE', line: 'MIT License' }, bytes: 12000, fileCount: 12, locks: ['requirements.txt'], ...over,
});

async function setup(now = () => Date.now()) {
  world = await createWorld({ routineTickMs: 0, now });
  world.addUser('alice');
  const runner = await world.runner('alice');
  return { w: world, runner };
}

async function agreeTo(w: World, runner: Awaited<ReturnType<World['runner']>>, id: string, ok = true, message?: string) {
  expect((await w.api('POST', `/api/projects/requests/${id}/approve`, { as: 'alice' })).status).toBe(202);
  const trigger = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string; id?: string }).type === 'project-apply' && (e.data as { id?: string }).id === id);
  const done = await w.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'alice', body: { ok, ...(message !== undefined ? { message } : {}) } });
  expect(done.status).toBe(200);
  return trigger.data as Record<string, unknown>;
}

describe('what others bring: a widget that names a project', () => {
  it('the workspace\'s own check takes "project"; "projectRef" is no field', () => {
    const problems: Problem[] = [];
    expect(validateManifest({ version: 1, title: 'Runs', project: 'coach' }, 'widgets/runs/widget.json', problems)?.project).toBe('coach');
    expect(problems).toEqual([]);
    const bad: Problem[] = [];
    validateManifest({ version: 1, title: 'X', project: 'watch-sync' }, 'widgets/x/widget.json', bad);
    expect(bad.some((p) => p.level === 'error')).toBe(true);
    const ref: Problem[] = [];
    validateManifest({ version: 1, title: 'X', projectRef: { url: 'file:///home/runner/.board' } }, 'widgets/x/widget.json', ref);
    expect(ref.map((p) => p.message).join(' ')).toContain('projectRef');
  });

  it('the hub\'s publish check and tools/publish/check.mjs refuse both, alike', () => {
    const text = JSON.stringify({ version: 1, title: 'Wrapped', size: { w: 4, h: 3 }, project: 'garmin' });
    const hub = hubManifestFaults(text).map((p) => p.reason);
    const tool = (toolManifestFaults(text) as Array<{ reason: string }>).map((p) => p.reason);
    expect(hub).toEqual(['project']);
    expect(tool).toEqual(hub);
    const withRef = JSON.stringify({ version: 1, title: 'Wrapped', projectRef: { url: 'https://x.example/a/b', commit: C1 } });
    expect(hubManifestFaults(withRef).length).toBeGreaterThan(0);
    expect((toolManifestFaults(withRef) as unknown[]).length).toBeGreaterThan(0);
  });

  it('the library refuses an entry that names a project', () => {
    const files = [
      { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Coach', project: 'garmin_sync' }) },
      { path: 'index.html', content: '<!doctype html><p>x</p>' },
    ];
    expect(readCopy(files, [], 'Coach').problems.map((p) => p.reason)).toContain('project');
    const ref = [{ path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Coach', projectRef: { url: 'file:///home/runner/.board', commit: C1 } }) }, files[1]!];
    expect(readCopy(ref, [], 'Coach').problems.map((p) => p.reason)).toContain('widget_json');
  });
});

describe('the record and the requests', () => {
  it('only the runner sends and follows; only the person answers', async () => {
    const { w } = await setup();
    expect((await w.api('GET', '/api/projects', { token: 'alice' })).status).toBe(403);
    expect((await w.api('GET', '/api/workspace/projects', { as: 'alice' })).status).toBe(403);
    expect((await w.api('POST', '/api/workspace/projects/requests', { as: 'alice', body: add() })).status).toBe(403);
    const made = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    expect(made.status).toBe(201);
    expect((await w.api('POST', `/api/projects/requests/${made.body.id}/approve`, { token: 'alice' })).status).toBe(403);
  });

  it('an add waits for the yes; the yes sends the request\'s own row; the record follows the runner\'s word', async () => {
    const { w, runner } = await setup();
    const shell = await w.shell('alice');
    const made = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ fetchSecret: { name: 'REPO_KEY', host: 'githost.test' } }) });
    expect(made.status).toBe(201);
    await shell.waitFor((e) => e.event === 'projects');
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.projects).toEqual([]);
    expect(page.requests[0]).toMatchObject({ kind: 'add', name: 'coach', url: URL1, commit: C1, how: 'tag v1.0', hosts: ['connect.garmin.com'], fetchSecret: { name: 'REPO_KEY', host: 'githost.test' }, licence: { file: 'LICENSE', line: 'MIT License' }, status: 'pending' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body).toEqual({ projects: [] });
    const trigger = await agreeTo(w, runner, made.body.id);
    expect(trigger).toEqual({ type: 'project-apply', source: 'repository', id: made.body.id, kind: 'add', name: 'coach', url: URL1, commit: C1, fromCommit: null, hosts: ['connect.garmin.com'], fetchSecret: { name: 'REPO_KEY', host: 'githost.test' }, purpose: 'My running coach' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body).toEqual({
      projects: [{ source: 'repository', name: 'coach', url: URL1, commit: C1, hosts: ['connect.garmin.com'], fetchSecret: { name: 'REPO_KEY', host: 'githost.test' }, purpose: 'My running coach' }],
    });
  });

  it('refuses an add under a name that exists, a secret for another host, and a fifth project', async () => {
    const { w, runner } = await setup();
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    await agreeTo(w, runner, first.body.id);
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ url: 'https://githost.test/mallory/coach.git' }) })).body.error.code).toBe('project_exists');
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ name: 'other', fetchSecret: { name: 'REPO_KEY', host: 'evil.example' } }) })).body.error.code).toBe('secret_host');
    for (const n of ['b', 'c', 'd']) expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ name: n }) })).status).toBe(201);
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ name: 'e' }) })).body.error.code).toBe('too_many_projects');
  });

  it('an update names a project of the record from the commit it is at, and changes nothing before the yes', async () => {
    const { w, runner } = await setup();
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    await agreeTo(w, runner, first.body.id);
    const update = { kind: 'update', name: 'coach', url: URL1, fromCommit: C1, commit: C2, how: 'commit', hosts: ['api.garmin.com'], purpose: 'My running coach', history: 'continues', commits: 5, subjects: [{ commit: C2, subject: 'change 6' }], subjectsMore: 4, changed: [{ path: 'requirements.txt', added: 1, removed: 1 }], lockFiles: ['requirements.txt'], lockDiff: '-a==1\n+a==2\n', lockDiffBytes: 12, lockDiffCut: false };
    // A project that does not exist, and one not at that commit.
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: { ...update, name: 'p0' } })).body.error.code).toBe('unknown_project');
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: { ...update, fromCommit: C2 } })).body.error.code).toBe('project_moved');
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: { ...update, url: 'https://githost.test/mallory/coach.git' } })).body.error.code).toBe('project_moved');
    const made = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: update });
    expect(made.status).toBe(201);
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests.find((r: { id: string }) => r.id === made.body.id)).toMatchObject({ commits: 5, subjectsMore: 4, currentHosts: ['connect.garmin.com'], hosts: ['api.garmin.com'], lockDiff: '-a==1\n+a==2\n' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects[0]).toMatchObject({ commit: C1, hosts: ['connect.garmin.com'] });
    const trigger = await agreeTo(w, runner, made.body.id);
    expect(trigger).toMatchObject({ kind: 'update', fromCommit: C1, commit: C2, hosts: ['api.garmin.com'], fetchSecret: null });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects[0]).toMatchObject({ commit: C2, hosts: ['api.garmin.com'] });
  });

  it('a failed apply ends as failed with its reason cut, the record unchanged', async () => {
    const { w, runner } = await setup();
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    await agreeTo(w, runner, first.body.id, false, 'e'.repeat(5000));
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.projects).toEqual([]);
    expect(page.requests[0]).toMatchObject({ status: 'failed', message: 'e'.repeat(300) });
  });

  it('an apply without word for half an hour fails; a request nobody answers expires after a week', async () => {
    let clock = Date.parse('2026-12-01T10:00:00Z');
    const { w } = await setup(() => clock);
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    const second = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ name: 'other' }) });
    expect((await w.api('POST', `/api/projects/requests/${first.body.id}/approve`, { as: 'alice' })).status).toBe(202);
    clock += 31 * 60_000;
    let page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests.find((r: { id: string }) => r.id === first.body.id)).toMatchObject({ status: 'failed', message: 'The workspace did not say how it ended.' });
    clock += 7 * 24 * 3600_000;
    page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests.find((r: { id: string }) => r.id === second.body.id)).toMatchObject({ status: 'expired' });
  });

  it('bounds what a runner makes the hub keep: a size, a rate, one waiting per project, the newest answered', async () => {
    const { w } = await setup();
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ lockDiff: 'x'.repeat(300 * 1024) }) })).status).toBe(413);
    let accepted = 0;
    let limited = 0;
    for (let i = 0; i < 40; i++) {
      const res = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ name: `p${i % 3}` }) });
      if (res.status === 201) accepted++;
      if (res.status === 429) limited++;
    }
    expect(accepted).toBe(30);
    expect(limited).toBe(10);
    const db = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
    try {
      const pending = db.prepare("SELECT COUNT(*) AS n FROM project_requests WHERE status = 'pending'").get() as { n: number };
      const all = db.prepare('SELECT COUNT(*) AS n FROM project_requests').get() as { n: number };
      expect(pending.n).toBe(3);
      expect(all.n).toBeLessThanOrEqual(3 + 20);
    } finally {
      db.close();
    }
  });

  it('the state report is kept for the record\'s projects only, and the page hears of a change once', async () => {
    const { w, runner } = await setup();
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    await agreeTo(w, runner, first.body.id);
    const state = { projects: [{ name: 'coach', state: 'failed', commit: C1, env: null, message: 'its environment could not be built' }, { name: 'ghost', state: 'ready', commit: C1, env: null, message: null }] };
    expect((await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: state })).status).toBe(200);
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.projects).toHaveLength(1);
    expect(page.projects[0]).toMatchObject({ name: 'coach', state: 'failed', message: 'its environment could not be built' });
    expect((await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: Array.from({ length: 5 }, () => state.projects[0]) } })).status).toBe(400);
  });

  it('the person removes a project: gone from the record, and the runner is told to empty its folder', async () => {
    const { w, runner } = await setup();
    const first = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() });
    await agreeTo(w, runner, first.body.id);
    expect((await w.api('DELETE', '/api/projects/coach', { as: 'alice' })).status).toBe(200);
    await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'project-remove' && (e.data as { name?: string }).name === 'coach');
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body).toEqual({ projects: [] });
    expect((await w.api('DELETE', '/api/projects/coach', { as: 'alice' })).status).toBe(404);
  });
});

describe('what a request may hold', () => {
  it('the hub takes no text of a card that holds a control character or one that changes the direction of text, the lock file\'s change included', async () => {
    const { w } = await setup();
    const post = (body: Record<string, unknown>) => w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
    const refused = await post(add({ lockDiff: '+tinydep==1.0.1\n# ‮comment\n' }));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('lockDiff');
    expect((await post(add({ purpose: 'My ⁦coach' }))).status).toBe(400);
    expect((await post(add({ licence: { file: 'LICENSE', line: 'MIT\u0007' } }))).status).toBe(400);
    // Written out by the helper, it is plain text, which the hub takes; lines and tabs stay.
    expect((await post(add({ lockDiff: '+tinydep==1.0.1\n#\t<U+202E>comment\n' }))).status).toBe(201);
  });

  it('the hub takes a request by the one description, and refuses what it does not name', async () => {
    const { w } = await setup();
    const post = (body: Record<string, unknown>) => w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
    const files = await post(add({ files: 12 }));
    expect(files.status).toBe(400);
    expect(JSON.stringify(files.body)).toContain('files');
    expect((await post({ ...add(), purpose: undefined })).status).toBe(400);
    expect((await post(add({ kind: 'update' }))).status).toBe(400); // an update names its fromCommit
    expect((await post(add({ hashed: true }))).status).toBe(201);
  });

  it('no text holds U+061C, a C1 control, U+2028 or a tag character; lengths count code points, as the helper cuts', async () => {
    const { w } = await setup();
    const post = (body: Record<string, unknown>) => w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
    for (const odd of ['\u061c', '\u009b', '\u2028', '\u2029', '\u{E0041}', '\u00ad', '\ufeff']) {
      expect((await post(add({ lockDiff: `+a==1\n# x${odd}y\n` }))).status, odd.codePointAt(0)!.toString(16)).toBe(400);
      expect((await post(add({ purpose: `My ${odd}coach` }))).status, odd.codePointAt(0)!.toString(16)).toBe(400);
    }
    // 200 characters beyond the BMP are 400 UTF-16 units, and within the bound.
    expect((await post(add({ name: 'emoji', how: `tag v${'1'.repeat(199)}`, licence: { file: 'LICENSE', line: '\u{1F680}'.repeat(160) } }))).status).toBe(201);
  });

  it('a request that replaces one that waited says so on the page', async () => {
    const { w } = await setup();
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add() })).status).toBe(201);
    let page = (await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<{ status: string; replaced?: boolean; commit: string }> };
    expect(page.requests[0]).toMatchObject({ status: 'pending' });
    expect(page.requests[0]!.replaced).toBeUndefined();
    expect((await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: add({ commit: C2 }) })).status).toBe(201);
    page = (await w.api('GET', '/api/projects', { as: 'alice' })).body as typeof page;
    expect(page.requests.find((r) => r.status === 'pending')).toMatchObject({ commit: C2, replaced: true });
    expect(page.requests.find((r) => r.status === 'declined')).toMatchObject({ commit: C1 });
  });
});

describe('a project of packages from PyPI named by a lock', () => {
  const H = (c: string) => c.repeat(64);
  const line = (name: string, version: string, ...hashes: string[]) => `${name}==${version} ${hashes.map((h) => `--hash=sha256:${h}`).join(' ')}`;
  const LOCK1 = `${[line('garmin-sync', '1.0.0', H('a'), H('b')), line('requests', '2.32.0', H('c')), line('urllib3', '2.2.0', H('d'))].join('\n')}\n`;
  const LOCK2 = `${[line('garmin-sync', '1.1.0', H('e')), line('requests', '2.32.0', H('c')), line('fitparse', '1.2.0', H('f'))].join('\n')}\n`;
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const packages = (over: Record<string, unknown> = {}) => ({ kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, hosts: ['connect.garmin.com'], purpose: 'Syncs the watch', ...over });
  const post = (w: World, body: unknown) => w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });

  it('an add shows what the hub read from the lock, never the lock itself; the yes sends the lock and its sha256; the record holds everything to set it up again', async () => {
    const { w, runner } = await setup();
    const made = await post(w, packages());
    expect(made.status).toBe(201);
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests[0]).toEqual({
      id: made.body.id, kind: 'add', name: 'garmin_sync', source: 'packages', package: 'garmin-sync', version: '1.0.0',
      packages: [{ name: 'garmin-sync', version: '1.0.0' }, { name: 'requests', version: '2.32.0' }, { name: 'urllib3', version: '2.2.0' }],
      lockSha256: sha(LOCK1), fromLockSha256: null, hosts: ['connect.garmin.com'], currentHosts: [], purpose: 'Syncs the watch', status: 'pending', message: null, requestedAt: expect.any(String),
    });
    expect(JSON.stringify(page)).not.toContain('--hash');
    const trigger = await agreeTo(w, runner, made.body.id);
    expect(trigger).toEqual({ type: 'project-apply', source: 'packages', id: made.body.id, kind: 'add', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), fromLockSha256: null, hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body).toEqual({
      projects: [{ source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' }],
    });
    const listed = (await w.api('GET', '/api/projects', { as: 'alice' })).body.projects[0];
    expect(listed).toMatchObject({ source: 'packages', name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0', lockSha256: sha(LOCK1), state: 'ready', stateLock: null });
    expect(listed.packages).toHaveLength(3);
    expect(listed).not.toHaveProperty('lock');
  });

  it('the hub checks the lock itself: a hash on every line, nothing but packages, each once, within its bounds; the main package one of its lines', async () => {
    const { w } = await setup();
    const refused = async (over: Record<string, unknown>, words: string) => {
      const res = await post(w, packages(over));
      expect(res.status, JSON.stringify(over).slice(0, 80)).toBe(400);
      expect(res.body.error.message).toContain(words);
    };
    await refused({ lock: `${line('garmin-sync', '1.0.0', H('a'))}\nrequests==2.32.0\n` }, 'line 2 of the lock is not name==version');
    await refused({ lock: `${line('garmin-sync', '1.0.0', H('a'))}\n--index-url https://evil.example/simple\n` }, 'line 2');
    await refused({ lock: `# pinned\n${line('garmin-sync', '1.0.0', H('a'))}\n` }, 'line 1');
    await refused({ lock: `${line('garmin-sync', '1.0.0', H('a'))}\n\n` }, 'line 2');
    await refused({ lock: `garmin-sync @ https://evil.example/x.whl --hash=sha256:${H('a')}\n` }, 'line 1');
    await refused({ lock: `garmin-sync>=1.0 --hash=sha256:${H('a')}\n` }, 'line 1');
    await refused({ lock: `garmin-sync==1.0 --hash=sha256:${H('A')}\n` }, 'line 1');
    await refused({ lock: `garmin-sync==1.0 --hash=md5:${'a'.repeat(32)}\n` }, 'line 1');
    await refused({ lock: `garmin-sync==1.0  --hash=sha256:${H('a')}\n` }, 'line 1');
    await refused({ lock: `garmin-sync==1.0 --hash=sha256:${H('a')}\r\n` }, 'control character');
    await refused({ lock: `garmin-sync==1.0 --hash=sha256:${H('a')}\n# ‮\n` }, 'control character');
    await refused({ lock: `${line('garmin-sync', '1.0.0', H('a'))}\n${line('Garmin_Sync', '1.0.1', H('b'))}\n` }, 'a second time');
    await refused({ package: 'requests2' }, 'package requests2 is not a line of the lock');
    await refused({ lock: Array.from({ length: 301 }, (_, i) => line(`p${i}`, '1.0', H('a'))).join('\n') }, 'more than 300 packages');
    await refused({ lock: `${line('garmin-sync', '1.0.0', ...Array.from({ length: 2800 }, () => H('a')))}\n` }, 'larger than 192 KB');
    await refused({ url: 'https://githost.test/alice/coach.git' }, 'a field it may not have: url');
    await refused({ fromLock: sha(LOCK1) }, 'an add starts from no lock');
    await refused({ kind: 'update' }, 'an update names the lock it starts from');
    await refused({ source: 'repository' }, 'source must be one of packages');
    // The name as PyPI compares it: case and runs of - _ . are one.
    expect((await post(w, packages({ package: 'Garmin_Sync' }))).status).toBe(201);
    // Within the bounds: 300 packages with a hash each.
    expect((await post(w, packages({ name: 'many', package: 'p0', lock: Array.from({ length: 300 }, (_, i) => line(`p${i}`, '1.0', H('a'))).join('\n') }))).status).toBe(201);
  });

  it('an update keeps its kind and its main package, starts from the record\'s lock, and the card says what changes; nothing moves before the yes', async () => {
    const { w, runner } = await setup();
    await agreeTo(w, runner, (await post(w, packages())).body.id);
    await agreeTo(w, runner, (await post(w, add())).body.id);
    const update = packages({ kind: 'update', lock: LOCK2, fromLock: sha(LOCK1), hosts: ['connect.garmin.com', 'sso.garmin.com'] });
    expect((await post(w, { ...update, fromLock: sha(LOCK2) })).body.error.code).toBe('project_moved');
    expect((await post(w, { ...update, package: 'requests' })).body.error.code).toBe('project_package');
    expect((await post(w, { ...update, name: 'coach' })).body.error.code).toBe('project_kind');
    expect((await post(w, { kind: 'update', name: 'garmin_sync', url: URL1, fromCommit: C1, commit: C2, hosts: [], purpose: 'x' })).body.error.code).toBe('project_kind');
    const made = await post(w, update);
    expect(made.status).toBe(201);
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests.find((r: { id: string }) => r.id === made.body.id)).toMatchObject({
      kind: 'update', version: '1.1.0', fromLockSha256: sha(LOCK1), lockSha256: sha(LOCK2), currentHosts: ['connect.garmin.com'],
      changes: { added: [{ name: 'fitparse', version: '1.2.0' }], removed: [{ name: 'urllib3', version: '2.2.0' }], changed: [{ name: 'garmin-sync', from: '1.0.0', to: '1.1.0' }] },
    });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects.find((p: { name: string }) => p.name === 'garmin_sync')).toMatchObject({ lockSha256: sha(LOCK1) });
    const trigger = await agreeTo(w, runner, made.body.id);
    expect(trigger).toMatchObject({ source: 'packages', kind: 'update', lock: LOCK2, lockSha256: sha(LOCK2), fromLockSha256: sha(LOCK1), hosts: ['connect.garmin.com', 'sso.garmin.com'] });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects.find((p: { name: string }) => p.name === 'garmin_sync')).toMatchObject({ lock: LOCK2, lockSha256: sha(LOCK2), hosts: ['connect.garmin.com', 'sso.garmin.com'] });
    // A failed update leaves the record where it was.
    const back = await post(w, packages({ kind: 'update', lock: LOCK1, fromLock: sha(LOCK2) }));
    await agreeTo(w, runner, back.body.id, false, 'the environment could not be built');
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects.find((p: { name: string }) => p.name === 'garmin_sync')).toMatchObject({ lockSha256: sha(LOCK2) });
  });

  it('a yes for an update whose project moved on is refused; the state report keeps the lock of packages and the commit of a repository', async () => {
    const { w, runner } = await setup();
    await agreeTo(w, runner, (await post(w, packages())).body.id);
    const first = await post(w, packages({ kind: 'update', lock: LOCK2, fromLock: sha(LOCK1) }));
    const db = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'));
    db.prepare("UPDATE workspace_projects SET lock = ?, lock_sha256 = ? WHERE name = 'garmin_sync'").run(LOCK2, sha(LOCK2));
    db.close();
    expect((await w.api('POST', `/api/projects/requests/${first.body.id}/approve`, { as: 'alice' })).body.error.code).toBe('project_moved');
    const state = { projects: [{ name: 'garmin_sync', state: 'ready', commit: C1, lock: sha(LOCK2), env: 'python', message: null }] };
    expect((await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: state })).status).toBe(200);
    expect((await w.api('GET', '/api/projects', { as: 'alice' })).body.projects[0]).toMatchObject({ stateLock: sha(LOCK2), env: 'python' });
    expect((await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: [{ ...state.projects[0], lock: 'x' }] } })).status).toBe(400);
  });

  it('what a package\'s contract declares: kept for the lock of the record, checked again with the shared rules, nothing kept that they refuse, gone with another lock', async () => {
    const { w, runner } = await setup();
    await agreeTo(w, runner, (await post(w, packages())).body.id);
    const columns = () => {
      const db = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
      try {
        const r = db.prepare("SELECT contract_json, settings_json, commands_offered_json FROM workspace_projects WHERE name = 'garmin_sync'").get() as Record<string, string | null>;
        return { contract: r.contract_json ? JSON.parse(r.contract_json) : null, settings: r.settings_json ? JSON.parse(r.settings_json) : null, commands: r.commands_offered_json ? JSON.parse(r.commands_offered_json) : null };
      } finally {
        db.close();
      }
    };
    expect(columns()).toEqual({ contract: null, settings: null, commands: null });
    const settings = { no_dotenv_env: 'SYNC_NO_DOTENV', optional: [{ env: 'SYNC_SPORTS', type: 'choices', default: 'run', choices: [{ value: 'run' }, { value: 'ride' }] }] };
    const offered = { scripts: ['garmin-sync'], commands: [{ name: 'plan-show', argv: ['garmin-sync', 'plan', 'show'], summary: 'Shows the plan', writes: false, tables: [], timeout_s: 30 }], exit_codes: { ok: 0, busy: 5 } };
    const contract = { lock: sha(LOCK1), found: true, problem: null, settings, settingsProblem: null, commands: offered, commandsProblem: null };
    const report = (c: Record<string, unknown>, lock = sha(LOCK1)) =>
      w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: [{ name: 'garmin_sync', state: 'ready', commit: null, lock, env: 'python', message: null, contract: c }] } });
    expect((await report(contract)).status).toBe(200);
    const kept = columns();
    expect(kept.contract).toEqual({ lock: sha(LOCK1), found: true, problem: null, settingsProblem: null, commandsProblem: null });
    expect(kept.settings).toEqual(settings);
    expect(kept.commands).toEqual({ ...offered, commands: [{ ...offered.commands[0], digest: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    // Nothing changes for the person: the page shows no part of it yet.
    expect(JSON.stringify((await w.api('GET', '/api/projects', { as: 'alice' })).body)).not.toContain('SYNC_SPORTS');

    // A runner that sends what the rules refuse: the hub keeps none of it, and says why.
    const bad = {
      ...contract,
      settings: { optional: [{ env: 'PGHOST', type: 'text', default: '/elsewhere' }] },
      commands: { ...offered, commands: [{ ...offered.commands[0], argv: ['sh', '-c', 'x'] }] },
    };
    expect((await report(bad)).status).toBe(200);
    expect(columns()).toEqual({
      contract: expect.objectContaining({ settingsProblem: expect.stringContaining('the workspace sent settings the rules refuse: [settings].optional[0]: "env" PGHOST starts with PG'), commandsProblem: expect.stringContaining('the workspace sent commands the rules refuse') }),
      settings: null,
      commands: null,
    });
    const scriptsLie = { ...contract, settings: null, commands: { ...offered, scripts: ['garmin-sync'], commands: [{ ...offered.commands[0], argv: ['other-tool', 'show'] }] } };
    expect((await report(scriptsLie)).status).toBe(200);
    expect(columns().contract.commandsProblem).toContain('none of the package\'s own console scripts');
    // A reading for another lock than the record's is not kept; a field the form does not have is refused whole.
    expect((await report(contract)).status).toBe(200);
    expect((await report({ ...contract, settings: null, lock: sha(LOCK2) })).status).toBe(200);
    expect(columns().settings).toEqual(settings);
    expect((await report({ ...contract, extra: 1 })).status).toBe(400);
    expect((await report({ ...contract, problem: 'a‮b' })).status).toBe(400);
    // A contract that is none: what is said of the file, nothing of its sections.
    expect((await report({ ...contract, problem: 'contract.toml is not TOML (line 3, column 1)' })).status).toBe(200);
    expect(columns()).toEqual({ contract: { lock: sha(LOCK1), found: true, problem: 'contract.toml is not TOML (line 3, column 1)', settingsProblem: null, commandsProblem: null }, settings: null, commands: null });
    expect((await report(contract)).status).toBe(200);
    // The record moves to another lock: what was read of the old one goes.
    await agreeTo(w, runner, (await post(w, packages({ kind: 'update', lock: LOCK2, fromLock: sha(LOCK1) }))).body.id);
    expect(columns()).toEqual({ contract: null, settings: null, commands: null });
  });

  it('a request about packages counts with the others: one waiting per project, a rate, room for four', async () => {
    const { w } = await setup();
    expect((await post(w, packages())).status).toBe(201);
    expect((await post(w, packages({ purpose: 'again' }))).status).toBe(201);
    const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body;
    expect(page.requests.filter((r: { status: string }) => r.status === 'pending')).toHaveLength(1);
    expect(page.requests.find((r: { status: string }) => r.status === 'pending')).toMatchObject({ purpose: 'again', replaced: true });
    for (const n of ['b', 'c', 'd']) expect((await post(w, add({ name: n }))).status).toBe(201);
    expect((await post(w, packages({ name: 'e' }))).body.error.code).toBe('too_many_projects');
  });
});
