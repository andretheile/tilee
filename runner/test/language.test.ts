// The person's language: every run of every CLI is told it in one line after its preamble,
// builder, assistant and routine runs alike, when the trigger names one; without one nothing is said.
// End to end: mock hub, runner, the stand-in CLIs, which keep every prompt they were given.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSISTANT_PREAMBLE, PROMPT_PREFIX, languageLine, notesLine } from '../src/chat.ts';
import { BOARD_NOTES } from '../src/repo-files.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, until } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const CLI = { claude: 'claude', codex: 'codex', grok: 'grok', antigravity: 'agy', copilot: 'copilot' } as const;
type Agent = keyof typeof CLI;

async function setup(agent: Agent) {
  const hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  signIn(ws.home, CLI[agent]);
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent })).status).toBe(200);
  return { hub, ws, runner, log, agent };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Every prompt the stand-in CLI was given, in every session, each once (a stand-in may keep a session under two ids). */
function allPrompts(s: Setup): string[] {
  const dir = path.join(s.ws.home, '.fake-agents', 'sessions');
  return [...new Set(fs.readdirSync(dir).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).prompts as string[]))];
}

let n = 0;

/** Sends one run as the hub would, and waits for its end. */
async function run(s: Setup, kind: 'builder' | 'assistant' | 'routine', prompt: string, language?: string): Promise<void> {
  const id = `run_lang${++n}${'x'.repeat(8)}`;
  const trigger = {
    type: 'agent-run',
    run: id,
    agent: s.agent,
    prompt,
    conversation: kind === 'routine' ? `routine:rt_${n}` : `cv_lang${n}${'x'.repeat(8)}`,
    newConversation: true,
    mode: kind === 'builder' ? 'builder' : 'assistant',
    origin: kind === 'routine' ? 'routine' : 'chat',
    model: null,
    effort: null,
    runToken: `br_${String(n).padStart(43, 'c')}`,
    ...(kind === 'routine' ? { routine: { id: `rt_${n}`, title: 'Morning', quiet: false } } : {}),
    // Every CLI can start a run at `open`.
    ...(kind === 'builder' ? {} : { internet: 'open', notes: BOARD_NOTES }),
    ...(language ? { language } : {}),
  };
  await until(async () => (await s.hub.sendTrigger('ann', trigger as never).outcome).ok, 10_000, `${id} taken`);
  await until(() => s.log.events.some((e) => e.event === 'run.end' && e.fields.run === id), 20_000, `${id} to end`);
}

describe('the person’s language', () => {
  it('is one line in the line’s own words, for the two languages and nothing else', () => {
    expect(languageLine('de')).toBe(
      "The user's language is German (de): answer in it, and write what you build for them in it (the words a widget shows, a routine's messages), unless they write to you in another language or ask for another.",
    );
    expect(languageLine('en')).toContain('English (en)');
    for (const other of [undefined, null, '', 'fr', 'DE', 1, {}]) expect(languageLine(other)).toBeNull();
  });

  it('takes only its own two codes, not a name every object has', () => {
    for (const other of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', '', 'DE', 'De', ' de', 7, { de: 'German' }, ['de']]) {
      expect(languageLine(other), JSON.stringify(other)).toBeNull();
    }
  });

  for (const agent of Object.keys(CLI) as Agent[]) {
    it(`reaches every run of ${agent} after its preamble when the trigger names it, and is left out when it does not`, async () => {
      const s = await setup(agent);
      const line = languageLine('de')!;
      await run(s, 'builder', 'Build a clock', 'de');
      await run(s, 'assistant', 'What is on my list?', 'de');
      await run(s, 'routine', 'This is the routine named below.\n\nLook.', 'de');
      await run(s, 'builder', 'Build without a language');
      await run(s, 'assistant', 'Ask without a language');
      const prompts = allPrompts(s);
      expect(prompts).toContain(`${PROMPT_PREFIX}\n${line}\n\nBuild a clock`);
      expect(prompts).toContain(`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n${line}\n\nWhat is on my list?`);
      expect(prompts).toContain(`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n${line}\n\nThis is the routine named below.\n\nLook.`);
      expect(prompts).toContain(`${PROMPT_PREFIX}\n\nBuild without a language`);
      expect(prompts).toContain(`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\nAsk without a language`);
      expect(prompts.filter((p) => p.includes("The user's language is"))).toHaveLength(3);
    }, 120_000);
  }
});
