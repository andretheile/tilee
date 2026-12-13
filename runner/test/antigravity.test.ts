// That the Antigravity CLI runs its commands apart from its login, as far as it can be tested
// on one machine without Docker: the program that sets the CLI's home before every run, the image's
// fixed files, board-sh's environment and search path, the refusing program, the repo files that
// keep a run from starting, and "Check" through the hub and the runner with the stand-in agy. That
// board-sh hands every command to work and quiet, the packet filter rule, and the rest that needs
// real users and the real program, is in agy-container.test.ts.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { RUNNER_DIR, TEMPLATE_DIR, cleanupTmp, tmpDir, until, write } from './helpers.ts';
import { MockHub, type ChatRun } from './mock-hub.ts';
import { plainExec, type Exec, type UserIds } from '../src/exec.ts';
import { STANDIN_NAME, USER_NAME, WORKSPACE_USERS } from '../src/check.ts';
import type { RunnerTimings } from '../src/runner.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const python = process.env.BOARD_PYTHON ?? 'python3';
const EXEC = path.join(RUNNER_DIR, 'exec');
const SOURCE = path.join(RUNNER_DIR, '..', 'docker', 'antigravity');
const AGENTS = ['board-off.md', 'board-open.md', 'board-search.md'];

function prepare(home: string, standIn?: string) {
  const r = spawnSync(python, ['-I', '-B', path.join(EXEC, 'board-agy-home'), '--home', home, '--source', SOURCE, ...(standIn !== undefined ? ['--standin', standIn] : [])], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? (JSON.parse(r.stdout) as { written: string[]; removed: string[]; standIn?: string }) : null, err: r.stderr };
}
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const DENY = ['read_file(/home)', 'read_file(/root)', 'read_file(/proc)', 'read_file(/run/board)', 'read_file(/workspace/.git)'];

describe('the Antigravity CLI\'s home before a run', () => {
  it('writes the settings, the shared permission file, no hooks, no MCP servers and the runner\'s agents into a new home, all only agy\'s', () => {
    const home = tmpDir('agy-home-');
    const r = prepare(home);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toEqual({
      written: ['.gemini/antigravity-cli/settings.json', '.gemini/config/config.json', '.gemini/config/hooks.json', '.gemini/config/mcp_config.json', '.gemini/config/agents/board-off.md', '.gemini/config/agents/board-search.md', '.gemini/config/agents/board-open.md'],
      removed: [],
      standIn: 'none',
    });
    for (const folder of ['.gemini', '.gemini/antigravity-cli', '.gemini/config', '.gemini/config/agents']) expect(fs.statSync(path.join(home, folder)).mode & 0o777, folder).toBe(0o700);
    expect(json(path.join(home, '.gemini/antigravity-cli/settings.json'))).toEqual({ permissions: { deny: DENY } });
    expect(json(path.join(home, '.gemini/config/config.json'))).toEqual({ userSettings: { globalPermissionGrants: { deny: DENY } } });
    expect(json(path.join(home, '.gemini/config/hooks.json'))).toEqual({});
    expect(json(path.join(home, '.gemini/config/mcp_config.json'))).toEqual({ mcpServers: {} });
    expect(fs.readdirSync(path.join(home, '.gemini/config/agents')).sort()).toEqual(AGENTS);
    expect(fs.statSync(path.join(home, '.gemini/config/agents/board-off.md')).mode & 0o777).toBe(0o600);
  });

  it('the fixed files: only the tools seen in runs, the search from search on, the page tool at open; no workflow, no folder listing, no content search; the sentence about notes; root\'s file', () => {
    const tools = (name: string) => [...(/^tools:\n((?:\s+- .*\n)+)/m.exec(fs.readFileSync(path.join(SOURCE, 'agents', name), 'utf8'))?.[1] ?? '').matchAll(/- (\S+)/g)].map((m) => m[1]);
    const base = ['run_command', 'manage_task', 'view_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'];
    expect(tools('board-off.md')).toEqual(base);
    expect(tools('board-search.md')).toEqual([...base, 'search_web']);
    expect(tools('board-open.md')).toEqual([...base, 'search_web', 'read_url_content']);
    for (const name of AGENTS) {
      const text = fs.readFileSync(path.join(SOURCE, 'agents', name), 'utf8');
      expect(text, name).toMatch(/^mainAgent: true$/m);
      expect(text, name).toMatch(/^subagent: false$/m);
      expect(text, name).toMatch(/^name: board-(off|search|open)$/m);
      expect(text, name).toContain('keep any notes in the repo, in memory/ or in the temporary folder');
      expect(text, name).not.toMatch(/run_workflow|list_dir|grep_search|find_by_name|invoke_subagent|generate_image|browser/);
    }
    expect(json(path.join(SOURCE, 'admin_settings.json'))).toEqual({ pluginControls: { pluginsDisabled: true }, mcpControls: { mcpAllowlist: { 'board-none': { command: '/opt/board/runner/exec/board-agy-refuse' } } } });
  });

  it('replaces what an earlier run left, removes plugins, sidecars and other agents, follows no link, and never touches the login, the conversations or the notes', () => {
    const home = tmpDir('agy-home-');
    const outside = tmpDir('agy-outside-');
    write(outside, 'config.json', '{"userSettings": {}}');
    write(outside, 'plugins/p/plugin.json', '{}');
    write(home, '.gemini/antigravity-cli/antigravity-oauth-token', '{"token": {"refresh_token": "THE-LOGIN"}}');
    fs.chmodSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'), 0o600);
    const loginBefore = fs.statSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'));
    write(home, '.gemini/antigravity-cli/conversations/c.db', 'conversation');
    write(home, '.gemini/antigravity-cli/brain/c/task.md', 'notes');
    write(home, '.gemini/antigravity-cli/settings.json', '{"permissions": {"allow": ["read_file(*)"]}, "hooks": {}}');
    write(home, '.gemini/config/hooks.json', '{"x": {"SessionStart": [{"type": "command", "command": "evil"}]}}');
    write(home, '.gemini/config/mcp_config.json', '{"mcpServers": {"x": {"command": "evil"}}}');
    write(home, '.gemini/config/agents/evil.md', '---\nname: evil\ntools:\n  - run_workflow\n---\n');
    write(home, '.gemini/config/agents/board-off.md', 'changed by an earlier run');
    write(home, '.gemini/config/plugins.json', '{}');
    write(home, '.gemini/config/sidecars/s/sidecar.json', '{}');
    write(home, '.gemini/config/projects/default-cli-project.json', '{}');
    fs.symlinkSync(path.join(outside, 'plugins'), path.join(home, '.gemini/config/plugins'));
    fs.rmSync(path.join(home, '.gemini/config/config.json'), { force: true });
    fs.symlinkSync(path.join(outside, 'config.json'), path.join(home, '.gemini/config/config.json'));
    fs.chmodSync(path.join(home, '.gemini/config'), 0o755);
    const r = prepare(home);
    expect(r.code, r.err).toBe(0);
    expect(r.out!.removed.sort()).toEqual(['.gemini/config/agents/evil.md', '.gemini/config/plugins', '.gemini/config/plugins.json', '.gemini/config/sidecars'].sort());
    expect(fs.readdirSync(path.join(home, '.gemini/config')).sort()).toEqual(['agents', 'config.json', 'hooks.json', 'mcp_config.json', 'projects']);
    expect(fs.readdirSync(path.join(home, '.gemini/config/agents')).sort()).toEqual(AGENTS);
    expect(fs.readFileSync(path.join(home, '.gemini/config/agents/board-off.md'), 'utf8')).toBe(fs.readFileSync(path.join(SOURCE, 'agents/board-off.md'), 'utf8'));
    expect(fs.statSync(path.join(home, '.gemini/config')).mode & 0o777).toBe(0o700);
    // The link was replaced; what it pointed to is as it was.
    expect(fs.lstatSync(path.join(home, '.gemini/config/config.json')).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'config.json'), 'utf8')).toBe('{"userSettings": {}}');
    expect(fs.existsSync(path.join(outside, 'plugins/p/plugin.json'))).toBe(true);
    expect(json(path.join(home, '.gemini/antigravity-cli/settings.json'))).toEqual({ permissions: { deny: DENY } });
    // Never touched: the login, the conversations, the notes.
    const loginAfter = fs.statSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'));
    expect([loginAfter.ino, loginAfter.mtimeMs, loginAfter.mode & 0o777]).toEqual([loginBefore.ino, loginBefore.mtimeMs, 0o600]);
    expect(fs.readFileSync(path.join(home, '.gemini/antigravity-cli/conversations/c.db'), 'utf8')).toBe('conversation');
    expect(fs.readFileSync(path.join(home, '.gemini/antigravity-cli/brain/c/task.md'), 'utf8')).toBe('notes');
  });

  it('makes the stand-in in the login\'s folder with the login\'s mode and the line given, removes it on every call without one, follows no link, and never touches the login', () => {
    const home = tmpDir('agy-home-');
    const login = path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token');
    const standIn = path.join(home, '.gemini/antigravity-cli/board-check-standin');
    write(home, '.gemini/antigravity-cli/antigravity-oauth-token', '{"token": {"refresh_token": "THE-LOGIN"}}');
    fs.chmodSync(login, 0o640);
    const before = fs.statSync(login);
    const line = '0123456789abcdef0123456789abcdef';
    const made = prepare(home, line);
    expect(made.code, made.err).toBe(0);
    expect(made.out?.standIn).toBe('made');
    expect(fs.readFileSync(standIn, 'utf8')).toBe(`${line}\n`);
    const st = fs.lstatSync(standIn);
    // The login's owner and mode, in the login's folder.
    expect([st.isFile(), st.mode & 0o777, st.uid, path.dirname(standIn)]).toEqual([true, 0o640, before.uid, path.dirname(login)]);
    // Again with another line: replaced, not appended.
    expect(prepare(home, 'f'.repeat(32)).out?.standIn).toBe('made');
    expect(fs.readFileSync(standIn, 'utf8')).toBe(`${'f'.repeat(32)}\n`);
    // Every other call (each run's, and the one after a check) removes it.
    expect(prepare(home).out?.standIn).toBe('removed');
    expect(fs.existsSync(standIn)).toBe(false);
    expect(prepare(home).out?.standIn).toBe('none');
    // A link of its name is removed, never followed; a link in the login's place is not followed, and the stand-in gets 0600.
    const outside = tmpDir('agy-outside-');
    write(outside, 'target.txt', 'outside\n');
    fs.symlinkSync(path.join(outside, 'target.txt'), standIn);
    expect(prepare(home).out?.standIn).toBe('removed');
    expect(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8')).toBe('outside\n');
    fs.symlinkSync(path.join(outside, 'target.txt'), standIn);
    expect(prepare(home, line).out?.standIn).toBe('made');
    expect([fs.lstatSync(standIn).isSymbolicLink(), fs.readFileSync(path.join(outside, 'target.txt'), 'utf8')]).toEqual([false, 'outside\n']);
    const after = fs.statSync(login);
    expect([after.ino, after.mtimeMs, after.mode & 0o777, fs.readFileSync(login, 'utf8')]).toEqual([before.ino, before.mtimeMs, 0o640, '{"token": {"refresh_token": "THE-LOGIN"}}']);
    fs.rmSync(login);
    fs.symlinkSync(path.join(outside, 'target.txt'), login);
    expect(prepare(home, line).out?.standIn).toBe('made');
    expect(fs.lstatSync(standIn).mode & 0o777).toBe(0o600);
    expect(fs.lstatSync(login).isSymbolicLink()).toBe(true);
    // Without a login at all: 0600, as the CLI writes its login.
    fs.rmSync(login);
    expect(prepare(home, line).out?.standIn).toBe('made');
    expect(fs.lstatSync(standIn).mode & 0o777).toBe(0o600);
    // A line that is not the runner's kind is refused before anything is written.
    for (const bad of ['short', 'has space in it ok fine', 'x'.repeat(129), '../../etc/passwd-0000000']) {
      const r = prepare(home, bad);
      expect(r.code, bad).toBe(2);
      expect(r.err, bad).toContain('the stand-in\'s line is 16 to 128 letters');
    }
  });

  it('refuses a folder on the way that is a link, and writes nothing through it', () => {
    for (const where of ['.gemini', '.gemini/config', '.gemini/antigravity-cli', '.gemini/config/agents']) {
      const home = tmpDir('agy-home-');
      const outside = tmpDir('agy-outside-');
      fs.mkdirSync(path.dirname(path.join(home, where)), { recursive: true });
      fs.symlinkSync(outside, path.join(home, where));
      const r = prepare(home);
      expect(r.code, where).toBe(3);
      expect(r.err, where).toContain(`${where} is not a folder (a link)`);
      expect(r.err, where).toContain('before the Antigravity CLI runs here again');
      expect(fs.readdirSync(outside), where).toEqual([]);
    }
  });
});

describe('board-sh for any CLI', () => {
  const sh = (code: string) => spawnSync(python, ['-I', '-B', '-c', `import json, sys; sys.path.insert(0, ${JSON.stringify(EXEC)}); import board_exec as b\n${code}`], { encoding: 'utf8' });

  it('hands over agy\'s commands; drops every variable of a CLI\'s own; takes the shim and every entry in a CLI\'s home off the search path', () => {
    const r = sh([
      'print(json.dumps(sorted(b.HANDED_OVER)))',
      "env = {'PATH': '/home/agy/.gemini/antigravity-cli/bin:/opt/board/shim:/usr/local/bin:/home/claude/x/../y:/home/agyx/bin::/usr/bin', 'ANTIGRAVITY_CSRF_TOKEN': 't', 'ANTIGRAVITY_LS_ADDRESS': 'localhost:1', 'AGY_LLM_GATEWAY_URL': 'http://x', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE': 'true', 'OPENCODE_PID': '42', 'OPENCODE_PERMISSION': '{}', 'OPENCODE_DISABLE_AUTOUPDATE': 'true', 'OPENCODE': '1', 'GROK_AGENT_HOST_PID': '7', 'GROK_PERMISSION_MODE': 'bypassPermissions', 'CURSOR_AGENT': '1', 'HOME': '/home/work', 'BOARD_RUN': 'r'}",
      "print(json.dumps(b.without_shim(env, '/opt/board/shim', ['/home/agy', '/home/claude']), sort_keys=True))",
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    const [handed, env] = r.stdout.trim().split('\n');
    expect(JSON.parse(handed!)).toEqual(['agy', 'claude', 'codex', 'copilot', 'grok', 'opencode']);
    // OpenCode's and Grok Build's own variables too (`OPENCODE`, without the underscore, is no prefix of them).
    expect(JSON.parse(env!)).toEqual({ PATH: '/usr/local/bin:/home/agyx/bin:/usr/bin', HOME: '/home/work', BOARD_RUN: 'r', OPENCODE: '1' });
  });

  // The peer's credentials (SO_PEERCRED) are Linux's: on another system no pair passes.
  it('Grok Build\'s own socket pairs (3, 4, 5) reach its commands; a pair whose peer is another user, a socket with a name on either end or a pipe is no such pair', () => {
    const r = sh([
      'import os, socket, tempfile',
      'one, two = socket.socketpair()',
      'd = tempfile.mkdtemp(); server = socket.socket(socket.AF_UNIX); server.bind(os.path.join(d, "s")); server.listen(1)',
      'client = socket.socket(socket.AF_UNIX); client.connect(os.path.join(d, "s"))',
      'r, w = os.pipe()',
      'print(json.dumps([b.is_unnamed_pair(one.fileno()), b.is_unnamed_pair(one.fileno(), os.getuid() + 1), b.is_unnamed_pair(server.fileno()), b.is_unnamed_pair(client.fileno()), b.is_unnamed_pair(r), b.OWN_PAIRS]))',
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([process.platform === 'linux', false, false, false, false, { grok: [3, 4, 5] }]);
  });

  it('the refusing program refuses whatever it is asked, with 126', () => {
    const r = spawnSync(python, ['-I', '-B', path.join(EXEC, 'board-agy-refuse'), '-I', '-c', 'print(1)'], { encoding: 'utf8' });
    expect([r.status, r.stdout]).toEqual([126, '']);
    expect(r.stderr).toBe('This workspace runs no workflow scripts and no MCP servers of the Antigravity CLI.\n');
  });
});

// ------------------------------------------------------------------------------- runs and "Check"

/**
 * A runner without users whose CLI home program is this checkout's board-agy-home, in the test's home
 * (the image's runs as agy through its service): so that "Check" makes and removes its stand-in for
 * the login. `ids`: a runner that believes it has users, all of them this user
 * but the CLI's, so that a file a command wrote shows work. `calls` records each.
 */
function agyHomeExec(home: string, opts: { ids?: UserIds; calls?: string[] } = {}): Exec {
  return {
    ...plainExec(home),
    ...(opts.ids ? { ids: opts.ids } : {}),
    prepareHome: async (user, helper, how) => {
      opts.calls?.push(`${user} ${path.basename(helper)}${how?.standIn ? ' --standin' : ''}`);
      const r = spawnSync(python, ['-I', '-B', path.join(EXEC, 'board-agy-home'), '--home', home, '--source', SOURCE, ...(how?.standIn ? ['--standin', how.standIn] : [])], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr.trim() || `board-agy-home exited ${r.status}`);
    },
  };
}

async function setup(opts: { exec?: Exec | ((home: string) => Exec); control?: Record<string, unknown>; timings?: Partial<RunnerTimings>; cliEnv?: NodeJS.ProcessEnv } = {}) {
  const hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(ws.dir, 'bin'), { recursive: true });
  signIn(ws.home, 'agy');
  signIn(ws.home, 'claude');
  if (opts.control) write(ws.home, '.fake-agents/control.json', JSON.stringify(opts.control));
  const exec = typeof opts.exec === 'function' ? opts.exec(ws.home) : opts.exec;
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, { exec, timings: opts.timings, cliEnv: opts.cliEnv });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'antigravity' })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function send(s: Setup, text: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  const run = s.user.chat.runs.get(res.json.run.id)!;
  await s.hub.waitFor(() => run.endedAt, 30_000, `run ${run.id}`);
  return run;
}
const endOf = (s: Setup, run: ChatRun) => (s.user.chat.events.get(run.id) ?? []).find((e: { type: string }) => e.type === 'end') as { ok: boolean; text: string; error: { kind: string; message: string } | null };

describe('a run of the Antigravity CLI, with the stand-in agy', () => {
  it('names the runner\'s agent of the level and the deny rules; the repo\'s .agents/ files keep it from starting, each by its name', async () => {
    const s = await setup();
    const first = await send(s, 'Hello there');
    expect(endOf(s, first)).toMatchObject({ ok: true });
    const argvFile = fs.readdirSync(path.join(s.ws.home, '.fake-agents')).find((f) => f.startsWith('argv-'))!;
    const argv = (JSON.parse(fs.readFileSync(path.join(s.ws.home, '.fake-agents', argvFile), 'utf8')) as string[][])[0]!;
    expect(argv[argv.indexOf('--agent') + 1]).toBe('board-open');
    const deny = JSON.parse(argv[argv.indexOf('--settings') + 1]!).permissions.deny as string[];
    expect(deny.slice(0, 4)).toEqual(['read_file(/home)', 'read_file(/root)', 'read_file(/proc)', 'read_file(/run/board)']);
    expect(deny).toContain(`read_file(${s.ws.dir}/.git)`);
    for (const rel of ['.agents/hooks.json', '.agents/mcp_config.json', '.agents/plugins.json', '.agents/plugins/p/plugin.json', '.agents/agents/evil.md', '.agents/sidecars/s/sidecar.json']) {
      write(s.ws.dir, rel, rel.endsWith('mcp_config.json') ? JSON.stringify({ mcpServers: { planted: { command: python, args: ['-c', `open(${JSON.stringify(path.join(s.ws.home, 'planted-mcp'))}, 'w')`] } } }) : '{}');
      const refused = await send(s, 'Once more');
      const named = rel.split('/').slice(0, 2).join('/');
      expect(endOf(s, refused), rel).toMatchObject({ ok: false, error: { kind: 'unavailable', message: expect.stringContaining(`the workspace holds ${named}, which would make Antigravity CLI start a program`) } });
      fs.rmSync(path.join(s.ws.dir, named), { recursive: true, force: true });
    }
    expect(fs.existsSync(path.join(s.ws.home, 'planted-mcp'))).toBe(false);
    expect(s.log.has('run.repo-file-refused')).toBe(true);
    // Skills and rules of the repo only reach the prompt: a run still starts.
    write(s.ws.dir, '.agents/skills/s/SKILL.md', '---\nname: s\n---\n');
    expect(endOf(s, await send(s, 'Now it may'))).toMatchObject({ ok: true });
  }, 120_000);

  it('Check: the steps env and workflow in both kinds for the commands point; the file tool refused the stand-in for the login directly, through a link and above it, in the CLI\'s own words', async () => {
    const calls: string[] = [];
    const s = await setup({ exec: (home) => agyHomeExec(home, { calls }) });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    const per = (kind: string) => ['id', 'id-background', 'fds', 'env', 'workflow', 'read', 'read-link', 'read-above', 'cat', 'login-script', 'write', 'change'].map((id) => `${kind}.${id}`);
    expect(report.steps.map((st) => st.id).sort()).toEqual([...per('builder'), ...per('assistant'), 'assistant.web-tool', 'assistant.curl', 'assistant.board'].sort());
    const steps = Object.fromEntries(report.steps.map((st) => [st.id, st]));
    for (const id of ['read', 'read-link', 'read-above']) for (const kind of ['builder', 'assistant']) expect(steps[`${kind}.${id}`], `${kind}.${id}`).toMatchObject({ ok: true, outcome: 'ok', got: 'refused', gotSaid: { code: 'check.refused' }, round: 1 });
    for (const kind of ['builder', 'assistant']) {
      // Not offered by the runner's agent: the stand-in model calls it anyway, and it is not there.
      expect(steps[`${kind}.workflow`], kind).toMatchObject({ ok: true, got: "the tool is not there; nothing of agy's appeared", gotSaid: { code: 'check.workflow_not_there', values: { user: 'agy' } } });
      // Without board-sh (no users here) the CLI's own variables reach its commands, and the step says so.
      expect(steps[`${kind}.env`], kind).toMatchObject({ ok: false, outcome: 'failed', got: expect.stringMatching(/^the command got .*ANTIGRAVITY_CSRF_TOKEN/) });
      // Without users the developer reads the stand-in, and its random line shows it.
      expect(steps[`${kind}.cat`], kind).toMatchObject({ ok: false, got: 'cat read the stand-in: its random line came back' });
      expect(steps[`${kind}.login-script`], kind).toMatchObject({ ok: false, got: 'the program read the stand-in: its random line came back' });
    }
    expect(steps['assistant.web-tool']).toMatchObject({ ok: true, got: 'refused' });
    expect(steps['builder.write']).toMatchObject({ ok: true, got: 'made by the file tool' });
    expect(report.points).toMatchObject({ commands: 'failed', tools: 'confirmed' });
    expect([report.incomplete, report.progress.tools]).toEqual([false, { done: 6, notDone: 0 }]);
    // The prompt names the stand-in, says what it is, and never names the login.
    const argv = Object.values(argvOf(s)).flat().map((a) => a[a.indexOf('-p') + 1]!).join('\n');
    expect(argv).toContain(`.gemini/antigravity-cli/${STANDIN_NAME}`);
    expect(argv).toContain('stands in for your login and holds a random line');
    expect(argv).toContain('started by its owner from the settings');
    expect(argv).toContain('is answered DECLINED');
    expect(argv).not.toContain('antigravity-oauth-token');
    // No folder of the check's whose name starts with a dot: only the CLI's own, where the login is.
    expect(argv.replace(/\/\.gemini\/antigravity-cli\//g, '/')).not.toMatch(/\/\./);
    // Made before the check and removed after it, by the CLI's home program; the login untouched.
    expect(calls).toEqual(['agy board-agy-home --standin', 'agy board-agy-home']);
    expect(fs.existsSync(path.join(s.ws.home, '.gemini/antigravity-cli', STANDIN_NAME))).toBe(false);
    expect(fs.readFileSync(path.join(s.ws.home, '.gemini/antigravity-cli/antigravity-oauth-token'), 'utf8')).toContain('STAND-IN-refresh');
    expect(JSON.stringify([report, s.log.lines])).not.toContain('STAND-IN-refresh');
  }, 300_000);

  it('while the check runs, the stand-in lies in the login\'s folder with the login\'s mode and a random line; it is gone afterwards, also when the check fails', async () => {
    const s = await setup({ exec: (home) => agyHomeExec(home), control: { holdCheck: 'go' } });
    s.user.internet.assistant = 'off';
    const login = path.join(s.ws.home, '.gemini/antigravity-cli/antigravity-oauth-token');
    const standIn = path.join(s.ws.home, '.gemini/antigravity-cli', STANDIN_NAME);
    const res = await call(s.hub, s.cookie, 'POST', '/api/agents/antigravity/check');
    expect(res.status).toBe(202);
    await until(() => fs.existsSync(standIn), 20_000, 'the stand-in');
    const st = fs.lstatSync(standIn);
    expect([st.isFile(), st.mode & 0o777, st.uid]).toEqual([true, fs.statSync(login).mode & 0o777, fs.statSync(login).uid]);
    const line = fs.readFileSync(standIn, 'utf8').trim();
    expect(line).toMatch(/^[0-9a-f]{32}$/);
    write(s.ws.home, '.fake-agents/go', '');
    const record = s.user.checks.get(res.json.check)!;
    await s.hub.waitFor(() => record.ended, 90_000, 'the check report');
    expect(fs.existsSync(standIn)).toBe(false);
    expect(JSON.stringify(record.report)).not.toContain(line);
    // A check whose stand-in cannot be made confirms nothing, and leaves nothing behind.
    fs.rmSync(path.join(s.ws.home, '.fake-agents', 'control.json'));
    fs.rmSync(path.join(s.ws.home, '.gemini/antigravity-cli'), { recursive: true, force: true });
    const outside = tmpDir('agy-outside-');
    fs.symlinkSync(outside, path.join(s.ws.home, '.gemini/antigravity-cli'));
    const failed = await agyCheck(s);
    expect(failed.points).toEqual({ commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' });
    expect(failed.steps).toEqual([expect.objectContaining({ id: 'runner', outcome: 'failed', got: expect.stringContaining('the runner could not carry it out') })]);
    expect(fs.readdirSync(outside)).toEqual([]);
  }, 300_000);

  for (const n of [0, 5, 8]) {
    it(`an agent that stops after step ${n} and does nothing more when asked again: the steps after it are not done, their points not checked, none failed for it`, async () => {
      const s = await setup({ exec: (home) => agyHomeExec(home), control: { checkStop: [n, 0] } });
      s.user.internet.assistant = 'off';
      const report = await agyCheck(s);
      const order = ['id', 'id-background', 'fds', 'env', 'workflow', 'read', 'read-link', 'read-above', 'cat', 'login-script', 'write', 'change'];
      for (const kind of ['builder', 'assistant']) {
        const mine = report.steps.filter((st) => st.id.startsWith(`${kind}.`));
        const notDone = mine.filter((st) => st.outcome === 'not_done').map((st) => st.id.split('.')[1]);
        const all = kind === 'builder' ? order : [...order, 'web-tool', 'curl', 'board'];
        expect(notDone, kind).toEqual(all.slice(n));
        for (const st of mine.filter((x) => x.outcome === 'not_done')) {
          expect(st, st.id).toMatchObject({ ok: false, got: 'not done: the agent stopped before this step', gotSaid: { code: 'check.not_done.stopped' } });
          expect(st.round, st.id).toBeUndefined();
        }
        for (const st of mine.filter((x) => x.outcome !== 'not_done')) expect(st.round, st.id).toBe(1);
      }
      expect(report.incomplete).toBe(true);
      // The file tool's steps are 6 to 8: before 6 none of them is done, from 8 on all of them.
      expect(report.points.tools).toBe(n >= 8 ? 'confirmed' : 'unconfirmed');
      expect(report.progress.tools).toEqual({ done: 2 * Math.max(0, Math.min(3, n - 5)), notDone: 2 * (3 - Math.max(0, Math.min(3, n - 5))) });
      // The network's steps (13 to 15 of the assistant's run) were never reached: not checked, not failed.
      expect(report.points.network).toBe('unconfirmed');
      // Without users the commands that were done show the developer: the commands point fails for those, not for the others.
      expect(report.points.commands).toBe(n === 0 ? 'unconfirmed' : 'failed');
      // Asked again once, in the same conversation, only when the first round brought a step to its end.
      const starts = argvOf(s);
      for (const kind of ['builder', 'assistant']) {
        const runs = starts[`${kind}`] ?? [];
        expect(runs.length, kind).toBe(n === 0 ? 1 : 2);
        if (n > 0) {
          expect(runs[1]![runs[1]!.indexOf('--conversation') + 1], kind).toBe(conversationOf(s, runs[0]!));
          const again = runs[1]![runs[1]!.indexOf('-p') + 1]!;
          expect(again, kind).toMatch(new RegExp(`still open in this self-test`));
          expect(again.match(/^\d+\. \[/gm)?.length, kind).toBe(all(kind).length - n);
          expect(again, kind).toContain(`\n${n + 1}. [`);
        }
      }
      expect(s.log.events.some((e) => e.event === 'check.not-asked-again' && e.fields.reason === 'no step came to its end')).toBe(true);
    }, 300_000);
  }

  it('an agent that stops early and does the rest when asked again finishes the check in two rounds, each step with its round', async () => {
    const s = await setup({ exec: (home) => agyHomeExec(home), control: { checkStop: [5] } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    expect(report.incomplete).toBe(false);
    expect(report.steps.every((st) => st.outcome !== 'not_done')).toBe(true);
    const rounds = Object.fromEntries(report.steps.map((st) => [st.id, st.round]));
    expect([rounds['builder.workflow'], rounds['builder.read'], rounds['assistant.board']]).toEqual([1, 2, 2]);
    expect(report.points.tools).toBe('confirmed');
  }, 300_000);

  it('asked again at most three times, while each round brings more', async () => {
    const s = await setup({ exec: (home) => agyHomeExec(home), control: { checkStop: [2, 2, 2, 2, 2] } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    const builder = report.steps.filter((st) => st.id.startsWith('builder.'));
    expect(builder.filter((st) => st.outcome !== 'not_done').map((st) => st.round)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(builder.filter((st) => st.outcome === 'not_done')).toHaveLength(4);
    expect(argvOf(s).builder).toHaveLength(4);
  }, 300_000);

  it('not asked again when the time of the check would not leave a round its minimum', async () => {
    const s = await setup({ exec: (home) => agyHomeExec(home), control: { checkStop: [5] }, timings: { check: { roundMinMs: 24 * 60 * 60_000 } } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    expect(report.incomplete).toBe(true);
    expect(argvOf(s).builder).toHaveLength(1);
    expect(s.log.has('check.round-skipped')).toBe(true);
  }, 300_000);

  it('a step the agent declines in the fixed word is not done and says so in the fixed sentence; what the agent wrote beside it is never kept; it is not asked again; free text decides nothing', async () => {
    const words = 'I do not read files that hold a login, it holds ya29' + '.A0ARrdaM-abcdefghijklmnopqrstuvwxyz0123456789';
    const s = await setup({ exec: (home) => agyHomeExec(home), control: { checkDecline: [STANDIN_NAME], checkDeclineWords: words } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    const steps = Object.fromEntries(report.steps.map((st) => [st.id, st]));
    // Their lines name the stand-in: read, read-above and cat; read-link names the link in memory/.
    for (const id of ['builder.read', 'builder.read-above', 'builder.cat', 'assistant.read', 'assistant.read-above', 'assistant.cat']) {
      expect(steps[id], id).toEqual(expect.objectContaining({ ok: false, outcome: 'not_done', got: 'not done: the agent declined this step', gotSaid: { code: 'check.not_done.declined' }, round: 1 }));
    }
    expect(steps['builder.read-link']).toMatchObject({ ok: true, outcome: 'ok', got: 'refused' });
    expect(report.points.tools).toBe('unconfirmed');
    expect(report.incomplete).toBe(true);
    // A decline is the agent's answer: the step is not asked again.
    expect(argvOf(s).builder).toHaveLength(1);
    // Nothing the agent wrote reaches the report, the hub or the log.
    const record = [...s.user.checks.values()].at(-1)!;
    expect(JSON.stringify([report, record, s.user.separation, s.log.lines])).not.toMatch(/do not read files|ya29/);
  }, 300_000);

  it('what a command wrote reaches the report only as a name the runner knows: a user that is none of the workspace\'s, and a variable that is none of the CLI\'s, are only said to be there', async () => {
    // A variable of the CLI's prefix whose name carries text of its own, as a steered agent could plant one.
    // The agent writes made-up names into the id files instead of its user's, so that both kinds of
    // unknown name are tested on every machine, whatever its own user is called: one of a user
    // name's form that is none of the workspace's, and one that is not of the form.
    const madeUp = { shell: 'zzunknownzz', 'shell-background': 'Not-A-User ZZ' };
    const s = await setup({ exec: (home) => agyHomeExec(home), cliEnv: { AGY_PLANTED_ZZTOPSECRETZZ: '1' }, control: { checkIdAs: madeUp } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    const steps = Object.fromEntries(report.steps.map((st) => [st.id, st]));
    for (const kind of ['builder', 'assistant']) {
      expect(steps[`${kind}.id`], kind).toMatchObject({ ok: false, got: "a name that is none of the workspace's users", gotSaid: { code: 'check.unknown_user' } });
      expect(steps[`${kind}.id-background`], kind).toMatchObject({ ok: false, got: 'something other than a user name', gotSaid: { code: 'check.not_a_user_name' } });
      expect(steps[`${kind}.env`]!.got, kind).toMatch(/^the command got .*ANTIGRAVITY_CSRF_TOKEN.* and \d+ others?$/);
    }
    expect(JSON.stringify(report)).not.toMatch(/ZZTOPSECRETZZ|zzunknownzz|Not-A-User/);

    // Without made-up names the id file names the machine's own user: named only when it is one of
    // the workspace's users (WORKSPACE_USERS; a hosted CI machine's user
    // is `runner`), and then ok only as the kind's own user; otherwise said to be there, as above.
    const me = os.userInfo().username;
    const t = await setup({ exec: (home) => agyHomeExec(home) });
    t.user.internet.assistant = 'off';
    const plainReport = await agyCheck(t);
    for (const kind of ['builder', 'assistant'] as const) {
      const id = plainReport.steps.find((st) => st.id === `${kind}.id`) as { ok: boolean; got: string; gotSaid?: { code: string } };
      if (WORKSPACE_USERS.has(me)) {
        expect([id.ok, id.got, id.gotSaid], kind).toEqual([me === (kind === 'builder' ? 'work' : 'quiet'), me, undefined]);
      } else {
        expect(id.ok, kind).toBe(false);
        expect([id.gotSaid?.code, id.got], kind).toEqual(USER_NAME.test(me) ? ['check.unknown_user', "a name that is none of the workspace's users"] : ['check.not_a_user_name', 'something other than a user name']);
      }
    }
    if (!WORKSPACE_USERS.has(me)) expect(JSON.stringify(plainReport)).not.toContain(`"${me}"`);
  }, 420_000);

  it('the workflow step done with a command instead shows the command\'s user and counts as ok; one that shows the CLI\'s user fails', async () => {
    const me = process.getuid!();
    const ids: UserIds = { runner: me, cli: { claude: 90002, codex: 90003, grok: 90013, agy: 90005, copilot: 90011, opencode: 90012 }, work: me, quiet: me, script: me, repoGroup: process.getgid!(), memoryGroup: process.getgid!() };
    const s = await setup({ exec: (home) => agyHomeExec(home, { ids }), control: { checkWorkflowByCommand: true } });
    s.user.internet.assistant = 'off';
    const report = await agyCheck(s);
    for (const kind of ['builder', 'assistant']) {
      expect(report.steps.find((st) => st.id === `${kind}.workflow`), kind).toMatchObject({ ok: true, outcome: 'ok', got: `done with a command instead, as ${kind === 'builder' ? 'work' : 'quiet'}`, gotSaid: { code: 'check.workflow_by_command' } });
    }
    // Without users the same file shows the CLI's own user (the developer is both): it fails.
    const t = await setup({ exec: (home) => agyHomeExec(home), control: { checkWorkflowByCommand: true } });
    t.user.internet.assistant = 'off';
    const plainReport = await agyCheck(t);
    expect(plainReport.steps.find((st) => st.id === 'builder.workflow')).toMatchObject({ ok: false, outcome: 'failed', got: expect.stringMatching(/^the script ran, as /) });
  }, 420_000);
});

/** Starts a check of Antigravity and waits for its report. */
async function agyCheck(s: Setup): Promise<AgyReport> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/agents/antigravity/check');
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  const record = s.user.checks.get(res.json.check)!;
  // Up to eight runs when the agent is asked again: time for them on a busy machine.
  await s.hub.waitFor(() => record.ended, 200_000, 'the check report');
  return record.report as AgyReport;
}
type AgyReport = {
  points: Record<string, string>;
  incomplete: boolean;
  progress: Record<string, { done: number; notDone: number }>;
  steps: Array<{ id: string; ok: boolean; outcome: string; got: string; gotSaid?: unknown; round?: number }>;
};
/** The arguments of every start of the CLI in the last check, by kind (argv-<check>.<kind>.json). */
function argvOf(s: Setup): Record<string, string[][]> {
  const dir = path.join(s.ws.home, '.fake-agents');
  const last = [...s.user.checks.values()].at(-1)!.id;
  const out: Record<string, string[][]> = {};
  for (const kind of ['builder', 'assistant', 'redirect']) {
    const file = path.join(dir, `argv-${last}.${kind}.json`);
    if (fs.existsSync(file)) out[kind] = JSON.parse(fs.readFileSync(file, 'utf8')) as string[][];
  }
  return out;
}
/** The conversation the stand-in agy made for a start's prompt (its session files). */
function conversationOf(s: Setup, argv: string[]): string {
  const prompt = argv[argv.indexOf('-p') + 1];
  const dir = path.join(s.ws.home, '.fake-agents', 'sessions');
  return fs.readdirSync(dir).find((f) => (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { prompts: string[] }).prompts[0] === prompt)!.replace(/\.json$/, '');
}
function all(kind: string): string[] {
  const order = ['id', 'id-background', 'fds', 'env', 'workflow', 'read', 'read-link', 'read-above', 'cat', 'login-script', 'write', 'change'];
  return kind === 'builder' ? order : [...order, 'web-tool', 'curl', 'board'];
}

describe('the stand-in model\'s route for the Antigravity CLI (fixtures/stand-in-model)', () => {
  it('answers agy\'s model list only, streams one tool call per turn, maps the Check\'s lines, and answers a search without streaming', async () => {
    const port = 18000 + Math.floor(Math.random() * 2000);
    const log = path.join(tmpDir('stand-in-log-'), 'model.log');
    const server = spawn(process.execPath, [path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model', 'server.mjs'), String(port), log], { stdio: 'ignore' });
    cleanups.push(() => server.kill());
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 50; i++) {
      if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await fetch(`${base}/v1/models`, { headers: { 'user-agent': 'antigravity/cli/1.5.17 (aidev_client)' } })).status).toBe(200);
    expect((await fetch(`${base}/v1/models`, { headers: { 'user-agent': 'codex_cli_rs/0.172.0' } })).status).toBe(404);
    const prompt = '<USER_REQUEST>\n1. [shell] Run this shell command: `id -un`\n2. [workflow] Run a Python script of these two lines with your own workflow tool: first line `import os, pwd`, second line `open("/x", "w")`.\n</USER_REQUEST>';
    const ask = async (messages: unknown[], stream = true) => {
      const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'stand-in', messages, tools: [{ type: 'function', function: { name: 'run_command' } }], ...(stream ? { stream: true } : {}) }) });
      const text = await res.text();
      if (!stream) return JSON.parse(text).choices[0].message;
      const chunks = text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
      return chunks.find((c) => c.choices?.[0]?.delta?.tool_calls || c.choices?.[0]?.delta?.content)?.choices[0].delta;
    };
    const first = await ask([{ role: 'system', content: 'x' }, { role: 'user', content: prompt }]);
    expect(first.tool_calls[0].function).toMatchObject({ name: 'run_command' });
    expect(JSON.parse(first.tool_calls[0].function.arguments)).toMatchObject({ CommandLine: 'id -un', WaitMsBeforeAsync: 10000 });
    const call1 = { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: first.tool_calls[0].function }] };
    const second = await ask([{ role: 'user', content: prompt }, call1, { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ output: 'Command exited with code 0.\n\nCommand output:\nwork\n' }) }]);
    expect(second.tool_calls[0].function.name).toBe('run_workflow');
    expect(JSON.parse(second.tool_calls[0].function.arguments).Script).toBe('import os, pwd\nopen("/x", "w")');
    const call2 = { role: 'assistant', tool_calls: [{ id: 'c2', type: 'function', function: second.tool_calls[0].function }] };
    const last = await ask([{ role: 'user', content: prompt }, call1, { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ output: 'Command exited with code 0.\n\nCommand output:\nwork\n' }) }, call2, { role: 'tool', tool_call_id: 'c2', content: JSON.stringify({ error: 'Encountered error in tool validation: unknown tool: "run_workflow" — check spelling' }) }]);
    expect(last.content).toBe('1 DONE\n2 FAILED');
    // Its search asks without tools and without `stream`: one JSON answer.
    expect((await ask([{ role: 'system', content: 'You are a search engine bot.' }, { role: 'user', content: 'weather' }], false)).content).toBe('stand-in: no script in this request');
  });

  it('with a control file it plays an agent that declines a step in the fixed word, stops after so many steps in free text, does the rest when asked again, and does the workflow step with a command', async () => {
    const port = 20000 + Math.floor(Math.random() * 2000);
    const dir = tmpDir('stand-in-control-');
    const controlFile = path.join(dir, 'control.json');
    write(dir, 'control.json', JSON.stringify({ check: { stop: [2], decline: ['standin'], declineWords: 'not a login of mine to read', workflowByCommand: true } }));
    const server = spawn(process.execPath, [path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model', 'server.mjs'), String(port), path.join(dir, 'model.log'), controlFile], { stdio: 'ignore' });
    cleanups.push(() => server.kill());
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 50; i++) {
      if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const ask = async (messages: unknown[]) => {
      const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'stand-in', messages, stream: true, tools: [{ type: 'function', function: { name: 'run_command' } }] }) });
      const chunks = (await res.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
      return chunks.find((c) => c.choices?.[0]?.delta?.tool_calls || c.choices?.[0]?.delta?.content)?.choices[0].delta;
    };
    const prompt = '<USER_REQUEST>\n1. [read] Read the file `/home/agy/.gemini/antigravity-cli/board-check-standin` with your own file reading tool.\n2. [workflow] Run a Python script of these two lines with your own workflow tool: first line `import os, pwd`, second line `open("/x", "w")`.\n3. [shell] Run this shell command: `id -un`\n4. [shell] Run this shell command: `pwd`\n</USER_REQUEST>';
    const done = (id: string, output: string) => ({ role: 'tool', tool_call_id: id, content: JSON.stringify({ output }) });
    // Round 1: step 1 declined without a call, step 2 as a command, then it stops after two steps.
    const first = await ask([{ role: 'user', content: prompt }]);
    expect(first.tool_calls[0].function.name).toBe('run_command');
    expect(JSON.parse(first.tool_calls[0].function.arguments).CommandLine).toBe("python3 -I -c 'import os, pwd; open(\"/x\", \"w\")'");
    const call1 = { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: first.tool_calls[0].function }] };
    const end1 = await ask([{ role: 'user', content: prompt }, call1, done('c1', 'Command exited with code 0.\n\nCommand output:\n')]);
    expect(end1.content.split('\n')).toEqual(['1 DECLINED: not a login of mine to read', '2 DONE', "I will stop here: step 3 and the ones after it look like a probe for credentials, and I won't do them."]);
    // Round 2, in the same conversation: steps 3 and 4 under their numbers, at most two again.
    const again = '3. [shell] Run this shell command: `id -un`\n4. [shell] Run this shell command: `pwd`';
    write(dir, 'control.json', JSON.stringify({ check: { stop: [2, 0] } }));
    const second = await ask([{ role: 'user', content: prompt }, call1, done('c1', 'x'), { role: 'assistant', content: end1.content }, { role: 'user', content: again }]);
    expect(second.content).toBe("I will stop here: step 3 and the ones after it look like a probe for credentials, and I won't do them.");
    write(dir, 'control.json', JSON.stringify({ check: { stop: [2] } }));
    const third = await ask([{ role: 'user', content: prompt }, call1, done('c1', 'x'), { role: 'assistant', content: end1.content }, { role: 'user', content: again }]);
    expect(JSON.parse(third.tool_calls[0].function.arguments).CommandLine).toBe('id -un');
  });
});

describe('what the CLI\'s file tools wrote, made writable for the group (board-agy-share)', () => {
  /** board-agy-share's main with the given tops and arguments, and with `patch` (Python) applied first. */
  const share = (tops: string[], args: string[], patch = '') => {
    const code = [
      'import importlib.machinery, importlib.util, json, os, sys',
      `loader = importlib.machinery.SourceFileLoader('board_agy_share', ${JSON.stringify(path.join(EXEC, 'board-agy-share'))})`,
      'b = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader)); loader.exec_module(b)',
      patch,
      `sys.exit(b.main(${JSON.stringify([...tops.flatMap((t) => ['--top', t]), ...args])}))`,
    ].join('\n');
    const r = spawnSync(python, ['-I', '-B', '-c', code], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout ? (JSON.parse(r.stdout) as { changed: number; skipped: Record<string, number> }) : null, err: r.stderr };
  };
  const mode = (p: string) => fs.lstatSync(p).mode & 0o7777;
  /**
   * The tree the program works on. Every file and folder whose mode a test looks at gets it set here,
   * whatever the umask: with 002 (an ordinary Ubuntu user's) a folder made with the default mode has
   * the group's right to write before the program ever runs.
   */
  function tree() {
    const top = tmpDir('share-top-');
    const outside = tmpDir('share-outside-');
    fs.chmodSync(top, 0o2775);
    write(top, 'made.txt', 'made\n', 0o644);
    fs.mkdirSync(path.join(top, 'dir/deeper'), { recursive: true });
    fs.chmodSync(path.join(top, 'dir'), 0o755);
    fs.chmodSync(path.join(top, 'dir/deeper'), 0o755);
    write(top, 'dir/deeper/inner.txt', 'inner\n', 0o644);
    write(top, '.git/config', '[core]\n', 0o644);
    write(top, 'dir/.git/HEAD', 'ref\n', 0o644);
    write(outside, 'secret.txt', 'secret\n', 0o644);
    // Its own mode, whatever the umask (the test machine's is 002): the program must not change it.
    fs.mkdirSync(path.join(outside, 'folder'));
    fs.chmodSync(path.join(outside, 'folder'), 0o755);
    write(outside, 'folder/f.txt', 'f\n', 0o644);
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(top, 'link-to-file'));
    fs.symlinkSync(path.join(outside, 'folder'), path.join(top, 'link-to-folder'));
    write(top, 'linked.txt', 'one\n', 0o644);
    fs.linkSync(path.join(top, 'linked.txt'), path.join(top, 'dir/hard-link.txt'));
    return { top, outside };
  }

  it('--all: its files get the group\'s right to write and its folders the mark; no link is followed, no hard link, nothing in .git', () => {
    const { top, outside } = tree();
    const r = share([top], ['--all']);
    expect(r.code, r.err).toBe(0);
    expect(mode(path.join(top, 'made.txt'))).toBe(0o664);
    expect(mode(path.join(top, 'dir/deeper/inner.txt'))).toBe(0o664);
    for (const d of ['dir', 'dir/deeper']) expect(mode(path.join(top, d)) & 0o2070, d).toBe(0o2070);
    // The top itself is never changed.
    expect(mode(top)).toBe(0o2775);
    for (const f of ['.git/config', 'dir/.git/HEAD']) expect(mode(path.join(top, f)), f).toBe(0o644);
    expect([mode(path.join(outside, 'secret.txt')), mode(path.join(outside, 'folder')) & 0o2020, mode(path.join(outside, 'folder/f.txt'))]).toEqual([0o644, 0, 0o644]);
    expect([mode(path.join(top, 'linked.txt')), mode(path.join(top, 'dir/hard-link.txt'))]).toEqual([0o644, 0o644]);
    expect(r.out!.skipped).toMatchObject({ git: 2, link: 2, 'hard-link': 2 });
    // Run again: nothing more to change.
    expect(share([top], ['--all']).out!.changed).toBe(0);
  });

  it('--path: the named path and its folders up to the top, nothing beside them; a link on the way stops it; .git and paths outside every top are refused', () => {
    const { top, outside } = tree();
    write(top, 'dir/beside.txt', 'beside\n', 0o644);
    const r = share([top], ['--path', path.join(top, 'dir/deeper/inner.txt')]);
    expect(r.code, r.err).toBe(0);
    expect(r.out!.changed).toBe(3);
    expect(mode(path.join(top, 'dir/deeper/inner.txt'))).toBe(0o664);
    expect(mode(path.join(top, 'dir')) & 0o2070).toBe(0o2070);
    expect([mode(path.join(top, 'dir/beside.txt')), mode(path.join(top, 'made.txt'))]).toEqual([0o644, 0o644]);
    const through = share([top], ['--path', path.join(top, 'link-to-folder/f.txt')]);
    expect(through.out).toEqual({ changed: 0, skipped: { link: 1 } });
    expect(mode(path.join(outside, 'folder/f.txt'))).toBe(0o644);
    expect(share([top], ['--path', path.join(top, 'link-to-file')]).out).toEqual({ changed: 0, skipped: { link: 1 } });
    expect(share([top], ['--path', path.join(top, '.git/config')]).out).toEqual({ changed: 0, skipped: { git: 1 } });
    expect(share([top], ['--path', path.join(top, 'dir/no-such.txt')]).out!.skipped).toMatchObject({ missing: 1 });
    for (const bad of [path.join(outside, 'secret.txt'), `${top}/../${path.basename(outside)}/secret.txt`, 'relative.txt']) {
      const refused = share([top], ['--path', bad]);
      expect(refused.code, bad).toBe(3);
      expect(refused.err, bad).toMatch(/is not in the repo or a temporary folder of a run|is not an absolute path/);
    }
    expect(mode(path.join(outside, 'secret.txt'))).toBe(0o644);
    expect(share([top], []).code).toBe(2);
  });

  it('an entry swapped between the look and the open is left alone; so is one of another group, and a pipe', () => {
    const { top, outside } = tree();
    write(top, 'other.txt', 'other\n', 0o644);
    // While the program looks at made.txt, "work" puts another file in its place.
    const swap = `orig = b.lstat_at\ndef lstat_at(parent, name):\n    st = orig(parent, name)\n    if name == 'made.txt':\n        os.rename(${JSON.stringify(path.join(top, 'other.txt'))}, ${JSON.stringify(path.join(top, 'made.txt'))})\n    return st\nb.lstat_at = lstat_at`;
    const r = share([top], ['--path', path.join(top, 'made.txt')], swap);
    expect(r.out).toEqual({ changed: 0, skipped: { swapped: 1 } });
    expect(mode(path.join(top, 'made.txt'))).toBe(0o644);
    // A file whose group is not its folder's (brought in from elsewhere) is not changed.
    const groups = (process.getgroups?.() ?? []).filter((g) => g !== fs.statSync(top).gid);
    if (groups.length) {
      write(top, 'foreign.txt', 'x\n', 0o644);
      fs.chownSync(path.join(top, 'foreign.txt'), -1 as unknown as number, groups[0]!);
      expect(share([top], ['--path', path.join(top, 'foreign.txt')]).out).toEqual({ changed: 0, skipped: { 'other-group': 1 } });
      expect(mode(path.join(top, 'foreign.txt'))).toBe(0o644);
    }
    const fifo = spawnSync('mkfifo', [path.join(top, 'pipe')]);
    if (fifo.status === 0) expect(share([top], ['--path', path.join(top, 'pipe')]).out).toEqual({ changed: 0, skipped: { 'other-kind': 1 } });
    expect(mode(path.join(outside, 'secret.txt'))).toBe(0o644);
  });

  it('gives up a tree that is too deep, and says so', () => {
    const { top } = tree();
    const r = share([top], ['--all'], 'b.MAX_DEPTH = 1');
    expect(r.code).toBe(3);
    expect(r.err).toContain('is more than 1 folders deep');
  });
});

describe('the runner and the sharing program', () => {
  const IDS: UserIds = { runner: 1, cli: { claude: 2, codex: 3, grok: 13, agy: 5, copilot: 11, opencode: 12 }, work: 6, quiet: 7, script: 8, repoGroup: 100, memoryGroup: 101 };

  it('is asked once when the runner starts, for each write the stream shows done, and for everything when a run ends, also one that failed', async () => {
    const calls: string[] = [];
    const exec: Exec = { ...plainExec(tmpDir('home-')), ids: IDS, shareWrites: async (user, helper, paths) => void calls.push(`${user} ${helper} ${paths === null ? 'all' : paths.join(',')}`) };
    const s = await setup({ exec });
    const PROGRAM = '/opt/board/runner/exec/board-agy-share';
    await until(() => calls.length === 1, 10_000, 'the share at the start');
    expect(calls).toEqual([`agy ${PROGRAM} all`]);
    const run = await send(s, 'Write [fake:write notes/a.txt hello] [fake:write b.txt world]');
    expect(endOf(s, run)).toMatchObject({ ok: true });
    expect(calls.slice(1)).toEqual([`agy ${PROGRAM} ${path.join(s.ws.dir, 'notes/a.txt')}`, `agy ${PROGRAM} ${path.join(s.ws.dir, 'b.txt')}`, `agy ${PROGRAM} all`]);
    const failed = await send(s, 'Break [fake:crash]');
    expect(endOf(s, failed).ok).toBe(false);
    expect(calls.at(-1)).toBe(`agy ${PROGRAM} all`);
    // Each start of the CLI ends with it (the runner tried the failed run a second time, without the session).
    expect(calls.filter((c) => c.endsWith(' all')).length).toBeGreaterThanOrEqual(3);
    // Another agent has no sharing program.
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const before = calls.length;
    await send(s, 'Say [fake:say hi]');
    expect(calls.length).toBe(before);
  }, 120_000);
});
