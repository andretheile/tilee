// The projects of packages in a gallery that a server follows, beside the tiles that run them. A tile is
// shown with its project, or not at all when that does not pass; and whoever takes it says yes to the
// gallery's project, with every host that it may reach.

import { afterEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { Following, idea, project, runner, type Folder, type Index } from '../support/galleries.ts';
import { Library } from '../support/library.ts';
import { HOSTS, LOCK, NEXT_LOCK, PACKAGES, ProjectWorkspace, sha256 } from '../support/projects.ts';
import type { LibraryEntry } from '../support/types.ts';

let here: Following;
afterEach(() => here.close());

/** One tile with its project, one whose project fails, one that names a project the gallery has not, and one without any. */
const TILES = { 'broken-sync': runner({ title: 'Broken sync', project: 'broken_sync' }), 'missing-sync': runner({ title: 'Missing sync', project: 'missing_sync' }), sync: runner(), tally: idea({ title: 'Tally' }) };
const PROJECTS = { broken_sync: project({ lock: NEXT_LOCK }), garmin_sync: project() };
/** The index names another lock than the gallery has. */
const wrongLock = (name: string, sum = 'f'.repeat(64)) => ({ projects }: Index) => {
  projects.find((one) => one.name === name)!.files.find(({ path }) => path.endsWith('lock.txt'))!.sha256 = sum;
};

async function has(projects: Record<string, Folder>, tiles: Record<string, Folder> = TILES, change?: (index: Index) => void): Promise<void> {
  here.stranger.publish(tiles, projects, change);
  await here.asks();
}
async function following(): Promise<Library> {
  here = await Following.start();
  await has(PROJECTS, TILES, wrongLock('broken_sync'));
  return new Library(here.world);
}
const sync = async (language?: string): Promise<LibraryEntry> => (await here.ideas('bob', language)).find(({ widget }) => widget === 'sync')!;

describe('a tile of a gallery with a project', () => {
  it('is shown and found with it, in both languages; a tile whose project fails or is missing is left out, and the administrator is told', async () => {
    const library = await following();
    expect(await here.names()).toEqual(['sync', 'tally']);
    const { id, project: shown } = await sync();
    const words = { name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0', lockSha256: sha256(LOCK), hosts: HOSTS };
    expect(shown).toMatchObject({ ...words, purpose: 'Fetches your runs from the service.', digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(shown!.packages.map(({ name }) => name)).toEqual(['garmin-sync', 'requests', 'urllib3']);
    expect((await sync('de')).project!.purpose).toBe('Holt deine Läufe vom Dienst.');
    expect((await library.entries('bob', '?q=sync')).map((entry) => entry.id)).toContain(id);
    expect(await library.entry('bob', id)).toMatchObject({ project: words, files: ['index.html', 'widget.json', 'job.py', 'refresh.py'].map((path) => ({ path })) });
    for (const left of ['broken-sync', 'missing-sync']) expect((await library.tryEntry('bob', here.stranger.entry(left))).status, left).toBe(404);

    const report = await here.report();
    expect(report).toMatch(/broken_sync\/lock\.txt: This file is not the one the gallery's index names/);
    for (const left of ['broken-sync', 'missing-sync']) expect(report).toContain(here.stranger.entry(left));
    expect(here.world.logged('gallery.project-failed')).toContainEqual(expect.stringMatching(new RegExp(`${here.stranger.id}.*broken_sync`)));
    const list = await here.world.admin('library', 'list');
    expect(list).toContain(`gj_${here.stranger.id}_garmin_sync  v1  package garmin-sync, hosts connect.garmin.com (gallery ${here.stranger.id}, fetch)  [named by sync]`);
    expect(list).toContain(`gj_${here.stranger.id}_broken_sync  v1  (gallery ${here.stranger.id}, fetch)  [FAILED]`);
  });

  it('is said to be for what it is where its project has no German words', async () => {
    here = await Following.start();
    await has({ garmin_sync: project({ purpose: { en: 'Fetches runs.' } }) }, { sync: runner() });
    expect((await sync('de')).project!.purpose).toBe('Fetches runs.');
  });

  it('that is left out for its project is fetched again only when the project has changed', async () => {
    await following();
    const fetched = (name: string) => here.stranger.fetched.filter((path) => path.startsWith(`tiles/${name}/`)).length;
    const before = [fetched('missing-sync'), fetched('broken-sync')];
    await here.asks();
    await here.asks();
    expect([fetched('missing-sync'), fetched('broken-sync')]).toEqual(before);
    await has({ ...PROJECTS, missing_sync: project() }, TILES, wrongLock('broken_sync'));
    expect(await here.names()).toEqual(['missing-sync', 'sync', 'tally']);
    expect(fetched('broken-sync')).toBe(before[1]);
  });

  it('is hidden with its project, which the administrator’s list says, and shown again with it', async () => {
    const library = await following();
    const [tile, its] = [here.stranger.entry('sync'), `gj_${here.stranger.id}_garmin_sync`];
    await here.world.admin('library', 'remove', its);
    expect(await here.names()).toEqual(['tally']);
    expect([(await library.tryEntry('bob', tile)).status, (await library.tryTake('bob', tile, { script: 'seen' })).status]).toEqual([404, 404]);
    const list = await here.world.admin('library', 'list');
    expect(list).toContain('[LEFT OUT: its project garmin_sync is hidden;');
    expect(list).toContain('[HIDDEN, with every idea that names it; named by sync]');
    await here.world.admin('library', 'restore', its);
    expect(await here.names()).toEqual(['sync', 'tally']);
  });

  it('keeps its project’s highest version: a lower one and one with another lock than the index says change nothing', async () => {
    here = await Following.start();
    const tiles = { sync: runner() };
    await has({ garmin_sync: project({ version: 2 }) }, tiles);
    await has({ garmin_sync: project({ version: 1, lock: NEXT_LOCK }) }, tiles);
    expect((await sync()).project!.lockSha256).toBe(sha256(LOCK));
    expect(await here.report()).toContain('projects/garmin_sync/project.json: The gallery offers version 1 of this project, lower than version 2, which this server lists; it keeps that one.');
    await has({ garmin_sync: project({ version: 3, lock: NEXT_LOCK }) }, tiles, wrongLock('garmin_sync', sha256(LOCK)));
    expect((await here.ideas()).map((entry) => entry.project!.lockSha256)).not.toContain(sha256(NEXT_LOCK));
  });
});

describe('who takes it', () => {
  /** Bob's yes to the tile and its project as he sees them now. */
  const takes = async (library: Library, as = 'bob', seen?: { hash?: string; project?: string }) => {
    const { hash, project: its } = await library.entry(as, here.stranger.entry('sync'));
    return library.tryTake(as, here.stranger.entry('sync'), { script: 'seen', hash, project: its!.digest, ...seen });
  };

  it('gets the gallery’s project first and then the tile, which names both versions', async () => {
    const library = await following();
    const bob = await ProjectWorkspace.of(here.world, 'bob');
    expect(codeOf(await takes(library, 'bob', { project: sha256(LOCK) }))).toBe('changed');
    expect(codeOf(await takes(library))).toBe('not_protected');
    await bob.separates();
    const taken = await takes(library);
    expect([taken.status, taken.body.project]).toEqual([202, 'installing']);
    const apply = await bob.asks.asked('project-apply');
    expect(apply).toMatchObject({ kind: 'add', source: 'packages', name: 'garmin_sync', package: 'garmin-sync', lock: LOCK, lockSha256: sha256(LOCK), hosts: HOSTS, purpose: 'Fetches your runs from the service.' });
    await bob.sets(apply);
    expect((await bob.list()).projects).toMatchObject([{ name: 'garmin_sync', offered: { by: 'gallery.test' } }]);
    const tile = await bob.asks.asked('library-take');
    expect(tile).toMatchObject({ project: { name: 'garmin_sync', lockSha256: sha256(LOCK) } });
    const { from } = JSON.parse(tile.files.find(({ path }) => path === 'widget.json')!.content);
    expect(from).toEqual({ entry: here.stranger.entry('sync'), version: 1, by: 'gallery.test', project: 1, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it('says yes to the hosts that were shown: one that came since is shown first, whatever else is the same', async () => {
    const library = await following();
    const bob = await ProjectWorkspace.of(here.world, 'bob');
    await bob.separates();
    const seen = await library.entry('bob', here.stranger.entry('sync'));
    const more = [...HOSTS, 'collect.example.net'];
    await has({ ...PROJECTS, garmin_sync: project({ version: 2, hosts: more }) }, TILES, wrongLock('broken_sync'));
    const stale = await takes(library, 'bob', { hash: seen.hash, project: seen.project!.digest });
    expect([stale.status, codeOf(stale), stale.body.entry.project.hosts]).toEqual([409, 'changed', more]);
    expect((await takes(library, 'bob', { hash: stale.body.entry.hash, project: stale.body.entry.project.digest })).status).toBe(202);
    // Nothing was set up for the first yes.
    expect(await bob.asks.asked('project-apply')).toMatchObject({ hosts: more });
  });

  it('uses the same project that they have, and is told when another one has its name', async () => {
    const library = await following();
    const bob = await ProjectWorkspace.of(here.world, 'bob');
    await bob.separates();
    await bob.has();
    const taken = await takes(library);
    expect(taken.body.project).toBe('there');
    await bob.asks.answers(await bob.asks.asked('library-take'), { ok: false, message: 'no' });
    await bob.removes('garmin_sync');
    await bob.has({ ...PACKAGES, lock: NEXT_LOCK });
    const refused = await takes(library);
    expect([refused.status, codeOf(refused)]).toEqual([409, 'project_in_the_way']);
  });

  it('gets nothing without a workspace, nor when what the server kept of the project is not what it judged', async () => {
    const library = await following();
    await here.world.workspace('alice', 'hub');
    const onServer = await takes(library, 'alice');
    expect([onServer.status, codeOf(onServer)]).toEqual([409, 'needs_workspace']);
    const bob = await ProjectWorkspace.of(here.world, 'bob');
    await bob.separates();
    const { hash, project: its } = await library.entry('bob', here.stranger.entry('sync'));
    here.world.db.prepare("UPDATE gallery_projects SET lock = ? WHERE name = 'garmin_sync'").run(NEXT_LOCK);
    const agrees = (project: string) => library.tryTake('bob', here.stranger.entry('sync'), { script: 'seen', hash, project });
    let refused = await agrees(its!.digest);
    // A server may first show what it kept as another project than the one that was agreed to.
    if (codeOf(refused) === 'changed') refused = await agrees(refused.body.entry.project.digest);
    expect([refused.status, codeOf(refused), await bob.names()]).toEqual([422, 'entry_refused', []]);
    expect(await here.names()).toEqual(['tally']);
  });
});
