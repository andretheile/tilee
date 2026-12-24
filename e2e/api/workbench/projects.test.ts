// Projects: programs of others that a workspace has beside the tiles, a repository at a commit or packages of
// PyPI that a lock names. The workspace asks for one, its person says yes on the page, and the workspace sets up
// what they saw. What it follows is the record on the server, which changes only when that went well.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { refusal } from '../support/database-world.ts';
import { COMMITS, lock, LOCKS, newPackages, packages, Projects, repository, sha256 } from '../support/projects-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const AT = '2026-12-01T10:00:00.000Z';
let world: World;
let alice: Projects;

beforeEach(async () => {
  world = await createWorld({ at: AT });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  alice = await Projects.of(world, 'alice');
});
afterEach(closeWorlds);

/** The request with this id, as the page shows it. */
const shown = async (id: string) => (await alice.page()).requests.find((request) => request.id === id);
/** What alice's runner asks, taken. */
async function asked(body: object): Promise<string> {
  const { status, text, body: said } = await alice.asks(body);
  expect(status, text).toBe(201);
  return said.id;
}

describe('a repository', () => {
  const secret = { name: 'REPO_KEY', host: 'githost.example.org' };

  test('is what the page showed, once its person said yes and the workspace has it', async () => {
    const page = await world.shell('alice');
    const id = await asked(repository({ fetchSecret: secret }));
    await page.waitFor((event) => event.event === 'projects');
    await page.waitFor((event) => event.event === 'notices');
    expect(await alice.page()).toEqual({
      projects: [],
      requests: [{ ...repository({ fetchSecret: secret }), id, source: 'repository', fromCommit: null, currentHosts: [], status: 'pending', message: null, requestedAt: AT }],
      slots: 4,
      workspace: expect.objectContaining({ online: true }),
    });

    expect((await alice.answers(id, 'approve')).status).toBe(202);
    const [told] = await waitFor(() => { const all = alice.told('project-apply'); return all.length > 0 && all; });
    const { how: _how, committedAt, licence, bytes: _bytes, fileCount: _count, locks: _locks, ...agreed } = repository({ fetchSecret: secret });
    expect(told).toEqual({ type: 'project-apply', source: 'repository', id, ...agreed, fromCommit: null });
    // Until the workspace says that it has it, there is none.
    expect([await alice.record(), await shown(id)]).toEqual([[], expect.objectContaining({ status: 'applying' })]);
    expect((await alice.ended(id)).status).toBe(200);
    const { kind: _kind, ...project } = agreed;
    expect(await alice.record()).toEqual([{ source: 'repository', ...project }]);
    const { projects, requests } = await alice.page();
    expect(projects).toEqual([
      { source: 'repository', ...project, committedAt, licence, agreedAt: AT, state: 'ready', env: null, message: null, stateCommit: null, settings: { state: 'repository', count: 0, missing: [], savedAt: null, proposals: [] } },
    ]);
    expect(requests).toEqual([expect.objectContaining({ id, status: 'applied' })]);
    expect(refusal(await alice.ended(id))).toEqual([404, 'not_found']);
  });

  test('goes on from the commit that it is at, with the hosts that were agreed to anew', async () => {
    await alice.agree(repository({ fetchSecret: secret }));
    const seen = { history: 'continues', commits: 5, subjects: [{ commit: COMMITS[1], subject: 'change 6' }], subjectsMore: 4, changed: [{ path: 'requirements.txt', added: 1, removed: 1 }], lockFiles: ['requirements.txt'], lockDiff: '-a==1\n+a==2\n', lockDiffBytes: 12 };
    const { fetchSecret: _secret, ...add } = repository();
    const update = { ...add, kind: 'update', fromCommit: COMMITS[0], commit: COMMITS[1], hosts: ['new.example.org'], ...seen };
    for (const [other, code] of [
      [{ name: 'nothere' }, [404, 'unknown_project']],
      [{ fromCommit: COMMITS[1] }, [409, 'project_moved']],
      [{ url: 'https://githost.example.org/mallory/coach.git' }, [409, 'project_moved']],
      [packages({ kind: 'update', name: 'coach', fromLock: sha256(LOCKS[0]) }), [409, 'project_kind']],
    ] as const) expect(refusal(await alice.asks('source' in other ? other : { ...update, ...other }))).toEqual(code);

    const id = await asked(update);
    expect(await shown(id)).toMatchObject({ ...seen, currentHosts: ['api.example.org'], hosts: ['new.example.org'] });
    expect(await alice.record()).toEqual([expect.objectContaining({ commit: COMMITS[0], hosts: ['api.example.org'] })]);
    // The secret is the one that was agreed to.
    expect(await alice.agree(update)).toMatchObject({ kind: 'update', fromCommit: COMMITS[0], commit: COMMITS[1], hosts: ['new.example.org'], fetchSecret: secret });
    expect(await alice.record()).toEqual([expect.objectContaining({ commit: COMMITS[1], hosts: ['new.example.org'], fetchSecret: secret })]);
  });

  test('is asked for in a form that hides nothing from who reads it', async () => {
    const refused = async (more: object, words: string) => {
      const answer = await alice.asks(repository(more));
      expect(refusal(answer), words).toEqual([400, 'invalid_body']);
      expect(answer.body.error.message).toContain(words);
    };
    await refused({ files: 12 }, 'files');
    await refused({ purpose: undefined }, 'purpose');
    await refused({ kind: 'update' }, 'an update names the commit');
    await refused({ name: 'Coach' }, 'name');
    await refused({ hosts: ['10.0.0.1'] }, 'hosts');
    // Characters that change the direction of a text, that do not show, or that end a line where no page does.
    for (const odd of ['\u202e', '\u2066', '\u061c', '\u0007', '\u009b', '\u2028', '\u{E0041}', '\u00ad', '\ufeff']) {
      await refused({ purpose: `My ${odd}coach` }, 'purpose');
      await refused({ lockDiff: `+a==1\n# x${odd}y\n` }, 'lockDiff');
    }
    // Lines and tabs are what a change of a file is made of, and lengths count characters, not halves of them.
    await asked(repository({ lockDiff: '+a==1\n#\t<U+202E>comment\n', hashed: true, licence: { file: 'LICENSE', line: '\u{1F680}'.repeat(160) } }));
    expect((await alice.asks(repository({ lockDiff: 'x'.repeat(300 * 1024) }))).status).toBe(413);
  });

  test('is read with a secret of its own host alone', async () => {
    expect((await alice.asks(repository({ fetchSecret: { name: 'REPO_KEY', host: 'elsewhere.example.org' } }))).status).toBe(400);
  });
});

describe('packages', () => {
  const SHOWN = { package: 'coach-tool', version: '1.0.0', packages: [{ name: 'coach-tool', version: '1.0.0' }, { name: 'requests', version: '2.32.0' }, { name: 'urllib3', version: '2.2.0' }], lockSha256: sha256(LOCKS[0]) };

  test('are shown as their lock names them, and go to the workspace with it', async () => {
    const id = await asked(packages());
    const page = await alice.page();
    expect(page.requests).toEqual([
      { id, kind: 'add', source: 'packages', name: 'coach_tool', ...SHOWN, fromLockSha256: null, hosts: ['api.example.org'], currentHosts: [], purpose: 'Coaching', status: 'pending', message: null, requestedAt: AT },
    ]);
    const { kind: _kind, ...project } = packages();
    const full = { ...project, lockSha256: sha256(LOCKS[0]) };
    expect(await alice.agree(packages())).toEqual({ type: 'project-apply', id: expect.any(String), kind: 'add', ...full, fromLockSha256: null });
    expect(await alice.record()).toEqual([full]);
    const { projects } = await alice.page();
    expect(projects).toEqual([
      { source: 'packages', name: 'coach_tool', ...SHOWN, hosts: ['api.example.org'], purpose: 'Coaching', agreedAt: AT, state: 'ready', env: null, message: null, stateLock: null, offered: null, settings: { state: 'not_read', count: 0, missing: [], savedAt: null, proposals: [] } },
    ]);
    // The page reads no hashes of files.
    expect(JSON.stringify([page, projects])).not.toContain('--hash');
  });

  test('are named by a lock and nothing else', async () => {
    const line = lock(['coach-tool', '1.0.0', 'a']);
    for (const [more, words] of [
      [{ lock: `${line}requests==2.32.0\n` }, 'line 2 of the lock is not name==version'],
      [{ lock: `${line}--index-url https://elsewhere.example.org/simple\n` }, 'line 2'],
      [{ lock: line.replace('==1.0.0', ' @ https://elsewhere.example.org/x.whl') }, 'line 1'],
      [{ lock: `${line}${lock(['Coach_Tool', '1.0.1', 'b'])}` }, 'a second time'],
      [{ package: 'other-tool' }, 'package other-tool is not a line of the lock'],
      [{ url: 'https://githost.example.org/alice/coach.git' }, 'url'],
      [{ fromLock: sha256(LOCKS[0]) }, 'an add starts from no'],
      [{ kind: 'update' }, 'an update names the'],
      [{ source: 'repository' }, 'source'],
    ] as const) {
      const answer = await alice.asks(packages(more));
      expect(refusal(answer), words).toEqual([400, 'invalid_body']);
      expect(answer.body.error.message).toContain(words);
    }
    // As PyPI compares names.
    await asked(packages({ package: 'Coach_Tool' }));
  });

  test('are changed from the lock that they are at, and the page says what is another then', async () => {
    await alice.agree(packages());
    await alice.agree(repository());
    for (const [body, code] of [
      [newPackages({ fromLock: sha256(LOCKS[1]) }), 'project_moved'],
      [newPackages({ package: 'requests' }), 'project_package'],
      [newPackages({ name: 'coach' }), 'project_kind'],
      [repository({ kind: 'update', name: 'coach_tool', fromCommit: COMMITS[0], commit: COMMITS[1], fetchSecret: undefined }), 'project_kind'],
    ] as const) expect(refusal(await alice.asks(body))).toEqual([409, code]);

    const hosts = ['api.example.org', 'sso.example.org'];
    const id = await asked(newPackages({ hosts }));
    expect(await shown(id)).toMatchObject({
      ...{ version: '2.0.0', fromLockSha256: sha256(LOCKS[0]), lockSha256: sha256(LOCKS[1]), hosts, currentHosts: ['api.example.org'] },
      changes: { added: [{ name: 'fitparse', version: '1.2.0' }], removed: [{ name: 'urllib3', version: '2.2.0' }], changed: [{ name: 'coach-tool', from: '1.0.0', to: '2.0.0' }] },
    });
    const its = async () => (await alice.record()).find(({ name }) => name === 'coach_tool');
    // It does not go well: the project stays as it was.
    await alice.agree(newPackages({ hosts }), false, 'the environment could not be built');
    expect(await its()).toMatchObject({ lock: LOCKS[0], hosts: ['api.example.org'] });
    expect(await alice.agree(newPackages({ hosts }))).toMatchObject({ source: 'packages', kind: 'update', lock: LOCKS[1], lockSha256: sha256(LOCKS[1]), fromLockSha256: sha256(LOCKS[0]), hosts });
    expect(await its()).toMatchObject({ lock: LOCKS[1], lockSha256: sha256(LOCKS[1]), hosts });
  });

  test('that are at another lock by now are not changed by a yes to what was asked before', async () => {
    await alice.agree(packages());
    const id = await asked(newPackages());
    alice.runner.close();
    // As when an older copy of the account came back.
    const other = lock(['coach-tool', '1.5.0', 'e']);
    await world.restart(() => world.file('alice').patchRecord('project', 'coach_tool', { lock: other, lockSha256: sha256(other) }));
    alice = await Projects.of(world, 'alice');
    expect(refusal(await alice.answers(id, 'approve'))).toEqual([409, 'project_moved']);
    expect(alice.told('project-apply')).toEqual([]);
  });
});

describe('a request', () => {
  test('is for its person to answer, and for nobody else', async () => {
    const id = await asked(repository());
    for (const [method, path, init] of [
      ['GET', '/api/projects', { token: 'alice' }],
      ['POST', `/api/projects/requests/${id}/approve`, { token: 'alice' }],
      ['POST', `/api/projects/requests/${id}/decline`, { token: 'alice' }],
      ['DELETE', '/api/projects/coach', { token: 'alice' }],
      ['GET', '/api/workspace/projects', { as: 'alice' }],
      ['PUT', '/api/workspace/projects/state', { as: 'alice', body: { projects: [] } }],
      ['POST', '/api/workspace/projects/requests', { as: 'alice', body: repository() }],
      ['POST', `/api/workspace/projects/requests/${id}/done`, { as: 'alice', body: { ok: true } }],
    ] as const) expect((await world.api(method, path, init)).status, `${method} ${path}`).toBe(403);
    expect(refusal(await alice.answers(id, 'approve', 'bob'))).toEqual([404, 'not_found']);
    expect(refusal(await alice.answers('no-such-request', 'decline'))).toEqual([404, 'not_found']);

    expect((await alice.answers(id, 'decline')).status).toBe(200);
    expect(await shown(id)).toMatchObject({ status: 'declined', message: null });
    for (const what of ['approve', 'decline'] as const) expect(refusal(await alice.answers(id, what))).toEqual([409, 'already_answered']);
    expect(alice.told('project-apply')).toEqual([]);
  });

  test('takes the place of one for the same project, and says so; not while that is carried out', async () => {
    const first = await asked(repository());
    const second = await asked(repository({ commit: COMMITS[1] }));
    expect(await shown(first)).toMatchObject({ status: 'declined', message: 'A newer request replaced it.' });
    expect(await shown(first)).not.toHaveProperty('replaced');
    expect(await shown(second)).toMatchObject({ status: 'pending', commit: COMMITS[1], replaced: true });
    expect((await alice.answers(second, 'approve')).status).toBe(202);
    expect(refusal(await alice.asks(repository()))).toEqual([409, 'project_applying']);
  });

  test('is for a name that is free, while there is room for four with those that wait', async () => {
    await alice.agree(repository());
    expect(refusal(await alice.asks(repository({ url: 'https://githost.example.org/mallory/coach.git' })))).toEqual([409, 'project_exists']);
    for (const name of ['b', 'c']) await asked(repository({ name }));
    await asked(packages());
    // The one that it takes the place of leaves its room.
    await asked(packages());
    expect(refusal(await alice.asks(repository({ name: 'd' })))).toEqual([409, 'too_many_projects']);
    const waits = (await alice.page()).requests.find(({ name, status }) => name === 'b' && status === 'pending');
    expect((await alice.answers(waits.id, 'decline')).status).toBe(200);
    await asked(repository({ name: 'd' }));
  });

  test('is not made without end: thirty in an hour, and the newest twenty that were answered stay', async () => {
    for (let i = 0; i < 30; i++) await asked(repository({ name: `p${i % 3}` }));
    expect(refusal(await alice.asks(repository({ name: 'p0' })))).toEqual([429, 'too_many_requests']);
    const { requests } = await alice.page();
    expect(requests.map(({ status }) => status)).toEqual([...Array(3).fill('pending'), ...Array(20).fill('declined')]);
    await world.pass(60 * MINUTE + 1);
    await asked(repository({ name: 'p0' }));
  });

  test('ends by itself: unanswered after a week, and carried out without a word after half an hour', async () => {
    const [first, second] = [await asked(repository()), await asked(packages())];
    expect((await alice.answers(first, 'approve')).status).toBe(202);
    await world.pass(30 * MINUTE);
    expect(await shown(first)).toMatchObject({ status: 'applying' });
    await world.pass(MINUTE);
    expect(await shown(first)).toMatchObject({ status: 'failed', message: 'The workspace did not say how it ended.' });
    await world.pass(7 * DAY - 31 * MINUTE);
    expect(await shown(second)).toMatchObject({ status: 'pending' });
    await world.pass(MINUTE);
    expect(await shown(second)).toMatchObject({ status: 'expired', message: 'Nobody answered it within a week.' });
    expect(refusal(await alice.answers(second, 'approve'))).toEqual([409, 'already_answered']);
  });

  test('that did not go well says why, as far as that shows', async () => {
    await alice.agree(repository(), false, `no\u0007\n${'e'.repeat(5000)}`);
    const { projects, requests } = await alice.page();
    expect([projects, requests]).toEqual([[], [expect.objectContaining({ status: 'failed', message: `no ${'e'.repeat(297)}` })]]);
  });

  test('is carried out by a workspace that is there', async () => {
    const id = await asked(repository());
    alice.runner.close();
    await waitFor(async () => !(await alice.page()).workspace.online);
    expect(refusal(await alice.answers(id, 'approve'))).toEqual([503, 'workspace_offline']);
    expect(await shown(id)).toMatchObject({ status: 'pending' });
  });
});

describe('a project', () => {
  test('stands as the workspace says, of those that it has', async () => {
    await alice.agree(repository());
    await alice.agree(packages());
    const page = await world.shell('alice');
    const state = (name: string, more: object) => ({ name, state: 'ready', commit: null, env: null, message: null, ...more });
    const said = [
      state('coach', { state: 'failed', commit: COMMITS[0], message: 'its environment could not be built' }),
      state('coach_tool', { lock: sha256(LOCKS[0]), env: 'python' }),
      state('ghost', {}),
    ];
    for (let i = 0; i < 2; i++) expect((await alice.reports(...said)).status).toBe(200);
    expect((await alice.page()).projects).toEqual([
      expect.objectContaining({ name: 'coach', state: 'failed', stateCommit: COMMITS[0], message: 'its environment could not be built' }),
      expect.objectContaining({ name: 'coach_tool', state: 'ready', stateLock: sha256(LOCKS[0]), env: 'python' }),
    ]);
    await world.settled();
    expect(page.events.filter(({ event }) => event === 'projects')).toHaveLength(1);
    for (const bad of [[state('coach', { lock: 'x' })], [state('coach', { state: 'gone' })], [state('coach', { message: 'a\u202eb' })], Array(5).fill(state('coach', {}))]) {
      expect((await alice.reports(...bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  test('that its person removes is gone at once, with what waited for it', async () => {
    await alice.agree(repository());
    const { kind: _kind, fetchSecret: _secret, ...rest } = repository();
    const id = await asked({ ...rest, kind: 'update', fromCommit: COMMITS[0], commit: COMMITS[1] });
    expect((await alice.removes('coach')).status).toBe(200);
    expect(await waitFor(() => alice.told('project-remove')[0])).toEqual({ type: 'project-remove', id: expect.any(String), name: 'coach' });
    expect(await alice.record()).toEqual([]);
    expect(await shown(id)).toMatchObject({ status: 'declined', message: 'The project was removed.' });
    expect(refusal(await alice.removes('coach'))).toEqual([404, 'not_found']);
  });
});
