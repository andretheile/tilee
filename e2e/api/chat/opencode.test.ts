// Open-source coding harness support on the hub:
// - OpenCode registered as the sixth agent (API keys / local models only, no OAuth sign-in hosts)
// - Slash-separated `provider/model` IDs accepted in model settings and `/model` chat commands
//   while rejecting traversal, leading dashes, empty segments, and whitespace

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { type AgentsResponse, type ChatCommandResponse, type ModelsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let runner: EventStream;

const opencodeState = (signedIn: boolean | null) => ({
  installed: true,
  version: '2.3.0',
  signedIn,
  method: signedIn ? ('api-key' as const) : null,
  expiresAt: null,
  detail: '',
  internetLevels: ['off', 'open'] as const,
  separationRev: 1,
  models: [],
});

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  runner = await world.runner('alice');
});

afterEach(() => world.close());

describe('OpenCode hub registration and model IDs', () => {
  it('takes a report of OpenCode, and has it answer when it is the only one signed in', async () => {
    const res = await world.api('PUT', '/api/workspace/agents', {
      token: 'alice',
      body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false }, opencode: opencodeState(true) } },
    });
    expect(res.status).toBe(200);

    const listed = (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;
    expect(listed.active).toBe('opencode');
    expect(listed.agents.opencode).toMatchObject({
      installed: true,
      version: '2.3.0',
      signedIn: true,
      method: 'api-key',
      internetLevels: ['off', 'open'],
    });
  });

  it('accepts provider/model IDs (including OpenRouter and Ollama tags) for OpenCode and rejects unsafe patterns', async () => {
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, opencode: opencodeState(true) } } });
    const taken = async (agent: string, model: string) => {
      const answer = await world.api('PUT', '/api/agents/models', { as: 'alice', body: { agent, builder: { model, effort: null } } });
      if (answer.status !== 200) expect(answer.body.error.code, model).toBe('invalid_model');
      return answer.status === 200;
    };
    for (const good of ['ollama/qwen3.5:32b', 'ollama/gpt-oss:20b', 'lmstudio/qwen3-coder', 'openrouter/anthropic/claude-sonnet-4', 'openai/gpt-5.2-codex']) {
      expect(await taken('opencode', good), `should accept ${good}`).toBe(true);
    }
    for (const good of ['opus', 'sonnet[1m]']) expect(await taken('claude', good), good).toBe(true);
    // OpenCode always names the provider.
    expect(await taken('opencode', 'opus')).toBe(false);
    for (const bad of ['-flag', '/leading-slash', 'trailing-slash/', 'ollama//double-slash', '../etc/passwd', 'ollama/..', 'ollama/a..b', 'has space', 'a/b/c/d/e', 'line\nbreak']) {
      expect(await taken('opencode', bad), `should reject ${bad}`).toBe(false);
    }
    // Of the others, Codex takes models of the person's own computer, and Claude Code none of another provider.
    expect(await taken('codex', 'ollama/gpt-oss:20b')).toBe(true);
    for (const [agent, bad] of [['codex', 'openrouter/x'], ['claude', 'openrouter/anthropic/claude-sonnet-4'], ['copilot', 'a/b/c/d']] as const) expect(await taken(agent, bad), `${agent}: ${bad}`).toBe(false);
  });

  it('stores provider/model choices, accepts /model and /effort commands, and dispatches opencode runs', async () => {
    await world.api('PUT', '/api/workspace/agents', {
      token: 'alice',
      body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false }, opencode: opencodeState(true) } },
    });

    const put = await world.api('PUT', '/api/agents/models', {
      as: 'alice',
      body: {
        agent: 'opencode',
        builder: { model: 'ollama/qwen3.5:32b', effort: 'high' },
        assistant: { model: 'openrouter/anthropic/claude-sonnet-4', effort: 'low' },
      },
    });
    expect(put.status).toBe(200);

    const bad = await world.api('PUT', '/api/agents/models', {
      as: 'alice',
      body: { agent: 'opencode', builder: { model: '../escape', effort: null } },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_model');

    const models = (await world.api<ModelsResponse>('GET', '/api/agents/models', { as: 'alice' })).body;
    expect(models.choices.opencode.efforts).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(models.settings.opencode.builder).toEqual({ model: 'ollama/qwen3.5:32b', effort: 'high' });

    const cmd = await world.api<ChatCommandResponse>('POST', '/api/chat/messages', {
      as: 'alice',
      body: { text: '/model ollama/gpt-oss:20b', conversation: 'builder' },
    });
    expect(cmd.status).toBe(200);
    expect(cmd.body.notice.text).toContain('ollama/gpt-oss:20b');

    const sent = await world.api('POST', '/api/chat/messages', {
      as: 'alice',
      body: { text: 'Build a habit tracker tile', conversation: 'builder' },
    });
    expect(sent.status).toBe(202);

    const trigger = (await waitFor(() =>
      runner.events.find((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'agent-run'),
    )).data as Record<string, unknown>;
    expect(trigger).toMatchObject({
      agent: 'opencode',
      model: 'ollama/gpt-oss:20b',
      effort: 'high',
      mode: 'builder',
    });
  });
});
