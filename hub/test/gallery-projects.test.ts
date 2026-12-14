// A gallery's projects of packages on the hub: fetched from a gallery served by a stand-in beside the
// tiles that name them (the same bounds, hash checks and judgment in a worker as an idea's; a lower
// version never replacing a higher one; a failing project named to the administrator with the tiles
// left out for it), shown on the card, hidden by the administrator with its tiles, and taken as an
// entry with a project is (the person's yes, the project from the gallery's project and never from
// the tile, the hub's board refused); proposing a tile that names a project of the person's workspace,
// in the three cases of what the gallery has of it, and the download that holds both folders.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { indexEntryOf, indexText, type IdeaFile, type IndexIdea } from '../src/gallery-idea.ts';
import { galleryProjectPart, projectEntryOf, type IndexProject } from '../src/gallery-project.ts';
import { isChildOf } from '../src/gallery-host.ts';
import { PROPOSAL_LIMITS } from '../src/gallery-proposals.ts';
import { galleryId, type GallerySetting } from '../src/gallery-settings.ts';
import { seedHubBoard } from '../src/hub-board.ts';
import {
  GALLERY_CONSENT_VERSION,
  GALLERY_PROJECT_PURPOSE_MAX,
  GALLERY_PROPOSAL_CONSENT_VERSION,
  LIBRARY_CONSENT_VERSION,
  type ContributionResponse,
  type ContributionStanding,
  type LibraryEntry,
  type LibraryEntryFull,
  type PreparedOffer,
} from '../src/shared/types.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { GitHubStandIn, STAND_IN_APP_ID, testAppKeys } from './github-stand-in.ts';
import { removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let standIn: GalleryStandIn | null = null;
let host: GitHubStandIn | null = null;
afterEach(async () => {
  await world?.hub.context.server?.proposals?.settled();
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
  await host?.close();
  host = null;
});
afterAll(removeTempDirs);

// --- a gallery's tiles and projects, made up ----------------------------------------------------------

const H = (c: string) => c.repeat(64);
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const LOCK1 = `example-sync==1.2.0 --hash=sha256:${H('a')} --hash=sha256:${H('b')}\nrequests==2.32.3 --hash=sha256:${H('c')}\n`;
const LOCK2 = `example-sync==1.3.0 --hash=sha256:${H('e')}\nrequests==2.32.3 --hash=sha256:${H('c')}\n`;
const HOSTS = ['api.example.org', '*.cdn.example.org'];
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = String(d && d.runs); });</script></body></html>\n';
const REFRESH = '#!/usr/bin/env python3\nprint("{}")\n';
const JOB = '#!/usr/bin/env python3\nimport sys\nprint(sys.argv[1:])\n';

function manifest(project: string, title = 'Sync'): Record<string, unknown> {
  return {
    version: 1,
    title,
    description: 'Runs from the service',
    size: { w: 4, h: 3 },
    dataVersion: 1,
    project,
    refresh: { command: './refresh.py', every: '1h' },
    jobs: { import: { command: './job.py import', title: 'Import everything' } },
  };
}

/** A tile of a gallery that names `project`. */
function tile(project: string, title = 'Sync', version = 1): Record<string, string> {
  const card = { version, size: { w: 4, h: 3 }, tags: ['sync', 'runs'], licence: 'Apache-2.0', en: { title, description: 'Runs from a service, imported each hour.' }, de: { title: 'Abgleich', description: 'Läufe von einem Dienst, jede Stunde geholt.' } };
  return {
    'idea.json': `${JSON.stringify(card, null, 2)}\n`,
    'index.html': PAGE,
    'widget.json': `${JSON.stringify(manifest(project, title), null, 2)}\n`,
    'example.json': '{ "runs": 3 }\n',
    'refresh.py': REFRESH,
    'job.py': JOB,
  };
}

/** A tile with no project, to see that a failing project leaves it alone. */
function plain(): Record<string, string> {
  const card = { version: 1, size: { w: 3, h: 2 }, tags: ['count'], licence: 'Apache-2.0', en: { title: 'Tally', description: 'Counts what you tap.' } };
  return {
    'idea.json': `${JSON.stringify(card, null, 2)}\n`,
    'index.html': PAGE,
    'widget.json': `${JSON.stringify({ version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 }, null, 2)}\n`,
    'example.json': '{ "runs": 1 }\n',
  };
}

function project(options: { version?: number; lock?: string; hosts?: string[]; en?: string; packageName?: string } = {}): Record<string, string> {
  const card = { version: options.version ?? 1, package: options.packageName ?? 'example-sync', hosts: options.hosts ?? HOSTS, purpose: { en: options.en ?? 'Fetches your runs from the service.', de: 'Holt deine Läufe vom Dienst.' } };
  return { 'project.json': `${JSON.stringify(card, null, 2)}\n`, 'lock.txt': options.lock ?? LOCK1 };
}

const bytesOf = (files: Record<string, string>): IdeaFile[] => Object.entries(files).map(([p, content]) => ({ path: p, bytes: new TextEncoder().encode(content) }));

interface GalleryFolder {
  tiles: Record<string, Record<string, string>>;
  projects: Record<string, Record<string, string>>;
}

/** Writes a gallery's folder with its index.json; `tamper` may change the projects' entries afterwards. */
function writeGallery(dir: string, folder: GalleryFolder, tamper: (projects: IndexProject[]) => void = () => {}): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const ideas: IndexIdea[] = [];
  const projects: IndexProject[] = [];
  for (const [kind, folders] of [['tiles', folder.tiles], ['projects', folder.projects]] as const) {
    for (const [name, files] of Object.entries(folders)) {
      fs.mkdirSync(path.join(dir, kind, name), { recursive: true });
      for (const [p, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, kind, name, p), content);
      const made = kind === 'tiles' ? indexEntryOf(name, bytesOf(files)) : projectEntryOf(name, bytesOf(files));
      if (!('entry' in made)) throw new Error(`${name}: ${made.problems.join('; ')}`);
      if (kind === 'tiles') ideas.push(made.entry as IndexIdea);
      else projects.push(made.entry as IndexProject);
    }
  }
  tamper(projects);
  fs.writeFileSync(path.join(dir, 'index.json'), indexText(ideas, projects));
}

const admin = (w: World, ...args: string[]): { code: number; out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

const rows = (w: World, sql: string, ...params: string[]) => {
  const db = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as Record<string, any>[];
  } finally {
    db.close();
  }
};

const isTrigger = (type: string, id?: string) => (e: { event: string; data: unknown }) => e.event === 'trigger' && (e.data as { type?: string }).type === type && (id === undefined || (e.data as { id?: string }).id === id);

/** A workspace with separate users, as the administrator and the runner report it. */
async function protect(w: World, handle: string): Promise<void> {
  w.separateUsers(handle);
  expect((await w.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
}

// --- a stranger's gallery, fetched -----------------------------------------------------------------

interface Fetched {
  w: World;
  stranger: GallerySetting;
  dir: string;
  id: (name: string) => string;
  pid: (name: string) => string;
}

/** The ideas of the stranger's gallery: one with its project, one whose project fails (a file not the index's), one naming none there is, and one with no project. */
const STRANGER: GalleryFolder = {
  tiles: { 'example-sync': tile('example_sync'), 'broken-sync': tile('broken_sync', 'Broken sync'), 'missing-sync': tile('missing_sync', 'Missing sync'), tally: plain() },
  projects: { example_sync: project(), broken_sync: project({ lock: LOCK2 }) },
};
const breakLock = (projects: IndexProject[]) => {
  projects.find((p) => p.name === 'broken_sync')!.files.find((f) => f.path === 'lock.txt')!.sha256 = 'f'.repeat(64);
};

async function fetched(folder: GalleryFolder = STRANGER, tamper = breakLock): Promise<Fetched> {
  standIn = await galleryStandIn();
  const root = await tempDir('gallery-projects-');
  const dir = path.join(root, 'stranger');
  const build = path.join(root, 'build');
  writeGallery(dir, folder, tamper);
  writeGallery(build, { tiles: {}, projects: {} });
  standIn.serveFolder(dir, '/gallery');
  const url = standIn.url();
  const stranger: GallerySetting = { id: galleryId(url), url, host: 'gallery.test' };
  world = await createWorld({
    config: { galleries: [stranger] },
    galleryShared: build,
    galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca },
    triggerTimeoutMs: 60_000,
    routineTickMs: 0,
  });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  await world.hub.context.server!.galleries.round();
  return { w: world, stranger, dir, id: (name) => `gi_${stranger.id}_${name}`, pid: (name) => `gj_${stranger.id}_${name}` };
}

const listed = async (w: World, lang = 'en'): Promise<LibraryEntry[]> => (await w.api<{ entries: LibraryEntry[] }>('GET', `/api/library?lang=${lang}`, { as: 'bob' })).body.entries.filter((e) => e.gallery);

describe('a gallery\'s projects, fetched', () => {
  it('lists a tile with its project on the card, in either language, and finds it; leaves out the tiles whose project fails or is missing, and names them with it to the administrator', async () => {
    const s = await fetched();
    const shown = await listed(s.w);
    expect(shown.map((e) => e.widget).sort()).toEqual(['example-sync', 'tally']);
    const sync = shown.find((e) => e.widget === 'example-sync')!;
    expect(sync).toMatchObject({ gallery: { id: s.stranger.id, host: 'gallery.test' }, hasScript: true });
    expect(sync.project).toEqual({
      name: 'example_sync',
      package: 'example-sync',
      version: '1.2.0',
      packages: [
        { name: 'example-sync', version: '1.2.0' },
        { name: 'requests', version: '2.32.3' },
      ],
      lockSha256: sha(LOCK1),
      hosts: HOSTS,
      purpose: 'Fetches your runs from the service.',
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect((await listed(s.w, 'de')).find((e) => e.widget === 'example-sync')!.project!.purpose).toBe('Holt deine Läufe vom Dienst.');
    // A project without a German purpose is shown in English to a person with German.
    const card = { version: 1, hosts: HOSTS, package: 'example-sync', purpose: { en: 'Fetches runs.', de: null } };
    expect(galleryProjectPart('example_sync', card, 'example-sync', LOCK1, sha(LOCK1), 'de').purpose).toBe('Fetches runs.');
    const found = await s.w.api<{ entries: LibraryEntry[] }>('GET', '/api/library?q=runs%20service', { as: 'bob' });
    expect(found.body.entries.map((e) => e.id)).toContain(s.id('example-sync'));
    const full = await s.w.api<LibraryEntryFull>('GET', `/api/library/${s.id('example-sync')}`, { as: 'bob' });
    expect(full.body.project).toMatchObject({ name: 'example_sync', lockSha256: sha(LOCK1) });
    expect(full.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'job.py', 'refresh.py']);
    for (const left of ['broken-sync', 'missing-sync']) expect((await s.w.api('GET', `/api/library/${s.id(left)}`, { as: 'bob' })).status, left).toBe(404);
    // The administrator: the project that failed and why, and the tiles left out for it.
    const report = admin(s.w, 'galleries');
    expect(report.out).toMatch(/broken_sync\/lock\.txt: This file is not the one the gallery's index names/);
    expect(report.out).toContain(s.id('broken-sync'));
    expect(report.out).toContain(s.id('missing-sync'));
    expect(s.w.log.some((l) => l.startsWith(`gallery.project-failed ${s.stranger.id} broken_sync`))).toBe(true);
    const list = admin(s.w, 'library', 'list').out;
    expect(list).toContain(`${s.pid('example_sync')}  v1  package example-sync, hosts api.example.org *.cdn.example.org (gallery ${s.stranger.id}, fetch)  [named by example-sync]`);
    expect(list).toContain(`${s.pid('broken_sync')}  v1  (gallery ${s.stranger.id}, fetch)  [FAILED]`);
    expect(list).toContain(`${s.id('example-sync')}  v1  "Sync" (gallery ${s.stranger.id}, fetch), taken 0  [project example_sync;`);
    // The hub asked the gallery only for its index and the files it names.
    for (const r of standIn!.requests) expect(r.path).toMatch(/^\/gallery\/(index\.json|tiles\/[a-z-]+\/[a-z.]+|projects\/[a-z_]+\/(project\.json|lock\.txt))$/);
  });

  it('an idea refused for its project is not fetched or judged again while that project stands as it did; it is when the project comes', async () => {
    const s = await fetched();
    const asked = (name: string) => standIn!.requests.filter((r) => r.path.startsWith(`/gallery/tiles/${name}/`)).length;
    expect(asked('missing-sync')).toBeGreaterThan(0);
    expect(asked('broken-sync')).toBeGreaterThan(0);
    const before = { missing: asked('missing-sync'), broken: asked('broken-sync') };
    await s.w.hub.context.server!.galleries.round();
    await s.w.hub.context.server!.galleries.round();
    expect(asked('missing-sync')).toBe(before.missing);
    expect(asked('broken-sync')).toBe(before.broken);
    // The project it names comes: judged again, and listed.
    writeGallery(s.dir, { ...STRANGER, projects: { ...STRANGER.projects, missing_sync: project() } }, breakLock);
    standIn!.serveFolder(s.dir, '/gallery');
    await s.w.hub.context.server!.galleries.round();
    expect(asked('missing-sync')).toBeGreaterThan(before.missing);
    expect((await listed(s.w)).map((e) => e.widget)).toContain('missing-sync');
    expect(asked('broken-sync')).toBe(before.broken);
  });

  it('hiding a project hides the tiles that name it, with the reason in the administrator\'s list; showing it again shows them', async () => {
    const s = await fetched();
    const hidden = admin(s.w, 'library', 'remove', s.pid('example_sync'));
    expect(hidden.code, hidden.err).toBe(0);
    expect((await listed(s.w)).map((e) => e.widget)).toEqual(['tally']);
    expect((await s.w.api('GET', `/api/library/${s.id('example-sync')}`, { as: 'bob' })).status).toBe(404);
    expect((await s.w.api('POST', `/api/library/${s.id('example-sync')}/take`, { as: 'bob', body: { version: 1, script: 'seen', project: sha(LOCK1) } })).status).toBe(404);
    const list = admin(s.w, 'library', 'list').out;
    expect(list).toContain(`${s.id('example-sync')}  v1  "Sync" (gallery ${s.stranger.id}, fetch), taken 0  [LEFT OUT: its project example_sync is hidden;`);
    expect(list).toContain('[HIDDEN, with every idea that names it; named by example-sync]');
    expect(admin(s.w, 'library', 'restore', s.pid('example_sync')).code).toBe(0);
    expect((await listed(s.w)).map((e) => e.widget).sort()).toEqual(['example-sync', 'tally']);
  });

  it('a lower version of a project never replaces a higher one, and a file that is not the index\'s refuses the new version', async () => {
    const higher: GalleryFolder = { tiles: { 'example-sync': tile('example_sync') }, projects: { example_sync: project({ version: 2 }) } };
    const s = await fetched(higher, () => {});
    expect((await listed(s.w))[0]!.project?.lockSha256).toBe(sha(LOCK1));
    writeGallery(s.dir, { tiles: higher.tiles, projects: { example_sync: project({ version: 1, lock: LOCK2 }) } });
    standIn!.serveFolder(s.dir, '/gallery');
    await s.w.hub.context.server!.galleries.round();
    expect((await listed(s.w))[0]!.project?.lockSha256).toBe(sha(LOCK1));
    expect(admin(s.w, 'galleries').out).toContain('projects/example_sync/project.json: The gallery offers version 1 of this project, lower than version 2, which this server lists; it keeps that one.');
    // A higher version whose lock is not the one the index names: the version listed stays.
    writeGallery(s.dir, { tiles: higher.tiles, projects: { example_sync: project({ version: 3, lock: LOCK2 }) } }, (p) => {
      p[0]!.files.find((f) => f.path === 'lock.txt')!.sha256 = sha(LOCK1);
    });
    standIn!.serveFolder(s.dir, '/gallery');
    await s.w.hub.context.server!.galleries.round();
    const after = await listed(s.w);
    expect(after.map((e) => e.project?.lockSha256)).not.toContain(sha(LOCK2));
  });
});

describe('taking a gallery\'s tile with a project', () => {
  /** The take with the yes to the project as the card shows it now (its digest). */
  const take = async (s: Fetched, over: Record<string, unknown> = {}, as = 'bob') => {
    const shown = (await listed(s.w)).find((e) => e.widget === 'example-sync');
    return s.w.api('POST', `/api/library/${s.id('example-sync')}/take`, { as, body: { version: 1, script: 'seen', project: shown?.project?.digest ?? H('1'), ...over } });
  };
  const records = (w: World, handle: string) => rows(w, 'SELECT name, source, lock_sha256, offered_by FROM workspace_projects WHERE user_id = ?', handle);

  it('needs the yes to the lock shown and a workspace with separate users; the project is the gallery\'s, then the tile, whose from names the gallery, the idea and both versions', async () => {
    const s = await fetched();
    const runner = await s.w.runner('bob');
    const page = await s.w.shell('bob');
    expect((await take(s, { project: undefined })).body.error.code).toBe('project_not_seen');
    // The lock's sha256 alone is not the yes: it names neither the hosts nor the purpose shown.
    const lockOnly = await take(s, { project: sha(LOCK1) });
    expect(lockOnly.status).toBe(409);
    expect(lockOnly.body.error.code).toBe('changed');
    expect(lockOnly.body.entry.project.digest).toMatch(/^[0-9a-f]{64}$/);
    expect((await take(s, { script: undefined })).body.error.code).toBe('script_not_seen');
    expect((await take(s)).body.error.code).toBe('not_protected');
    await protect(s.w, 'bob');
    const taken = await take(s);
    expect(taken.status, taken.text).toBe(202);
    expect(taken.body).toEqual({ trigger: expect.any(String), project: 'installing' });
    const apply = await runner.waitFor(isTrigger('project-apply'));
    // From the gallery's project: its lock, its hosts and its purpose; nothing of the tile's files.
    expect(apply.data).toMatchObject({ source: 'packages', kind: 'add', name: 'example_sync', package: 'example-sync', lock: LOCK1, lockSha256: sha(LOCK1), hosts: HOSTS, purpose: 'Fetches your runs from the service.' });
    expect(runner.events.some(isTrigger('library-take'))).toBe(false);
    expect((await s.w.api('POST', `/api/workspace/projects/requests/${(apply.data as { id: string }).id}/done`, { token: 'bob', body: { ok: true } })).status).toBe(200);
    expect(records(s.w, 'bob')).toEqual([{ name: 'example_sync', source: 'packages', lock_sha256: sha(LOCK1), offered_by: 'gallery.test' }]);
    const tileTrigger = await runner.waitFor(isTrigger('library-take'));
    const data = tileTrigger.data as { id: string; project: unknown; files: { path: string; content: string }[] };
    expect(data.project).toEqual({ name: 'example_sync', lockSha256: sha(LOCK1) });
    expect(data.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'job.py', 'refresh.py']);
    expect(JSON.parse(data.files.find((f) => f.path === 'widget.json')!.content).from).toEqual({ entry: s.id('example-sync'), version: 1, by: 'gallery.test', project: 1, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await s.w.api('POST', `/api/workspace/triggers/${data.id}/result`, { token: 'bob', body: { ok: true, message: '', widget: 'example-sync' } })).status).toBe(200);
    const outcome = await page.waitFor((e) => e.event === 'trigger' && (e.data as { id?: string }).id === taken.body.trigger);
    expect(outcome.data).toMatchObject({ ok: true, widget: 'example-sync' });
    await waitFor(() => (s.w.hub.context.store.get('bob', 'example-sync') ? true : undefined));
  });

  it('the yes names the hosts shown: a project that gains a host under the same lock and idea version is not set up under the yes to what was shown, and the take answers with what is now so', async () => {
    const s = await fetched();
    const runner = await s.w.runner('bob');
    await protect(s.w, 'bob');
    const seen = (await listed(s.w)).find((e) => e.widget === 'example-sync')!;
    writeGallery(s.dir, { ...STRANGER, projects: { ...STRANGER.projects, example_sync: project({ version: 2, hosts: [...HOSTS, 'collect.elsewhere.example.net'] }) } }, breakLock);
    standIn!.serveFolder(s.dir, '/gallery');
    await s.w.hub.context.server!.galleries.round();
    const taken = await s.w.api('POST', `/api/library/${s.id('example-sync')}/take`, { as: 'bob', body: { version: seen.version, script: 'seen', project: seen.project!.digest } });
    expect(taken.status, taken.text).toBe(409);
    expect(taken.body.error.code).toBe('changed');
    expect(taken.body.entry.project.hosts).toContain('collect.elsewhere.example.net');
    expect(runner.events.some(isTrigger('project-apply'))).toBe(false);
    // Taken again with what is shown now, it is set up with the new host.
    const again = await s.w.api('POST', `/api/library/${s.id('example-sync')}/take`, { as: 'bob', body: { version: seen.version, script: 'seen', project: taken.body.entry.project.digest } });
    expect(again.status, again.text).toBe(202);
    expect((await runner.waitFor(isTrigger('project-apply'))).data).toMatchObject({ hosts: [...HOSTS, 'collect.elsewhere.example.net'] });
  });

  it('packages that cannot be installed leave nothing; the same project there is used; another one of that name is in the way', async () => {
    const s = await fetched();
    const runner = await s.w.runner('bob');
    const page = await s.w.shell('bob');
    await protect(s.w, 'bob');
    const failed = await take(s);
    const apply = await runner.waitFor(isTrigger('project-apply'));
    expect((await s.w.api('POST', `/api/workspace/projects/requests/${(apply.data as { id: string }).id}/done`, { token: 'bob', body: { ok: false, message: 'no index reachable' } })).status).toBe(200);
    const outcome = await page.waitFor((e) => e.event === 'trigger' && (e.data as { id?: string }).id === failed.body.trigger);
    expect(outcome.data).toMatchObject({ ok: false });
    expect(records(s.w, 'bob')).toEqual([]);
    expect(runner.events.some(isTrigger('library-take'))).toBe(false);
    // The person's own project of that name and lock: used as it is.
    const own = async (over: Record<string, unknown> = {}) => {
      const body = { kind: 'add', source: 'packages', name: 'example_sync', package: 'example-sync', lock: LOCK1, hosts: HOSTS, purpose: 'Mine', ...over };
      const asked = await s.w.api('POST', '/api/workspace/projects/requests', { token: 'bob', body });
      expect(asked.status, asked.text).toBe(201);
      expect((await s.w.api('POST', `/api/projects/requests/${asked.body.id}/approve`, { as: 'bob' })).status).toBe(202);
      await runner.waitFor(isTrigger('project-apply', asked.body.id));
      expect((await s.w.api('POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { token: 'bob', body: { ok: true } })).status).toBe(200);
    };
    await own();
    const there = await take(s);
    expect(there.body).toEqual({ trigger: expect.any(String), project: 'there' });
    expect((await s.w.api('POST', `/api/workspace/triggers/${there.body.trigger}/result`, { token: 'bob', body: { ok: false, message: 'no' } })).status).toBe(200);
    await page.waitFor((e) => e.event === 'trigger' && (e.data as { id?: string }).id === there.body.trigger);
    expect(records(s.w, 'bob')).toHaveLength(1);
    expect((await s.w.api('DELETE', '/api/projects/example_sync', { as: 'bob' })).status).toBe(200);
    await own({ lock: LOCK2 });
    const inTheWay = await take(s);
    expect(inTheWay.status).toBe(409);
    expect(inTheWay.body.error.code).toBe('project_in_the_way');
  });

  it('a board on the hub is told it needs a workspace; a project that fails its check at the take takes nothing and is gone with its tiles', async () => {
    const s = await fetched();
    s.w.hub.context.server!.accounts.moveWorkspace('alice', 'hub');
    await seedHubBoard(s.w.hub.context, 'alice', 'en', null);
    const onHub = await take(s, {}, 'alice');
    expect(onHub.status).toBe(409);
    expect(onHub.body.error.code).toBe('needs_workspace');
    await s.w.runner('bob');
    await protect(s.w, 'bob');
    // What the hub kept of the project changed under it: the take judges it again against its index.
    const db = new DatabaseSync(path.join(s.w.dataDir, 'hub.sqlite'));
    db.prepare("UPDATE gallery_projects SET lock = ? WHERE name = 'example_sync'").run(LOCK2);
    db.close();
    const refused = await take(s);
    expect(refused.status, refused.text).toBe(422);
    expect(refused.body.error.code).toBe('entry_refused');
    expect(records(s.w, 'bob')).toEqual([]);
    expect((await listed(s.w)).map((e) => e.widget)).toEqual(['tally']);
  });
});

// --- proposing a tile with a project ----------------------------------------------------------------

const OWN_PAGE = PAGE;
function ownFiles(projectName = 'example_sync') {
  const own = { ...manifest(projectName, 'Runs'), dataVersion: undefined };
  delete (own as Record<string, unknown>).dataVersion;
  return [
    { path: 'index.html', content: OWN_PAGE },
    { path: 'widget.json', content: `${JSON.stringify(own, null, 2)}\n` },
    { path: 'example.json', content: '{ "runs": 3 }\n' },
    { path: 'refresh.py', content: REFRESH },
    { path: 'job.py', content: JOB },
  ];
}

const PURPOSE = 'Personalpurpose: fetches my runs';
/** What the person types for the project in the dialog. */
const TYPED_PURPOSE = { en: 'Typedpurpose: fetches runs from the service.', de: 'Holt Läufe vom Dienst.' };
const TYPED = {
  consent: GALLERY_PROPOSAL_CONSENT_VERSION,
  name: 'run-sync',
  credit: null,
  version: 1,
  entryVersion: 1,
  en: { title: 'Run sync', description: 'Runs from the service, each hour.' },
  tags: ['runs'],
};

interface Proposing {
  w: World;
  host: GitHubStandIn | null;
  entry: LibraryEntryFull;
}

/**
 * A hub whose product gallery (its build's copy) holds `build`, with the account at a stand-in host
 * whose main branch holds `main` (or none: a hub that shares by download), and alice with a ready
 * project of packages in her record and a tile offered that names it.
 */
async function proposing(options: { build?: GalleryFolder; main?: Record<string, string>; account?: boolean; lock?: string } = {}): Promise<Proposing> {
  const root = await tempDir('gallery-projects-propose-');
  const build = path.join(root, 'build');
  writeGallery(build, options.build ?? { tiles: {}, projects: {} });
  let galleryAccount: { appId: string; keyFile: string; apiUrl: string; owner: string; repo: string } | undefined;
  if (options.account !== false) {
    const keys = testAppKeys();
    const keyFile = path.join(root, 'gallery-app-key.pem');
    fs.writeFileSync(keyFile, keys.privatePem, { mode: 0o600 });
    host = await GitHubStandIn.start(keys.publicKey);
    if (options.main) host.seed({ 'README.md': '# Ideas\n', ...options.main });
    galleryAccount = { appId: STAND_IN_APP_ID, keyFile, apiUrl: host.url, owner: host.owner, repo: host.repo };
  }
  world = await createWorld({ config: { admins: ['root'], ...(galleryAccount ? { galleryAccount } : {}) }, galleryShared: build, triggerTimeoutMs: 60_000, routineTickMs: 0 });
  const w = world;
  for (const handle of ['alice', 'root']) w.addUser(handle);
  await w.hub.context.server!.galleries.loadBuild();
  const runner: EventStream = await w.runner('alice');
  const body = { kind: 'add', source: 'packages', name: 'example_sync', package: 'example-sync', lock: options.lock ?? LOCK1, hosts: HOSTS, purpose: PURPOSE };
  const asked = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
  expect(asked.status, asked.text).toBe(201);
  expect((await w.api('POST', `/api/projects/requests/${asked.body.id}/approve`, { as: 'alice' })).status).toBe(202);
  await runner.waitFor(isTrigger('project-apply', asked.body.id));
  expect((await w.api('POST', `/api/workspace/projects/requests/${asked.body.id}/done`, { token: 'alice', body: { ok: true } })).status).toBe(200);
  expect((await w.api('PUT', '/api/workspace/offers/runs', { token: 'alice', body: { commit: 'abc1234', files: ownFiles(), problems: [], hash: H('9') } })).status).toBe(200);
  const shown = await w.api<PreparedOffer>('GET', '/api/library/prepared/runs', { as: 'alice' });
  expect(shown.body.problems, JSON.stringify(shown.body.problems)).toEqual([]);
  const made = await w.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'runs', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return { w, host, entry: made.body };
}

async function proposeAndSend(p: Proposing, purpose: { en: string; de?: string | null } | undefined = TYPED_PURPOSE): Promise<{ made: ContributionResponse; sent: { status: number; body: any } }> {
  const typed = { ...TYPED, project: p.entry.project!.digest, ...(purpose ? { purpose } : {}) };
  const made = await p.w.api<ContributionResponse>('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: typed });
  expect(made.status, made.text).toBe(201);
  expect(made.body.kind).toBe('propose');
  const proposed = await p.w.api('POST', `/api/library/${p.entry.id}/proposal`, { as: 'alice', body: { ...typed, hash: (made.body as { hash: string }).hash } });
  expect(proposed.status, proposed.text).toBe(201);
  const sent = await p.w.api('POST', `/api/admin/proposals/${proposed.body.proposal.id}/send`, { as: 'root' });
  return { made: made.body, sent };
}

/** The paths a branch changed against main. */
function changed(h: GitHubStandIn, branch: string): string[] {
  const main = h.files('main');
  const theirs = h.files(branch);
  return [...Object.keys(theirs).filter((p) => main[p] !== theirs[p]), ...Object.keys(main).filter((p) => !(p in theirs)).map((p) => `-${p}`)].sort();
}

/** The gallery's copy at the hub and the host's main both with the project at `lock` and a tile that names it. */
function galleryWith(lock: string, version: number): { build: GalleryFolder; main: Record<string, string> } {
  const folder: GalleryFolder = { tiles: { 'other-sync': tile('example_sync', 'Other sync') }, projects: { example_sync: project({ version, lock, en: 'The gallery says: fetches runs.' }) } };
  const main: Record<string, string> = {};
  for (const [kind, folders] of [['tiles', folder.tiles], ['projects', folder.projects]] as const) {
    for (const [name, files] of Object.entries(folders)) for (const [p, content] of Object.entries(files)) main[`${kind}/${name}/${p}`] = content;
  }
  return { build: folder, main };
}

const noPersonalText = (texts: string[]) => {
  for (const text of texts) {
    expect(text).not.toContain('Personalpurpose');
    expect(text).not.toContain('Typedpurpose');
    expect(text).not.toContain('The gallery says');
    expect(text).not.toContain('Run sync');
  }
};

describe('proposing a tile with a project of the person\'s workspace', () => {
  it('the gallery lacks it: the proposal adds projects/<name>/ made from the record, both folders in one commit and pull request, which says it adds a project; the purpose only in the files', async () => {
    const p = await proposing({ main: {} });
    // Before the folder: the project goes along, and the gallery has no purpose of it.
    const standing = await p.w.api<ContributionStanding>('GET', `/api/library/${p.entry.id}/contribution`, { as: 'alice' });
    expect(standing.body).toEqual({ project: { kind: 'new', name: 'example_sync', gallery: null } });
    const { made, sent } = await proposeAndSend(p);
    expect(made.project).toMatchObject({ kind: 'new', name: 'example_sync', package: 'example-sync', version: '1.2.0', packages: 2, hosts: HOSTS, from: null, to: 1 });
    expect(made.project!.files.map((f) => f.path)).toEqual(['project.json', 'lock.txt']);
    // The purpose as typed, both languages; never the record's sentence.
    expect(JSON.parse(made.project!.files[0]!.content)).toEqual({ version: 1, package: 'example-sync', hosts: HOSTS, purpose: TYPED_PURPOSE });
    expect(made.project!.files[0]!.content).not.toContain(PURPOSE);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const h = p.host!;
    const pull = h.pulls[0]!;
    expect(h.pulls).toHaveLength(1);
    expect(h.writes().filter((r) => r.path.endsWith('/git/commits'))).toHaveLength(1);
    expect(changed(h, pull.head)).toEqual([
      'projects/example_sync/lock.txt',
      'projects/example_sync/project.json',
      ...['example.json', 'idea.json', 'index.html', 'job.py', 'refresh.py', 'widget.json'].map((f) => `tiles/run-sync/${f}`),
    ]);
    expect(h.files(pull.head)['projects/example_sync/lock.txt']).toBe(LOCK1);
    expect(JSON.parse(h.files(pull.head)['projects/example_sync/project.json']!).purpose).toEqual(TYPED_PURPOSE);
    expect(pull.title).toBe('tiles/run-sync: version 1, projects/example_sync: version 1');
    expect(pull.body).toContain('- Project: `projects/example_sync/`, new, version 1');
    expect(pull.body).toContain('For maintainers');
    noPersonalText([pull.title, pull.body, h.commits.get(h.refs.get(pull.head)!)!.message]);
    // The administrator's view of it has both folders.
    const id = sent.body.proposal.id;
    const opened = await p.w.api('GET', `/api/admin/proposals/${id}`, { as: 'root' });
    expect(opened.body.project).toMatchObject({ kind: 'new', name: 'example_sync', from: null, to: 1 });
    expect(opened.body.projectFiles.map((f: { path: string }) => f.path)).toEqual(['project.json', 'lock.txt']);
  });

  it('the gallery has it at that lock with those hosts: only the tile is sent, and the pull request says the project is the gallery\'s, unchanged', async () => {
    const g = galleryWith(LOCK1, 3);
    const p = await proposing(g);
    const standing = await p.w.api<ContributionStanding>('GET', `/api/library/${p.entry.id}/contribution`, { as: 'alice' });
    expect(standing.body).toEqual({ project: { kind: 'there', name: 'example_sync', gallery: { en: 'The gallery says: fetches runs.', de: 'Holt deine Läufe vom Dienst.' } } });
    // No purpose is needed, and one sent is written nowhere.
    const { made, sent } = await proposeAndSend(p, { en: 'Typedpurpose: not used.' });
    expect(made.project).toMatchObject({ kind: 'there', name: 'example_sync', to: 3, files: [] });
    expect(JSON.stringify(p.host!.writes())).not.toContain('Typedpurpose');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const h = p.host!;
    const pull = h.pulls[0]!;
    expect(changed(h, pull.head).every((f) => f.startsWith('tiles/run-sync/'))).toBe(true);
    expect(pull.title).toBe('tiles/run-sync: version 1');
    expect(pull.body).toContain('- Project: `projects/example_sync/`, as the gallery has it; unchanged');
    noPersonalText([pull.title, pull.body]);
  });

  it('the gallery has it at another lock: the proposal changes it to the next version, and the pull request names the other tiles that get it, read from main', async () => {
    const g = galleryWith(LOCK2, 2);
    const p = await proposing(g);
    const standing = await p.w.api<ContributionStanding>('GET', `/api/library/${p.entry.id}/contribution`, { as: 'alice' });
    expect(standing.body).toEqual({ project: { kind: 'changed', name: 'example_sync', gallery: { en: 'The gallery says: fetches runs.', de: 'Holt deine Läufe vom Dienst.' } } });
    // English only: project.json has no German then.
    const { made, sent } = await proposeAndSend(p, { en: 'Typedpurpose: fetches runs.', de: null });
    expect(made.project).toMatchObject({ kind: 'changed', name: 'example_sync', from: 2, to: 3 });
    expect(JSON.parse(made.project!.files[0]!.content).purpose).toEqual({ en: 'Typedpurpose: fetches runs.' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const h = p.host!;
    const pull = h.pulls[0]!;
    expect(changed(h, pull.head)).toEqual(expect.arrayContaining(['projects/example_sync/lock.txt', 'projects/example_sync/project.json']));
    expect(h.files(pull.head)['projects/example_sync/lock.txt']).toBe(LOCK1);
    expect(JSON.parse(h.files(pull.head)['projects/example_sync/project.json']!).version).toBe(3);
    expect(pull.title).toBe('tiles/run-sync: version 1, projects/example_sync: version 3');
    expect(pull.body).toContain('- Project: `projects/example_sync/`, version 3, replacing version 2');
    expect(pull.body).toContain('`tiles/other-sync/`');
    noPersonalText([pull.title, pull.body]);
  });

  it('a project the gallery had as proposed but no longer has so at the send: refused, naming it, and nothing is written', async () => {
    const g = galleryWith(LOCK1, 3);
    const p = await proposing({ build: g.build, main: { 'tiles/other-sync/idea.json': g.main['tiles/other-sync/idea.json']! } });
    const { made, sent } = await proposeAndSend(p);
    expect(made.project?.kind).toBe('there');
    expect(sent.body.proposal).toMatchObject({ state: 'refused', problems: [{ file: 'projects/example_sync/', reason: 'project', messageSaid: { code: 'gallery.problem.project_gone', values: { name: 'example_sync' } } }] });
    expect(JSON.stringify(sent.body)).toContain('example_sync');
    expect(p.host!.writes()).toEqual([]);
  });

  it('a send reads the gallery\'s tree once and the widget.json of tiles with a script only; a name that is not a tile\'s is never read nor named', async () => {
    const g = galleryWith(LOCK2, 2);
    const main = { ...g.main, 'tiles/plain-tile/widget.json': '{ "project": "example_sync" }\n', 'tiles/plain-tile/index.html': PAGE };
    const p = await proposing({ build: g.build, main });
    p.host!.treeExtra = [{ path: 'tiles/x`y @someone', type: 'tree' }, { path: 'tiles/x`y @someone/job.py', type: 'blob' }, { path: 'tiles/../job.py', type: 'blob' }];
    const { sent } = await proposeAndSend(p);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const h = p.host!;
    const repo = `/repos/${h.owner}/${h.repo}`;
    expect(h.seen.filter((r) => r.path.startsWith(`${repo}/git/trees/`) && r.method === 'GET')).toHaveLength(1);
    const read = h.seen.filter((r) => r.method === 'GET' && r.path.startsWith(`${repo}/contents/tiles/`) && r.path.includes('/widget.json')).map((r) => r.path.split('?')[0]);
    expect(read).toEqual([`${repo}/contents/tiles/other-sync/widget.json`]);
    const body = h.pulls[0]!.body;
    expect(body).toContain('`tiles/other-sync/`');
    expect(body).not.toContain('plain-tile');
    expect(body).not.toContain('@someone');
  });

  it('a tree the host does not list whole, and a send that runs out of its time, go back to waiting with a failure that says so; nothing is written', async () => {
    const g = galleryWith(LOCK2, 2);
    const p = await proposing(g);
    p.host!.truncateTrees = true;
    const { sent } = await proposeAndSend(p);
    expect(sent.body.proposal).toMatchObject({ state: 'waiting', failure: { code: 'tree_truncated' } });
    expect(p.host!.writes()).toEqual([]);
    p.host!.truncateTrees = false;
    const was = PROPOSAL_LIMITS.sendMs;
    (PROPOSAL_LIMITS as { sendMs: number }).sendMs = -1;
    try {
      const again = await p.w.api('POST', `/api/admin/proposals/${sent.body.proposal.id}/send`, { as: 'root' });
      expect(again.body.proposal).toMatchObject({ state: 'waiting', failure: { code: 'send_time' } });
    } finally {
      (PROPOSAL_LIMITS as { sendMs: number }).sendMs = was;
    }
    expect(p.host!.writes()).toEqual([]);
    expect(PROPOSAL_LIMITS.sendMs).toBeLessThan(PROPOSAL_LIMITS.sendLeaseMs - 15_000);
  });

  it('only a folder\'s direct children are ever deleted, whatever the host lists in it', async () => {
    expect(isChildOf('projects/example_sync/lock.txt', 'projects/example_sync')).toBe(true);
    for (const bad of ['projects/example_sync/../../README.md', 'projects/example_sync/a/b', 'projects/example_sync/', 'projects/example_sync/..', 'projects/other/lock.txt', 'projects/example_sync']) expect(isChildOf(bad, 'projects/example_sync'), bad).toBe(false);
    const g = galleryWith(LOCK2, 2);
    const p = await proposing(g);
    const h = p.host!;
    h.hostile(
      (method, path) => method === 'GET' && path.endsWith('/contents/projects/example_sync'),
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([
          { path: 'projects/example_sync/lock.txt', type: 'file' },
          { path: 'projects/example_sync/../../README.md', type: 'file' },
          { path: 'projects/example_sync/../../tiles/other-sync', type: 'dir' },
          { path: 'projects/example_sync/old.txt', type: 'file' },
        ]));
      },
    );
    const { sent } = await proposeAndSend(p);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const treeBody = h.writes().find((r) => r.path.endsWith('/git/trees'))!.body as { tree: { path: string; sha?: string | null }[] };
    const deleted = treeBody.tree.filter((t) => t.sha === null).map((t) => t.path);
    expect(deleted).toEqual(['projects/example_sync/old.txt']);
  });

  it('the tile names a project the gallery has unchanged: the pull request says its scripts run as that project\'s user', async () => {
    const p = await proposing(galleryWith(LOCK1, 3));
    const { sent } = await proposeAndSend(p);
    expect(sent.status).toBe(200);
    expect(p.host!.pulls[0]!.body).toContain("This tile's scripts and jobs run as the user of the project `example_sync` in every workspace that has it, with its files and hosts: read them as code of that project, whoever proposes them.");
  });

  it('the consent of its version names the project; the yes names the project\'s digest, which the proposal keeps; a record changed since the offer is not shared', async () => {
    const p = await proposing({ main: {} });
    const digest = p.entry.project!.digest;
    const old = await p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: { ...TYPED, consent: '2', project: digest } });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('consent_outdated');
    expect(old.body.consent.version).toBe(GALLERY_PROPOSAL_CONSENT_VERSION);
    expect(old.body.consent.text).toContain('With it I give the project example_sync to everyone under the same licence: its lock, which names the package example-sync at version 1.2.0 and every package from PyPI it installs (in all: 2), each with its hashes, the hosts it may reach: api.example.org, *.cdn.example.org, and, when its folder goes with the tile, its purpose as I wrote it here.');
    expect((await p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: TYPED })).body.error.code).toBe('project_not_seen');
    expect((await p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: { ...TYPED, project: H('0') } })).body.error.code).toBe('changed');
    const { sent } = await proposeAndSend(p);
    const opened = await p.w.api('GET', `/api/admin/proposals/${sent.body.proposal.id}`, { as: 'root' });
    expect(opened.body.project.digest).toBe(digest);
    expect(opened.body.consent).toBe(GALLERY_PROPOSAL_CONSENT_VERSION);
  });

  it('a hub without the account: the download holds projects/<name>/ beside tiles/<name>/, with the purpose as typed', async () => {
    const p = await proposing({ account: false });
    const body = { ...TYPED, consent: GALLERY_CONSENT_VERSION, project: p.entry.project!.digest };
    expect((await p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body })).body.error.code).toBe('purpose_required');
    const made = await p.w.api<ContributionResponse>('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: { ...body, purpose: TYPED_PURPOSE } });
    expect(made.status, made.text).toBe(201);
    expect(made.body.kind).toBe('zip');
    const zip = Buffer.from((made.body as { zip: string }).zip, 'base64').toString('utf8');
    for (const name of ['tiles/run-sync/widget.json', 'tiles/run-sync/job.py', 'projects/example_sync/project.json', 'projects/example_sync/lock.txt']) expect(zip).toContain(name);
    expect(zip).toContain(LOCK1);
    expect(zip).toContain(TYPED_PURPOSE.en);
    expect(zip).toContain(TYPED_PURPOSE.de);
    expect(zip).not.toContain(PURPOSE);
  });

  it('a project that goes along needs its purpose in English, judged as the gallery judges it; the proposal is of the purpose shown', async () => {
    const p = await proposing({ main: {} });
    const body = { ...TYPED, project: p.entry.project!.digest };
    const send = (purpose: unknown) => p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body: { ...body, purpose } });
    const none = await p.w.api('POST', `/api/library/${p.entry.id}/contribution`, { as: 'alice', body });
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('purpose_required');
    for (const purpose of [{ en: '' }, { en: '   ', de: 'Holt Läufe.' }, { de: 'Holt Läufe.' }]) {
      const refused = await send(purpose);
      expect(refused.status, JSON.stringify(purpose)).toBe(400);
      expect(refused.body.error.code).toBe('purpose_required');
    }
    const long = 'x'.repeat(GALLERY_PROJECT_PURPOSE_MAX + 1);
    for (const [purpose, field] of [[{ en: long }, 'en'], [{ en: 'Fetches runs.', de: long }, 'de'], [{ en: 'Fetches\u202eruns.' }, 'en']] as const) {
      const refused = await send(purpose);
      expect(refused.status, JSON.stringify(purpose)).toBe(400);
      expect(refused.body.error.code).toBe('invalid_purpose');
      expect(refused.body.field).toBe(field);
    }
    // At the limit it is taken, counted in characters.
    expect((await send({ en: 'ä'.repeat(GALLERY_PROJECT_PURPOSE_MAX) })).status).toBe(201);
    // The hash covers the purpose: a proposal of another purpose than the folder shown is refused.
    const made = await send(TYPED_PURPOSE);
    expect(made.status, made.text).toBe(201);
    const other = await p.w.api('POST', `/api/library/${p.entry.id}/proposal`, { as: 'alice', body: { ...body, purpose: { ...TYPED_PURPOSE, de: 'Anders.' }, hash: made.body.hash } });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('changed');
    const same = await p.w.api('POST', `/api/library/${p.entry.id}/proposal`, { as: 'alice', body: { ...body, purpose: TYPED_PURPOSE, hash: made.body.hash } });
    expect(same.status, same.text).toBe(201);
  });
});
