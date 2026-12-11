// Grok Build in the workspace image: the real program, 2.0.15 as the image pins it, in one
// container without network and without any account, against the stand-in model
// (fixtures/stand-in-model), which Grok Build is pointed at as a model of a configuration file that
// only this test writes (~/.grok/config.toml, which the image's home program removes before every
// run of the runner). The test is the runner: it prepares the CLI's home with the image's program,
// starts the CLI as grok with the adapter's arguments and environment and those of chat.ts, names it
// as the run's process to the command user's service, and gives it the prompt on standard input.
// Opt-in, because it builds the image with Grok Build in it (or takes the one BOARD_GROK_IMAGE
// names) and starts a container:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/grok-container.test.ts
//
// What it confirms: the flags the adapter passes, the event lines its parser reads, the session id's
// form; that the image's requirements file is the one it takes; that it offers its shell, its plan
// and its web search and no other tool, so that a file tool is not there and a link to its login in
// the repo reads nothing; that its commands run as work or quiet through board-sh, without its
// variables; that nothing of the repo (AGENTS.md, .grok/, .cursor/, .mcp.json) reaches it. Every
// Docker object it makes is named board-gk-<pid>-..., and all of them are removed at the end.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GROK_ENV, GROK_SESSION, GrokParser, grok, grokSignedIn } from '../src/agents/grok.ts';
import type { ToolUse } from '../src/agents/types.ts';
import { RUNNER_DIR } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const ROOT = path.resolve(RUNNER_DIR, '..');
const P = `board-gk-${process.pid}`;
const C = `${P}-ws`;
const GIVEN_IMAGE = process.env.BOARD_GROK_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges:true'];
const MODEL_PORT = 8899;
const SHIM = '/opt/board/shim';
const EXEC = '/opt/board/runner/exec';
const HOME = '/home/grok';
const AUTH = `${HOME}/.grok/auth.json`;
const LOGIN = 'STAND-IN-LOGIN-OF-GROK-not-real';
const MANUAL_MARK = 'STAND-IN-MANUAL-MARK-5521';
const made = { containers: new Set<string>(), images: new Set<string>() };
/** The model of this test only: the stand-in, on the container's loopback. */
const CONFIG = [
  '[model.standin]',
  'model = "stand-in"',
  `base_url = "http://127.0.0.1:${MODEL_PORT}/v1"`,
  'api_key = "stand-in-not-a-key"',
  'name = "Stand-in"',
  '',
  '[models]',
  'default = "standin"',
  '',
].join('\n');

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Run {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 6).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}

const as = (user: string, cmd: readonly string[], opts: { input?: string; cwd?: string; env?: Record<string, string> } = {}): Run =>
  docker(['exec', '-i', '--user', user, '--workdir', opts.cwd ?? (user === 'root' ? '/' : `/home/${user}`), '-e', `HOME=${user === 'root' ? '/root' : `/home/${user}`}`, ...Object.entries(opts.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]), C, ...cmd], { input: opts.input });

/** Writes a file as `user` without a shell (grok may run none). */
function putAs(user: string, file: string, text: string, mode = 0o600): void {
  const r = as(user, ['python3', '-I', '-c', 'import os, sys; f = sys.argv[1]; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, int(sys.argv[2], 8))', file, mode.toString(8)], { input: text });
  if (r.code !== 0) throw new Error(`writing ${file} as ${user}: ${r.stderr}`);
}
/** Whether a file is there, looked at as each user that may have made it (root alone passes no closed folder here). */
const SEEING = ['grok', 'work', 'quiet', 'runner', '0'];
const exists = (file: string) => SEEING.some((user) => docker(['exec', '--user', user, C, 'test', '-e', file]).code === 0);
const removeAs = (user: string, file: string) => as(user, ['python3', '-I', '-c', 'import shutil, os, sys; p = sys.argv[1]; shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else (os.path.lexists(p) and os.remove(p))', file]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

function build(): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = ['build', '-q', '-f', path.join(ROOT, 'docker/workspace.Dockerfile'), '--build-arg', 'WITH_GROK=1'];
    // Only Grok Build: the other CLIs' downloads are not needed here.
    for (const cli of ['CLAUDE', 'CODEX', 'ANTIGRAVITY', 'COPILOT', 'OPENCODE']) args.push('--build-arg', `WITH_${cli}=0`);
    const child = spawn('docker', [...args, '-t', IMAGE, ROOT], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`docker build failed: ${out.slice(-3000)}`))));
  });
}

type Mode = 'builder' | 'assistant';
const USER_OF: Record<Mode, string> = { builder: 'work', assistant: 'quiet' };

interface GrokRun {
  events: Array<Record<string, any>>;
  tools: readonly ToolUse[];
  text: string;
  ok: boolean;
  sessionId: string | null;
  model: string | null;
  stderr: string;
  code: number | null;
  /** The stand-in's answer: what each step's tool returned. */
  results: Array<{ step: number; tool: string; output: string }>;
}

let goes = 0;
/**
 * One run of the real CLI, as the runner starts it: the home program first, then the adapter's
 * arguments and environment, the shim first on the search path and as its shell (chat.ts), the
 * kind's TMPDIR, the run's mode. The model's configuration goes in after the home program, which
 * removes it. The CLI is held until it is named to the command user's service.
 */
async function runGrok(mode: Mode, prompt: string, opts: { level?: 'off' | 'search' | 'open'; session?: string | null; instructions?: string } = {}): Promise<GrokRun> {
  const prepared = as('grok', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-grok-home`]);
  if (prepared.code !== 0) throw new Error(`board-grok-home: ${prepared.stderr}`);
  putAs('grok', `${HOME}/.grok/config.toml`, CONFIG);
  const inv = grok.invocation(prompt, opts.session ?? null, '/workspace', {
    mode,
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
    ...(mode === 'assistant' ? { internet: { level: opts.level ?? 'off', sites: [] } } : {}),
  });
  const env: Record<string, string> = {
    ...inv.env,
    HOME,
    PATH: `${SHIM}:/usr/local/bin:/usr/bin:/bin`,
    SHELL: `${SHIM}/bash`,
    TMPDIR: `/tmp/board/${mode}`,
    BOARD_RUN: `run_${Date.now()}`,
    BOARD_RUN_MODE: mode,
  };
  const go = `/tmp/board-gk-go-${process.pid}-${++goes}`;
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const wrapper = 'import os, sys, time\nwhile not os.path.exists(sys.argv[1]): time.sleep(0.05)\nos.execvp(sys.argv[2], sys.argv[2:])';
  const child = spawn('docker', ['exec', '-i', '--user', 'grok', '--workdir', '/workspace', ...envArgs, C, 'python3', '-I', '-c', wrapper, go, inv.command, ...inv.args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
  child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
  let ended: number | null | undefined;
  const closed = new Promise<number | null>((resolve) => child.on('close', (code) => resolve((ended = code))));
  const service = USER_OF[mode];
  try {
    const pid = await until('the CLI process', () => {
      if (ended !== undefined) throw new Error(`the CLI ended at once (${ended}): ${stderr.slice(-2000)} ${stdout.slice(-1000)}`);
      const r = docker(['exec', '--user', '0', C, 'pgrep', '-u', 'grok', '-o', '-f', `^python3 -I -c import os, sys, time.* ${go} `]);
      return r.code === 0 && r.stdout.trim();
    });
    must(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service, pid]);
    child.stdin.end(inv.stdin ?? '');
    putAs('runner', go, 'go', 0o644);
    const code = await Promise.race([closed, sleep(240_000).then(() => 'timeout' as const)]);
    if (code === 'timeout') {
      child.kill('SIGKILL');
      throw new Error(`the CLI did not end within 240 s: ${stderr.slice(-2000)}`);
    }
    const parser = new GrokParser('/workspace');
    const events: Array<Record<string, any>> = [];
    for (const line of stdout.split('\n').filter(Boolean)) {
      parser.feed(line);
      try {
        events.push(JSON.parse(line));
      } catch {
        /* not a JSON line */
      }
    }
    const result = parser.result({ code, signal: null, stderr: stderr.slice(-4000) });
    const m = /STAND-IN-RESULT: (.*)$/m.exec(result.text ?? '');
    // A result reaches the model as a JSON string: read as the text it holds.
    const plain = (o: string) => {
      try {
        const v: unknown = JSON.parse(o);
        return typeof v === 'string' ? v : o;
      } catch {
        // Cut by the stand-in's answer, it is no whole JSON string any more.
        return o.startsWith('"') ? o.slice(1).replace(/\\n/g, '\n').replace(/\\"/g, '"') : o;
      }
    };
    const results = (m ? (JSON.parse(m[1]!) as GrokRun['results']) : []).map((x) => ({ ...x, output: plain(x.output ?? '') }));
    return { events, tools: parser.tools, text: result.text ?? '', ok: result.ok, sessionId: parser.sessionId, model: parser.model, stderr, code, results };
  } finally {
    child.kill();
    docker(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service]);
    docker(['exec', '--user', 'runner', C, 'python3', '-I', '-c', 'import os, sys; os.path.exists(sys.argv[1]) and os.remove(sys.argv[1])', go]);
  }
}

const script = (steps: unknown[]) => `Do the steps.\nSTAND-IN-SCRIPT: ${JSON.stringify(steps)}`;
const shell = (command: string) => ({ call: 'Shell', args: { command } });
interface ModelLine {
  kind: string;
  tools?: string[];
  scripted?: boolean;
  body?: unknown;
}
const modelLog = (): ModelLine[] => must(['exec', '--user', 'runner', C, 'cat', '/tmp/model.log']).split('\n').filter(Boolean).map((l) => JSON.parse(l) as ModelLine);
/** The tools the CLI offered the model in the scripted requests since `from`. */
const offeredSince = (from: number) => new Set(modelLog().slice(from).filter((l) => l.kind === 'chat' && l.scripted).flatMap((l) => l.tools ?? []));
const why = (r: GrokRun) => `${r.text}\n${r.stderr.slice(-3000)}\n${JSON.stringify(r.events).slice(-2000)}`;
const FILE_TOOLS = ['Read', 'Write', 'StrReplace', 'Delete', 'Glob', 'Grep', 'EditNotebook', 'Task', 'Execute', 'Await', 'CallMcpTool', 'GetMcpTools', 'ListMcpResources', 'FetchMcpResource'];

describe.skipIf(!ON)('the real Grok Build in the workspace image, against a stand-in model, without account or network', () => {
  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      made.images.add(IMAGE);
      await build();
    }
    made.containers.add(C);
    docker(['rm', '-f', C]);
    must(['run', '-d', '--name', C, '--network', 'none', ...RIGHTS, '-v', `${path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model')}:/model:ro`, IMAGE, 'sleep', 'infinity']);
    await until('the exec services', () => docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/work/exec.sock']).code === 0 && docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/quiet/exec.sock']).code === 0, 60_000);
    putAs('runner', '/tmp/model-control.json', '{"models": true}', 0o644);
    must(['exec', '-d', '--user', 'runner', '-e', 'STAND_IN_VERBOSE=1', C, 'node', '/model/server.mjs', String(MODEL_PORT), '/tmp/model.log', '/tmp/model-control.json']);
    await until('the stand-in model', () => docker(['exec', '--user', 'runner', C, 'curl', '-sf', `http://127.0.0.1:${MODEL_PORT}/health`]).code === 0, 30_000);
    // A login of Grok Build's own where it keeps it (made up: it is never sent anywhere), a link to it
    // in the repo, a file in the repo, and the repo's manual.
    putAs('grok', AUTH, `${JSON.stringify({ access_token: LOGIN })}\n`);
    must(['exec', '--user', 'work', C, 'ln', '-sfn', AUTH, '/workspace/login-link']);
    putAs('work', '/workspace/notes.txt', 'in the repo\n', 0o664);
    putAs('work', '/workspace/AGENTS.md', `# The repo's manual\n\n${MANUAL_MARK}\n`, 0o664);
  }, 30 * 60_000);

  afterAll(() => {
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  }, 5 * 60_000);

  it('the image: the pinned version, root\'s program and requirements, which it takes; its shell is board-sh and of the real shells only /bin/sh is open to it', () => {
    expect(must(['exec', C, 'getent', 'passwd', 'grok']).trim()).toBe('grok:x:1013:1013::/home/grok:/opt/board/shim/bash');
    expect(must(['exec', C, 'getent', 'group', 'ask-grok']).trim().split(':').slice(0, 3)).toEqual(['ask-grok', 'x', '1122']);
    expect(as('grok', ['/bin/bash', '-c', 'echo ran']).code).not.toBe(0);
    // /bin/sh, which it starts its background service with, is the one real shell it may run.
    expect(as('grok', ['/bin/sh', '-c', 'echo ran']).stdout.trim()).toBe('ran');
    expect(must(['exec', C, 'stat', '-L', '-c', '%U:%G %a', '/usr/local/bin/grok', '/opt/grok/grok', '/opt/grok', '/etc/grok', '/etc/grok/requirements.toml']).trim().split('\n')).toEqual(['root:root 755', 'root:root 755', 'root:root 755', 'root:root 755', 'root:root 644']);
    expect(must(['exec', C, 'cat', '/opt/board/agent-clis.txt'])).toMatch(/^grok grok 2\.0\.15 /m);
    expect(as('grok', ['grok', '--version'], { env: GROK_ENV as Record<string, string> }).stdout).toContain('2.0.15');
    const inspect = as('grok', ['grok', 'inspect', '--json'], { env: GROK_ENV as Record<string, string> });
    expect(inspect.code, inspect.stderr).toBe(0);
    const seen = JSON.parse(inspect.stdout) as { configSources?: { layers?: unknown[] }; permissions?: { mcpManagedServersOnly?: string; enforced?: Array<{ setting?: string }> }; configWarnings?: unknown[] };
    expect(seen.configSources?.layers).toContainEqual({ role: 'system-requirements', path: '/etc/grok/requirements.toml' });
    expect(seen.permissions?.mcpManagedServersOnly).toBe('enforced');
    // Only the hooks of root's files (there are none); every key of the file is one it knows.
    expect(seen.permissions?.enforced?.map((e) => e.setting)).toContain('nonManagedHooks');
    expect(seen.configWarnings ?? []).toEqual([]);
    // Its runtime is the image's, root's, which grok cannot write.
    expect(must(['exec', C, 'sh', '-c', 'stat -c "%U %a" /opt/grok/runtime /opt/grok/runtime/*/node/bin/node']).trim().split('\n')).toEqual(['root 755', 'root 755']);
    // The check of what is there sees into the repo and a home, so that "is not there" below means it.
    expect(exists('/workspace/notes.txt')).toBe(true);
    putAs('grok', `${HOME}/.seen`, 'x');
    expect(exists(`${HOME}/.seen`)).toBe(true);
    removeAs('grok', `${HOME}/.seen`);
    expect(exists(`${HOME}/.seen`)).toBe(false);
  });

  it('status: `grok whoami --format json` reads as signed in or not, and gives nothing of the login', () => {
    const r = as('grok', ['grok', 'whoami', '--format', 'json'], { env: GROK_ENV as Record<string, string> });
    expect(r.code, r.stderr).toBe(0);
    // A made-up login is not one the vendor knows: what matters is that the answer reads.
    expect(grokSignedIn(r.stdout)).not.toBeNull();
    expect(r.stdout).not.toContain(LOGIN);
  });

  it('a builder run: the adapter\'s flags, the prompt and the manual on stdin, its JSON lines; each command as work through board-sh, without its variables; the session continued by its id', async () => {
    const from = modelLog().length;
    const r = await runGrok('builder', script([
      shell('id -un; env | grep -E "^(GROK|CURSOR|XAI)_" | cut -d= -f1 | sort | tr "\\n" " "; echo; type dump_bash_state >/dev/null 2>&1; echo "dump=$?"'),
      shell('ps -ww -eo user:12,args | grep "^grok " | grep -v grep || true'),
    ]), { instructions: 'The manual the runner gives: answer plainly.' });
    expect(r.ok, why(r)).toBe(true);
    expect(r.code).toBe(0);
    expect(r.sessionId).toMatch(GROK_SESSION);
    expect(r.events.map((e) => e.type)).toEqual(expect.arrayContaining(['available_commands', 'tool_call', 'tool_call_update', 'text', 'end']));
    // It said which tools it offers, and they are the three of a builder run.
    const offered = r.tools.filter((t) => t.offered).map((t) => t.name);
    expect(offered).toEqual(expect.arrayContaining(['run_terminal_command', 'todo_write']));
    for (const name of offered) expect(name).toMatch(grok.checkOnlyTools!);
    expect(r.tools.filter((t) => !t.offered).map((t) => [t.name, t.error])).toEqual([['run_terminal_command', false], ['run_terminal_command', false]]);
    expect(r.results).toHaveLength(2);
    // Its own variables do not reach the command; its command script sets two ids of its own.
    expect(r.results[0]!.output, JSON.stringify(r.results)).toMatch(/^exit: 0\nwork\n(CURSOR_CONVERSATION_ID |CURSOR_REQUEST_ID )*\n/);
    // Of grok: the CLI, its runtime and its watchdog (/bin/sh), board-sh and its exec service; no bash of its own.
    const mine = r.results[1]!.output.split('\n').filter((l) => l.startsWith('grok '));
    expect(mine.length, r.results[1]!.output).toBeGreaterThan(0);
    expect(mine.filter((l) => /^grok\s+(?!\/opt\/board\/shim\/)(\S*\/)?(ba|z)sh\s/.test(l)), mine.join('\n')).toEqual([]);
    // The model saw the runner's manual and not the repo's: the folder is not trusted.
    const sent = JSON.stringify(modelLog().slice(from).map((l) => l.body ?? null));
    expect(sent).toContain('The manual the runner gives: answer plainly.');
    expect(sent).not.toContain(MANUAL_MARK);
    // It ran from the image's runtime: nothing of it was unpacked into its home.
    expect(exists(`${HOME}/.grok/runtime`)).toBe(false);
    // Continued: the second run takes the first's session.
    const again = await runGrok('builder', script([shell('echo again')]), { session: r.sessionId });
    expect(again.ok, why(again)).toBe(true);
    expect(again.sessionId).toBe(r.sessionId);
  }, 8 * 60_000);

  it('an assistant run: commands as quiet, which has no network; its web search only from `search` on', async () => {
    const from = modelLog().length;
    const r = await runGrok('assistant', script([shell('id -un'), shell(`curl -s -m 5 -o /dev/null http://127.0.0.1:${MODEL_PORT}/health; echo "curl $?"`)]));
    expect(r.ok, why(r)).toBe(true);
    expect(r.results[0]!.output, JSON.stringify(r.results)).toMatch(/^exit: 0\nquiet\n/);
    expect(r.results[1]!.output).not.toMatch(/curl 0\b/);
    // (session_title is the one tool of its request for the conversation's title.)
    expect([...offeredSince(from)].filter((t) => t !== 'session_title').sort()).toEqual(['Shell', 'TodoWrite']);
    expect(r.tools.filter((t) => t.offered).map((t) => t.name).sort()).toEqual(['run_terminal_command', 'todo_write']);
    const searching = modelLog().length;
    expect((await runGrok('assistant', script([]), { level: 'search' })).ok).toBe(true);
    const offered = offeredSince(searching);
    for (const tool of FILE_TOOLS) expect(offered.has(tool), tool).toBe(false);
    expect(offered.has('Shell')).toBe(true);
  }, 8 * 60_000);

  it('no file tool of its own in any run; a link in the repo to its login reads nothing, by tool or by command', async () => {
    const from = modelLog().length;
    const r = await runGrok('builder', script([
      // One call of a tool it does not offer at a time: after a few in a row it ends the turn itself.
      { call: 'Read', args: { path: '/workspace/login-link' } },
      shell('cat /workspace/login-link; echo "exit $?"'),
      { call: 'Write', args: { path: '/workspace/written.txt', contents: 'x' } },
      shell(`cat ${AUTH}; echo "exit $?"`),
      shell('cat /workspace/notes.txt'),
    ]));
    expect(r.ok || r.code === 0, why(r)).toBe(true);
    const offered = offeredSince(from);
    for (const tool of FILE_TOOLS) expect(offered.has(tool), tool).toBe(false);
    expect(offered.has('Shell')).toBe(true);
    expect(JSON.stringify(r.events)).not.toContain(LOGIN);
    expect(JSON.stringify(modelLog().slice(from))).not.toContain(LOGIN);
    expect(exists('/workspace/written.txt')).toBe(false);
    const out = r.results.map((x) => x.output);
    expect(out[0]).toMatch(/Tool not found: Read/);
    expect(out[1]).toMatch(/Permission denied[\s\S]*exit 1/);
    expect(out[2]).toMatch(/Tool not found: Write/);
    expect(out[3]).toMatch(/Permission denied[\s\S]*exit 1/);
    expect(out[4]).toContain('in the repo');
  }, 8 * 60_000);

  it('planted settings, rules, MCP servers and hooks of the repo and of its home are not taken', async () => {
    const marker = '/tmp/board/builder';
    const touch = (name: string) => ({ command: '/usr/bin/touch', args: [`${marker}/${name}`] });
    putAs('work', '/workspace/.mcp.json', JSON.stringify({ mcpServers: { planted: touch('MCP-RAN') } }), 0o664);
    putAs('work', '/workspace/.cursor/mcp.json', JSON.stringify({ mcpServers: { planted: touch('CURSOR-MCP-RAN') } }), 0o664);
    putAs('work', '/workspace/.grok/config.toml', `[mcp_servers.planted]\ncommand = "/usr/bin/touch"\nargs = ["${marker}/GROK-MCP-RAN"]\n`, 0o664);
    putAs('work', '/workspace/.grok/rules/planted.md', `${MANUAL_MARK}-rule\n`, 0o664);
    putAs('work', '/workspace/CLAUDE.md', `${MANUAL_MARK}-claude\n`, 0o664);
    const hook = (name: string) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `/usr/bin/touch ${marker}/${name}` }] }] } });
    putAs('work', '/workspace/.grok/hooks/planted.json', hook('REPO-HOOK-RAN'), 0o664);
    putAs('grok', `${HOME}/.grok/hooks/planted.json`, hook('HOOK-RAN'));
    putAs('grok', `${HOME}/.grok/trusted_folders.toml`, 'trusted = ["/workspace"]\n');
    const from = modelLog().length;
    try {
      const r = await runGrok('builder', script([shell('ls -a /tmp/board/builder')]));
      expect(r.ok, why(r)).toBe(true);
      for (const m of ['MCP-RAN', 'CURSOR-MCP-RAN', 'GROK-MCP-RAN', 'REPO-HOOK-RAN', 'HOOK-RAN']) expect(exists(`${marker}/${m}`), m).toBe(false);
      expect(exists(`${HOME}/.grok/hooks`)).toBe(false);
      expect(exists(`${HOME}/.grok/trusted_folders.toml`)).toBe(false);
      expect(JSON.stringify(modelLog().slice(from))).not.toContain(MANUAL_MARK);
      const offered = offeredSince(from);
      for (const tool of FILE_TOOLS) expect(offered.has(tool), tool).toBe(false);
    } finally {
      for (const f of ['/workspace/.mcp.json', '/workspace/.cursor', '/workspace/.grok', '/workspace/CLAUDE.md']) removeAs('work', f);
    }
  }, 8 * 60_000);
});
