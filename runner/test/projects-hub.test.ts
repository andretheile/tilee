// A project that exists as a repository, between the runner and the real hub: the runner's own
// ProjectManager, against a stand-in git host, sends its requests to a hub made by hub/test/world.ts,
// the person answers on the hub's paths, the hub sends the request's own row as `project-apply`, and
// the runner carries it out. An add, an update with its comparison, and an update of the hosts alone.
// And: the two copies of the request's description are the same file.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorld, type World } from '../../hub/test/world.ts';
import { plainSpawn } from '../src/exec.ts';
import { HubError } from '../src/hub.ts';
import { ProjectManager, type ApplyTrigger, type ProjectRecord } from '../src/projects.ts';
import { PROJECT_REQUEST_MAX_BYTES, cleanCardText, fitProjectRequest, hiddenCharacterIn, projectRequestBytes, projectRequestProblem, type RepositoryRequestBody } from '../src/project-request.ts';
import { bareRepo, makeWheel, standInHost, type StandInHost } from './project-host.ts';
import { RUNNER_DIR, cleanupTmp, memoryLogger, tmpDir, write } from './helpers.ts';

const HELPER = path.join(RUNNER_DIR, 'exec', 'board-project');
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
const URL = 'https://githost.test/alice/coach.git';
/** A machine whose Python cannot make an environment skips the builds (as projects.test.ts). */
const VENV = spawnSync('python3', ['-I', '-c', 'import ensurepip, venv'], { stdio: 'ignore' }).status === 0;

let host: StandInHost | null = null;
let hub: World | null = null;
let manager: ProjectManager | null = null;
afterEach(async () => {
  await manager?.stop();
  await hub?.close();
  await host?.close();
  manager = null;
  hub = null;
  host = null;
  cleanupTmp();
});

describe('the request, one description on both sides', () => {
  it('runner/src/project-request.ts is hub/src/shared/project-request.ts, byte for byte', () => {
    const runner = fs.readFileSync(path.join(RUNNER_DIR, 'src', 'project-request.ts'));
    const hubCopy = fs.readFileSync(path.join(RUNNER_DIR, '..', 'hub', 'src', 'shared', 'project-request.ts'));
    expect(runner.equals(hubCopy)).toBe(true);
  });

  it('the helper hides the same characters as the description, range for range, and they cover Unicode\'s control and format characters', () => {
    const ts = fs.readFileSync(path.join(RUNNER_DIR, 'src', 'project-request.ts'), 'utf8');
    const py = fs.readFileSync(HELPER, 'utf8');
    const ranges = (body: string) => [...body.matchAll(/[[(](0x[0-9a-f]+), (0x[0-9a-f]+)[\])]/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const inTs = ranges(/(?:export )?const HIDDEN_RANGES[^=]*= \[([\s\S]*?)\n\];/.exec(ts)![1]!);
    const inPy = ranges(/\nHIDDEN = \[([\s\S]*?)\n\]/.exec(py)![1]!);
    expect(inTs.length).toBeGreaterThan(20);
    expect(inPy).toEqual(inTs);
    const hidden = (c: number) => inTs.some(([a, b]) => a! <= c && c <= b!);
    for (let c = 0; c <= 0x10ffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(String.fromCodePoint(c))) expect(hidden(c), c.toString(16)).toBe(true);
    }
    for (const c of [0x061c, 0x009b, 0x2028, 0x2029, 0xe0041, 0x202e]) expect(hiddenCharacterIn(String.fromCodePoint(c), true), c.toString(16)).toBe(true);
    expect(hiddenCharacterIn('a\tb\nc', true)).toBe(false);
    expect(cleanCardText('x\u061cy\u{E0041}\n')).toBe('x<U+061C>y<U+E0041>\n');
  });

  it('the description counts as the helper does, and a request is cut to the hub\'s 256 KB where the card says so', () => {
    const commit = 'a'.repeat(40);
    const base = { kind: 'update', name: 'coach', url: 'https://githost.test/alice/coach.git', commit, fromCommit: commit, hosts: [], purpose: 'x' };
    expect(projectRequestProblem({ ...base, how: `tag v${'1'.repeat(199)}`, subjects: [{ commit, subject: '\u{1F680}'.repeat(200) }] })).toBeNull();
    expect(projectRequestProblem({ ...base, subjects: [{ commit, subject: '\u{1F680}'.repeat(201) }] })).toMatch(/longer than 200/);
    const big = { ...base, lockDiff: '中'.repeat(64 * 1024), lockDiffBytes: 3 * 64 * 1024, lockDiffCut: false, subjects: Array.from({ length: 200 }, () => ({ commit, subject: '中'.repeat(200) })), subjectsMore: 0 };
    expect(projectRequestProblem(big)).toMatch(/larger than 256 KB/);
    const fitted = fitProjectRequest(big as never) as RepositoryRequestBody;
    expect(projectRequestBytes(fitted)).toBeLessThanOrEqual(PROJECT_REQUEST_MAX_BYTES);
    expect(projectRequestProblem(fitted)).toBeNull();
    expect(fitted.lockDiffCut).toBe(true);
    expect((fitted.subjects?.length ?? 0) + (fitted.subjectsMore ?? 0)).toBe(200);
  });
});

describe('the runner\'s ProjectManager and the real hub', () => {
  it('an add, an update with its comparison and an update of the hosts alone reach the page, and the person\'s yes reaches the runner', async () => {
    const repos = tmpDir('repos-');
    bareRepo(repos, 'alice', 'coach');
    const work = tmpDir('up-');
    sh(work, 'init', '-q', '-b', 'main');
    sh(work, 'remote', 'add', 'origin', path.join(repos, 'alice', 'coach.git'));
    const commit = (message: string, files: Record<string, string>) => {
      for (const [rel, text] of Object.entries(files)) write(work, rel, text);
      sh(work, 'add', '-A');
      sh(work, 'commit', '-q', '-m', message);
      sh(work, 'push', '-q', 'origin', 'HEAD:main');
      return sh(work, 'rev-parse', 'HEAD');
    };
    const v1 = commit('v1', { 'requirements.txt': 'tinydep==1.0.0\n', 'LICENSE': 'MIT License\n', 'coach/__init__.py': '' });
    host = await standInHost({ root: repos });
    hub = await createWorld({ routineTickMs: 0 });
    hub.addUser('alice');
    const stream = await hub.runner('alice');
    const w = hub;
    const slots = tmpDir('slots-');
    for (let n = 1; n <= 4; n++) fs.mkdirSync(path.join(slots, `project${n}`), { mode: 0o750 });
    let reports: Promise<void> = Promise.resolve();
    manager = new ProjectManager({
      log: memoryLogger(),
      slotDir: (slot) => path.join(slots, `project${slot}`),
      spawner: () => plainSpawn,
      endAll: async () => 0,
      execUser: () => null,
      helper: HELPER,
      python: 'python3',
      baseEnv: { PATH: process.env.PATH },
      stateFile: path.join(tmpDir('state-'), 'slots.json'),
      hub: {
        record: async () => ({ projects: (await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects as ProjectRecord[] }),
        request: async (body) => {
          const res = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
          if (res.status !== 201) throw new HubError('POST', '/api/workspace/projects/requests', res.status, res.body?.error?.code ?? '', res.body?.error?.message ?? '');
          return res.body;
        },
        done: async (id, result) => {
          const res = await w.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'alice', body: result });
          expect(res.status).toBe(200);
          return res.body;
        },
      },
      // As the runner does: the state goes up after every change, one report after the other.
      onChange: () => void (reports = reports.then(async () => void (await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: manager!.status() } })))),
      getSecret: () => null,
      hasSecret: () => false,
      declaredSecrets: async () => new Set(),
      createSchema: async () => {},
      writeRecordFile: async () => {},
      overAllowance: () => null,
      ports: [0, 0, 0, 0],
      testHosts: new Map([['githost.test', { address: '127.0.0.1', port: host.port }]]),
      ca: host.ca,
    });
    await manager.start();
    const m = manager;
    /** The person's yes on the page; the runner carries out the row the hub sends, and says how it ended. */
    const agree = async (kind: 'add' | 'update') => {
      const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<{ id: string; kind: string; status: string }> };
      const card = page.requests.find((r) => r.kind === kind && r.status === 'pending');
      expect(card, JSON.stringify(page.requests)).toBeDefined();
      expect((await w.api('POST', `/api/projects/requests/${card!.id}/approve`, { as: 'alice' })).status).toBe(202);
      const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string; id?: string }).type === 'project-apply' && (e.data as { id?: string }).id === card!.id);
      const result = await m.apply(trigger.data as unknown as ApplyTrigger);
      await m.answer(card!.id, result);
      await reports;
      return result;
    };

    expect(await m.requestAdd(`please add ${URL}`, { url: URL, ref: v1, purpose: 'My running coach', hosts: ['connect.garmin.com'] })).toMatchObject({ ok: true });
    const addCard = ((await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<Record<string, unknown>> }).requests[0]!;
    expect(addCard).toMatchObject({ kind: 'add', name: 'coach', url: URL, commit: v1, fileCount: 3, locks: ['requirements.txt'], hashed: false, licence: { file: 'LICENSE', line: 'MIT License' }, purpose: 'My running coach', status: 'pending' });
    expect(await agree('add')).toEqual({ ok: true, message: '' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects).toEqual([{ source: 'repository', name: 'coach', url: URL, commit: v1, hosts: ['connect.garmin.com'], fetchSecret: null, purpose: 'My running coach' }]);
    expect(((await w.api('GET', '/api/projects', { as: 'alice' })).body as { projects: Array<Record<string, unknown>> }).projects[0]).toMatchObject({ state: 'ready', stateCommit: v1 });

    const v2 = commit('v2', { 'requirements.txt': 'tinydep==1.0.1\n', 'more.py': 'x = 1\n' });
    expect(await m.requestUpdate('coach', { ref: v2 })).toMatchObject({ ok: true, text: expect.stringContaining('(1 commit)') });
    const updateCard = ((await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<Record<string, unknown>> }).requests.find((r) => r.kind === 'update')!;
    expect(updateCard).toMatchObject({ fromCommit: v1, commit: v2, commits: 1, history: 'continues', changed: expect.arrayContaining([expect.objectContaining({ path: 'more.py' })]), changedMore: 0, purpose: 'My running coach', status: 'pending' });
    expect(String(updateCard.lockDiff)).toContain('+tinydep==1.0.1');
    expect(await agree('update')).toEqual({ ok: true, message: '' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects[0]).toMatchObject({ commit: v2 });

    expect(await m.requestUpdate('coach', { hosts: ['connect.garmin.com', 'api.garmin.com'] })).toMatchObject({ ok: true });
    expect(await agree('update')).toEqual({ ok: true, message: '' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects[0]).toMatchObject({ commit: v2, hosts: ['connect.garmin.com', 'api.garmin.com'] });
  }, 180_000);

  it.skipIf(!VENV)('packages from PyPI: the card shows what the hub read from the lock, the yes carries the lock, the runner installs it, and an update shows what changes', async () => {
    const wheels = tmpDir('wheels-');
    const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const main1 = sha(makeWheel(wheels, 'coach-tool', '1.0.0', 'coach_tool', 'def main():\n    return 0\n', { 'coach-stats': 'coach_tool:main' }));
    const main2 = sha(makeWheel(wheels, 'coach-tool', '1.1.0', 'coach_tool', 'def main():\n    return 0\n', { 'coach-stats': 'coach_tool:main' }));
    const dep = sha(makeWheel(wheels, 'tinydep', '1.0.0', 'tinydep', 'VALUE = 42\n'));
    host = await standInHost({ root: tmpDir('repos-'), wheels });
    hub = await createWorld({ routineTickMs: 0 });
    hub.addUser('alice');
    const stream = await hub.runner('alice');
    const w = hub;
    const slots = tmpDir('slots-');
    for (let n = 1; n <= 4; n++) fs.mkdirSync(path.join(slots, `project${n}`), { mode: 0o750 });
    let reports: Promise<void> = Promise.resolve();
    manager = new ProjectManager({
      log: memoryLogger(),
      slotDir: (slot) => path.join(slots, `project${slot}`),
      commandsDir: (slot) => path.join(slots, `commands${slot}`),
      spawner: () => plainSpawn,
      endAll: async () => 0,
      execUser: () => null,
      helper: HELPER,
      python: 'python3',
      baseEnv: { PATH: process.env.PATH },
      stateFile: path.join(tmpDir('state-'), 'slots.json'),
      hub: {
        record: async () => ({ projects: (await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects as ProjectRecord[] }),
        request: async (body) => {
          const res = await w.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
          if (res.status !== 201) throw new HubError('POST', '/api/workspace/projects/requests', res.status, res.body?.error?.code ?? '', res.body?.error?.message ?? '');
          return res.body;
        },
        done: async (id, result) => {
          const res = await w.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'alice', body: result });
          expect(res.status).toBe(200);
          return res.body;
        },
      },
      // As the runner does: the state goes up after every change, one report after the other.
      onChange: () => void (reports = reports.then(async () => void (await w.api('PUT', '/api/workspace/projects/state', { token: 'alice', body: { projects: manager!.status() } })))),
      getSecret: () => null,
      hasSecret: () => false,
      declaredSecrets: async () => new Set(),
      createSchema: async () => {},
      writeRecordFile: async () => {},
      overAllowance: () => null,
      ports: [0, 0, 0, 0],
      testHosts: new Map([['githost.test', { address: '127.0.0.1', port: host.port }]]),
      ca: host.ca,
      pythonIndex: 'https://githost.test/simple',
    });
    await manager.start();
    const m = manager;
    const agree = async (kind: 'add' | 'update') => {
      const page = (await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<{ id: string; kind: string; status: string }> };
      const card = page.requests.find((r) => r.kind === kind && r.status === 'pending')!;
      expect((await w.api('POST', `/api/projects/requests/${card.id}/approve`, { as: 'alice' })).status).toBe(202);
      const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string; id?: string }).type === 'project-apply' && (e.data as { id?: string }).id === card.id);
      const result = await m.apply(trigger.data as unknown as ApplyTrigger);
      await m.answer(card.id, result);
      await reports;
      return result;
    };
    const lock1 = `coach-tool==1.0.0 --hash=sha256:${main1}\ntinydep==1.0.0 --hash=sha256:${dep}\n`;
    expect(await m.requestAdd('add https://pypi.org/project/coach-tool/', { packages: lock1, package: 'coach-tool', purpose: 'Coaching', hosts: ['api.example.com'] })).toMatchObject({ ok: true });
    const addCard = ((await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<Record<string, unknown>> }).requests[0]!;
    expect(addCard).toMatchObject({ source: 'packages', kind: 'add', name: 'coach_tool', package: 'coach-tool', version: '1.0.0', packages: [{ name: 'coach-tool', version: '1.0.0' }, { name: 'tinydep', version: '1.0.0' }], hosts: ['api.example.com'], status: 'pending' });
    expect(await agree('add')).toEqual({ ok: true, message: '' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects).toEqual([{ source: 'packages', name: 'coach_tool', package: 'coach-tool', lock: lock1, lockSha256: createHash('sha256').update(lock1).digest('hex'), hosts: ['api.example.com'], purpose: 'Coaching' }]);
    // The state reported while the add was carried out came before the hub's record had the project;
    // the report after the answer reaches the page with the lock its environment is built from.
    expect(((await w.api('GET', '/api/projects', { as: 'alice' })).body as { projects: Array<Record<string, unknown>> }).projects[0]).toMatchObject({ state: 'ready', env: 'python', stateLock: createHash('sha256').update(lock1).digest('hex') });

    const lock2 = `coach-tool==1.1.0 --hash=sha256:${main2}\n`;
    expect(await m.requestUpdate('coach_tool', { packages: lock2 })).toMatchObject({ ok: true });
    const updateCard = ((await w.api('GET', '/api/projects', { as: 'alice' })).body as { requests: Array<Record<string, unknown>> }).requests.find((r) => r.kind === 'update')!;
    expect(updateCard).toMatchObject({ version: '1.1.0', changes: { added: [], removed: [{ name: 'tinydep', version: '1.0.0' }], changed: [{ name: 'coach-tool', from: '1.0.0', to: '1.1.0' }] } });
    expect(await agree('update')).toEqual({ ok: true, message: '' });
    expect((await w.api('GET', '/api/workspace/projects', { token: 'alice' })).body.projects[0]).toMatchObject({ lock: lock2 });
    expect(((await w.api('GET', '/api/projects', { as: 'alice' })).body as { projects: Array<Record<string, unknown>> }).projects[0]).toMatchObject({ state: 'ready', env: 'python', stateLock: createHash('sha256').update(lock2).digest('hex') });
    expect(fs.readFileSync(path.join(slots, 'project1', 'packages.lock'), 'utf8')).toBe(lock2);
  }, 180_000);
});
