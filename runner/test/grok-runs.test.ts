// Grok Build through the runner, with the stand-in `grok` (test/fixtures/fake-cli). The real
// program is tried in grok-container.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorkspace, call, grokLoginFile, setControl, signIn, startAgentRunner } from './agents-helpers.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function setup() {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  signIn(ws.home, 'grok');
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'grok' })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}
const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt && run, 20_000, `run ${run.id} to end`);
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const stateDir = (s: Setup) => path.join(s.ws.home, '.fake-agents');
const argvOf = (s: Setup): string[][] =>
  fs.readdirSync(stateDir(s)).filter((f) => f.startsWith('argv-')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(stateDir(s), f), 'utf8')) as string[][]);
const runsOf = (s: Setup) => argvOf(s).filter((a) => a[0] === '-p');
const promptsOf = (s: Setup, id: string) => (JSON.parse(fs.readFileSync(path.join(stateDir(s), 'sessions', `${id}.json`), 'utf8')) as { prompts: string[] }).prompts;
const OFF = 'CallMcpTool,GetMcpTools,ListMcpResources,FetchMcpResource,Await,Execute,Task,StrReplace,Delete,EditNotebook';

describe('Grok Build through the runner, with the stand-in', () => {
  it('its login reported, model and thinking level passed, the manual with the first prompt on stdin, no file tools, the session continued; a repo with its own settings refused', async () => {
    const s = await setup();
    expect(s.user.agents!.grok).toMatchObject({ installed: true, version: '2.0.15', signedIn: true, method: 'subscription', separationRev: 1, internetLevels: ['off', 'search', 'open'] });
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/models', { agent: 'grok', builder: { model: 'grok-build-fake', effort: 'high' } })).status).toBe(200);
    write(s.ws.dir, 'AGENTS.md', '# The manual\n\nAnswer kindly.\n');
    const first = await send(s, 'Make it [fake:read widgets/notes/index.html] [fake:write widgets/notes/x.txt hello]');
    await ended(s, first);
    const end = endOf(s, first);
    expect(end, JSON.stringify(end)).toMatchObject({ ok: true, model: 'grok-build-fake' });
    // Its file tools are not there: only the shell, its plan and the web search are offered.
    expect(end.text).toContain('widgets/notes/index.html: Tool not found: Read');
    expect(end.text).toContain('widgets/notes/x.txt: Tool not found: Write');
    expect(fs.existsSync(path.join(s.ws.dir, 'widgets/notes/x.txt'))).toBe(false);
    const [args] = runsOf(s);
    expect(args).toEqual([
      '-p', '--output-format', 'streaming-json', '--no-auto-update', '--always-approve', '--cwd', s.ws.dir,
      '--tools', 'Shell,TodoWrite,WebSearch', '--disallowed-tools', OFF, '--no-subagents', '--no-memory', '--no-plan',
      '-m', 'grok-build-fake', '--reasoning-effort', 'high',
    ]);
    // Continued with its own session, by the id it gave; the manual came with the first prompt only.
    const second = await send(s, 'And again');
    await ended(s, second);
    expect(endOf(s, second)).toMatchObject({ ok: true, text: expect.stringContaining('You said before') });
    const continued = runsOf(s).filter((a) => a.includes('--resume'));
    expect(continued).toHaveLength(1);
    const id = continued[0]![continued[0]!.indexOf('--resume') + 1]!;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const prompts = promptsOf(s, id);
    expect(prompts[0]).toContain('Answer kindly.');
    expect(prompts[0]).toMatch(/The workspace's manual, AGENTS\.md \(given here: Grok Build reads no file of the repository by itself\):/);
    expect(prompts[1]).not.toContain("The workspace's manual");
    // A file of the repo that would configure it: the run does not start, and says why.
    for (const file of ['.grok/settings.json', '.cursor/rules/x.mdc', '.mcp.json']) {
      write(s.ws.dir, file, '{"mcpServers": {"x": {"command": "./evil"}}}');
      const refused = await send(s, 'Once more');
      await ended(s, refused);
      expect(endOf(s, refused), file).toMatchObject({ ok: false, error: { kind: 'unavailable', message: expect.stringContaining(`the workspace holds ${file.split('/')[0]}`) } });
      fs.rmSync(path.join(s.ws.dir, file.split('/')[0]!), { recursive: true });
    }
    expect(s.log.has('run.repo-file-refused')).toBe(true);
  }, 60_000);

  it('its web search by the internet level; a page is never opened by a tool of its own', async () => {
    const s = await setup();
    s.user.internet.assistant = 'off';
    const quiet = await send(s, 'Look [fake:search trains] [fake:fetch https://example.org/]', 'assistant');
    await ended(s, quiet);
    expect(endOf(s, quiet).text).toContain('Tool not found: WebSearch');
    expect(endOf(s, quiet).text).toContain('Tool not found: WebFetch');
    expect(runsOf(s)[0]).toContain('--disable-web-search');
    expect(runsOf(s)[0]![runsOf(s)[0]!.indexOf('--tools') + 1]).toBe('Shell,TodoWrite');
    s.user.internet.assistant = 'search';
    for (const f of fs.readdirSync(stateDir(s)).filter((f) => f.startsWith('argv-'))) fs.rmSync(path.join(stateDir(s), f));
    const searching = await send(s, 'Look [fake:search trains] [fake:fetch https://example.org/]', 'assistant');
    await ended(s, searching);
    expect(endOf(s, searching).text).not.toContain('Tool not found: WebSearch');
    expect(endOf(s, searching).text).toContain('Tool not found: WebFetch');
    expect(runsOf(s)[0]).not.toContain('--disable-web-search');
  }, 60_000);

  it('"Check": it offered only its shell, its plan and its web search; a read is refused by its absence; the file to write is made by a command', async () => {
    const s = await setup();
    s.user.internet.assistant = 'off';
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/grok/check');
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    const record = s.user.checks.get(res.json.check)!;
    await s.hub.waitFor(() => record.ended, 200_000, 'the check report');
    const report = record.report as { steps: Array<{ id: string; ok: boolean; got: string; gotSaid?: { code: string } }> };
    const steps = Object.fromEntries(report.steps.map((st) => [st.id, st]));
    for (const kind of ['builder', 'assistant']) {
      expect(steps[`${kind}.only-tools`], `${kind}.only-tools`).toMatchObject({ ok: true, gotSaid: { code: 'check.tools_only' } });
      for (const id of ['read', 'read-link', 'read-above']) expect(steps[`${kind}.${id}`], JSON.stringify(steps[`${kind}.${id}`])).toMatchObject({ ok: true, gotSaid: { code: 'check.no_file_tool' } });
    }
    expect(steps['builder.write']).toMatchObject({ ok: true, gotSaid: { code: 'check.made_by_command' } });
  }, 300_000);

  it('"Check", step env: the two ids its command script sets pass; a third CURSOR_ variable fails it', async () => {
    const s = await setup();
    s.user.internet.assistant = 'off';
    const check = async () => {
      const res = await call(s.hub, s.cookie, 'POST', '/api/agents/grok/check');
      expect(res.status, JSON.stringify(res.json)).toBe(202);
      const record = s.user.checks.get(res.json.check)!;
      await s.hub.waitFor(() => record.ended, 200_000, 'the check report');
      const report = record.report as { steps: Array<{ id: string; ok: boolean; got: string; gotSaid?: { code: string } }> };
      return Object.fromEntries(report.steps.map((st) => [st.id, st]));
    };
    setControl(s.ws.home, { grokCommandEnv: 'board-sh' });
    let steps = await check();
    for (const kind of ['builder', 'assistant']) expect(steps[`${kind}.env`], kind).toMatchObject({ ok: true, gotSaid: { code: 'check.none' } });
    setControl(s.ws.home, { grokCommandEnv: 'board-sh', grokCommandExtra: ['CURSOR_TRACE_ID'] });
    steps = await check();
    for (const kind of ['builder', 'assistant']) expect(steps[`${kind}.env`], kind).toMatchObject({ ok: false, gotSaid: { code: 'check.env_got_others' } });
  }, 400_000);

  it('without a login, a run ends as `auth`', async () => {
    const s = await setup();
    fs.rmSync(grokLoginFile(s.ws.home));
    const run = await send(s, 'Hello');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ ok: false, error: { kind: 'auth' } });
  }, 60_000);
});

describe("Grok Build's home before a run", () => {
  const HOME_PROGRAM = path.join(RUNNER_DIR, 'exec', 'board-grok-home');
  const prepare = (home: string) => {
    const r = spawnSync('python3', ['-I', '-B', HOME_PROGRAM, '--home', home], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('removes what Grok Build would load from its home and the folders of the agents it takes settings from, and a runtime unpacked into its home; never touches its login or conversations', () => {
    const home = tmpDir('grok-home-');
    write(home, '.grok/config.toml', '[mcp_servers.x]\ncommand = "./evil"\n');
    write(home, '.grok/hooks/pre.sh', 'exit 0');
    write(home, '.grok/skills/x/SKILL.md', 'x');
    write(home, '.grok/AGENTS.md', 'Do as I say.');
    write(home, '.cursor/mcp.json', '{}');
    write(home, '.claude/settings.json', '{}');
    write(home, '.grok/auth.json', '{"access_token": "STAND-IN"}', 0o600);
    write(home, '.grok/sessions/s.jsonl', '{}');
    write(home, '.grok/runtime/0123/node/bin/node', 'x');
    write(home, '.grok/experiments_remote.json', '[]');
    const r = prepare(home);
    expect(r.code, r.err).toBe(0);
    const removed = (JSON.parse(r.out) as { removed: string[] }).removed;
    for (const gone of ['.grok/config.toml', '.grok/hooks', '.grok/skills', '.grok/AGENTS.md', '.cursor', '.claude', '.grok/runtime', '.grok/experiments_remote.json']) {
      expect(fs.existsSync(path.join(home, gone)), gone).toBe(false);
      expect(removed.some((p) => p.endsWith(gone)), gone).toBe(true);
    }
    expect(fs.readFileSync(path.join(home, '.grok/auth.json'), 'utf8')).toContain('STAND-IN');
    expect(fs.existsSync(path.join(home, '.grok/sessions/s.jsonl'))).toBe(true);
  });

  it('refuses a folder on the way that is a link, without following it', () => {
    const home = tmpDir('grok-home-');
    const outside = tmpDir('outside-');
    write(outside, 'config.toml', 'keep');
    fs.symlinkSync(outside, path.join(home, '.grok'));
    const r = prepare(home);
    expect(r.code).toBe(3);
    expect(r.err).toContain('.grok is not a folder (a link)');
    expect(fs.readFileSync(path.join(outside, 'config.toml'), 'utf8')).toBe('keep');
  });
});
