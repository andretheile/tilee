// Open-source coding harness support on the hub:
// - OpenCode registered as the sixth agent (API keys / local models only, no OAuth sign-in hosts)
// - Slash-separated `provider/model` IDs accepted in model settings and `/model` chat commands
//   while rejecting traversal, leading dashes, empty segments, and whitespace

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SIGN_IN_HOSTS } from '../src/logins.ts';
import { isModelName } from '../src/models.ts';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  AGENT_NAMES_TEXT,
  SEPARATION_NOT_BUILT,
  SEPARATION_NOT_POSSIBLE,
  type AgentsResponse,
  type ChatCommandResponse,
  type ModelsResponse,
} from '../src/shared/types.ts';
import { removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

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
  world = await createWorld({ routineTickMs: 0 });
  world.addUser('alice');
  runner = await world.runner('alice');
});

afterEach(() => world.close());

describe('OpenCode hub registration and model IDs', () => {
  it('registers opencode as the sixth agent with no OAuth sign-in hosts and full separation support', async () => {
    expect(AGENT_NAMES.at(-1)).toBe('opencode');
    expect(AGENT_LABELS.opencode).toBe('OpenCode');
    expect(AGENT_NAMES_TEXT).toBe('agents are "claude", "codex", "cursor", "antigravity", "copilot" and "opencode"');
    expect(SIGN_IN_HOSTS.opencode).toEqual([]);
    // Its first way of separation (1) is not built; the second (2), an allow list of tools per kind of run, is.
    expect(SEPARATION_NOT_POSSIBLE.opencode).toEqual({ 1: [], 2: [] });
    expect(SEPARATION_NOT_BUILT.opencode).toEqual({ 1: ['commands', 'tools', 'network'], 2: [] });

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

  it('accepts provider/model IDs (including OpenRouter and Ollama tags) for OpenCode and rejects unsafe patterns', () => {
    for (const good of ['ollama/qwen3.5:32b', 'ollama/gpt-oss:20b', 'lmstudio/qwen3-coder', 'openrouter/anthropic/claude-sonnet-4', 'openai/gpt-5.2-codex']) {
      expect(isModelName('opencode', good), `should accept ${good}`).toBe(true);
    }
    for (const good of ['opus', 'sonnet[1m]']) expect(isModelName('claude', good), good).toBe(true);
    // OpenCode always names the provider.
    expect(isModelName('opencode', 'opus')).toBe(false);

    for (const bad of [
      '-flag',
      '/leading-slash',
      'trailing-slash/',
      'ollama//double-slash',
      '../etc/passwd',
      'ollama/..',
      'ollama/a..b',
      'has space',
      'a/b/c/d/e',
      'line\nbreak',
    ]) {
      expect(isModelName('opencode', bad), `should reject ${bad}`).toBe(false);
    }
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
