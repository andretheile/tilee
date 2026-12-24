// Proposing a tile that runs a project of packages: the project goes along with it when the gallery has none
// of its name, or another one; and stays as it is when the gallery has the same. The person says yes to the
// project by itself, and writes for everyone what it is for.

import { afterEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { galleryStandIn, type GalleryStandIn } from '../support/gallery-stand-in.ts';
import { Gallery, idea, project, runner, type Folder } from '../support/galleries.ts';
import { ForEveryone, TYPED_WORDS } from '../support/gallery-account.ts';
import { tally } from '../support/library.ts';
import { HOSTS, LOCK, NEXT_LOCK, PACKAGES, ProjectWorkspace } from '../support/projects.ts';
import { GALLERY_PROJECT_PURPOSE_MAX, GALLERY_PROPOSAL_CONSENT_VERSION, type LibraryEntryFull } from '../support/types.ts';

let here: ForEveryone;
let gallery: GalleryStandIn;
let entry: LibraryEntryFull;
afterEach(async () => {
  await here.close();
  await gallery.close();
});

const PURPOSE = { en: 'Typedpurpose: fetches runs from the service.', de: 'Holt Läufe vom Dienst.' };
const AT = 'projects/garmin_sync';
const SCRIPTS = { 'refresh.py': '#!/usr/bin/env python3\nprint("{}")\n', 'job.py': '#!/usr/bin/env python3\nprint("done")\n' };

/** The files of a gallery's folders, by their paths in it. */
const inGallery = (kind: 'tiles' | 'projects', folders: Record<string, Folder>): Folder =>
  Object.fromEntries(Object.entries(folders).flatMap(([name, files]) => Object.entries(files).map(([file, text]) => [`${kind}/${name}/${file}`, text])));

/** Alice has a tile that runs her project, and offered it; the gallery has these projects, each run by the tile other-sync, and its repository too, unless `repository` has something else. */
async function start(projects: Record<string, Folder> = {}, repository?: Folder): Promise<void> {
  gallery = await galleryStandIn();
  const product = new Gallery(gallery, '/product', 'product');
  here = await ForEveryone.start({ reach: gallery.reach, env: { GALLERIES: 'product', PRODUCT_GALLERY_URL: product.url } });
  const tiles: Record<string, Folder> = Object.keys(projects).length ? { 'other-sync': runner({ title: 'Other sync' }) } : { plain: idea() };
  product.publish(tiles, projects);
  await here.world.round('galleries');
  here.host.seed(repository ?? { 'README.md': '# Ideas\n', ...inGallery('tiles', tiles), ...inGallery('projects', projects) });
  await (await ProjectWorkspace.of(here.world, 'alice')).has({ ...PACKAGES, purpose: 'Personalpurpose: fetches my runs' });
  entry = await here.offers('runs', tally(SCRIPTS, { title: 'Runs', project: 'garmin_sync', refresh: { command: './refresh.py', every: '1h' }, jobs: { import: { command: './job.py import', title: 'Import everything' } } }));
}

/** What she says of the project beside the card: that she saw it, and what it is for. */
const yes = (purpose: unknown = PURPOSE) => ({ name: 'run-sync', project: entry.project!.digest, purpose });
const standing = async () => (await here.world.api('GET', `/api/library/${entry.id}/contribution`, { as: 'alice' })).body.project;

/** She proposes it and the administrator sends it: the pull request, and what it changes in the gallery. */
async function sent(purpose?: unknown) {
  const proposal = await here.sends(await here.proposes(entry, yes(purpose)));
  expect(proposal.state).toBe('sent');
  const pull = here.host.pulls[0]!;
  const [before, after] = [here.host.files(), here.host.files(pull.head)];
  // What anybody wrote is in its files alone.
  const { message } = here.host.commits.get(here.host.refs.get(pull.head)!)!;
  for (const text of [pull.title, pull.body, message]) for (const word of ['Personalpurpose', 'Typedpurpose', 'Fetches your runs', ...TYPED_WORDS]) expect(text).not.toContain(word);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]).sort();
  return { proposal, pull, after, changed };
}
const TILE = ['example.json', 'idea.json', 'index.html', 'job.py', 'refresh.py', 'widget.json'].map((file) => `tiles/run-sync/${file}`);

describe('its project', () => {
  it('goes along when the gallery has none of its name, with what the person wrote for everyone', async () => {
    await start();
    expect(await standing()).toEqual({ kind: 'new', name: 'garmin_sync', gallery: null });
    const made = await here.folder(entry, yes());
    expect(made.project).toMatchObject({ kind: 'new', name: 'garmin_sync', package: 'garmin-sync', version: '1.0.0', packages: 3, hosts: HOSTS, from: null, to: 1 });
    const [card, lock] = made.project!.files;
    expect([card!.path, JSON.parse(card!.content), lock]).toEqual(['project.json', { version: 1, package: 'garmin-sync', hosts: HOSTS, purpose: PURPOSE }, { path: 'lock.txt', content: LOCK }]);

    const { proposal, pull, after, changed } = await sent();
    expect(changed).toEqual([`${AT}/lock.txt`, `${AT}/project.json`, ...TILE]);
    expect([after[`${AT}/project.json`], after[`${AT}/lock.txt`]]).toEqual([card!.content, LOCK]);
    expect(pull.title).toBe('tiles/run-sync: version 1, projects/garmin_sync: version 1');
    expect(pull.body).toContain('- Project: `projects/garmin_sync/`, new, version 1');
    expect(pull.body).toContain('For maintainers');
    expect(await here.opened(proposal)).toMatchObject({ project: { kind: 'new', name: 'garmin_sync', from: null, to: 1, digest: entry.project!.digest }, projectFiles: [{ path: 'project.json' }, { path: 'lock.txt' }] });
  });

  it('stays the gallery’s when that has the same one, whatever the person writes; the pull request says whose code this is', async () => {
    await start({ garmin_sync: project({ version: 3 }) });
    expect(await standing()).toEqual({ kind: 'there', name: 'garmin_sync', gallery: { en: 'Fetches your runs from the service.', de: 'Holt deine Läufe vom Dienst.' } });
    expect((await here.folder(entry, yes())).project).toMatchObject({ kind: 'there', name: 'garmin_sync', to: 3, files: [] });
    const { pull, changed } = await sent();
    expect(changed).toEqual(TILE);
    expect(JSON.stringify(here.host.writes())).not.toContain('Typedpurpose');
    expect(pull.title).toBe('tiles/run-sync: version 1');
    expect(pull.body).toContain('- Project: `projects/garmin_sync/`, as the gallery has it; unchanged');
    expect(pull.body).toContain("This tile's scripts and jobs run as the user of the project `garmin_sync` in every workspace that has it, with its files and hosts: read them as code of that project, whoever proposes them.");
  });

  it('changes the gallery’s to its next version when that has another lock, and names the tiles that this touches', async () => {
    await start({ garmin_sync: project({ version: 2, lock: NEXT_LOCK }) });
    here.host.seed({ ...here.host.files(), 'tiles/plain-tile/widget.json': '{ "project": "garmin_sync" }\n', 'tiles/plain-tile/index.html': 'plain' });
    // Names that no tile has are neither read nor said.
    here.host.treeExtra = [{ path: 'tiles/x`y @someone', type: 'tree' }, { path: 'tiles/x`y @someone/job.py', type: 'blob' }, { path: 'tiles/../job.py', type: 'blob' }];
    expect((await standing()).kind).toBe('changed');
    // In English alone, there is no German then.
    const { pull, after, changed, proposal } = await sent({ en: PURPOSE.en, de: null });
    expect(changed).toEqual([`${AT}/lock.txt`, `${AT}/project.json`, ...TILE]);
    expect(JSON.parse(after[`${AT}/project.json`]!)).toMatchObject({ version: 3, purpose: { en: PURPOSE.en } });
    expect(after[`${AT}/project.json`]).not.toContain('"de"');
    expect(after[`${AT}/lock.txt`]).toBe(LOCK);
    expect(proposal.project).toMatchObject({ kind: 'changed', from: 2, to: 3 });
    expect(pull.title).toBe('tiles/run-sync: version 1, projects/garmin_sync: version 3');
    expect(pull.body).toContain('- Project: `projects/garmin_sync/`, version 3, replacing version 2');
    expect(pull.body).toContain('`tiles/other-sync/`');
    // A tile without a script runs nothing of it, and is not looked at.
    for (const none of ['plain-tile', '@someone']) expect(pull.body).not.toContain(none);
    const read = here.host.seen.filter(({ method, path }) => method === 'GET' && /\/contents\/tiles\/.*widget\.json/.test(path)).map(({ path }) => path.split('?')[0]!.split('/contents/')[1]);
    expect(read).toEqual(['tiles/other-sync/widget.json']);
  });

  it('removes nothing but its own old files, whatever the host lists among them', async () => {
    await start({ garmin_sync: project({ version: 2, lock: NEXT_LOCK }) });
    const listed = ['lock.txt', '../../README.md', 'a/b', '..', 'old.txt'].map((name) => ({ path: `${AT}/${name}`, type: 'file' }));
    here.host.hostile((method, path) => method === 'GET' && path.endsWith(`/contents/${AT}`), (_, response) => void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([...listed, { path: `${AT}/../../tiles/other-sync`, type: 'dir' }, { path: 'projects/other/lock.txt', type: 'file' }])));
    await sent();
    const { tree } = here.host.writes().find(({ path }) => path.endsWith('/git/trees'))!.body as { tree: { path: string; sha?: null }[] };
    expect(tree.filter(({ sha }) => sha === null).map(({ path }) => path)).toEqual([`${AT}/old.txt`]);
  });
});

describe('a send of it', () => {
  it('is refused when the gallery no longer has the project that the tile was proposed with', async () => {
    await start({ garmin_sync: project({ version: 3 }) }, { 'README.md': '# Ideas\n' });
    const proposal = await here.proposes(entry, yes());
    expect(await here.sends(proposal)).toMatchObject({ state: 'refused', problems: [{ file: `${AT}/`, reason: 'project', messageSaid: { code: 'gallery.problem.project_gone', values: { name: 'garmin_sync' } } }] });
    expect(here.host.writes()).toEqual([]);
  });

  it('waits when the host does not say which tiles it has, as the pull request could not name those that it touches', async () => {
    await start({ garmin_sync: project({ version: 2, lock: NEXT_LOCK }) });
    here.host.truncateTrees = true;
    const failed = await here.trySend(await here.proposes(entry, yes()));
    expect(failed.body).toMatchObject({ failure: { code: 'tree_truncated' }, proposal: { state: 'waiting' } });
    expect(here.host.writes()).toEqual([]);
  });
});

describe('the person’s yes', () => {
  it('names the project as it was shown, after a consent that says what is given', async () => {
    await start();
    const { digest } = entry.project!;
    const old = await here.tryFolder(entry, { ...yes(), consent: '2' });
    expect([codeOf(old), old.body.consent.version]).toEqual(['consent_outdated', GALLERY_PROPOSAL_CONSENT_VERSION]);
    expect(old.body.consent.text).toContain('With it I give the project garmin_sync to everyone under the same licence: its lock, which names the package garmin-sync at version 1.0.0 and every package from PyPI it installs (in all: 3), each with its hashes, the hosts it may reach: connect.garmin.com, and, when its folder goes with the tile, its purpose as I wrote it here.');
    for (const [seen, code] of [[undefined, 'project_not_seen'], ['0'.repeat(64), 'changed']] as const) expect(codeOf(await here.tryFolder(entry, { ...yes(), project: seen })), code).toBe(code);
    // Another purpose than the one of the folder that was shown is another folder.
    const { hash } = await here.folder(entry, yes());
    expect(codeOf(await here.tryPropose(entry, yes({ ...PURPOSE, de: 'Anders.' }), hash))).toBe('changed');
    expect((await here.tryPropose(entry, yes(), hash)).status).toBe(201);
    expect(entry.project!.digest).toBe(digest);
  });

  it('says in English what a project is for that goes along, in as many characters as a gallery takes', async () => {
    await start();
    const refused = async (purpose: unknown) => {
      const { status, body } = await here.tryFolder(entry, { ...yes(), purpose });
      return [status, body.error?.code, body.field];
    };
    for (const none of [undefined, { en: '' }, { en: '   ', de: PURPOSE.de }, { de: PURPOSE.de }]) expect((await refused(none)).slice(0, 2), JSON.stringify(none)).toEqual([400, 'purpose_required']);
    const long = 'x'.repeat(GALLERY_PROJECT_PURPOSE_MAX + 1);
    expect(await refused({ en: long })).toEqual([400, 'invalid_purpose', 'en']);
    expect(await refused({ en: PURPOSE.en, de: long })).toEqual([400, 'invalid_purpose', 'de']);
    expect(await refused({ en: 'Fetches\u202eruns.' })).toEqual([400, 'invalid_purpose', 'en']);
    expect((await here.tryFolder(entry, yes({ en: 'ä'.repeat(GALLERY_PROJECT_PURPOSE_MAX) }))).status).toBe(201);
  });
});
