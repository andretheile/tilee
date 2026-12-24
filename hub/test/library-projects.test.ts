// A tile of the library that goes with a project of packages: the offer (only with a project of
// packages of the offerer's own record that is ready, whose copy the hub keeps with the version),
// and the take (the part seen, into a workspace with separate users, the project first as the
// person's own request and the tile after the runner's word, and nothing left after any failure).

import { createHash } from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { seedHubBoard } from '../src/hub-board.ts';
import { readCopy } from '../src/library-check.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION, LIBRARY_CONSENT_VERSION, PROJECT_SLOTS, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { PROJECT } from '../src/projects.ts';
import { Database } from '../src/sqlite-db.ts';
import { type EventStream, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { standInAccount, type GitHubStandIn } from './github-stand-in.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
  await host?.close();
  host = null;
});
afterAll(removeTempDirs);

const H = (c: string) => c.repeat(64);
const LOCK1 = `garmin-sync==1.0.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.0 --hash=sha256:${H('c')}\nurllib3==2.2.0 --hash=sha256:${H('d')}\n`;
const LOCK2 = `garmin-sync==1.1.0 --hash=sha256:${H('e')}\nrequests==2.32.0 --hash=sha256:${H('c')}\n`;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">–</p></body></html>\n';
const JOB = '#!/usr/bin/env python3\nimport sys\nprint(sys.argv[1:])\n';
const REFRESH = '#!/usr/bin/env python3\nprint("{}")\n';
const MANIFEST = {
  version: 1,
  title: 'Runs',
  description: 'Your runs from the watch',
  size: { w: 4, h: 3 },
  project: 'garmin_sync',
  refresh: { command: './refresh.py', every: '1h' },
  jobs: { import: { command: './job.py import', title: 'Import everything' }, check: { command: './job.py check', title: 'Check the sign-in' } },
};

function files(manifest: Record<string, unknown> = MANIFEST, extra: Record<string, string> = { 'refresh.py': REFRESH, 'job.py': JOB }) {
  const out: Record<string, string> = { 'index.html': PAGE, 'widget.json': `${JSON.stringify(manifest, null, 2)}\n`, 'example.json': '{ "runs": 3 }\n', ...extra };
  return Object.entries(out).map(([p, content]) => ({ path: p, content }));
}

let host: GitHubStandIn | null = null;

/** alice and bob; with `account`, on a hub with an account at the gallery's host (a stand-in), where a tile is shared with everyone. */
async function setUp(options: { account?: boolean } = {}): Promise<World> {
  const account = options.account ? await standInAccount() : null;
  host = account?.host ?? null;
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, ...(account ? { config: { galleryAccount: account.galleryAccount } } : {}) });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

/** A workspace with separate users, as the administrator and the runner report it. */
async function protect(handle: string): Promise<void> {
  world.separateUsers(handle);
  expect((await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
}

const isTrigger = (type: string, id?: string) => (e: { event: string; data: unknown }) => e.event === 'trigger' && (e.data as { type?: string }).type === type && (id === undefined || (e.data as { id?: string }).id === id);

/** A project of the record of `handle`, by the builder's request, the person's yes and the runner's word. */
async function project(handle: string, runner: EventStream, over: Record<string, unknown> = {}): Promise<void> {
  const body = { kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, hosts: ['connect.garmin.com'], purpose: 'Syncs the watch', ...over };
  const asked = await world.api('POST', '/api/workspace/projects/requests', { token: handle, body });
  expect(asked.status, asked.text).toBe(201);
  expect((await world.api('POST', `/api/projects/requests/${asked.body.id}/approve`, { as: handle })).status).toBe(202);
  await runner.waitFor(isTrigger('project-apply', asked.body.id));
  expect((await world.api('POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { token: handle, body: { ok: true } })).status).toBe(200);
}

/** A project from a repository, by the same way. */
async function repositoryProject(handle: string, runner: EventStream, name = 'garmin_sync'): Promise<void> {
  const body = { kind: 'add', name, url: 'https://githost.test/alice/coach.git', commit: '1'.repeat(40), how: 'commit', hosts: ['connect.garmin.com'], fetchSecret: null, purpose: 'My coach', bytes: 10, fileCount: 1, locks: [] };
  const asked = await world.api('POST', '/api/workspace/projects/requests', { token: handle, body });
  expect(asked.status, asked.text).toBe(201);
  expect((await world.api('POST', `/api/projects/requests/${asked.body.id}/approve`, { as: handle })).status).toBe(202);
  await runner.waitFor(isTrigger('project-apply', asked.body.id));
  expect((await world.api('POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { token: handle, body: { ok: true } })).status).toBe(200);
}

const upload = (handle: string, widget: string, copy = files()) =>
  world.api('PUT', `/api/workspace/offers/${widget}`, { token: handle, body: { commit: 'abc1234', files: copy, problems: [], hash: H('9') } });
const prepared = (handle: string, widget: string) => world.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: handle });

async function offer(handle: string, widget = 'runs', copy = files()): Promise<LibraryEntryFull> {
  expect((await upload(handle, widget, copy)).status).toBe(200);
  const shown = await prepared(handle, widget);
  expect(shown.body.problems, JSON.stringify(shown.body.problems)).toEqual([]);
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: handle, body: { widget, consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const rows = (sql: string, ...params: string[]) => {
  const db = new Database(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as Record<string, any>[];
  } finally {
    db.close();
  }
};

describe('offering a tile that runs a project', () => {
  it('is accepted for a ready project of packages of the record: the part is the record\'s, shown before the offer and kept with the version', async () => {
    await setUp();
    const aliceRunner = await world.runner('alice');
    await project('alice', aliceRunner);
    expect((await upload('alice', 'runs')).status).toBe(200);
    const shown = await prepared('alice', 'runs');
    expect(shown.body.problems).toEqual([]);
    expect(shown.body.project).toEqual({
      name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0',
      packages: [{ name: 'garmin-sync', version: '1.0.0' }, { name: 'requests', version: '2.32.0' }, { name: 'urllib3', version: '2.2.0' }],
      lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch',
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(shown.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'example.json', 'job.py', 'refresh.py']);
    expect(shown.body.hasScript).toBe(true);
    const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'runs', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(made.status).toBe(201);
    expect(made.body.project).toEqual(shown.body.project);
    expect(JSON.stringify(made.body)).not.toContain('--hash');
    // The hub keeps its own copy of the record with the version, the lock's text included.
    const [row] = rows('SELECT project FROM library_versions WHERE entry_id = ?', made.body.id);
    expect(JSON.parse(row!.project)).toEqual({ name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' });
    // Another account sees the same part, what the hub read from the lock.
    expect((await world.api<LibraryEntryFull>('GET', `/api/library/${made.body.id}`, { as: 'bob' })).body.project).toEqual(shown.body.project);
  });

  it('is refused for a name with no record, a repository\'s project and one that is not ready; jobs and a job script only with such a project', async () => {
    await setUp();
    const runner = await world.runner('alice');
    const reasons = async (copy = files()) => {
      expect((await upload('alice', 'runs', copy)).status).toBe(200);
      const shown = await prepared('alice', 'runs');
      // A part goes with it only when nothing of the project is refused.
      if (shown.body.problems.some((p) => p.reason === 'project')) expect(shown.body.project).toBeNull();
      return shown.body.problems.map((p) => `${p.reason}: ${p.message}`);
    };
    expect(await reasons()).toContain('project: widget.json names the project garmin_sync, which your workspace does not have.');
    await repositoryProject('alice', runner);
    expect(await reasons()).toContain('project: The project garmin_sync comes from a repository: only a project of packages from PyPI can go with a tile.');
    // A project of packages whose environment is not whole now.
    expect((await world.api('DELETE', '/api/projects/garmin_sync', { as: 'alice' })).status).toBe(200);
    await project('alice', runner);
    expect((await world.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: [{ name: 'garmin_sync', state: 'building', commit: null, lock: null, env: null, message: null }] } })).status).toBe(200);
    expect(await reasons()).toContain('project: The project garmin_sync is not ready in your workspace: it can go with a tile once it is.');
    expect((await world.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: [{ name: 'garmin_sync', state: 'ready', commit: null, lock: sha(LOCK1), env: 'python', message: null }] } })).status).toBe(200);
    expect(await reasons()).toEqual([]);
    // Jobs without a project, a job script nobody names, two job scripts, queries: refused as ever.
    const { project: _p, ...noProject } = MANIFEST;
    expect(await reasons(files(noProject))).toContain('jobs: A tile with jobs can be offered only when it runs a project of packages of your workspace that is ready.');
    const { jobs: _j, ...noJobs } = MANIFEST;
    expect((await reasons(files(noJobs))).some((r) => r.startsWith('not_allowed: widget.json does not name this script'))).toBe(true);
    const two = { ...MANIFEST, jobs: { import: { command: './job.py import', title: 'Import' }, other: { command: './job.sh', title: 'Other' } } };
    expect((await reasons(files(two, { 'refresh.py': REFRESH, 'job.py': JOB, 'job.sh': '#!/bin/sh\n' }))).some((r) => r.startsWith('jobs: Every job of an offered tile'))).toBe(true);
    expect((await reasons(files({ ...MANIFEST, queries: { all: { sql: 'SELECT 1' } } }))).some((r) => r.startsWith('queries:'))).toBe(true);
  });

  it('the files cannot make a project go with it: a gallery\'s judgment, the builder\'s check without a record and a hand-written part are refused', async () => {
    // readCopy without the caller's word (an idea of a gallery, a contribution) refuses every project.
    const copy = files();
    const read = readCopy(copy, [], 'runs');
    expect(read.project).toBeNull();
    expect(read.problems.map((p) => p.reason)).toEqual(expect.arrayContaining(['project', 'jobs']));
    // A widget.json that writes a project part of its own changes nothing: the part is the record's.
    const forged = files({ ...MANIFEST, projectPart: { lock: 'evil==1.0' } } as Record<string, unknown>);
    const vouched = readCopy(forged, [], 'runs', () => ({ kind: 'packages', ready: true, part: { name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' } }));
    expect(vouched.project?.lock).toBe(LOCK1);
    // The hash shown covers the part: another record, another hash.
    const other = readCopy(copy, [], 'runs', () => ({ kind: 'packages', ready: true, part: { name: 'garmin_sync', package: 'garmin-sync', lock: LOCK2, lockSha256: sha(LOCK2), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' } }));
    const same = readCopy(copy, [], 'runs', () => ({ kind: 'packages', ready: true, part: { name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' } }));
    expect(other.shown).not.toBe(same.shown);
    await setUp();
    // The builder's check (bin/board library prepare --check) answers with the record's part.
    const runner = await world.runner('alice');
    await project('alice', runner);
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Prepare the runs tile', conversation: 'builder' } });
    const run = await runner.waitFor((e) => isTrigger('agent-run')(e) && (e.data as { run?: string }).run === sent.body.run.id);
    const check = await world.api('POST', '/api/library/check', { headers: { authorization: `Bearer ${(run.data as { runToken: string }).runToken}` }, body: { widget: 'runs', files: copy } });
    expect(check.status, check.text).toBe(200);
    expect(check.body).toEqual({ problems: [], warnings: [], offered: null, project: expect.objectContaining({ name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0', hosts: ['connect.garmin.com'] }) });
  });

  it('a version is what was offered: a record that changes after the dialog is shown again (409), and the next offer is a new version with the new part', async () => {
    await setUp();
    const runner = await world.runner('alice');
    await project('alice', runner);
    const first = await offer('alice');
    expect(first.version).toBe(1);
    expect((await upload('alice', 'runs')).status).toBe(200);
    const shown = await prepared('alice', 'runs');
    // The builder updates the project between the dialog and the offer.
    const asked = await world.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: { kind: 'update', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK2, fromLock: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' } });
    expect((await world.api('POST', `/api/projects/requests/${asked.body.id}/approve`, { as: 'alice' })).status).toBe(202);
    expect((await world.api('POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { token: 'alice', body: { ok: true } })).status).toBe(200);
    const stale = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'runs', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('changed');
    expect(stale.body.prepared.project.version).toBe('1.1.0');
    // The entry keeps what was offered until the owner offers again.
    expect((await world.api<LibraryEntryFull>('GET', `/api/library/${first.id}`, { as: 'bob' })).body.project?.version).toBe('1.0.0');
    const second = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'runs', consent: LIBRARY_CONSENT_VERSION, shown: stale.body.prepared.shown } });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ id: first.id, version: 2, project: { version: '1.1.0', lockSha256: sha(LOCK2) } });
    const versions = rows('SELECT version, project FROM library_versions WHERE entry_id = ? ORDER BY version', first.id).map((r) => [r.version, JSON.parse(r.project).lockSha256]);
    expect(versions).toEqual([[1, sha(LOCK1)], [2, sha(LOCK2)]]);
  });

  it('the gallery shared with everyone takes it with the project made from the record, which it lacks, and the purpose typed for it', async () => {
    await setUp({ account: true });
    const runner = await world.runner('alice');
    await project('alice', runner);
    const made = await offer('alice');
    const shared = await world.api('POST', `/api/library/${made.id}/contribution`, {
      as: 'alice',
      body: { consent: GALLERY_PROPOSAL_CONSENT_VERSION, project: made.project!.digest, name: 'runs', credit: null, version: 1, entryVersion: made.version, en: { title: 'Runs', description: 'Your runs' }, purpose: { en: 'Syncs the watch', de: 'Gleicht die Uhr ab' } },
    });
    expect(shared.status, shared.text).toBe(201);
    expect(shared.body.project).toMatchObject({ kind: 'new', name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0', packages: 3, hosts: ['connect.garmin.com'], from: null, to: 1 });
    const byPath = Object.fromEntries((shared.body.project.files as { path: string; content: string }[]).map((f) => [f.path, f.content]));
    expect(Object.keys(byPath).sort()).toEqual(['lock.txt', 'project.json']);
    expect(byPath['lock.txt']).toBe(LOCK1);
    expect(JSON.parse(byPath['project.json']!)).toEqual({ version: 1, package: 'garmin-sync', hosts: ['connect.garmin.com'], purpose: { en: 'Syncs the watch', de: 'Gleicht die Uhr ab' } });
  });
});

describe('taking a tile that runs a project', () => {
  async function offered(): Promise<{ made: LibraryEntryFull; bobRunner: EventStream; bobPage: EventStream }> {
    await setUp();
    const aliceRunner = await world.runner('alice');
    await project('alice', aliceRunner);
    const made = await offer('alice');
    const bobRunner = await world.runner('bob');
    const bobPage = await world.shell('bob');
    await protect('bob');
    return { made, bobRunner, bobPage };
  }
  const take = (made: LibraryEntryFull, over: Record<string, unknown> = {}) =>
    world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { version: made.version, script: 'seen', project: made.project!.digest, ...over } });
  const projects = async (handle: string) => (await world.records(handle)).all(PROJECT);
  const outcomeOf = (page: EventStream, id: string) => page.waitFor((e) => e.event === 'trigger' && (e.data as { id?: string }).id === id);

  it('needs the part seen, with the lock shown, and a workspace with separate users', async () => {
    const { made } = await offered();
    world.separateUsers('bob', false);
    expect((await take(made, { project: undefined })).body.error.code).toBe('project_not_seen');
    expect((await take(made, { project: H('0') })).body.error.code).toBe('changed');
    // The lock's sha256 alone is not the yes to the project shown.
    expect((await take(made, { project: made.project!.lockSha256 })).body.error.code).toBe('changed');
    expect((await take(made, { script: undefined })).body.error.code).toBe('script_not_seen');
    const unprotected = await take(made);
    expect(unprotected.status).toBe(409);
    expect(unprotected.body.error.code).toBe('not_protected');
    expect(await projects('bob')).toEqual([]);
  });

  it('the project first, as the person\'s own request answered at once; the tile only after the runner\'s word, naming the project; the outcome under the id the page waits for', async () => {
    const { made, bobRunner, bobPage } = await offered();
    const taken = await take(made);
    expect(taken.status, taken.text).toBe(202);
    expect(taken.body).toEqual({ trigger: expect.any(String), project: 'installing' });
    const apply = await bobRunner.waitFor(isTrigger('project-apply'));
    expect(apply.data).toMatchObject({ source: 'packages', kind: 'add', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), fromLockSha256: null, hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' });
    // Nothing of the tile goes before the runner's word; the request is the person's, being carried out.
    expect(bobRunner.events.some(isTrigger('library-take'))).toBe(false);
    const page = (await world.api('GET', '/api/projects', { as: 'bob' })).body;
    expect(page.requests[0]).toMatchObject({ kind: 'add', source: 'packages', status: 'applying', take: { entry: made.id, title: 'Runs', by: 'Alice Example' } });
    expect(await projects('bob')).toEqual([]);
    // One take at a time, also while the packages are installed.
    expect((await world.api('POST', '/api/library/st_todo/take', { as: 'bob', body: { version: 1 } })).body.error.code).toBe('take_pending');
    const applyId = (apply.data as { id: string }).id;
    expect((await world.api('POST', `/api/workspace/projects/requests/${applyId}/done`, { token: 'bob', body: { ok: true } })).status).toBe(200);
    // Which entry it came with, and nothing of who offers it.
    expect(await projects('bob')).toMatchObject([{ name: 'garmin_sync', source: 'packages', lockSha256: sha(LOCK1), offered: { entry: made.id, gallery: null } }]);
    expect(JSON.stringify(await projects('bob'))).not.toMatch(/alice/i);
    const tile = await bobRunner.waitFor(isTrigger('library-take'));
    expect(tile.data).toMatchObject({ entry: made.id, name: 'runs', project: { name: 'garmin_sync', lockSha256: sha(LOCK1) } });
    expect((tile.data as { files: { path: string }[] }).files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'job.py', 'refresh.py']);
    const tileId = (tile.data as { id: string }).id;
    expect((await world.api('POST', `/api/workspace/triggers/${tileId}/result`, { token: 'bob', body: { ok: true, message: '', widget: 'runs' } })).status).toBe(200);
    const outcome = await outcomeOf(bobPage, taken.body.trigger);
    expect(outcome.data).toMatchObject({ type: 'library-take', ok: true, entry: made.id, widget: 'runs' });
    expect(await world.hub.context.store.get(idFor('bob'), 'runs')).toBeNull();
    expect(await projects('bob')).toHaveLength(1);
    // The project is one of the person's projects, with who offered it.
    const listed = (await world.api('GET', '/api/projects', { as: 'bob' })).body.projects[0];
    expect(listed).toMatchObject({ name: 'garmin_sync', source: 'packages', offered: { by: 'Alice Example' }, purpose: 'Syncs the watch' });
    // Once the entry is withdrawn, nobody is named as who offers it.
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'alice' })).status).toBeLessThan(300);
    const after = (await world.api('GET', '/api/projects', { as: 'bob' })).body;
    expect(after.projects[0]).toMatchObject({ name: 'garmin_sync', offered: { by: null } });
    expect(after.requests[0]).toMatchObject({ take: { entry: made.id, title: 'Runs', by: null } });
  });

  it('a runner that refuses, or packages that cannot be installed: the take is refused with what it said, and nothing is left', async () => {
    const { made, bobRunner, bobPage } = await offered();
    const taken = await take(made);
    const apply = await bobRunner.waitFor(isTrigger('project-apply'));
    const id = (apply.data as { id: string }).id;
    expect((await world.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'bob', body: { ok: false, message: 'the request is not one this runner can carry out' } })).status).toBe(200);
    const outcome = await outcomeOf(bobPage, taken.body.trigger);
    expect(outcome.data).toMatchObject({ ok: false, message: 'The packages of the project garmin_sync could not be installed, so nothing was taken: the request is not one this runner can carry out' });
    expect((outcome.data as { messageSaid: { code: string } }).messageSaid.code).toBe('library.take.project_failed');
    expect(await projects('bob')).toEqual([]);
    expect(bobRunner.events.some(isTrigger('library-take'))).toBe(false);
    // The take may be tried again at once.
    expect((await take(made)).status).toBe(202);
  });

  it('a tile that is not written after the project was made takes the project away again', async () => {
    const { made, bobRunner, bobPage } = await offered();
    const taken = await take(made);
    const apply = await bobRunner.waitFor(isTrigger('project-apply'));
    expect((await world.api('POST', `/api/workspace/projects/requests/${(apply.data as { id: string }).id}/done`, { token: 'bob', body: { ok: true } })).status).toBe(200);
    const tile = await bobRunner.waitFor(isTrigger('library-take'));
    expect(await projects('bob')).toHaveLength(1);
    expect((await world.api('POST', `/api/workspace/triggers/${(tile.data as { id: string }).id}/result`, { token: 'bob', body: { ok: false, message: 'library-take: the project is not this runner\'s' } })).status).toBe(200);
    const outcome = await outcomeOf(bobPage, taken.body.trigger);
    expect(outcome.data).toMatchObject({ ok: false });
    expect(await projects('bob')).toEqual([]);
    await bobRunner.waitFor(isTrigger('project-remove'));
    expect(await world.hub.context.store.get(idFor('bob'), 'runs')).toBeNull();
  });

  it('a project made for a take that no longer waits is taken away when the runner is done', async () => {
    const { made } = await offered();
    const asked = world.hub.context.server!.projects.takeRequest(await world.records('bob'), { name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' }, { entry: made.id, version: 1, title: 'Runs', gallery: null });
    expect(asked).toMatchObject({ ok: true, kind: 'requested' });
    const id = (asked as { id: string }).id;
    expect((await world.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'bob', body: { ok: true } })).status).toBe(200);
    expect(await projects('bob')).toEqual([]);
  });

  it('the same project there already is used as it is; another one of that name, or no free place, refuses the take with a sentence', async () => {
    const { made, bobRunner, bobPage } = await offered();
    await project('bob', bobRunner);
    const there = await take(made);
    expect(there.body).toEqual({ trigger: expect.any(String), project: 'there' });
    const tile = await bobRunner.waitFor(isTrigger('library-take', there.body.trigger));
    expect(tile.data).toMatchObject({ project: { name: 'garmin_sync', lockSha256: sha(LOCK1) } });
    expect(bobRunner.events.filter(isTrigger('project-apply'))).toHaveLength(1);
    // A failed tile leaves the project that was there before.
    expect((await world.api('POST', `/api/workspace/triggers/${there.body.trigger}/result`, { token: 'bob', body: { ok: false, message: 'no' } })).status).toBe(200);
    await outcomeOf(bobPage, there.body.trigger);
    expect(await projects('bob')).toHaveLength(1);
    // Other hosts: in the way, never replaced.
    expect((await world.api('DELETE', '/api/projects/garmin_sync', { as: 'bob' })).status).toBe(200);
    await project('bob', bobRunner, { hosts: ['connect.garmin.com', 'other.example.org'] });
    const inTheWay = await take(made);
    expect(inTheWay.status).toBe(409);
    expect(inTheWay.body.error).toMatchObject({ code: 'project_in_the_way', message: expect.stringContaining('Remove it in Settings, Projects') });
    expect(inTheWay.body.error.message).toContain('garmin_sync');
    // A repository's of that name: in the way too.
    expect((await world.api('DELETE', '/api/projects/garmin_sync', { as: 'bob' })).status).toBe(200);
    await repositoryProject('bob', bobRunner);
    expect((await take(made)).body.error.code).toBe('project_in_the_way');
    expect((await world.api('DELETE', '/api/projects/garmin_sync', { as: 'bob' })).status).toBe(200);
    // No free place.
    for (let i = 0; i < PROJECT_SLOTS; i++) await project('bob', bobRunner, { name: `p${i}` });
    const full = await take(made);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('too_many_projects');
    expect((await projects('bob')).map((p) => p.name).sort()).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  it('a board on the hub is told it needs a workspace', async () => {
    const { made } = await offered();
    world.addUser('carol');
    world.hub.context.server!.accounts.setWorkspaceMode(idFor('carol'), 'hub');
    await seedHubBoard(world.hub.context, idFor('carol'), 'en');
    const res = await world.api('POST', `/api/library/${made.id}/take`, { as: 'carol', body: { version: made.version, script: 'seen', project: made.project!.digest } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('needs_workspace');
  });
});

describe('an offered tile whose job asks the person one thing', () => {
  const vouch = () => ({ kind: 'packages' as const, ready: true, part: { name: 'garmin_sync', package: 'garmin-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: ['connect.garmin.com'], purpose: 'Syncs the watch' } });
  const ask = {
    label: 'How far back',
    type: 'choice',
    default: '730',
    choices: [
      { value: '365', label: 'The last year' },
      { value: '730', label: 'The last two years' },
    ],
  };

  it('passes with a question that is one, and keeps it in the widget.json who takes it gets; a question that is not one is a fault of widget.json', () => {
    const asking = { ...MANIFEST, jobs: { ...MANIFEST.jobs, import: { ...MANIFEST.jobs.import, ask } } };
    const read = readCopy(files(asking), [], 'runs', vouch);
    expect(read.problems).toEqual([]);
    expect(read.manifest?.jobs?.import?.ask).toEqual(ask);
    expect(JSON.parse(read.files.find((f) => f.path === 'widget.json')!.content).jobs.import.ask).toEqual(ask);
    const wrong = { ...MANIFEST, jobs: { ...MANIFEST.jobs, import: { ...MANIFEST.jobs.import, ask: { ...ask, type: 'text' } } } };
    const refused = readCopy(files(wrong), [], 'runs', vouch);
    expect(refused.problems.map((p) => `${p.reason}: ${p.message}`)).toContain('widget_json: widget.json is not accepted as it is: jobs.import.ask.type must be "choice" or "date"; the job is left out');
  });
});
