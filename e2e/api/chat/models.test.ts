// The model and thinking level per kind of run, and the chat commands.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import type { ChatCommandResponse, ChatResponse, ModelsResponse } from '../support/types.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  await world.addUser('bob');
  runner = await world.runner('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
});
afterEach(() => world.close());

type Trigger = { id: string; type: string; run?: string; model?: string | null; effort?: string | null; raw?: boolean; mode?: string; origin?: string; prompt?: string; newConversation?: boolean };

/** The agent-run trigger of a run, answered as the runner does at once. */
async function triggerOf(run: string): Promise<Trigger> {
  const event = await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).run === run && (e.data as Trigger).type === 'agent-run');
  const trigger = event.data as Trigger;
  await world.answer('alice', trigger.id, true);
  return trigger;
}

async function send(text: string, conversation: 'assistant' | 'builder') {
  return world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });
}

async function end(run: string, fields: Record<string, unknown> = {}) {
  const res = await world.api('POST', `/api/workspace/runs/${run}/events`, {
    token: 'alice',
    body: { events: [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null, ...fields }] },
  });
  expect(res.status).toBe(200);
}

const messages = async (conversation: 'assistant' | 'builder') =>
  (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.messages;

describe('settings and defaults', () => {
  it('answers the defaults and the choices of each CLI', async () => {
    const { status, body } = await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' });
    expect(status).toBe(200);
    expect(body.defaults.claude).toEqual({ builder: { model: 'opus', effort: null }, assistant: { model: 'opus', effort: null }, routine: { model: 'haiku', effort: null } });
    for (const agent of ['codex', 'grok', 'antigravity', 'copilot', 'opencode', 'server'] as const) {
      expect(body.defaults[agent]).toEqual({ builder: { model: null, effort: null }, assistant: { model: null, effort: null }, routine: { model: null, effort: null } });
    }
    expect(body.settings.claude.builder).toEqual({ model: null, effort: null });
    expect(body.choices).toEqual({
      claude: { models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      codex: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
      // Grok Build: the levels its configuration reference names, no suggested models.
      grok: { models: [], efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
      antigravity: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      // Copilot: `auto` and the catalog of 1.0.116; its seven thinking levels.
      copilot: { models: expect.arrayContaining(['auto', 'claude-sonnet-5.5', 'gpt-6.2-sol', 'gemini-4-neon']), efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
      // OpenCode uses `provider/model` IDs and `--variant` thinking levels.
      opencode: { models: [], efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
      // The server's own has the one model that the server has.
      server: { models: [], efforts: [] },
    });
    expect(body.choices.copilot.models[0]).toBe('auto');
    expect(body.choices.copilot.models).toHaveLength(33);
  });

  it('sends each kind of run with its own model and thinking level', async () => {
    const shell = await world.shell('alice');
    const put = await world.api('PUT', '/api/agents/models', {
      as: 'alice',
      body: { agent: 'claude', builder: { model: 'sonnet[1m]', effort: 'high' }, routine: { model: null, effort: 'low' } },
    });
    expect(put.status).toBe(200);
    await shell.waitFor((e) => e.event === 'models');
    const settings = (await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body.settings.claude;
    expect(settings).toEqual({ builder: { model: 'sonnet[1m]', effort: 'high' }, assistant: { model: null, effort: null }, routine: { model: null, effort: 'low' } });

    const build = await send('Add a clock', 'builder');
    expect(await triggerOf(build.body.run.id)).toMatchObject({ mode: 'builder', model: 'sonnet[1m]', effort: 'high' });
    const ask = await send('Anything today?', 'assistant');
    expect(await triggerOf(ask.body.run.id)).toMatchObject({ mode: 'assistant', model: 'opus', effort: null });

    const routine = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look at the day.', schedule: { kind: 'every', minutes: 60 } } });
    await end(ask.body.run.id);
    const ran = await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' });
    expect(await triggerOf(ran.body.run.id)).toMatchObject({ origin: 'routine', model: 'haiku', effort: 'low' });

    // null puts a kind back to its default.
    await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'claude', builder: null } });
    expect((await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body.settings.claude.builder).toEqual({ model: null, effort: null });
  });

  it('refuses names and levels the CLI cannot take, and everyone but the user', async () => {
    const put = (body: unknown, as: string | undefined = 'alice') => world.api('PUT', '/api/agents/models', { ...(as ? { as } : {}), body });
    expect((await put({ agent: 'claude', builder: { model: 'opus 4', effort: null } })).body.error.code).toBe('invalid_model');
    expect((await put({ agent: 'claude', builder: { model: '-opus', effort: null } })).status).toBe(400);
    expect((await put({ agent: 'claude', builder: { model: 'opus', effort: 'ultra' } })).body.error).toMatchObject({ code: 'invalid_effort', message: expect.stringContaining('low, medium, high, xhigh, max') });
    expect((await put({ agent: 'codex', builder: { model: null, effort: 'ultra' } })).status).toBe(200);
    expect((await put({ agent: 'grok', assistant: { model: 'grok-4.6', effort: 'none' } })).status).toBe(200);
    expect((await put({ agent: 'grok', assistant: { model: null, effort: 'ultra' } })).body.error).toMatchObject({ code: 'invalid_effort', message: expect.stringContaining('none, minimal, low, medium, high, xhigh, max') });
    expect((await put({ agent: 'cursor', builder: null })).body.error.code).toBe('invalid_agent');
    expect((await put({ agent: 'gemini', builder: null })).body.error.code).toBe('invalid_agent');
    expect((await put({ agent: 'claude', planner: null })).status).toBe(400);
    expect((await world.api('PUT', '/api/agents/models', { token: 'alice', body: { agent: 'claude', builder: null } })).status).toBe(403);
    expect((await world.api('GET', '/api/agents/models', { token: 'alice' })).status).toBe(403);
    // Bob's settings are his own.
    await put({ agent: 'claude', assistant: { model: 'haiku', effort: null } }, 'bob');
    expect((await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body.settings.claude.assistant.model).toBeNull();
  });
});

describe('what the run says back', () => {
  it('shows the model that answered, and says when the CLI refused a level or a model', async () => {
    await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'claude', builder: { model: 'fable', effort: 'max' } } });
    const first = await send('Make it blue', 'builder');
    await triggerOf(first.body.run.id);
    await end(first.body.run.id, { model: 'claude-fable-5', effortIgnored: true });
    const after = await messages('builder');
    expect(after.find((m) => m.role === 'agent')).toMatchObject({ text: 'Done.', model: 'claude-fable-5' });
    expect(after.at(-1)).toMatchObject({ role: 'notice', notice: 'model', text: expect.stringMatching(/did not accept the thinking level “max”.*the builder.*\/effort/) });

    const second = await send('Again', 'builder');
    await triggerOf(second.body.run.id);
    await world.api('POST', `/api/workspace/runs/${second.body.run.id}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'crash', message: 'There is an issue with the selected model (fable). It may not exist or you may not have access to it.' }, commit: null }] },
    });
    const notices = (await messages('builder')).filter((m) => m.notice === 'model');
    expect(notices.at(-1)?.text).toMatch(/refused the model “fable”, the setting for the builder\. Choose another in Settings, Models and internet, or with \/model\./);
    // An answer without a model has no model line.
    const third = await send('Thanks', 'builder');
    await triggerOf(third.body.run.id);
    await end(third.body.run.id);
    expect((await messages('builder')).filter((m) => m.role === 'agent').at(-1)).not.toHaveProperty('model');
  });
});

describe("the models a workspace's CLI listed", () => {
  const TOKEN = `ya29.a0AfH6SMB${'x1Y2z3'.repeat(8)}`;
  const antigravity = (models: unknown, signedIn: boolean | null = true) => ({
    agents: { ...REPORT.agents, antigravity: { ...REPORT.agents.claude, version: '1.5.17', signedIn, models } },
  });
  const report = (body: unknown) => world.api('PUT', '/api/workspace/agents', { token: 'alice', body });
  const choices = async () => (await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body.choices;

  it('come first in the choices, checked again: only model names of the agent that do not look private, only while signed in', async () => {
    const shell = await world.shell('alice');
    expect((await report(antigravity(['gemini-4-neon-high', 'gemini-4-neon-low', TOKEN, '--model', 'a b', 'x/y', 'gemini-4-neon-high', 'someone@example.org']))).status).toBe(200);
    await shell.waitFor((e) => e.event === 'models');
    expect((await choices()).antigravity).toEqual({ models: ['gemini-4-neon-high', 'gemini-4-neon-low'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
    expect((await world.api('GET', '/api/agents', { as: 'alice' })).body.agents.antigravity.models).toEqual(['gemini-4-neon-high', 'gemini-4-neon-low']);
    // Ahead of the fixed suggestions, each once.
    expect((await report({ agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, models: ['claude-made-up-9', 'sonnet'] } } })).status).toBe(200);
    expect((await choices()).claude.models).toEqual(['claude-made-up-9', 'sonnet', 'opus', 'haiku', 'fable']);
    // Not signed in, or a CLI that cannot say: none.
    expect((await report(antigravity(['gemini-4-neon-high'], false))).status).toBe(200);
    expect((await choices()).antigravity.models).toEqual([]);
    expect((await report(antigravity(['gemini-4-neon-high'], null))).status).toBe(200);
    expect((await choices()).antigravity.models).toEqual([]);
    // /model names them.
    expect((await report(antigravity(['gemini-4-neon-high']))).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'antigravity' } })).status).toBe(200);
    const notice = (await send('/model', 'builder')).body as ChatCommandResponse;
    expect(notice.notice.text).toMatch(/Choices: gemini-4-neon-high\b/);
  });

  it('a report without them (an older runner) counts with no models; one with too many is refused', async () => {
    const { models: _, ...without } = antigravity(['gemini-4-neon-high']).agents.antigravity;
    expect((await report({ agents: { ...REPORT.agents, antigravity: without } })).status).toBe(200);
    expect((await choices()).antigravity.models).toEqual([]);
    const many = await report(antigravity(Array.from({ length: 65 }, (_, i) => `m-${i}`)));
    expect(many.status).toBe(400);
    expect(many.body.error.message).toMatch(/^agents\.antigravity\.models: /);
    expect((await report(antigravity([42]))).status).toBe(400);
  });

  it("says in the chat when a run used the model's short name, and only when it fits the setting", async () => {
    expect((await report(antigravity(['gemini-4-neon-high', 'gemini-4-neon-low']))).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'antigravity' } })).status).toBe(200);
    await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent: 'antigravity', builder: { model: 'gemini-4-neon-high', effort: 'low' } } });
    const first = await send('Think lightly', 'builder');
    await triggerOf(first.body.run.id);
    await end(first.body.run.id, { model: 'gemini-4-neon', modelAs: 'gemini-4-neon' });
    expect((await messages('builder')).at(-1)).toMatchObject({
      role: 'notice',
      notice: 'model',
      text: 'Google AI does not take the thinking level “low” with the model “gemini-4-neon-high”, whose name ends in another level, so this run used “gemini-4-neon” at “low”.',
    });
    // A name that is not the start of the setting's says nothing.
    const second = await send('Again', 'builder');
    await triggerOf(second.body.run.id);
    await end(second.body.run.id, { modelAs: 'other' });
    expect((await messages('builder')).filter((m) => m.notice === 'model')).toHaveLength(1);
  });
});

describe('chat commands', () => {
  const command = async (text: string, conversation: 'assistant' | 'builder') => {
    const res = await send(text, conversation);
    expect(res.status).toBe(200);
    const body = res.body as ChatCommandResponse;
    expect(body.run).toBeNull();
    expect(body.message).toMatchObject({ role: 'user', text, run: null });
    return body.notice;
  };

  for (const conversation of ['builder', 'assistant'] as const) {
    it(`/model and /effort in the ${conversation} conversation change its setting, like the settings do`, async () => {
      expect((await command('/model', conversation)).text).toMatch(new RegExp(`^The ${conversation} uses “opus” \\(the default\\)\\. Choices: opus, sonnet, haiku, fable`));
      expect((await command('/model sonnet', conversation)).text).toBe(`The ${conversation} now uses “sonnet”. A larger model uses more of your allowance.`);
      expect((await command('/model not a name!', conversation)).text).toMatch(/^“not a name!” is not a model name\. Choices: opus, sonnet, haiku, fable/);
      expect((await command('/effort', conversation)).text).toMatch(new RegExp(`^The ${conversation} thinks at Claude's own level \\(the default\\)\\. Levels: low, medium, high, xhigh, max\\.$`));
      expect((await command('/effort HIGH', conversation)).text).toBe(`The ${conversation} now thinks at “high”. A higher level uses more of your allowance.`);
      expect((await command('/effort ultra', conversation)).text).toBe('“ultra” is not a thinking level of Claude. Levels: low, medium, high, xhigh, max.');
      const settings = (await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body.settings.claude;
      expect(settings[conversation]).toEqual({ model: 'sonnet', effort: 'high' });
      // The other conversation and routines keep theirs.
      expect(settings[conversation === 'builder' ? 'assistant' : 'builder']).toEqual({ model: null, effort: null });
      expect(settings.routine).toEqual({ model: null, effort: null });

      const run = await send('Go on', conversation);
      expect(await triggerOf(run.body.run.id)).toMatchObject({ model: 'sonnet', effort: 'high' });
      expect((await command('/model default', conversation)).text).toBe(`The ${conversation} uses the default again: “opus”.`);
      expect((await command('/effort default', conversation)).text).toBe(`The ${conversation} thinks at Claude's own level again.`);
    });

    it(`/new, /stop and /help in the ${conversation} conversation, and no run starts`, async () => {
      const help = await command('/help', conversation);
      expect(help).toMatchObject({ role: 'notice', notice: 'command' });
      for (const name of ['/model <name>', '/effort <level>', '/new', '/stop', '/help']) expect(help.text).toContain(name);

      expect((await command('/stop', conversation)).text).toBe('Nothing is running in this conversation.');
      const run = await send('A long job', conversation);
      await triggerOf(run.body.run.id);
      expect((await command('/stop', conversation)).text).toBe('Stopping the run that is going.');
      await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).type === 'run-cancel' && (e.data as Trigger).run === run.body.run.id);

      expect(await command('/new', conversation)).toMatchObject({ role: 'notice', notice: 'conversation', text: 'New conversation' });
      await end(run.body.run.id);
      const next = await send('Hello again', conversation);
      expect(await triggerOf(next.body.run.id)).toMatchObject({ newConversation: true });
      expect((await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.queued).toBe(0);
    });
  }

  it('work while the workspace is offline, and say when there is no agent', async () => {
    runner.close();
    await new Promise((r) => setTimeout(r, 50));
    expect((await command('/help', 'builder')).text).toContain('/model');
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'builder' } })).status).toBe(409);
    await world.addUser('carol');
    const res = await world.api('POST', '/api/chat/messages', { as: 'carol', body: { text: '/model sonnet', conversation: 'builder' } });
    expect(res.status).toBe(200);
    expect(res.body.notice.text).toMatch(/^Connect an AI/);
  });

  it('sends anything else that starts with / to the agent as it is, never for a routine', async () => {
    const raw = await send('/review widgets/weather', 'builder');
    expect(raw.status).toBe(202);
    expect(await triggerOf(raw.body.run.id)).toMatchObject({ raw: true, prompt: '/review widgets/weather' });
    const plain = await send('Review the weather widget', 'assistant');
    expect(await triggerOf(plain.body.run.id)).not.toHaveProperty('raw');
    // A routine's prompt is never sent raw, even when it starts with "/".
    await end(plain.body.run.id);
    const routine = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Skill', prompt: '/morning-brief', schedule: { kind: 'every', minutes: 60 } } });
    const ran = await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' });
    expect(await triggerOf(ran.body.run.id)).not.toHaveProperty('raw');
  });
});
