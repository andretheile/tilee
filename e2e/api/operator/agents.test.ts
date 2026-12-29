// What scripts/update-workspaces asks of an account's agents before it makes the workspace anew, and after.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { REPORT, RUNS_WITH } from '../support/board.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;

beforeEach(async () => {
  world = await createWorld({ at: '2026-12-01T09:00:00.000Z' });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  await reports(REPORT.agents);
});
afterEach(closeWorlds);

const reports = async (agents: object) => expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents } })).status).toBe(200);
const does = async (method: string, what: string, body?: object) => expect((await world.api(method, `/api/agents/claude/${what}`, { as: 'alice', body })).status).toBe(200);
const lines = async () => (await world.admin('agents', 'alice')).split('\n');

test('it says when the runner last reported, and how each agent stands', async () => {
  expect(await lines()).toEqual(['reported 2026-12-01T09:00:00.000Z', 'claude signed-in', 'codex signed-out', 'grok not-installed']);
  expect(await world.admin('agents', 'bob')).toBe('reported never');

  await world.pass(60_000);
  await reports({ ...REPORT.agents, antigravity: { installed: true, version: '1.5.17', signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH } });
  expect(await lines()).toEqual(['reported 2026-12-01T09:01:00.000Z', 'claude signed-in', 'codex signed-out', 'grok not-installed', 'antigravity unknown']);
});

test('an agent that is paused, or whose time is up, is marked', async () => {
  await does('POST', 'pause', { hours: 1 });
  expect(await lines()).toContain('claude signed-in paused');
  await does('POST', 'resume');
  await does('PUT', 'access', { staySignedIn: 1 });
  expect(await lines()).toContain('claude signed-in');
  await world.pass(3_600_000);
  expect(await lines()).toContain('claude signed-in time-up');
});

test('an agent whose program is just being installed is marked, and stays signed in while it comes again', async () => {
  const program = { stands: 'here', percent: null, downloadMegabytes: 172, diskMegabytes: 372 };
  const comes = { ...program, stands: 'comes', percent: 20 };
  const gone = { installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH, program: comes };
  await reports({ claude: { ...REPORT.agents.claude, program }, codex: gone });
  expect((await lines()).slice(1)).toEqual(['claude signed-in', 'codex not-installed being-installed']);
  await reports({ claude: { ...gone, installed: true }, codex: gone });
  expect((await lines()).slice(1)).toEqual(['claude signed-in being-installed', 'codex not-installed being-installed']);
});

test('it needs the handle of one account', async () => {
  expect((await world.tryAdmin('agents')).code).toBe(2);
  expect((await world.tryAdmin('agents', 'alice', 'bob')).code).toBe(2);
  expect((await world.tryAdmin('agents', 'nobody')).code).toBe(1);
});
