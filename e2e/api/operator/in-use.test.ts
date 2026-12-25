// What `hub admin busy` tells whoever wants to update workspaces: which of them are in use right now, by what,
// and with nothing that a person wrote. It ends with 3 for one that is, and with 0 for one that is not.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { publish } from '../support/board.ts';
import { tryTake } from '../support/hub-board.ts';
import { JOBS, jobsFiles, Workspace } from '../support/jobs-world.ts';
import { PACKAGES } from '../support/projects.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let alice: Workspace;
let agents: Agents;
beforeEach(async () => {
  world = await createWorld({ at: '2026-11-25T07:50:00Z' });
  await world.addUsers('alice', 'bob');
  alice = await Workspace.of(world, 'alice');
  await publish(world, 'alice', jobsFiles(JOBS, { connect: { command: './connect.py', title: 'Connect it' } }));
  agents = await Agents.of(world, 'alice');
  // The newest connection of a workspace is the one that is asked.
  alice.runner = agents.runner('alice');
});
afterEach(closeWorlds);

const AT = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\dZ';
const NOT_AT_ALL = { code: 0, out: [], err: [] };
const uses = (...handles: string[]) => world.tryAdmin('busy', ...handles);
/** What keeps Alice's workspace in use: these lines and no other. */
const by = async (...lines: string[]) => expect(await uses('alice')).toEqual({ code: 3, err: [], out: lines.map((line) => expect.stringMatching(new RegExp(`^${line.replaceAll(' AT', ` ${AT}`)}$`))) });
const does = async (path: string, body?: unknown) => {
  const answer = await world.api('POST', path, { as: 'alice', body });
  expect(answer.status, answer.text).toBe(202);
  return answer.body;
};

it('a run of an agent, and one that waits behind it, until they end', async () => {
  expect(await uses('alice')).toEqual(NOT_AT_ALL);
  const first = await agents.chat('alice', 'builder');
  const { run: second } = await does('/api/chat/messages', { text: 'And another', conversation: 'builder' });
  await by(`an agent run runs \\(${first.run}, the builder's run, since AT\\)`, `an agent run waits \\(${second.id}, the builder's run, since AT\\)`);
  expect(await uses('bob')).toEqual(NOT_AT_ALL);
  await agents.end('alice', first);
  await agents.end('alice', await agents.comes('alice'));
  expect(await uses('alice')).toEqual(NOT_AT_ALL);
});

it('a job of a tile, a sign-in to an agent, a service that is being connected and a tile that is on its way', async () => {
  const job = await alice.starts('sync');
  await by(`a job runs \\(${job}, until AT at the latest\\)`);
  await alice.says(job, { done: true, ok: true });

  const { login } = await does('/api/agents/codex/login');
  await by('a sign-in is in progress \\(codex, since AT\\)');
  await does(`/api/agents/logins/${login}/cancel`);

  const { connect } = await does('/api/widgets/runs/connect');
  await by('a connection is in progress \\(widget runs, since AT\\)');
  await does(`/api/connects/${connect}/cancel`);

  expect((await tryTake(world, 'alice', 'st_weather')).status).toBe(202);
  await by("a take waits for the workspace's answer \\(st_weather, since AT\\)");
  const { data } = await alice.runner.waitFor(({ data }) => (data as { type?: string }).type === 'library-take');
  await world.answer('alice', (data as { id: string }).id, true);
  await waitFor(async () => (await uses('alice')).code === 0);
});

it('a project that is being changed', async () => {
  const { id } = (await world.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: PACKAGES })).body;
  expect(await uses('alice')).toEqual(NOT_AT_ALL);
  await does(`/api/projects/requests/${id}/approve`);
  await by(`a project is being changed \\(.*\\)`);
});

it('a routine that is due in the next two minutes, when it is on and allowed', async () => {
  const daily = (time: string) => agents.newRoutine('alice', { title: 'Morning', prompt: 'Say hello', schedule: { kind: 'daily', times: [time] } });
  const [soon, off, asked] = [await daily('08:00'), await daily('08:00'), await daily('08:00')];
  await daily('08:10');
  await world.api('PATCH', `/api/routines/${off}`, { as: 'alice', body: { enabled: false } });
  await world.api('PATCH', `/api/routines/${asked}`, { token: 'alice', body: { prompt: 'Say something else' } });
  await world.setClock('2026-11-25T07:57:00Z');
  expect(await uses('alice')).toEqual(NOT_AT_ALL);
  await world.setClock('2026-11-25T07:58:30Z');
  await by(`a routine is due at 2026-11-25 08:00:00Z \\(${soon}\\)`);
});

it('without a handle, everybody whose workspace is in use, a line for each', async () => {
  expect(await uses()).toEqual(NOT_AT_ALL);
  await alice.starts('sync');
  await does('/api/agents/codex/login');
  const bobs = await Agents.of(world, 'bob');
  await bobs.chat('bob');
  const { code, out } = await uses();
  expect(code).toBe(0);
  expect(out).toEqual([expect.stringMatching(/^alice: a job runs \(.*a sign-in is in progress \(codex, since /), expect.stringMatching(/^bob: an agent run runs \(/)]);
});

it('what only a server knew that ended keeps nobody’s workspace in use', async () => {
  await does('/api/agents/codex/login');
  expect((await uses('alice')).code).toBe(3);
  await world.restart(async () => expect((await uses('alice')).code).not.toBe(3));
  expect(await uses('alice')).toEqual(NOT_AT_ALL);
});

it('it takes the handle of one account', async () => {
  expect(await uses('nobody')).toEqual({ code: 1, out: [], err: [expect.stringContaining('there is no user "nobody"')] });
  expect((await uses('alice', 'bob')).code).toBe(2);
});
