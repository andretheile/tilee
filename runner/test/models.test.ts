// Model and thinking level per kind of run, and commands passed through as they are, end to end:
// mock hub, runner, fake CLIs.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADAPTERS } from '../src/agents/index.ts';
import { reportedModel } from '../src/agents/common.ts';
import { ASSISTANT_PREAMBLE, PROMPT_PREFIX, notesLine } from '../src/chat.ts';
import { BOARD_NOTES } from '../src/repo-files.ts';
import { agentWorkspace, call, setControl, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, until } from './helpers.ts';
import { MODEL_CHOICES, MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

type Agent = 'claude' | 'codex' | 'grok' | 'antigravity';
const CLI = { claude: 'claude', codex: 'codex', grok: 'grok', antigravity: 'agy' } as const;

async function setup(agent: Agent = 'claude', opts: Parameters<typeof startAgentRunner>[4] = {}) {
  const hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  signIn(ws.home, CLI[agent]);
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, opts);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token, agent };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string, conversation: 'assistant' | 'builder' = 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const stateFile = (s: Setup, name: string) => path.join(s.ws.home, '.fake-agents', name);
/** The arguments of every start of the CLI for this run. */
const argvOf = (s: Setup, run: string): string[][] => JSON.parse(fs.readFileSync(stateFile(s, `argv-${run}.json`), 'utf8'));
const triggerOf = (s: Setup, run: ChatRun) => s.user.outcomes.find((o) => o.trigger.run === run.id)!.trigger;
const after = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const setModels = (s: Setup, body: Record<string, unknown>) => call(s.hub, s.cookie, 'PUT', '/api/agents/models', { agent: s.agent, ...body });

/** The prompts every session of the fake agent got, one list per session. */
function allPrompts(s: Setup): string[][] {
  const dir = stateFile(s, 'sessions');
  return fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).prompts as string[]);
}

describe('model and thinking level', () => {
  it('Claude Code: the hub\'s defaults (opus, haiku for routines) and the user\'s choices reach --model and --effort, and the answering model comes back', async () => {
    const s = await setup('claude');
    const build = await send(s, 'Build');
    await ended(s, build);
    expect(triggerOf(s, build)).toMatchObject({ model: 'opus', effort: null });
    const argv = argvOf(s, build.id)[0]!;
    expect(after(argv, '--model')).toBe('opus');
    expect(argv).not.toContain('--effort');
    expect(endOf(s, build)).toMatchObject({ ok: true, model: 'claude-opus-fake' });
    expect(endOf(s, build).effortIgnored).toBeUndefined();
    expect(s.user.chat.messages.at(-1)).toMatchObject({ role: 'agent', model: 'claude-opus-fake' });

    // A routine run gets the routine default.
    const created = await call(s.hub, s.cookie, 'POST', '/api/routines', { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } });
    const started = await call(s.hub, s.cookie, 'POST', `/api/routines/${created.json.id}/run`);
    const routine = s.user.chat.runs.get(started.json.run.id)!;
    await ended(s, routine);
    expect(after(argvOf(s, routine.id)[0]!, '--model')).toBe('haiku');
    expect(endOf(s, routine).model).toBe('claude-haiku-fake');

    // The user's choice for the assistant: model and thinking level, also on a resumed session.
    expect((await setModels(s, { assistant: { model: 'sonnet', effort: 'high' } })).status).toBe(200);
    expect((await call(s.hub, s.cookie, 'GET', '/api/agents/models')).json).toMatchObject({
      settings: { claude: { assistant: { model: 'sonnet', effort: 'high' }, builder: { model: null, effort: null } } },
      defaults: { claude: { builder: { model: 'opus' }, routine: { model: 'haiku' } }, codex: { builder: { model: null } } },
      choices: { claude: { models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, grok: { efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] } },
    });
    expect((await setModels(s, { builder: { model: 'opus', effort: 'ultracode' } })).json.error.code).toBe('invalid_effort');
    expect((await setModels(s, { builder: { model: '--dangerous', effort: null } })).json.error.code).toBe('invalid_model');
    for (const text of ['Hello', 'Again']) {
      const ask = await send(s, text, 'assistant');
      await ended(s, ask);
      const a = argvOf(s, ask.id)[0]!;
      expect([after(a, '--model'), after(a, '--effort')]).toEqual(['sonnet', 'high']);
      expect(endOf(s, ask).model).toBe('claude-sonnet-fake');
    }
    expect(argvOf(s, [...s.user.chat.runs.values()].at(-1)!.id)[0]).toContain('--resume');
    // The choices the mock hub offers are the levels the adapters know.
    for (const [agent, adapter] of Object.entries(ADAPTERS)) expect(MODEL_CHOICES[agent]!.efforts).toEqual([...adapter.efforts]);
  });

  it('Codex gets -m and -c model_reasoning_effort, also when resuming, and reports no model', async () => {
    const s = await setup('codex');
    await setModels(s, { builder: { model: 'gpt-fake', effort: 'xhigh' } });
    for (const text of ['First', 'Second']) {
      const run = await send(s, text);
      await ended(s, run);
      const argv = argvOf(s, run.id)[0]!;
      expect(after(argv, '--model')).toBe('gpt-fake');
      expect(after(argv, '-c')).toBe('model_reasoning_effort="xhigh"');
      expect(endOf(s, run)).toMatchObject({ ok: true });
      expect(endOf(s, run).model).toBeUndefined();
      if (text === 'Second') {
        expect(argv.slice(0, 2)).toEqual(['exec', 'resume']);
        expect(endOf(s, run).text).toContain('You said before: "First"');
      }
    }
  });

  it('Grok Build gets -m and --reasoning-effort and reports the model of its end; a CLI without levels ignores one, which the log says once; Antigravity gets --model and --effort', async () => {
    const s = await setup('grok');
    await setModels(s, { builder: { model: 'grok-fake-2', effort: 'high' } });
    const first = await send(s, 'Hi');
    await ended(s, first);
    const argv = argvOf(s, first.id)[0]!;
    expect([after(argv, '-m'), after(argv, '--reasoning-effort')]).toEqual(['grok-fake-2', 'high']);
    expect(endOf(s, first)).toMatchObject({ ok: true, model: 'grok-fake-2' });

    // No CLI here has no thinking level; one without them, as such a CLI would be.
    const n = await setup('grok', { adapters: { grok: { ...ADAPTERS.grok, efforts: [] } } });
    const outcome = await n.hub.sendTrigger('ann', { type: 'agent-run', run: 'run_nolevel', agent: 'grok', prompt: 'Hi', conversation: 'c_nolevel', newConversation: true, mode: 'builder', origin: 'chat', model: 'grok-fake', effort: 'high', runToken: `br_${'d'.repeat(43)}` }).outcome;
    expect(outcome.ok).toBe(true);
    await until(() => n.log.events.some((e) => e.event === 'run.end' && e.fields.run === 'run_nolevel'), 10_000, 'the run');
    expect(argvOf(n, 'run_nolevel')[0]!).not.toContain('--reasoning-effort');
    expect(n.log.events.filter((e) => e.event === 'run.effort-ignored').map((e) => e.fields)).toEqual([{ run: 'run_nolevel', agent: 'grok', effort: 'high', reason: 'Grok Build has no setting for a thinking level' }]);

    const g = await setup('antigravity');
    await setModels(g, { builder: { model: 'gemini-fake', effort: 'low' } });
    const run = await send(g, 'Hi');
    await ended(g, run);
    const a = argvOf(g, run.id)[0]!;
    expect([after(a, '--model'), after(a, '--effort')]).toEqual(['gemini-fake', 'low']);
    expect(endOf(g, run)).toMatchObject({ ok: true, model: 'gemini-fake' });
  });

  it("Antigravity: a model whose name ends in another thinking level runs by its short name where the account's list has it, and the chat says so", async () => {
    const g = await setup('antigravity');
    // The list of `agy models`, asked once the hub said the agent may run.
    await g.hub.waitFor(() => (g.user.agents?.antigravity?.models.length ?? 0) > 0, 10_000, 'the list of models');
    expect(g.user.agents!.antigravity!.models).toEqual(['gemini-fake-low', 'gemini-fake-medium', 'gemini-fake-high', 'gemini-solo']);
    await setModels(g, { builder: { model: 'gemini-fake-high', effort: 'low' } });
    const run = await send(g, 'Think lightly');
    await ended(g, run);
    expect(argvOf(g, run.id)).toHaveLength(1);
    const a = argvOf(g, run.id)[0]!;
    expect([after(a, '--model'), after(a, '--effort')]).toEqual(['gemini-fake', 'low']);
    expect(endOf(g, run)).toMatchObject({ ok: true, model: 'gemini-fake', modelAs: 'gemini-fake' });
    expect(endOf(g, run).effortIgnored).toBeUndefined();
    expect(g.user.chat.messages.at(-1)).toMatchObject({ role: 'notice', text: 'antigravity does not take the thinking level "low" with the model "gemini-fake-high", so this run used "gemini-fake" at "low".' });
    expect(g.log.events.find((e) => e.event === 'run.start' && e.fields.run === run.id)?.fields).toMatchObject({ model: 'gemini-fake-high', modelAs: 'gemini-fake', effort: 'low' });

    // The same level: the name stays.
    await setModels(g, { builder: { model: 'gemini-fake-low', effort: 'low' } });
    const same = await send(g, 'Same');
    await ended(g, same);
    expect(after(argvOf(g, same.id)[0]!, '--model')).toBe('gemini-fake-low');
    expect(endOf(g, same).modelAs).toBeUndefined();

    // A short name the list does not have is never made up: agy refuses the pair, and the run goes on without the level.
    setControl(g.ws.home, { models: ['other-high', 'other-low'] });
    await setModels(g, { builder: { model: 'other-high', effort: 'low' } });
    const unknown = await send(g, 'Unknown');
    await ended(g, unknown);
    const starts = argvOf(g, unknown.id);
    expect(starts.map((argv) => [after(argv, '--model'), after(argv, '--effort')])).toEqual([['other-high', 'low'], ['other-high', undefined]]);
    expect(endOf(g, unknown)).toMatchObject({ ok: true, effortIgnored: true });
    expect(endOf(g, unknown).modelAs).toBeUndefined();
  });

  // One test per CLI: each has a hub, a runner and two runs of its own, and its own time limit.
  for (const agent of ['claude', 'codex', 'antigravity'] as const) {
    it(`a thinking level the CLI rejects: once more without it, and the end event says so (${agent})`, async () => {
      const s = await setup(agent);
      setControl(s.ws.home, { rejectEffort: ['max'] });
      await setModels(s, { builder: { model: null, effort: 'max' } });
      const run = await send(s, 'Think hard');
      await ended(s, run);
      expect(endOf(s, run), agent).toMatchObject({ ok: true, effortIgnored: true, text: 'Done: Think hard.' });
      const starts = argvOf(s, run.id);
      expect(starts, agent).toHaveLength(2);
      expect(starts[0]!.join(' '), agent).toContain('max');
      expect(starts[1]!.join(' '), agent).not.toContain('max');
      expect(s.log.events.find((e) => e.event === 'run.effort-dropped')?.fields, agent).toMatchObject({ run: run.id, effort: 'max' });
      expect(s.user.chat.messages.at(-1), agent).toMatchObject({ role: 'notice', text: expect.stringContaining('did not accept the thinking level "max"') });
      // A level it takes is passed on.
      await setModels(s, { builder: { model: null, effort: 'high' } });
      const next = await send(s, 'Think');
      await ended(s, next);
      expect(argvOf(s, next.id), agent).toHaveLength(1);
      expect(endOf(s, next).effortIgnored, agent).toBeUndefined();
    });
  }

  // One test per CLI: each is a hub, a runner and three runs of its own, and gets its own time limit.
  for (const agent of ['claude', 'codex', 'grok', 'antigravity'] as const) {
    it(`a model the CLI refuses fails the run as a crash with its message, with no retries, and the conversation's session survives (${agent})`, async () => {
      const s = await setup(agent);
      const first = await send(s, 'My name is Ann');
      await ended(s, first);
      await setModels(s, { builder: { model: 'opus-unknown-9', effort: 'high' } });
      const bad = await send(s, 'Hello');
      await ended(s, bad);
      const end = endOf(s, bad);
      expect(end.ok, agent).toBe(false);
      expect(end.error?.kind, agent).toBe('crash');
      expect(end.error?.message, agent).toContain('opus-unknown-9');
      // One start, or two when a thinking level was dropped first; never one without the session.
      const starts = argvOf(s, bad.id);
      expect(starts.length, agent).toBe(2);
      expect(s.log.has('run.model-refused'), agent).toBe(true);
      expect(s.log.has('run.resume-failed'), agent).toBe(false);
      expect(end.effortIgnored, agent).toBeUndefined();
      expect(s.user.chat.messages.at(-1), agent).toMatchObject({ role: 'notice', text: expect.stringContaining('refused the model "opus-unknown-9" (setting: builder)') });
      await setModels(s, { builder: null });
      const again = await send(s, 'Who am I?');
      await ended(s, again);
      expect(endOf(s, again).text, agent).toContain('You said before: "My name is Ann"');
    });
  }

  it('the runner refuses a trigger with a model or thinking level that is not a plain name', async () => {
    const s = await setup('claude');
    const base = { type: 'agent-run', agent: 'claude', prompt: 'x', conversation: 'c_x', newConversation: true, mode: 'builder', origin: 'chat', model: null, effort: null, runToken: `br_${'e'.repeat(43)}` };
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_m', model: '--dangerously-skip-permissions' }).outcome).toMatchObject({ ok: false, message: expect.stringContaining('"model" is not a valid model name') });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_e', effort: 'high; rm -rf /' }).outcome).toMatchObject({ ok: false, message: expect.stringContaining('"effort" is not a valid thinking level') });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_n', model: 42 }).outcome).toMatchObject({ ok: false });
  });
});

describe('raw messages', () => {
  it('a message that starts with / reaches the CLI unchanged, without the preamble, with everything else about the run as for any message', async () => {
    const s = await setup('claude');
    const text = '/review widgets/notes [fake:edit widgets/notes/index.html] [fake:env]';
    const build = await send(s, text);
    await ended(s, build);
    expect(triggerOf(s, build)).toMatchObject({ raw: true, mode: 'builder' });
    expect(allPrompts(s)).toContainEqual([text]);
    expect(endOf(s, build).commit).toBeTruthy(); // committed as a builder run
    expect(s.log.events.find((e) => e.event === 'run.start' && e.fields.run === build.id)?.fields).toMatchObject({ raw: true });

    const ask = await send(s, '/summarize-day [fake:env] [fake:shell-edit widgets/notes/widget.json]', 'assistant');
    await ended(s, ask);
    expect(allPrompts(s)).toContainEqual(['/summarize-day [fake:env] [fake:shell-edit widgets/notes/widget.json]']);
    const env = JSON.parse(fs.readFileSync(stateFile(s, `env-${ask.id}.json`), 'utf8')) as Record<string, string>;
    expect(env.BOARD_TOKEN).toBeUndefined(); // no token in any agent's environment
    expect(env.BOARD_SOCKET).toBeTruthy();
    expect(endOf(s, ask).reverted).toEqual(['widgets/notes/widget.json']); // and the check after the run
    expect(String(s.log.events.find((e) => e.event === 'run.start' && e.fields.run === ask.id)?.fields.protection)).toContain('deny rules');

    // Without "raw", the preamble as for any message; the hub's own commands start no run.
    const plain = await send(s, 'Plain');
    await ended(s, plain);
    expect(allPrompts(s).flat()).toContain(`${PROMPT_PREFIX}\n\nPlain`);
    const before = s.user.chat.runs.size;
    const command = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: '/model sonnet', conversation: 'assistant' });
    expect(command.status).toBe(200);
    expect(command.json).toMatchObject({ run: null, notice: { role: 'notice', text: 'Model for the assistant: sonnet.' } });
    expect(s.user.chat.runs.size).toBe(before);
    const next = await send(s, 'And now?', 'assistant');
    await ended(s, next);
    expect(after(argvOf(s, next.id)[0]!, '--model')).toBe('sonnet');
    expect(allPrompts(s).flat()).toContain(`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\nAnd now?`);
  });

  it('a routine run never goes raw', async () => {
    const s = await setup('claude');
    const prompt = 'This is the routine "R", running by itself.\n\n/not-a-command';
    await until(async () => (await s.hub.sendTrigger('ann', { type: 'agent-run', run: 'run_r', agent: 'claude', prompt, conversation: 'routine:rt_r', newConversation: true, mode: 'assistant', origin: 'routine', model: null, effort: null, runToken: `br_${'c'.repeat(43)}`, raw: true, notes: BOARD_NOTES }).outcome).ok, 10_000, 'taken');
    await until(() => s.log.events.some((e) => e.event === 'run.end' && e.fields.run === 'run_r'), 10_000, 'run_r');
    expect(allPrompts(s)).toContainEqual([`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\n${prompt}`]);
  });
});

describe('reported models', () => {
  it('keep one line of at most 100 characters, and never <synthetic>', () => {
    expect(reportedModel('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(reportedModel(' Claude 4 Sonnet\n')).toBe('Claude 4 Sonnet');
    expect(reportedModel('<synthetic>')).toBeNull();
    expect(reportedModel('x'.repeat(101))).toBeNull();
    expect(reportedModel(42)).toBeNull();
  });
});
