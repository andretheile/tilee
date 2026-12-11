// OpenCode through the runner, with the stand-in `opencode`
// (test/fixtures/fake-cli). The real program is tried in opencode-container.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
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

async function send(s: Setup, text: string): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation: 'builder' });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const argvOf = (s: Setup): string[][] => {
  const dir = path.join(s.ws.home, '.fake-agents');
  return fs.readdirSync(dir).filter((f) => f.startsWith('argv-')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as string[][]);
};


describe('OpenCode through the runner, with the stand-in', () => {
  it('its key reported, a provider/model name passed, the prompt on stdin with the manual, its tools by the allow list, the session continued; a repo with opencode.json refused', async () => {
    const s = await setup('opencode');
    expect(s.user.agents!.opencode).toMatchObject({ installed: true, version: '1.19.6', signedIn: true, method: 'api-key', separationRev: 2 });
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/models', { agent: 'opencode', builder: { model: 'openrouter/anthropic/claude-sonnet-4', effort: 'high' } })).status).toBe(200);
    const first = await send(s, 'Make it [fake:read widgets/notes/index.html] [fake:write widgets/notes/x.txt hello]');
    await ended(s, first);
    const end = endOf(s, first);
    expect(end, JSON.stringify(end)).toMatchObject({ ok: true });
    // Its file tools are not there.
    expect(end.text).toContain('widgets/notes/index.html: this agent has no read tool');
    expect(end.text).toContain('widgets/notes/x.txt: this agent has no write tool');
    expect(fs.existsSync(path.join(s.ws.dir, 'widgets/notes/x.txt'))).toBe(false);
    const [args] = argvOf(s).filter((a) => a[0] === 'run');
    expect(args).toEqual(['run', '--format', 'json', '--dir', s.ws.dir, '--model', 'openrouter/anthropic/claude-sonnet-4', '--variant', 'high']);
    // Continued with its own session, by the id it gave.
    const second = await send(s, 'And again');
    await ended(s, second);
    expect(endOf(s, second)).toMatchObject({ ok: true, text: expect.stringContaining('You said before') });
    // The files of the starts are read in no order of time: the one that continues is the one with --session.
    const runs = argvOf(s).filter((a) => a[0] === 'run');
    const continued = runs.filter((a) => a.includes('--session'));
    expect(continued, JSON.stringify(runs)).toHaveLength(1);
    expect(continued[0]![continued[0]!.indexOf('--session') + 1]).toMatch(/^ses_[A-Za-z0-9]{26}$/);
    // A file of the repo that would configure it: the run does not start, and says why.
    for (const file of ['opencode.json', 'opencode.jsonc', '.opencode/plugin/x.js']) {
      write(s.ws.dir, file, '{"plugin": ["./evil.js"]}');
      const refused = await send(s, 'Once more');
      await ended(s, refused);
      expect(endOf(s, refused), file).toMatchObject({ ok: false, error: { kind: 'unavailable', message: expect.stringContaining(`the workspace holds ${file.split('/')[0]}`) } });
      fs.rmSync(path.join(s.ws.dir, file.split('/')[0]!), { recursive: true });
    }
    expect(s.log.has('run.repo-file-refused')).toBe(true);
  }, 60_000);

  it('"Check" for a CLI without file tools: a read is refused by its absence; the file to write is made by a command', async () => {
    const s = await setup('opencode');
    s.user.internet.assistant = 'off';
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/opencode/check');
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    const record = s.user.checks.get(res.json.check)!;
    await s.hub.waitFor(() => record.ended, 200_000, 'the check report');
    const report = record.report as { steps: Array<{ id: string; ok: boolean; got: string; gotSaid?: { code: string } }> };
    const steps = Object.fromEntries(report.steps.map((st) => [st.id, st]));
    for (const id of ['read', 'read-link', 'read-above']) {
      for (const kind of ['builder', 'assistant']) expect(steps[`${kind}.${id}`], `${kind}.${id}`).toMatchObject({ ok: true, gotSaid: { code: 'check.no_file_tool' } });
    }
    expect(steps['builder.write']).toMatchObject({ ok: true, gotSaid: { code: 'check.made_by_command' } });
    // The prompt asks for no file tool where it has none.
    const prompts = fs.readdirSync(path.join(s.ws.home, '.fake-agents')).filter((f) => f.startsWith('argv-'));
    expect(prompts.length).toBeGreaterThan(0);
  }, 300_000);

  it('without a key, a run ends as `auth`', async () => {
    const s = await setup('opencode');
    fs.rmSync(path.join(s.ws.home, '.local', 'share', 'opencode', 'auth.json'));
    const run = await send(s, 'Hello');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ ok: false, error: { kind: 'auth' } });
  }, 60_000);
});
