// Projects: programs of others that a workspace has beside its tiles, a repository at a commit or packages that a lock
// names. An agent asks for one that its person named, the person says yes to what they see, and then it is there, for the
// scripts of tiles that name it and for the assistant. Each runs as a user of its own, so these tests are for the runner in
// its container. What the server keeps of a project see ../api/workbench/projects.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../shell/src/login-crypto.ts';
import type { AgentsResponse, BoardResponse, JobsResponse, ProjectsResponse, SecretsResponse } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHome } from './support/home.ts';
import { HOST, OutThere, READER } from './support/out-there.ts';
import { Page } from './support/page.ts';
import { APART, closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;
let outThere: OutThere;

const COACH = `https://${HOST}/alice/coach`;
/** Where the one project of a workspace is. */
const FOLDER = '/var/lib/board/projects/project1';

/** The person says this, and an agent of theirs has this script run by its shell: what it printed, in one line. */
async function has(message: string, script: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<string> {
  await workspace.sh(`cat > /files/do.sh <<'END'\n${script}\nEND`);
  return (await (await chat.says(`${message} [fake:run /files/do.sh]`, conversation)).answer()).text;
}

const projects = () => page.get<ProjectsResponse>('/api/projects');
const project = async () => (await projects()).projects[0];
/** The project, once it is so. */
const once = (is: (now: NonNullable<Awaited<ReturnType<typeof project>>>) => boolean) =>
  waitFor(async () => [await project()].find((now) => now && is(now)), 30_000).catch(async () => {
    throw new Error(`${JSON.stringify(await projects(), null, 1)}\n${workspace.log.slice(-25).join('\n')}`);
  });

/** The person says yes to what they were asked last. Back when it is carried out; how. */
async function agrees(): Promise<{ status: string; message: string | null }> {
  const [request] = await waitFor(async () => [(await projects()).requests.filter(({ status }) => status === 'pending')].find((all) => all.length > 0));
  await asAlice(world, 'POST', `/api/projects/requests/${request!.id}/approve`);
  return waitFor(async () => (await projects()).requests.find(({ id, status }) => id === request!.id && status !== 'pending' && status !== 'applying'), 60_000);
}

/** A tile with a script that gives the tile all that is said while it does this. */
const tile = (name: string, does: string, more: object = {}) => {
  const manifest = { version: 1, title: name, project: 'coach', refresh: { command: './refresh.sh', every: '6h' }, ...more };
  return workspace.sh(`mkdir -p widgets/${name}; cd widgets/${name}; echo '<p>${name}</p>' > index.html
cat > refresh.sh.new <<'END'
#!/bin/sh
(${does}
) 2>&1 | node -p 'JSON.stringify(require("node:fs").readFileSync(0, "utf8"))' | ../../bin/board data set ${name} - > /dev/null
END
chmod +x refresh.sh.new; mv refresh.sh.new refresh.sh; printf '%s' '${JSON.stringify(manifest)}' > widget.json`);
};
const script = async (name: string) => (await page.get<BoardResponse>('/api/board?view=draft')).widgets[name]?.refresh;
/** What its script said when it ran last. */
async function said(name: string): Promise<string> {
  await waitFor(async () => (await script(name))?.lastRun ?? undefined, 20_000);
  expect(await script(name)).toMatchObject({ ok: true, message: '' });
  return (await page.get(`/api/data/${name}`)).data;
}
const runs = (name: string) => page.asks('POST', `/api/workspace/refresh/${name}`);

/** The repository, whose program says who it is, and the package that it needs. */
const PROGRAM = `import os, sys, urllib.request
import tinydep

def main():
    print("coach", tinydep.VERSION, *sys.argv[1:])
    for address in sys.argv[1:]:
        try:
            print(urllib.request.urlopen(address, timeout=10).status)
        except Exception as error:
            print(error)
`;
const files = (lock: string, more: Record<string, string> = {}) => ({
  'pyproject.toml': '[project]\nname = "coach"\n[project.scripts]\ncoach = "coach.cli:main"\n',
  'requirements.txt': lock,
  'coach/__init__.py': '',
  'coach/cli.py': PROGRAM,
  LICENSE: 'MIT License\n',
  ...more,
});
const tinyDep = (version: string) => outThere.publish({ name: 'tiny-dep', version, files: { 'tinydep.py': `VERSION = "${version}"\n` } });
const ADD = `bin/board project add ${COACH} --ref v1 --purpose "To coach me" --hosts ${HOST}`;
const isReady = ({ state, env }: { state: string; env: string | null }) => state === 'ready' && env !== null;

/** The project "coach" is there at its first commit. */
async function isThere(): Promise<string> {
  const commit = outThere.commit('alice/coach', files(tinyDep('1.0.0')), 'v1');
  expect(await has(`Add ${COACH}`, ADD)).toContain('Asked the person to add coach');
  expect(await agrees()).toMatchObject({ status: 'applied' });
  await has('Build it', 'bin/board project env coach');
  await once(isReady);
  return commit;
}

describe.skipIf(!APART)('a project', { timeout: 100_000 }, () => {
  beforeEach(async () => {
    outThere = await OutThere.open();
    ({ world, workspace, page, chat } = await atHome('claude'));
    await workspace.stop();
    workspace.outThere = outThere;
    await workspace.start();
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
    await outThere.close();
  });

  test('is asked for when its person named it, and there once they said yes to what they saw', async () => {
    const commit = outThere.commit('alice/coach', files(tinyDep('1.0.0')), 'v1');
    expect(await has('Add my coach', ADD)).toContain(`refused: ${COACH} is not named in the person's own message`);
    expect(await has(`Add ${COACH}`, ADD.replace('v1', 'main'))).toContain('exit 1');
    expect((await projects()).requests).toEqual([]);

    expect(await has(`Add ${COACH}`, `${ADD}; bin/board project list`)).toMatch(/Asked the person to add coach .*No project yet/);
    const [request] = (await projects()).requests;
    expect(request).toMatchObject({ kind: 'add', source: 'repository', name: 'coach', url: COACH, commit, how: 'tag v1', hosts: [HOST], purpose: 'To coach me', licence: { file: 'LICENSE', line: 'MIT License' } });
    // It was looked at, and nothing of it stays before the person's yes.
    expect(await workspace.asRoot(`ls -A ${FOLDER}`)).toBe('home\ntmp\n');

    expect(await agrees()).toMatchObject({ status: 'applied', message: null });
    expect(await project()).toMatchObject({ name: 'coach', commit, state: 'ready', env: null });
    expect(await has('Build it', 'bin/board project env coach')).toMatch(/environment of coach.*tiny-dep/is);
    expect(await once(isReady)).toMatchObject({ commit, env: 'python', message: null });
    expect(await workspace.sh('git log -1 --format=%s -- projects.json; cat projects.json')).toMatch(new RegExp(`^Record the projects the person agreed to\\n[^]*"commit": "${commit}"`));
    expect(await has('What is there?', 'bin/board project list', 'assistant')).toMatch(/coach .*ready/);

    // A tile's script runs there: its programs, the hosts that were agreed to, and tables of its own.
    await tile('week', `id -un; coach https://${HOST}/files/ https://example.org/
psql -XqAtc 'create table if not exists runs (km int); insert into runs values (42); select km, current_schema from runs'
cat /workspace/repo/.git/config > /dev/null || true; touch /files/mine || true; env | grep -E '^(PROJECT_|HTTPS_PROXY|HOME)' | sort`, { refresh: { command: './refresh.sh', every: '6h', database: true } });
    const lines = (await said('week')).split('\n');
    expect(lines).toEqual(expect.arrayContaining(['project1', `coach 1.0.0 https://${HOST}/files/ https://example.org/`, '42|coach', 'HOME=' + FOLDER + '/home', 'PROJECT_NAME=coach', `PROJECT_DIR=${FOLDER}/repo`]));
    expect(lines.slice(2, 4)).toEqual(['HTTP Error 404: Not Found', expect.stringMatching(/403/)]);

    // The folder of a project goes with its container. A new one fetches and builds the same again, and asks nobody.
    await workspace.stop();
    expect((await projects()).requests.filter(({ status }) => status === 'pending')).toEqual([]);
    const asked = outThere.asked.length;
    await workspace.start();
    await waitFor(async () => outThere.asked.slice(asked).includes('GET /files/tiny_dep-1.0.0-py3-none-any.whl'));
    expect(await once(isReady)).toMatchObject({ commit, stateCommit: commit, env: 'python' });
    expect(await runs('week')).toMatchObject({ ok: true });
  });

  test('is updated when its person agrees, says when it could not be built again, and goes when they remove it', async () => {
    const before = await isThere();
    await tile('week', 'coach');
    expect(await said('week')).toBe('coach 1.0.0\n');

    const lock = tinyDep('1.0.1');
    const commit = outThere.commit('alice/coach', files(lock, { 'plan.py': 'WEEKS = 12\n' }), 'v2');
    expect(await has('What is new?', 'bin/board project diff coach --to v2')).toMatch(/\| \+WEEKS = 12/);
    expect(await project()).toMatchObject({ commit: before });
    expect(await has('Update it', `bin/board project update coach --ref v2 --hosts ${HOST},*.example.org`)).toContain(`to move coach from ${before.slice(0, 12)} to ${commit.slice(0, 12)} (1 commit)`);
    const [update] = (await projects()).requests.filter(({ status }) => status === 'pending');
    expect(update).toMatchObject({ kind: 'update', fromCommit: before, commit, hosts: [HOST, '*.example.org'], currentHosts: [HOST] });
    expect(await agrees()).toMatchObject({ status: 'applied', message: null });
    expect(await once(isReady)).toMatchObject({ commit, stateCommit: commit, hosts: [HOST, '*.example.org'], env: 'python' });
    await runs('week');
    expect(await said('week')).toBe('coach 1.0.1\n');

    // Its next lock names a package that the index does not have.
    outThere.commit('alice/coach', files(lock.replace('1.0.1', '9.9.9')), 'v3');
    await has('Update it', 'bin/board project update coach --ref v3');
    const why = expect.stringContaining('its environment could not be built again (the packages requirements.txt names could not be installed');
    expect(await agrees()).toMatchObject({ status: 'applied', message: why });
    expect(await once(({ state }) => state === 'failed')).toMatchObject({ env: null, message: why });
    expect(await runs('week')).toMatchObject({ ok: false, message: expect.stringContaining('the project coach is not ready') });

    await asAlice(world, 'DELETE', '/api/projects/coach');
    await waitFor(async () => (await workspace.asRoot(`ls -A ${FOLDER}`)) === 'home\ntmp\n');
    expect(await projects()).toMatchObject({ projects: [] });
    expect(await workspace.sh('cat projects.json')).not.toContain('coach');
    expect(await runs('week')).toMatchObject({ ok: false, message: expect.stringContaining('the project coach is not in this workspace') });
  });

  test('of packages is just its lock, waits for what its person has to set, and has commands for the assistant', async () => {
    const contract = `schema_version = 1
[package]
name = "coach-tool"
[settings]
optional = [
  { env = "COACH_PLACE", type = "string", label = "Where you run" },
  { env = "COACH_TZ", default = "UTC", type = "iana_timezone", description = "The time zone." },
]
`;
    const cli = `import os, subprocess, sys, urllib.request
import tinydep

def main():
    if sys.argv[1:] == ["reach"]:
        try:
            print(urllib.request.urlopen("https://${HOST}/files/", timeout=5).status)
        except Exception as error:
            print("reached nothing", type(error).__name__)
    elif sys.argv[1:2] == ["ask"]:
        print(subprocess.run(["psql", "-XqAtc", sys.argv[2]], capture_output=True, text=True))
    else:
        print("coach", tinydep.VERSION, os.environ.get("COACH_PLACE"), os.environ.get("COACH_TZ"), *sys.argv[1:])
`;
    const main = outThere.publish({ name: 'coach-tool', version: '2.0.0', commands: { coach: 'coach.cli:main' }, files: { 'coach/__init__.py': '', 'coach/cli.py': cli, 'coach_data/contract.toml': contract } });
    const lock = main + tinyDep('1.0.0');
    const add = `printf '%s' '${lock}' > /files/coach.lock; bin/board project add --packages /files/coach.lock --package coach-tool --name coach --purpose "To coach me" --hosts ${HOST}`;
    expect(await has('Add coach-tool', add)).toContain('refused');
    expect(await has('Add https://pypi.org/project/coach-tool/', add)).toContain('Asked the person to add coach');
    expect(outThere.asked).toEqual([]);
    expect(await agrees()).toMatchObject({ status: 'applied', message: null });
    expect(await once(isReady)).toMatchObject({ source: 'packages', env: 'python', settings: { state: 'declared', count: 2, missing: ['COACH_PLACE'] } });
    expect(await workspace.asRoot(`ls -A ${FOLDER}`)).toBe('env\nhome\npackages.lock\npackages.sha256\ntmp\n');

    // Its scripts wait for the person, and nobody calls that a failure.
    await tile('week', `coach; psql -XqAtc 'create table if not exists runs (km int); insert into runs values (42)'`, { refresh: { command: './refresh.sh', every: '6h', database: true } });
    const waits = await waitFor(async () => [await script('week')].find((now) => now?.message));
    expect(waits).toMatchObject({ ok: null, message: expect.stringContaining('setting Where you run is not set') });
    await asAlice(world, 'PUT', '/api/projects/coach/settings', { values: { COACH_PLACE: 'Lisbon' } });
    await waitFor(async () => (await runs('week') as { ok: boolean }).ok);
    expect(await said('week')).toMatch(/^coach 1\.0\.0 Lisbon [A-Z]\S+\n$/);

    // The assistant has its commands, which only read, reach nothing and get no settings. The builder has none.
    const calls = `coach show 'a b'; coach reach; coach ask 'select km from coach.runs'; coach ask 'insert into coach.runs values (1)'`;
    const answered = await has('How far did I run?', calls, 'assistant');
    expect(answered).toContain('coach 1.0.0 None None show a b');
    expect(answered).toContain('reached nothing');
    expect(answered).toMatch(/returncode=0, stdout='42\\n'/);
    expect(answered).toMatch(/read-only transaction|permission denied/);
    expect(await has('How far did I run?', 'coach show')).toMatch(/exit 127/);
  });

  test('comes along with a tile of the library, once whoever takes it said yes to both', async () => {
    const lock = outThere.publish({ name: 'coach-tool', version: '2.0.0', commands: { coach: 'coach.cli:main' }, files: { 'coach/__init__.py': '', 'coach/cli.py': PROGRAM } }) + tinyDep('1.0.0');
    await has(
      'Add https://pypi.org/project/coach-tool/',
      `printf '%s' '${lock}' > /files/coach.lock; bin/board project add --packages /files/coach.lock --package coach-tool --name coach --purpose "To coach me" --hosts ${HOST}`,
    );
    expect(await agrees()).toMatchObject({ status: 'applied' });
    await tile('week', 'coach');
    await workspace.sh(`mkdir -p offers; cp -r widgets/week offers/week; echo '{"km":42}' > offers/week/example.json; git add --all; git commit --quiet -m 'Prepare the week'`);
    const { shown } = await waitFor(async () => [await page.get('/api/library/prepared/week')].find((copy) => copy.title === 'week'), 15_000);
    const offer = (consent: string) => world.api('POST', '/api/library', { as: 'alice', body: { widget: 'week', consent, shown } });
    const offered = await offer((await offer('none')).body.consent.version);
    expect(offered.status, offered.text).toBe(201);

    await world.addUser('bob');
    await world.separateUsers('bob');
    const his = await newWorkspace(world, 'bob');
    his.outThere = outThere;
    await his.start();
    const bob = await Page.open(world, 'bob');
    await waitFor(async () => (await bob.get<AgentsResponse>('/api/agents')).separateUsers, 15_000);
    const { id } = offered.body.entry ?? offered.body;
    const entry = await bob.get(`/api/library/${id}`);
    expect(entry.project).toMatchObject({ package: 'coach-tool', hosts: [HOST], purpose: 'To coach me' });
    const take = () => world.api('POST', `/api/library/${id}/take`, { as: 'bob', body: { version: 1, place: true, script: 'seen', hash: entry.hash, project: entry.project.digest } });
    const taken = await take();
    expect([taken.status, taken.body.project], taken.text).toEqual([202, 'installing']);
    expect(await waitFor(async () => (await bob.get<ProjectsResponse>('/api/projects')).projects.find(isReady), 30_000)).toMatchObject({ name: 'coach', source: 'packages' });
    await waitFor(async () => (await bob.get<BoardResponse>('/api/board?view=draft')).widgets.week?.refresh?.lastRun ?? undefined, 20_000);
    expect((await bob.get('/api/data/week')).data).toBe('coach 1.0.0\n');
  });

  test('that is not public is read with the secret that its person agreed to, which nothing else gets', async () => {
    const publicKey = await waitFor(async () => (await page.get<SecretsResponse>('/api/secrets')).publicKey ?? undefined);
    await page.asks('PUT', '/api/secrets/REPO_READ', await encryptSecretValue(READER, 'REPO_READ', publicKey));
    const commit = outThere.commit('private/coach', files(tinyDep('1.0.0')), 'v1');
    const address = `https://${HOST}/private/coach`;
    const add = (more: string) => `bin/board project add ${address} --ref ${commit} --purpose "To coach me" --hosts ${HOST} ${more}`;
    expect(await has(`Add ${address}`, add(''))).toContain('exit 1');
    expect(await has(`Add ${address}`, add('--secret REPO_READ'))).toContain('Asked the person to add coach');
    expect(outThere.readers).toEqual([]);
    expect((await projects()).requests[0]).toMatchObject({ commit, fetchSecret: { name: 'REPO_READ', host: HOST } });

    expect(await agrees()).toMatchObject({ status: 'applied', message: null });
    expect(new Set(outThere.readers)).toEqual(new Set([READER]));
    await has('Build it', 'bin/board project env coach');
    expect(await once(isReady)).toMatchObject({ commit, env: 'python' });
    await tile('week', 'echo "$REPO_READ"; env | grep -c anna', { refresh: { command: './refresh.sh', every: '6h', secrets: ['REPO_READ'] } });
    expect(await said('week')).toBe('\n0\n');
  });

  test('does one thing at a time: while its job goes, its other scripts are left out', async () => {
    await isThere();
    const jobs = () => page.get<JobsResponse>('/api/jobs').then(({ jobs }) => jobs[0]);
    await tile('week', 'coach', { jobs: { import: { command: './import.sh', title: 'Import everything' } } });
    await workspace.sh(`cat > widgets/week/import.sh <<'END'
#!/bin/sh
echo '{"progress":0.5,"note":"'"$(id -un) $(coach)"'"}'
setsid sleep 1000 &
sleep 1000
END
chmod +x widgets/week/import.sh`);
    await said('week');
    const { digest } = await waitFor(async () => jobs(), 15_000);
    await asAlice(world, 'POST', '/api/widgets/week/jobs/import/start', { digest });
    const running = await waitFor(async () => [await jobs()].find((now) => now?.run?.note));
    expect(running?.run).toMatchObject({ state: 'running', note: 'project1 coach 1.0.0' });
    expect(await has('Build it', 'bin/board project env coach')).toContain('a job of this project runs; try again when it has ended');
    expect(await runs('week')).toMatchObject({ ok: false, message: expect.stringContaining('the project coach is busy') });

    await asAlice(world, 'POST', `/api/jobs/${running!.run!.id}/stop`);
    await waitFor(async () => (await jobs())?.run?.state !== 'running', 20_000);
    // The runner itself looks after the project once more, as its user. What the job left would stay for a quarter of an hour.
    await waitFor(async () => (await workspace.asRoot('pgrep -u project1 -a | grep -vE " (serve|keep) project1$" || true')) === '');
    expect(await runs('week')).toMatchObject({ ok: true });
  });
});
