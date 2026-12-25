// The library: a tile that goes with a project of packages. It is offered only with a project that its owner
// has and that is ready, whose record the server keeps with the version; and who takes it says yes to that
// project as it is shown, gets it set up first and the tile after it, and has neither when one of them fails.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { codeOf } from '../support/asks-world.ts';
import type { Trigger } from '../support/from-others.ts';
import { asRun, Library, tally, type CopyFile } from '../support/library.ts';
import { HOSTS, LOCK, NEXT_LOCK, PACKAGES, ProjectWorkspace, REPOSITORY, sha256 } from '../support/projects.ts';
import type { LibraryEntryFull } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

const PROJECTS_AT_MOST = 4;

let world: World;
let library: Library;
let alice: ProjectWorkspace;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  library = new Library(world);
  alice = await ProjectWorkspace.of(world, 'alice');
});
afterEach(() => world.close());

const JOBS = { import: { command: './job.py import', title: 'Import everything' }, check: { command: './job.py check', title: 'Check the sign-in' } };
const SCRIPTS = { 'refresh.py': '#!/usr/bin/env python3\nprint("{}")\n', 'job.py': '#!/usr/bin/env python3\nimport sys\nprint(sys.argv[1:])\n' };
/** The tile, with other words in its widget.json or other files. */
const runs = (words: Record<string, unknown> = {}, files: Record<string, string | null> = {}): CopyFile[] =>
  tally({ ...SCRIPTS, ...files }, { title: 'Runs', project: PACKAGES.name, refresh: { command: './refresh.py', every: '1h' }, jobs: JOBS, ...words });
/** The project as whoever looks at the entry sees it. */
const SHOWN = {
  name: 'garmin_sync',
  package: 'garmin-sync',
  version: '1.0.0',
  packages: [{ name: 'garmin-sync', version: '1.0.0' }, { name: 'requests', version: '2.32.0' }, { name: 'urllib3', version: '2.2.0' }],
  lockSha256: sha256(LOCK),
  hosts: HOSTS,
  purpose: 'Syncs the watch',
  digest: expect.stringMatching(/^[0-9a-f]{64}$/),
};

describe('a tile with a project', () => {
  it('is offered with the project of its owner’s own record, which is shown before and kept with the version', async () => {
    await alice.has();
    await library.upload('alice', 'runs', runs());
    const shown = await library.prepared('alice', 'runs');
    expect([shown.problems, shown.project, shown.hasScript]).toEqual([[], SHOWN, true]);
    expect(shown.files.map(({ path }) => path)).toEqual(['index.html', 'widget.json', 'example.json', 'job.py', 'refresh.py']);
    const made = await library.tryOffer('alice', 'runs', shown.shown);
    expect([made.status, made.body.project]).toEqual([201, shown.project]);
    expect(made.text).not.toContain('--hash');
    const { project } = world.db.prepare('SELECT project FROM library_versions').get() as { project: string };
    expect(JSON.parse(project)).toEqual({ name: 'garmin_sync', package: 'garmin-sync', lock: LOCK, lockSha256: sha256(LOCK), hosts: HOSTS, purpose: 'Syncs the watch' });
    expect((await library.entry('bob', made.body.id)).project).toEqual(shown.project);
  });

  it('is not offered with a project that the owner has not, that is from a repository or that is not ready', async () => {
    const refusals = async () => {
      await library.upload('alice', 'runs', runs());
      const { problems, project } = await library.prepared('alice', 'runs');
      if (problems.some(({ reason }) => reason === 'project')) expect(project).toBeNull();
      return problems.filter(({ reason }) => reason === 'project').map(({ messageSaid }) => messageSaid?.code);
    };
    const none = await refusals();
    await alice.has(REPOSITORY);
    const repository = await refusals();
    await alice.removes('garmin_sync');
    await alice.has();
    await alice.reports('building');
    const building = await refusals();
    // Each is said in words of its own.
    expect([none.length, repository.length, building.length, new Set([...none, ...repository, ...building]).size]).toEqual([1, 1, 1, 3]);
    await alice.reports('ready', sha256(LOCK));
    expect(await refusals()).toEqual([]);
  });

  it('has jobs only with its project, in one script that widget.json names, and never questions to the database', async () => {
    await alice.has();
    const check = asRun(world, await (await Agents.of(world, 'alice')).chat('alice', 'builder'));
    const reasons = async (files: CopyFile[]) => {
      const { body } = await check('POST', '/api/library/check', { body: { widget: 'runs', files } });
      return { reasons: body.problems.map(({ reason }: { reason: string }) => reason), project: body.project };
    };
    // The builder sees the owner's record, whatever the files say of it.
    expect(await reasons(runs())).toEqual({ reasons: [], project: SHOWN });
    const forged = await reasons(runs({ projectPart: { lock: 'evil==1.0' } }));
    expect(forged).toEqual({ reasons: ['widget_json'], project: SHOWN });
    expect((await reasons(runs({ project: undefined }))).reasons).toContain('jobs');
    expect((await reasons(runs({ jobs: undefined }))).reasons).toContain('not_allowed');
    expect((await reasons(runs({ jobs: { ...JOBS, other: { command: './job.sh', title: 'Other' } } }, { 'job.sh': '#!/bin/sh\n' }))).reasons).toContain('jobs');
    expect((await reasons(runs({ queries: { all: { sql: 'SELECT 1' } } }))).reasons).toContain('queries');
  });

  it('keeps the one question that a job may ask, for who takes it', async () => {
    await alice.has();
    const choice = { label: 'How far back', type: 'choice', default: '730', choices: [{ value: '365', label: 'The last year' }, { value: '730', label: 'The last two years' }] };
    const asking = (ask: unknown) => runs({ jobs: { ...JOBS, import: { ...JOBS.import, ask } } });
    const made = await library.offer('alice', 'runs', asking(choice));
    expect(JSON.parse(made.files.find(({ path }) => path === 'widget.json')!.content).jobs.import.ask).toEqual(choice);
    await library.upload('alice', 'runs', asking({ ...choice, type: 'text' }));
    expect((await library.prepared('alice', 'runs')).problems).toMatchObject([{ file: 'widget.json', reason: 'widget_json' }]);
  });

  it('is offered as it was shown: with a record that changed since it is shown again, and the next version has the new one', async () => {
    await alice.has();
    const first = await library.offer('alice', 'runs', runs());
    const { shown } = await library.prepared('alice', 'runs');
    await alice.has({ ...PACKAGES, kind: 'update', lock: NEXT_LOCK, fromLock: sha256(LOCK) });
    const stale = await library.tryOffer('alice', 'runs', shown);
    expect([stale.status, codeOf(stale), stale.body.prepared.project.version]).toEqual([409, 'changed', '1.1.0']);
    // The entry is what was offered.
    expect((await library.entry('bob', first.id)).project!.version).toBe('1.0.0');
    const second = await library.tryOffer('alice', 'runs', stale.body.prepared.shown);
    expect([second.status, second.body]).toEqual([201, expect.objectContaining({ id: first.id, version: 2, project: expect.objectContaining({ version: '1.1.0', lockSha256: sha256(NEXT_LOCK) }) })]);
    const kept = world.db.prepare('SELECT project FROM library_versions ORDER BY version').all() as { project: string }[];
    expect(kept.map(({ project }) => JSON.parse(project).lockSha256)).toEqual([sha256(LOCK), sha256(NEXT_LOCK)]);
  });
});

describe('who takes it', () => {
  let made: LibraryEntryFull;
  let bob: ProjectWorkspace;
  beforeEach(async () => {
    await alice.has();
    made = await library.offer('alice', 'runs', runs());
    bob = await ProjectWorkspace.of(world, 'bob');
  });

  const takes = (more: Record<string, unknown> = {}, as = 'bob') => library.tryTake(as, made.id, { script: 'seen', project: made.project!.digest, ...more });
  const refused = async (more: Record<string, unknown> = {}, as?: string) => {
    const answer = await takes(more, as);
    return [answer.status, codeOf(answer)];
  };
  /** What the page is told in the end of the take. */
  async function outcome(change: () => Promise<unknown>, trigger: string): Promise<Record<string, any>> {
    const page = await world.shell('bob');
    await change();
    const { data } = await page.waitFor(({ event, data }) => event === 'trigger' && (data as Trigger).id === trigger);
    page.close();
    return data as Record<string, any>;
  }

  it('says yes to the project as it is shown, in a workspace where projects have users of their own', async () => {
    expect(await refused({ project: undefined })).toEqual([409, 'project_not_seen']);
    // The packages alone are not all that is shown: there are the hosts and the purpose.
    for (const project of ['0'.repeat(64), made.project!.lockSha256]) expect(await refused({ project })).toEqual([409, 'changed']);
    expect(await refused({ script: undefined })).toEqual([409, 'script_not_seen']);
    expect(await refused()).toEqual([409, 'not_protected']);
    await world.addUser('carol');
    await world.workspace('carol', 'hub');
    expect(await refused({}, 'carol')).toEqual([409, 'needs_workspace']);
    expect(await bob.names()).toEqual([]);
  });

  it('gets the project first, as a request of their own, and the tile once it is set up', async () => {
    await bob.separates();
    const taken = await takes();
    expect([taken.status, taken.body]).toEqual([202, { trigger: expect.any(String), project: 'installing' }]);
    const apply = await bob.asks.asked('project-apply');
    expect(apply).toMatchObject({ ...PACKAGES, lockSha256: sha256(LOCK), fromLockSha256: null });
    expect((await bob.list()).requests[0]).toMatchObject({ kind: 'add', source: 'packages', status: 'applying', take: { entry: made.id, title: 'Runs', by: 'Alice Example' } });
    expect(await bob.names()).toEqual([]);
    const other = await library.tryTake('bob', 'st_todo');
    expect([other.status, codeOf(other)]).toEqual([409, 'take_pending']);

    await bob.sets(apply);
    // Nothing went to the workspace between the two.
    const tile = await bob.asks.asked('library-take');
    expect(tile).toMatchObject({ entry: made.id, name: 'runs', project: { name: 'garmin_sync', lockSha256: sha256(LOCK) } });
    expect(tile.files.map(({ path }) => path).sort()).toEqual(['index.html', 'job.py', 'refresh.py', 'widget.json']);
    expect(await outcome(() => bob.asks.answers(tile, { widget: 'runs' }), taken.body.trigger)).toMatchObject({ type: 'library-take', ok: true, entry: made.id, widget: 'runs' });
    expect((await bob.list()).projects).toMatchObject([{ name: 'garmin_sync', source: 'packages', offered: { by: 'Alice Example' }, purpose: 'Syncs the watch' }]);

    // Who offered it is not kept with bob: once the entry is gone, nobody is named.
    await library.withdraw('alice', made.id);
    const { projects, requests } = await bob.list();
    expect([projects[0]!.offered, requests[0]!.take]).toEqual([{ by: null }, { entry: made.id, title: 'Runs', by: null }]);
  });

  it('has nothing when the packages cannot be installed, and may try again', async () => {
    await bob.separates();
    const taken = await takes();
    const apply = await bob.asks.asked('project-apply');
    expect(await outcome(() => bob.sets(apply, 'no index reachable'), taken.body.trigger)).toMatchObject({
      ok: false,
      message: 'The packages of the project garmin_sync could not be installed, so nothing was taken: no index reachable',
      messageSaid: { code: 'library.take.project_failed' },
    });
    expect(await bob.names()).toEqual([]);
    expect((await takes()).status).toBe(202);
    // The workspace is asked for the project again, and was never asked for the tile.
    expect((await bob.asks.asked('project-apply')).id).not.toBe(apply.id);
  });

  it('has nothing when the tile cannot be written: the project goes again', async () => {
    await bob.separates();
    const taken = await takes();
    await bob.sets(await bob.asks.asked('project-apply'));
    const tile = await bob.asks.asked('library-take');
    expect(await bob.names()).toEqual(['garmin_sync']);
    expect(await outcome(() => bob.asks.answers(tile, { ok: false, message: 'no' }), taken.body.trigger)).toMatchObject({ ok: false });
    expect(await bob.asks.asked('project-remove')).toMatchObject({ name: 'garmin_sync' });
    expect(await bob.names()).toEqual([]);
  });

  it('uses the same project that they have already, which stays when the tile fails', async () => {
    await bob.separates();
    await bob.has();
    const taken = await takes();
    expect(taken.body).toEqual({ trigger: expect.any(String), project: 'there' });
    const tile = await bob.asks.asked('library-take');
    expect(tile).toMatchObject({ id: taken.body.trigger, project: { name: 'garmin_sync', lockSha256: sha256(LOCK) } });
    expect(await outcome(() => bob.asks.answers(tile, { ok: false, message: 'no' }), taken.body.trigger)).toMatchObject({ ok: false });
    expect(await bob.names()).toEqual(['garmin_sync']);
  });

  it('is told of another project of that name, which is never replaced, and when there is no room for one', async () => {
    await bob.separates();
    for (const other of [{ ...PACKAGES, hosts: [...HOSTS, 'other.example.org'] }, { ...PACKAGES, lock: NEXT_LOCK }, REPOSITORY]) {
      await bob.has(other);
      const answer = await takes();
      expect([answer.status, codeOf(answer), answer.body.error.message]).toEqual([409, 'project_in_the_way', expect.stringMatching(/garmin_sync.*Remove it in Settings, Projects/s)]);
      await bob.removes('garmin_sync');
    }
    const names = Array.from({ length: PROJECTS_AT_MOST }, (_, i) => `p${i}`);
    for (const name of names) await bob.has({ ...PACKAGES, name });
    expect(await refused()).toEqual([409, 'too_many_projects']);
    expect(await bob.names()).toEqual(names);
  });
});
