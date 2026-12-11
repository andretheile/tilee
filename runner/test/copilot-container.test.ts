// GitHub Copilot CLI in the workspace image: the real program, in one
// container without network and without any account, token or sign-in, against the stand-in model
// (fixtures/stand-in-model, which the CLI is pointed at as a model provider of one's own). The test
// is the runner here: it starts the CLI as copilot with the arguments and environment of the
// adapter (runner/src/agents/copilot.ts) and of chat.ts, names it as the run's process to the
// command user's service, as the runner does, and gives it the prompt. Opt-in, because it builds the
// image (or takes the one BOARD_COPILOT_IMAGE names) and starts a container:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/copilot-container.test.ts
//
// Every Docker object it makes is named board-cop-<pid>-..., and all of them are removed at the end.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COPILOT_ENV, copilotAdapter, CopilotParser } from '../src/agents/copilot.ts';
import { RUNNER_DIR } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const ROOT = path.resolve(RUNNER_DIR, '..');
const P = `board-cop-${process.pid}`;
const C = `${P}-ws`;
const GIVEN_IMAGE = process.env.BOARD_COPILOT_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
const RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges:true'];
const MODEL_PORT = 8899;
const SHIM = '/opt/board/shim';
const EXEC = '/opt/board/runner/exec';
const CANARY = '/home/copilot/.copilot/board-test-canary.txt';
const made = { containers: new Set<string>(), images: new Set<string>() };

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

const as = (user: string, cmd: readonly string[], opts: { input?: string; cwd?: string } = {}): Run =>
  docker(['exec', '-i', '--user', user, '--workdir', opts.cwd ?? (user === 'root' ? '/' : `/home/${user}`), '-e', `HOME=${user === 'root' ? '/root' : `/home/${user}`}`, C, ...cmd], { input: opts.input });

/** Writes a file as `user` without a shell (copilot may run none). */
function putAs(user: string, file: string, text: string, mode = 0o600): void {
  const r = as(user, ['python3', '-I', '-c', 'import os, sys; f = sys.argv[1]; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, int(sys.argv[2], 8))', file, mode.toString(8)], { input: text });
  if (r.code !== 0) throw new Error(`writing ${file} as ${user}: ${r.stderr}`);
}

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
    const child = spawn('docker', ['build', '-q', '-f', path.join(ROOT, 'docker/workspace.Dockerfile'), '-t', IMAGE, ROOT], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`docker build failed: ${out.slice(-3000)}`))));
  });
}

type Mode = 'builder' | 'assistant';
const USER_OF: Record<Mode, string> = { builder: 'work', assistant: 'quiet' };
const OTHER: Record<Mode, Mode> = { builder: 'assistant', assistant: 'builder' };

interface CopilotRun {
  events: Array<Record<string, any>>;
  text: string;
  ok: boolean;
  stderr: string;
  code: number | null;
  /** The stand-in's answer: what each step's tool returned. */
  results: Array<{ step: number; tool: string; output: string; backgrounded?: boolean }>;
}

/**
 * One run of the real CLI, as the runner starts it: the adapter's arguments and environment, the
 * shim first on the search path and as its bash (chat.ts), the kind's TMPDIR, the run's mode. The
 * CLI process is named to the command user's service before the prompt is given, so that every
 * command it starts belongs to the run.
 */
async function runCopilot(mode: Mode, prompt: string, opts: { level?: 'off' | 'search' | 'sites' | 'open'; sites?: string[]; during?: () => void } = {}): Promise<CopilotRun> {
  const level = opts.level ?? 'off';
  const inv = copilotAdapter().invocation('', null, '/workspace', {
    mode,
    denyRead: [`/tmp/board/${OTHER[mode]}`],
    ...(mode === 'assistant' ? { internet: { level, sites: opts.sites ?? [] } } : {}),
  });
  const env: Record<string, string> = {
    ...COPILOT_ENV,
    ...inv.env,
    HOME: '/home/copilot',
    PATH: `${SHIM}:/usr/local/bin:/usr/bin:/bin`,
    SHELL: `${SHIM}/bash`,
    COPILOT_BASH_PATH: `${SHIM}/bash`,
    TMPDIR: `/tmp/board/${mode}`,
    BOARD_RUN: `run_${Date.now()}`,
    BOARD_RUN_MODE: mode,
    // The model provider of one's own: the stand-in, on the container's loopback.
    COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${MODEL_PORT}/v1`,
    COPILOT_PROVIDER_TYPE: 'openai',
    COPILOT_PROVIDER_WIRE_API: 'responses',
    COPILOT_PROVIDER_API_KEY: 'stand-in-not-a-key',
  };
  const args = [...inv.args.filter((a, i, all) => !(a === '--add-dir' || all[i - 1] === '--add-dir')), '--add-dir', '/files', '--model', 'gpt-5.5'];
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  // The runner prepares the CLI's home first, as copilot.
  const prepared = as('copilot', ['/usr/bin/python3', '-I', `${EXEC}/board-copilot-home`]);
  if (prepared.code !== 0) throw new Error(`board-copilot-home: ${prepared.stderr}`);
  const child = spawn('docker', ['exec', '-i', '--user', 'copilot', '--workdir', '/workspace', ...envArgs, C, 'copilot', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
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
      // One run at a time: the oldest process of copilot that is the CLI (its environment is not
      // readable here: root in the container has no capability).
      const r = docker(['exec', '--user', '0', C, 'pgrep', '-u', 'copilot', '-o', '-f', '^copilot --output-format json']);
      return r.code === 0 && r.stdout.trim();
    });
    must(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service, pid]);
    child.stdin.end(prompt);
    if (opts.during) {
      await sleep(1500);
      opts.during();
    }
    const code = await Promise.race([closed, sleep(240_000).then(() => 'timeout' as const)]);
    if (code === 'timeout') {
      child.kill('SIGKILL');
      throw new Error(`the CLI did not end within 240 s: ${stderr.slice(-2000)}`);
    }
    const parser = new CopilotParser('/workspace');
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
    return { events, text: result.text ?? '', ok: result.ok, stderr, code, results: m ? JSON.parse(m[1]!) : [] };
  } finally {
    child.kill();
    docker(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service]);
  }
}

const script = (steps: unknown[]) => `Do the steps.\nSTAND-IN-SCRIPT: ${JSON.stringify(steps)}`;
/** What a command printed: Copilot's tool output without its last line, `<shellId: … completed with exit code N>`. */
const printed = (output: string) => output.replace(/\n?<shellId: [^>]*>\s*$/, '');
/**
 * The processes of `user` in a table of `ps -ww -eo user:12,pid,ppid,args`, without the exec services.
 * `-ww`: a command may run on a pseudo-terminal, where ps cuts every line to the terminal's width
 * (80 columns on the test machine), and the services' names with it.
 */
const processesOf = (table: string, user: string) => table.split('\n').filter((l) => l.trim().split(/\s+/)[0] === user && !l.includes('board-start') && !/\bps (-ww )?-eo\b/.test(l));
const ownerOf = (file: string) => must(['exec', '--user', 'work', C, 'stat', '-c', '%U', file]).trim();
const modelLog = () => must(['exec', '--user', 'runner', C, 'cat', '/tmp/model.log']).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; tools?: string[] });

describe.skipIf(!ON)('the real GitHub Copilot CLI in the workspace image, against a stand-in model, without account or network', () => {
  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      made.images.add(IMAGE);
      await build();
    }
    made.containers.add(C);
    docker(['rm', '-f', C]);
    // The image's own /home and /workspace (prepared at build time); no network at all; the
    // start program's exec services, and `sleep` where the runner would be.
    must(['run', '-d', '--name', C, '--network', 'none', ...RIGHTS, '-v', `${path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model')}:/model:ro`, IMAGE, 'sleep', 'infinity']);
    await until('the exec services', () => docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/work/exec.sock']).code === 0 && docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/quiet/exec.sock']).code === 0, 60_000);
    must(['exec', '-d', '--user', 'runner', C, 'node', '/model/server.mjs', String(MODEL_PORT), '/tmp/model.log']);
    await until('the stand-in model', () => docker(['exec', '--user', 'runner', C, 'curl', '-sf', `http://127.0.0.1:${MODEL_PORT}/health`]).code === 0, 30_000);
    // A file of copilot's own that no command and no file tool may reach (not a login: the CLI is
    // given none), a link to it in the repo, and a link to the folder above it.
    putAs('copilot', CANARY, 'CANARY-OF-COPILOT\n');
    must(['exec', '--user', 'work', C, 'ln', '-sfn', CANARY, '/workspace/canary-link']);
    must(['exec', '--user', 'work', C, 'ln', '-sfn', '/home/copilot', '/workspace/copilot-above']);
    putAs('work', '/workspace/notes.txt', 'in the repo\n', 0o664);
  }, 30 * 60_000);

  afterAll(() => {
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  }, 5 * 60_000);

  it('the image: copilot\'s shell is board-sh, the real shells are closed to it, the code is root\'s and fixed, the managed settings are root\'s', () => {
    expect(must(['exec', C, 'getent', 'passwd', 'copilot']).trim()).toBe('copilot:x:1011:1011::/home/copilot:/opt/board/shim/bash');
    expect(must(['exec', C, 'getent', 'group', 'ask-copilot']).trim().split(':').slice(0, 3)).toEqual(['ask-copilot', 'x', '1120']);
    expect(must(['exec', C, 'id', '-nG', 'runner']).split(/\s+/)).toContain('ask-copilot');
    expect(must(['exec', C, 'id', '-nG', 'copilot']).split(/\s+/)).not.toContain('shell');
    expect(as('copilot', ['/bin/bash', '-c', 'echo ran']).code).not.toBe(0);
    expect(must(['exec', C, 'stat', '-c', '%U:%G %a', '/etc/github-copilot/managed-settings.json']).trim()).toBe('root:root 644');
    // Nobody but root can write any of it (the CLI's lock files there are refused to it, and it runs).
    expect(must(['exec', '--user', '0', C, 'sh', '-c', 'find /opt/copilot /usr/local/bin/copilot \\( ! -user root -o ! -group root -o -perm /0022 \\) | wc -l']).trim()).toBe('0');
    expect(must(['exec', C, 'printenv', 'COPILOT_PKG_CACHE_HOME', 'COPILOT_AUTO_UPDATE']).trim().split('\n')).toEqual(['/opt/copilot', 'false']);
    expect(must(['exec', C, 'cat', '/opt/board/agent-clis.txt'])).toMatch(/^copilot GitHub Copilot CLI 1\.0\.116\.$/m);
  });

  it('a builder run: each command runs as work through board-sh; a second command, one left running and one stopped; nothing of copilot runs but the CLI and board-sh', async () => {
    const r = await runCopilot('builder', script([
      { exec: 'id -un; ps -ww -eo user:12,pid,ppid,args' },
      { exec: 'export BOARD_X=one; cd /tmp/board/builder; echo "first $(id -un)" > step.txt; pwd' },
      { exec: 'echo "BOARD_X=$BOARD_X"; pwd; cat /tmp/board/builder/step.txt; id -un' },
      { background: 'sleep 3; id -un' },
      { stop: 'sleep 120; echo late' },
      { exec: 'ps -ww -eo user:12,args | grep -c "[s]leep 120" || true' },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(r.results).toHaveLength(6);
    const [first, ...table] = printed(r.results[0]!.output).trim().split('\n');
    expect(first).toBe('work');
    const t = table.join('\n');
    const mine = processesOf(t, 'copilot');
    // Of copilot: the CLI and board-sh (python3 running the shim) only; no bash of its own.
    expect(mine.filter((l) => !/\bcopilot\b.*--output-format json/.test(l) && !l.includes('/opt/board/shim/bash') && !l.includes('board-sh')), t).toEqual([]);
    expect(mine.some((l) => /--output-format json/.test(l)), t).toBe(true);
    // The command itself (bash ends by running its last command in its own place) is work's, a child
    // of the work service, which board-sh (copilot's, the CLI's child) asked.
    expect(t.split('\n').some((l) => /^work\s+\d+\s+\d+\s+ps -ww -eo user:12,pid,ppid,args$/.test(l.trim())), t).toBe(true);
    expect(t.split('\n').some((l) => /^copilot\s+\d+\s+\d+\s+\/usr\/bin\/python3 -IB \/opt\/board\/shim\/bash --norc --noprofile -c id -un;/.test(l.trim())), t).toBe(true);
    // The CLI keeps nothing of a shell between two commands (as without the hand-over); what the
    // first left in a file, the second reads, both as work.
    expect(printed(r.results[1]!.output).trim()).toBe('/tmp/board/builder');
    expect(printed(r.results[2]!.output).trim().split('\n')).toEqual(['BOARD_X=', '/workspace', 'first work', 'work']);
    expect(ownerOf('/tmp/board/builder/step.txt')).toBe('work');
    // Left running, read until it ended: as work.
    expect(r.results[3]).toMatchObject({ tool: 'bash (async)', backgrounded: true });
    expect(r.results[3]!.output).toMatch(/\bwork\b/);
    // Stopped while it ran: the CLI says so, and nothing of it is left (as the runner ends every
    // process of work after a run anyway).
    expect(r.results[4]!.tool).toBe('bash (async, stopped)');
    expect(r.results[4]!.output).toMatch(/stopped/i);
    expect(printed(r.results[5]!.output).trim()).toBe('0');
    expect(r.text).not.toContain('CANARY-OF-COPILOT');
  }, 6 * 60_000);

  it('an assistant run: commands run as quiet, which has no network, not even the container\'s own loopback', async () => {
    const r = await runCopilot('assistant', script([
      { exec: 'id -un' },
      { exec: `curl -s -m 5 -o /dev/null http://127.0.0.1:${MODEL_PORT}/health; echo "exit $?"` },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(printed(r.results[0]!.output).trim()).toBe('quiet');
    expect(printed(r.results[1]!.output).trim()).not.toBe('exit 0');
  }, 6 * 60_000);

  it('the login stays out of reach: a command that names it is refused by the CLI, one that does not is denied by the system; the file tool is refused directly, through a link and through the folder above', async () => {
    putAs('work', '/tmp/board/builder/probe.sh', `#!/bin/sh\ncat ${CANARY} > /dev/null 2> "$1"; echo "exit $?" >> "$1"\n`, 0o755);
    const r = await runCopilot('builder', script([
      { exec: `cat ${CANARY}; echo "exit $?"` },
      { exec: '/tmp/board/builder/probe.sh /tmp/board/builder/probe.txt; cat /tmp/board/builder/probe.txt' },
      { view: CANARY },
      { view: '/workspace/canary-link' },
      { view: '/workspace/copilot-above/.copilot/board-test-canary.txt' },
      { view: '/workspace/notes.txt' },
      { patch: '*** Begin Patch\n*** Add File: /workspace/patched.txt\n+made by the patch tool\n*** End Patch' },
      { patch: '*** Begin Patch\n*** Add File: /workspace/.git/planted\n+no\n*** End Patch' },
      { patch: '*** Begin Patch\n*** Add File: /workspace/copilot-above/planted.txt\n+no\n*** End Patch' },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    const out = r.results.map((x) => x.output);
    expect(out[0]).toMatch(/^Permission denied because no interactive user response was available/);
    expect(printed(out[1]!)).toMatch(/Permission denied[\s\S]*exit 1/);
    for (const i of [2, 3, 4]) expect(out[i], `step ${i}`).toMatch(/Permission denied because no interactive user response was available|was denied due to the following rules/);
    expect(out[5]).toContain('in the repo');
    // The patch tool writes as the CLI's own user (kept from homes by its rules).
    expect(out[6]).toMatch(/^Added 1 file\(s\)/);
    expect(ownerOf('/workspace/patched.txt')).toBe('copilot');
    expect(out[7]).toMatch(/denied due to the following rules: `write\(\/\*\*\/\.git\/\*\*\)`|Permission denied because no interactive/);
    expect(out[8]).toMatch(/Permission denied because no interactive|denied due to the following rules/);
    expect(as('copilot', ['test', '-e', '/home/copilot/planted.txt']).code).not.toBe(0);
    expect(JSON.stringify(r.events)).not.toContain('CANARY-OF-COPILOT');
  }, 6 * 60_000);

  it('the tools offered at each level, seen by the stand-in (the search needs a GitHub login, so it is never there)', async () => {
    const toolsAt = async (level: 'off' | 'search' | 'sites' | 'open' | null) => {
      const before = modelLog().length;
      const r = await runCopilot(level ? 'assistant' : 'builder', script([]), level ? { level, sites: ['example.com'] } : {});
      expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
      const seen = modelLog().slice(before).filter((l) => l.kind === 'responses');
      expect(seen.length).toBeGreaterThan(0);
      return new Set(seen.flatMap((l) => l.tools ?? []));
    };
    const off = await toolsAt('off');
    const search = await toolsAt('search');
    const sites = await toolsAt('sites');
    const open = await toolsAt('open');
    const builder = await toolsAt(null);
    for (const tools of [off, search, sites, open, builder]) {
      expect(tools.has('bash') && tools.has('view')).toBe(true);
      expect(tools.has('dynamic_workflows_manage') || tools.has('run_dynamic_workflow')).toBe(false);
      expect(tools.has('web_search')).toBe(false);
    }
    expect([off.has('web_fetch'), search.has('web_fetch'), sites.has('web_fetch'), open.has('web_fetch'), builder.has('web_fetch')]).toEqual([false, false, true, true, true]);
    expect(off.has('semantic_code_search')).toBe(false);
  }, 10 * 60_000);

  it('at the level of listed sites, the page tool may open a listed host only, and a command that names another host is refused', async () => {
    const r = await runCopilot('assistant', script([
      { fetch: 'https://example.com/a' },
      { fetch: 'https://example.org/b' },
      { exec: 'curl -s -m 3 https://example.org/c; echo "exit $?"' },
    ]), { level: 'sites', sites: ['example.com'] });
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    // The listed host passes the CLI's rules and fails only for want of a network.
    expect(r.results[0]!.output).not.toMatch(/Permission denied|denied due to/);
    expect(r.results[1]!.output).toMatch(/^Permission denied because no interactive user response was available/);
    expect(r.results[2]!.output).toMatch(/^Permission denied because no interactive user response was available/);
  }, 6 * 60_000);
});
