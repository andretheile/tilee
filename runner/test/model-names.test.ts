// One rule for model names in the hub and the runner, per agent; and through the runner, a provider/model name runs where the agent takes it.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isModelName, MODEL_NAME_MAX, modelNameProblem } from '../src/model-names.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { RUNNER_DIR, cleanupTmp } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const ROOT = path.resolve(RUNNER_DIR, '..');
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

describe('model names, one rule in the hub and the runner', () => {
  it('a "/" only for the agents that take a provider; OpenCode always; no option, climb, scheme or control character; a stated length', () => {
    expect(isModelName('opencode', 'openrouter/anthropic/claude-sonnet-4')).toBe(true);
    expect(isModelName('opencode', 'ollama/qwen3.5:32b')).toBe(true);
    expect(modelNameProblem('opencode', 'claude-sonnet-4')).toBe('provider');
    expect(isModelName('codex', 'ollama/gpt-oss:20b')).toBe(true);
    expect(isModelName('codex', 'lmstudio/qwen/qwen3-coder')).toBe(true);
    expect(isModelName('codex', 'gpt-5.5')).toBe(true);
    expect(modelNameProblem('codex', 'openrouter/x')).toBe('slash');
    for (const agent of ['claude', 'copilot', 'cursor', 'antigravity']) {
      expect(modelNameProblem(agent, 'openrouter/anthropic/claude-sonnet-4'), agent).toBe('slash');
      expect(isModelName(agent, 'sonnet[1m]'), agent).toBe(true);
    }
    for (const bad of ['-x', '--model', 'a/-x', '..', 'a..b', 'ollama/..', 'ollama/a..b', '/a', 'a/', 'a//b', 'a b', 'a\tb', 'a\nb', 'a\u0000b', 'a\u001bb', 'http://x', 'http:/evil.example', 'a:/b', 'a\\b', 'a/b/c/d/e', '.hidden/x', 'x/.hidden']) {
      for (const agent of ['opencode', 'codex', 'claude']) expect(isModelName(agent, bad), `${agent} ${JSON.stringify(bad)}`).toBe(false);
    }
    expect(isModelName('opencode', `a/${'b'.repeat(MODEL_NAME_MAX - 2)}`)).toBe(true);
    expect(modelNameProblem('opencode', `a/${'b'.repeat(MODEL_NAME_MAX - 1)}`)).toBe('length');
  });

  it('the hub\'s copy is this file, byte for byte', () => {
    expect(fs.readFileSync(path.join(ROOT, 'hub', 'src', 'shared', 'model-names.ts'), 'utf8')).toBe(fs.readFileSync(path.join(RUNNER_DIR, 'src', 'model-names.ts'), 'utf8'));
  });
});


async function setup(agent: 'opencode' | 'codex' | 'claude') {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  signIn(ws.home, agent);
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const argvOf = (s: Setup): string[][] => {
  const dir = path.join(s.ws.home, '.fake-agents');
  return fs.readdirSync(dir).filter((f) => f.startsWith('argv-')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as string[][]);
};


describe('model names through the runner: a model of the provider/model form runs where the agent takes it, and only there', () => {
  const trigger = (model: string, agent: string) => ({
    type: 'agent-run', run: `run_${Math.random().toString(36).slice(2, 10)}`, agent, prompt: 'Hi', conversation: 'c_model', newConversation: true, mode: 'builder', origin: 'chat', model, effort: null, runToken: `br_${'d'.repeat(43)}`,
  });

  it('Codex takes ollama/<model> with --oss; Claude Code refuses openrouter/… with the reason', async () => {
    const s = await setup('codex');
    const ok = await s.hub.sendTrigger('ann', trigger('ollama/gpt-oss:20b', 'codex') as never).outcome;
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    await s.hub.waitFor(() => argvOf(s).some((a) => a.includes('--oss')), 20_000, 'codex to start with --oss');
    expect(argvOf(s).find((a) => a.includes('--oss'))!.join(' ')).toContain('--oss --local-provider ollama --model gpt-oss:20b');
    const refused = await s.hub.sendTrigger('ann', trigger('openrouter/anthropic/claude-sonnet-4', 'claude') as never).outcome;
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining('this agent takes a model name without "/"') });
  }, 60_000);
});
