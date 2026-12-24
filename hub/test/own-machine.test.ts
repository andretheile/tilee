// A workspace on its person's own computer, the hub's side: its mark, what the page is told about
// where a workspace runs, model names per agent. That such a workspace never sleeps is in
// sleep.test.ts; an agent the hub does not know in a newer runner's report in agents.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { checkSetting } from '../src/models.ts';
import type { AgentsResponse, SecretsResponse } from '../src/shared/types.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, type World } from './world.ts';
import { idFor } from './helpers.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});

const server = () => world.hub.context.server!;
const report = (token: string, isProtected: boolean) =>
  world.request('PUT', '/api/workspace/secrets', {
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ secrets: [], publicKey: runnerKey().publicJwk, ...(isProtected ? { protected: true } : {}) }),
  });
const secrets = async (as: string) => (await world.api<SecretsResponse>('GET', '/api/secrets', { as })).body;
const agents = async (as: string) => (await world.api<AgentsResponse>('GET', '/api/agents', { as })).body;

describe('the mark of a workspace on its person\'s own computer', () => {
  it('is its runner\'s own report: protected opens secrets, Connect, the check and the rest; unprotected closes them; no administrator\'s mark is needed', async () => {
    world = await createWorld();
    world.addUser('alice');
    server().accounts.setWorkspaceMode(idFor('alice'), 'byo');
    const token = world.tokenFor('alice');
    expect(server().secretReports.marked(idFor('alice'))).toBe(false);
    expect((await report(token, true)).status).toBe(200);
    expect(await secrets('alice')).toMatchObject({ available: true, workspace: { ownMachine: true } });
    expect(await agents('alice')).toMatchObject({ separateUsers: true, workspace: { ownMachine: true } });
    // A runner that says it does not keep its users apart closes it again at once.
    expect((await report(token, false)).status).toBe(200);
    expect(await secrets('alice')).toMatchObject({ available: false, reason: 'not_protected' });
    expect((await agents('alice')).separateUsers).toBe(false);
  });

  it('only a report since the newest token counts: a new token leaves nothing that the runner of an older one claimed', async () => {
    world = await createWorld();
    world.addUser('alice');
    server().accounts.setWorkspaceMode(idFor('alice'), 'byo');
    expect((await report(world.tokenFor('alice'), true)).status).toBe(200);
    expect((await secrets('alice')).available).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    const fresh = server().accounts.createWorkspaceToken(idFor('alice'));
    expect(await secrets('alice')).toMatchObject({ available: false, reason: 'not_reported' });
    await new Promise((r) => setTimeout(r, 5));
    expect((await report(fresh, true)).status).toBe(200);
    expect((await secrets('alice')).available).toBe(true);
  });

  it('a workspace the server runs still needs the administrator\'s mark, whatever its runner says, and the page hears nothing of an own computer', async () => {
    world = await createWorld();
    world.addUser('bob');
    expect((await report(world.tokenFor('bob'), true)).status).toBe(200);
    expect(await secrets('bob')).toMatchObject({ available: false, reason: 'not_protected' });
    expect((await secrets('bob')).workspace).not.toHaveProperty('ownMachine');
    world.separateUsers('bob', true);
    expect((await secrets('bob')).available).toBe(true);
  });
});

describe('a model name per agent', () => {
  it('a "/" only where the agent takes a provider; OpenCode always names one', () => {
    expect(checkSetting('opencode', 'builder', { model: 'openrouter/anthropic/claude-sonnet-4', effort: null })).toMatchObject({ ok: true });
    expect(checkSetting('codex', 'builder', { model: 'ollama/gpt-oss:20b', effort: null })).toMatchObject({ ok: true });
    expect(checkSetting('claude', 'builder', { model: 'openrouter/anthropic/claude-sonnet-4', effort: null })).toMatchObject({ ok: false, code: 'invalid_model', message: expect.stringContaining('without "/"') });
    expect(checkSetting('copilot', 'builder', { model: 'a/b/c/d', effort: null })).toMatchObject({ ok: false });
    expect(checkSetting('codex', 'builder', { model: 'openrouter/x', effort: null })).toMatchObject({ ok: false, message: expect.stringContaining('ollama/<model> or lmstudio/<model>') });
    expect(checkSetting('opencode', 'builder', { model: 'opus', effort: null })).toMatchObject({ ok: false, message: expect.stringContaining('provider/model') });
    for (const bad of ['http:/evil.example', 'a:/b', `a/${'b'.repeat(200)}`]) expect(checkSetting('opencode', 'builder', { model: bad, effort: null }), bad).toMatchObject({ ok: false });
  });
});
