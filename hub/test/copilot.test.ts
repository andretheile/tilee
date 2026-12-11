// GitHub Copilot CLI as a fifth agent, the hub's part: it is one of the agents everywhere the hub
// lists them (the report, the agents' list, its access, the model and thinking level with `/model`
// and `/effort`, "Check" and its points); its guided sign-in is the device kind, with exactly
// GitHub's device page as its link (security.test.ts checks the link); a run goes to it like to any
// agent; and a run that its organisation's policy refuses says so in plain words instead of asking
// for a sign-in.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_LABELS, AGENT_NAMES, AGENT_NAMES_TEXT, SEPARATION_NOT_BUILT, SEPARATION_NOT_POSSIBLE, type AgentsResponse, type ChatCommandResponse, type ChatResponse, type ModelsResponse } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, RUNS_WITH, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;
type Trigger = Record<string, any>;

const copilot = (signedIn: boolean | null) => ({ installed: true, version: '1.0.116', signedIn, method: signedIn ? 'subscription' : null, expiresAt: null, detail: '', ...RUNS_WITH });
const report = (agents: Record<string, unknown>) => world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents } });
const agents = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;
const triggers = (type: string) => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const send = (text: string, conversation: 'assistant' | 'builder' = 'builder') => world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 60_000 });
  world.addUser('alice');
  for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
  runner = await world.runner('alice');
});
afterEach(() => world.close());

describe('one of the agents everywhere', () => {
  it('in the list, with its label, last; in the report, the access and "Check"; any other name is still refused', async () => {
    expect(AGENT_NAMES).toContain('copilot');
    expect(AGENT_LABELS.copilot).toBe('GitHub Copilot CLI');
    expect(AGENT_NAMES_TEXT).toBe('agents are "claude", "codex", "cursor", "antigravity", "copilot" and "opencode"');
    // Nothing it cannot do at all: its commands, tools and network are each kept, which a check confirms.
    expect(SEPARATION_NOT_POSSIBLE.copilot).toEqual({ 1: [] });
    expect(SEPARATION_NOT_BUILT.copilot).toEqual({ 1: [] });
    expect((await report({ ...REPORT.agents, copilot: { ...copilot(false), internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] } })).status).toBe(200);
    const listed = await agents();
    expect(Object.keys(listed.agents)).toEqual(['claude', 'codex', 'copilot', 'cursor']);
    expect(listed.agents.copilot).toMatchObject({
      installed: true,
      version: '1.0.116',
      signedIn: false,
      internetLevels: ['off', 'search', 'sites', 'open'],
      separationRev: 1,
      access: { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null },
      separation: { commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' },
    });
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).body.agents.copilot).toEqual({ staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null });
    // A newer runner's report may name an agent this hub does not know; that
    // one is left out and the rest counts. Choosing such a name is still refused.
    const newer = await report({ ...REPORT.agents, gemini: copilot(true) });
    expect(newer.status).toBe(200);
    expect(Object.keys((await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body.agents)).not.toContain('gemini');
    const chosen = await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'copilot-cli' } });
    expect(chosen.body.error).toMatchObject({ code: 'invalid_agent', message: AGENT_NAMES_TEXT });
  });

  it('its model and thinking level per kind of run, in the settings and with /model and /effort', async () => {
    await report({ claude: { ...REPORT.agents.claude, signedIn: false }, copilot: copilot(true) });
    expect((await agents()).active).toBe('copilot');
    const models = (await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body;
    expect(models.choices.copilot.efforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(models.defaults.copilot).toEqual({ builder: { model: null, effort: null }, assistant: { model: null, effort: null }, routine: { model: null, effort: null } });
    const command = async (text: string) => ((await send(text)).body as ChatCommandResponse).notice.text;
    expect(await command('/model')).toMatch(/^The builder uses GitHub Copilot CLI's own default \(the default\)\. Choices: auto, claude-sonnet-5\.5, /);
    expect(await command('/model claude-opus-5.5')).toBe('The builder now uses “claude-opus-5.5”. A larger model uses more of your allowance.');
    expect(await command('/effort none')).toBe('The builder now thinks at “none”. A higher level uses more of your allowance.');
    expect(await command('/effort ultra')).toBe('“ultra” is not a thinking level of GitHub Copilot CLI. Levels: none, minimal, low, medium, high, xhigh, max.');
    const put = await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'copilot', routine: { model: 'auto', effort: null } } });
    expect(put.status).toBe(200);
    // A run carries them, to the agent copilot.
    expect((await send('Make the clock bigger')).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    expect(run).toMatchObject({ agent: 'copilot', model: 'claude-opus-5.5', effort: 'none', mode: 'builder' });
  });
});

describe('signing in, and a run', () => {
  it('the device sign-in: GitHub\'s page and the code, nothing pasted back; then the only signed-in agent answers the chat', async () => {
    await report({ claude: { ...REPORT.agents.claude, signedIn: false }, copilot: copilot(false) });
    const page = await world.shell('alice');
    const started = await world.api('POST', '/api/agents/copilot/login', { as: 'alice' });
    expect(started.status).toBe(202);
    const trigger = await waitFor(() => triggers('login-start')[0]);
    expect(trigger).toMatchObject({ agent: 'copilot' });
    await world.answer('alice', trigger.id, true);
    const login = started.body.login as string;
    expect((await world.api('POST', `/api/workspace/logins/${login}/steps`, { token: 'alice', body: { step: 'link', url: 'https://github.com/login/device', userCode: 'WDJB-MJHT' } })).status).toBe(200);
    const shown = await page.waitFor((e) => e.event === 'login' && (e.data as { step?: string }).step === 'link');
    expect(shown.data).toMatchObject({ agent: 'copilot', url: 'https://github.com/login/device', userCode: 'WDJB-MJHT' });
    expect((await world.api('POST', `/api/workspace/logins/${login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: 'Signed in.' } })).status).toBe(200);
    expect(await agents()).toMatchObject({ active: 'copilot', activeChosenBy: 'only' });
    await report({ claude: { ...REPORT.agents.claude, signedIn: false }, copilot: copilot(true) });
    expect((await send('Hello')).status).toBe(202);
    expect((await waitFor(() => triggers('agent-run')[0])).agent).toBe('copilot');
  });

  it('a run its organisation\'s policy refuses says so in plain words, and does not ask for a sign-in', async () => {
    await report({ claude: { ...REPORT.agents.claude, signedIn: false }, copilot: copilot(true) });
    expect((await send('Hello', 'assistant')).status).toBe(202);
    const run = await waitFor(() => triggers('agent-run')[0]);
    await world.answer('alice', run.id, true);
    await world.api('POST', `/api/workspace/runs/${run.run}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Access denied by policy settings' }, commit: null }] },
    });
    const notices = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.filter((m) => m.role === 'notice');
    expect(notices.map((m) => [m.notice, m.text])).toEqual([
      ['failed', 'The organisation that pays for your subscription has switched GitHub Copilot CLI off for your account, so it cannot answer. Its administrators can allow it again; until then, choose another agent in Settings, Agent sign-in.'],
    ]);
    // An ended login still asks for a sign-in, as for every agent.
    expect((await send('Again', 'assistant')).status).toBe(202);
    const second = await waitFor(() => triggers('agent-run')[1]);
    await world.answer('alice', second.id, true);
    await world.api('POST', `/api/workspace/runs/${second.run}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Not authenticated' }, commit: null }] },
    });
    const last = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.at(-1)!;
    expect(last).toMatchObject({ notice: 'auth', text: 'Your sign-in to GitHub Copilot CLI has ended. Sign in again, then send your message again.' });
  });
});
