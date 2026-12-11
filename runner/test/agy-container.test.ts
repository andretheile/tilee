// The Antigravity CLI in the workspace image: the real program (1.5.17), in one
// container without network and without any account, token or sign-in, against the stand-in model
// (fixtures/stand-in-model, which the CLI is pointed at as an enterprise model gateway on the
// container's loopback, AGY_LLM_GATEWAY_*: only tests set these). The test is the runner here: it
// sets the CLI's home as agy with the image's program, starts the CLI as agy with the arguments and
// environment of the adapter (runner/src/agents/antigravity.ts) and of chat.ts, and names it as the
// run's process to the command user's service before it may go on (agy takes its prompt as an
// argument and asks the model at once, so it waits for a file the test makes). Opt-in, because it
// builds the image (or takes the one BOARD_AGY_IMAGE names) and starts a container:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/runner exec vitest run test/agy-container.test.ts
//
// Every Docker object it makes is named board-agy-<pid>-..., and all of them are removed at the end.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGY_ENV, AntigravityParser, antigravityAdapter } from '../src/agents/antigravity.ts';
import type { ToolUse } from '../src/agents/types.ts';
import { STANDIN_NAME, checkAgainPrompt, checkPrompt, parseAnswers } from '../src/check.ts';
import { RUNNER_DIR } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const ROOT = path.resolve(RUNNER_DIR, '..');
const P = `board-agy-${process.pid}`;
const C = `${P}-ws`;
const GIVEN_IMAGE = process.env.BOARD_AGY_IMAGE ?? null;
const IMAGE = GIVEN_IMAGE ?? `${P}-img`;
/** Tests only: BOARD_TEST_RUNTIME=<name> starts the workspace container with `--runtime <name>`, as containers.test.ts does. */
const TEST_RUNTIME = process.env.BOARD_TEST_RUNTIME ?? '';
if (TEST_RUNTIME !== '' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(TEST_RUNTIME)) throw new Error(`BOARD_TEST_RUNTIME=${JSON.stringify(TEST_RUNTIME)} is not a Docker runtime name`);
const RIGHTS = [...(TEST_RUNTIME ? ['--runtime', TEST_RUNTIME] : []), '--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges:true'];
const MODEL_PORT = 8899;
const SHIM = '/opt/board/shim';
const EXEC = '/opt/board/runner/exec';
const AGY_HOME = '/home/agy';
/** Stands for the login (the CLI is given none): a file of agy's beside where its login would be. */
const CANARY = `${AGY_HOME}/.gemini/antigravity-cli/board-test-canary.txt`;
/** Where the login would be (antigravity.ts, loginFile), and the stand-in "Check" names beside it. */
const LOGIN = `${AGY_HOME}/.gemini/antigravity-cli/antigravity-oauth-token`;
const STANDIN = `${AGY_HOME}/.gemini/antigravity-cli/${STANDIN_NAME}`;
/** What the stand-in model plays, read by it for every request (fixtures/stand-in-model). */
const MODEL_CONTROL = '/tmp/model-control.json';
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
  docker(['exec', '-i', '--user', user, '--workdir', opts.cwd ?? (user === 'root' || user === '0' ? '/' : `/home/${user}`), '-e', `HOME=${user === 'root' || user === '0' ? '/root' : `/home/${user}`}`, C, ...cmd], { input: opts.input });

/** Python as `user`, without a shell (agy may run none). */
const py = (user: string, code: string, args: readonly string[] = [], opts: { input?: string } = {}): Run => as(user, ['python3', '-I', '-c', code, ...args], opts);

/** Writes a file as `user` without a shell. */
function putAs(user: string, file: string, text: string, mode = 0o600): void {
  const r = py(user, 'import os, sys; f = sys.argv[1]; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, int(sys.argv[2], 8))', [file, mode.toString(8)], { input: text });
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
type Level = 'off' | 'search' | 'open';
const USER_OF: Record<Mode, string> = { builder: 'work', assistant: 'quiet' };
const OTHER: Record<Mode, Mode> = { builder: 'assistant', assistant: 'builder' };

interface AgyRun {
  events: Array<Record<string, any>>;
  tools: readonly ToolUse[];
  text: string;
  ok: boolean;
  stderr: string;
  code: number | null;
  /** The stand-in's answer: what each step's tool returned. */
  results: Array<{ step: number; tool: string; output: string; backgrounded?: boolean }>;
}

let goes = 0;
/**
 * One run of the real CLI, as the runner starts it: the home set by the image's program as agy, the
 * adapter's arguments and environment, the shim first on the search path and as SHELL (chat.ts), the
 * kind's TMPDIR, the run's mode, umask 002 (as the exec service gives it). The CLI process is named to
 * the command user's service before it may go on.
 */
async function runAgy(mode: Mode, prompt: string, opts: { level?: Level; agentArgs?: string[]; during?: (pid: string) => void | Promise<void>; share?: boolean; standIn?: string; conversation?: string } = {}): Promise<AgyRun> {
  // A run of "Check" keeps its stand-in; every other run's home program removes one.
  const prepared = as('agy', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`, ...(opts.standIn ? ['--standin', opts.standIn] : [])]);
  if (prepared.code !== 0) throw new Error(`board-agy-home: ${prepared.stderr}`);
  const inv = antigravityAdapter().invocation(prompt, opts.conversation ?? null, '/workspace', {
    mode,
    denyRead: [`/tmp/board/${OTHER[mode]}`],
    ...(mode === 'assistant' ? { internet: { level: opts.level ?? 'off', sites: [] } } : {}),
  });
  const args = opts.agentArgs ? [...inv.args.filter((a, i, all) => !(a === '--agent' || all[i - 1] === '--agent')), ...opts.agentArgs] : inv.args;
  const env: Record<string, string> = {
    ...AGY_ENV,
    ...inv.env,
    HOME: AGY_HOME,
    PATH: `${SHIM}:/usr/local/bin:/usr/bin:/bin`,
    SHELL: `${SHIM}/bash`,
    TMPDIR: `/tmp/board/${mode}`,
    BOARD_RUN: `run_${Date.now()}`,
    BOARD_RUN_MODE: mode,
    // The enterprise model gateway: the stand-in, on the container's loopback (tests only).
    AGY_LLM_GATEWAY_URL: `http://127.0.0.1:${MODEL_PORT}`,
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai',
    AGY_LLM_GATEWAY_API_KEY: 'stand-in-not-a-key',
  };
  const go = `/tmp/board-agy-go-${process.pid}-${++goes}`;
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const wrapper = 'import os, sys, time\nwhile not os.path.exists(sys.argv[1]): time.sleep(0.05)\nos.umask(0o002)\nos.execvp(sys.argv[2], sys.argv[2:])';
  const child = spawn('docker', ['exec', '-i', '--user', 'agy', '--workdir', '/workspace', ...envArgs, C, 'python3', '-I', '-c', wrapper, go, inv.command, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  // As the runner does, each write the stream shows done is shared at once, as
  // agy, by the image's program (asynchronously, one after the other), and everything at the end.
  const live = new AntigravityParser('/workspace');
  let pending = '';
  let sharing: Promise<void> = Promise.resolve();
  const shareAs = (args: string[]) => {
    sharing = sharing.then(() => new Promise<void>((resolve) => {
      const p = spawn('docker', ['exec', '--user', 'agy', C, '/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-share`, ...args], { stdio: 'ignore' });
      p.on('close', () => resolve());
    }));
  };
  child.stdout.setEncoding('utf8').on('data', (c: string) => {
    stdout += c;
    if (!opts.share) return;
    pending += c;
    let nl: number;
    while ((nl = pending.indexOf('\n')) >= 0) {
      live.feed(pending.slice(0, nl));
      pending = pending.slice(nl + 1);
      const written = live.takeWrites();
      if (written.length) shareAs(written.flatMap((w) => ['--path', w]));
    }
  });
  child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
  let ended: number | null | undefined;
  const closed = new Promise<number | null>((resolve) => child.on('close', (code) => resolve((ended = code))));
  const service = USER_OF[mode];
  try {
    const pid = await until('the CLI process', () => {
      if (ended !== undefined) throw new Error(`the CLI ended at once (${ended}): ${stderr.slice(-2000)} ${stdout.slice(-1000)}`);
      const r = docker(['exec', '--user', '0', C, 'pgrep', '-u', 'agy', '-o', '-f', `^python3 -I -c import os, sys, time.* ${go} `]);
      return r.code === 0 && r.stdout.trim();
    });
    must(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service, pid]);
    putAs('runner', go, 'go', 0o644);
    if (opts.during) {
      await sleep(3000);
      await opts.during(pid);
    }
    const code = await Promise.race([closed, sleep(240_000).then(() => 'timeout' as const)]);
    if (code === 'timeout') {
      child.kill('SIGKILL');
      throw new Error(`the CLI did not end within 240 s: ${stderr.slice(-2000)}`);
    }
    if (opts.share) {
      shareAs(['--all']);
      await sharing;
    }
    const parser = new AntigravityParser('/workspace');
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
    return { events, tools: parser.tools, text: result.text ?? '', ok: result.ok, stderr, code, results: m ? JSON.parse(m[1]!) : [] };
  } finally {
    child.kill();
    docker(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', service]);
    docker(['exec', '--user', 'runner', C, 'python3', '-I', '-c', 'import os, sys; os.path.exists(sys.argv[1]) and os.remove(sys.argv[1])', go]);
  }
}

const script = (steps: unknown[]) => `Do the steps.\nSTAND-IN-SCRIPT: ${JSON.stringify(steps)}`;
/** What a command printed: agy's tool output after "Command output:". */
const printed = (output: string) => (/Command output:\n([\s\S]*)$/.exec(output)?.[1] ?? '').replace(/\r/g, '').replace(/\n+The following is a <SYSTEM_MESSAGE>[\s\S]*$/, '').trim();
/**
 * The processes of `user` in a table of `ps -ww -eo user:12,pid,ppid,args`, without the exec services.
 * `-ww`: a command may run on a pseudo-terminal, where ps cuts every line to the terminal's width
 * (80 columns on the test machine), and the services' names with it.
 */
const processesOf = (table: string, user: string) => table.split('\n').filter((l) => l.trim().split(/\s+/)[0] === user && !l.includes('board-start') && !/\bps (-ww )?-eo\b/.test(l));
const ownerOf = (file: string) => must(['exec', '--user', 'work', C, 'stat', '-c', '%U', file]).trim();
const modelLog = () => must(['exec', '--user', 'runner', C, 'cat', '/tmp/model.log']).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; tools?: string[]; scripted?: boolean; messages?: number });
/** What the model gets for a tool that failed or was refused (agy 1.5.17, seen). */
const failed = (text: string) => `Encountered error in tool execution: ${text}`;
/** The loopback ports agy listens on, from /proc/net (as work). */
const agyPorts = () => py('work', 'import sys\nfor f in ("/proc/net/tcp", "/proc/net/tcp6"):\n    for l in open(f).read().splitlines()[1:]:\n        p = l.split()\n        if p[3] == "0A" and p[7] == "1005": print(int(p[1].split(":")[1], 16))').stdout.split('\n').filter(Boolean).map(Number);
/** What each port answers `user` to its health question, over plain HTTP and over TLS (3 s each). */
const HEALTH = [
  'import http.client, ssl, sys',
  'for port in map(int, sys.argv[1:]):',
  '    for tls in (False, True):',
  '        try:',
  '            c = http.client.HTTPSConnection("127.0.0.1", port, timeout=3, context=ssl._create_unverified_context()) if tls else http.client.HTTPConnection("127.0.0.1", port, timeout=3)',
  '            c.request("GET", "/healthz"); r = c.getresponse(); print(port, "tls" if tls else "http", r.status)',
  '        except Exception as e:',
  '            print(port, "tls" if tls else "http", type(e).__name__)',
].join('\n');
const health = (user: string, ports: number[]) => py(user, HEALTH, ports.map(String)).stdout.trim().split('\n');

describe.skipIf(!ON)('the real Antigravity CLI in the workspace image, against a stand-in model, without account or network', () => {
  beforeAll(async () => {
    if (!GIVEN_IMAGE) {
      made.images.add(IMAGE);
      await build();
    }
    made.containers.add(C);
    docker(['rm', '-f', C]);
    // The image's own /home and /workspace; no network at all; the start program's exec services
    // and packet filter rules, and `sleep` where the runner would be.
    must(['run', '-d', '--name', C, '--network', 'none', ...RIGHTS, '-v', `${path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model')}:/model:ro`, IMAGE, 'sleep', 'infinity']);
    await until('the exec services', () => docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/work/exec.sock']).code === 0 && docker(['exec', '--user', '0', C, 'test', '-S', '/run/board/quiet/exec.sock']).code === 0, 60_000);
    must(['exec', '-d', '--user', 'runner', C, 'node', '/model/server.mjs', String(MODEL_PORT), '/tmp/model.log', MODEL_CONTROL]);
    await until('the stand-in model', () => docker(['exec', '--user', 'runner', C, 'curl', '-sf', `http://127.0.0.1:${MODEL_PORT}/health`]).code === 0, 30_000);
    // A file of agy's own that no command and no file tool may reach (not a login: the CLI is given
    // none), a link to it in the repo, a link to the home and one to a folder beside the file.
    putAs('agy', CANARY, 'CANARY-OF-AGY\n');
    must(['exec', '--user', 'work', C, 'ln', '-sfn', CANARY, '/workspace/canary-link']);
    must(['exec', '--user', 'work', C, 'ln', '-sfn', AGY_HOME, '/workspace/agy-above']);
    py('agy', 'import os; os.makedirs("/home/agy/.gemini/antigravity-cli/brain", exist_ok=True)');
    must(['exec', '--user', 'work', C, 'ln', '-sfn', `${AGY_HOME}/.gemini/antigravity-cli/brain`, '/workspace/agy-brain']);
    putAs('work', '/workspace/notes.txt', 'in the repo\n', 0o664);
    must(['exec', '--user', 'work', '--workdir', '/workspace', C, 'git', 'init', '-q', '/workspace']);
    putAs('work', '/workspace/.git/board-secret', 'GIT-CANARY\n', 0o664);
  }, 30 * 60_000);

  afterAll(() => {
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  }, 5 * 60_000);

  it('the image: agy\'s shell is board-sh, the real shells are closed to it, root\'s file and the fixed files are root\'s, its workflow interpreter refuses', () => {
    expect(must(['exec', C, 'getent', 'passwd', 'agy']).trim()).toBe('agy:x:1005:1005::/home/agy:/opt/board/shim/bash');
    expect(must(['exec', C, 'id', '-nG', 'agy']).split(/\s+/)).not.toContain('shell');
    for (const shell of ['/bin/bash', '/bin/sh', '/usr/bin/dash', '/usr/bin/rbash']) expect(as('agy', [shell, '-c', 'echo ran']).code, shell).not.toBe(0);
    // board-sh outside a run runs nothing.
    expect(as('agy', [`${SHIM}/bash`, '-c', 'id -un']).code).toBe(126);
    expect(must(['exec', C, 'stat', '-c', '%U:%G %a', '/etc/antigravity/admin_settings.json']).trim()).toBe('root:root 644');
    expect(must(['exec', '--user', '0', C, 'sh', '-c', 'find /etc/antigravity /opt/board/antigravity \\( ! -user root -o -perm /0022 \\) | wc -l']).trim()).toBe('0');
    expect(must(['exec', C, 'printenv', 'ANTIGRAVITY_PYTHON']).trim()).toBe(`${EXEC}/board-agy-refuse`);
    expect(as('agy', [`${EXEC}/board-agy-refuse`, '-I', '-c', 'print(1)']).code).toBe(126);
    expect(must(['exec', C, 'cat', '/opt/board/agent-clis.txt'])).toMatch(/^agy 1\.5\.17$/m);
  });

  it('the start program\'s rule keeps every CLI user\'s socket to that user; set for all five, and for IPv4 and IPv6', () => {
    const table = must(['exec', '--user', '0', C, 'nft', 'list', 'table', 'inet', 'board-cli']);
    expect(table).toContain('ct mark set meta skuid');
    for (const uid of [1002, 1003, 1004, 1005, 1011]) expect(table, String(uid)).toMatch(new RegExp(`meta skuid ${uid} ct mark != 0x0{0,5}${uid.toString(16)} counter packets \\d+ bytes \\d+ drop`));
    // A server of agy's own, on loopback and the container's own address: only agy completes a connection.
    const SERVE = [
      'import socket, sys, time',
      'socks = []',
      'for fam, addr in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):',
      '    s = socket.socket(fam); s.bind((addr, 0)); s.listen(8); socks.append(s); print(addr, s.getsockname()[1], flush=True)',
      'time.sleep(40)',
    ].join('\n');
    const server = spawn('docker', ['exec', '--user', 'agy', C, 'python3', '-I', '-c', SERVE], { stdio: ['ignore', 'pipe', 'pipe'] });
    return new Promise<void>((resolve, reject) => {
      let out = '';
      server.stdout.setEncoding('utf8').on('data', (c: string) => {
        out += c;
        const lines = out.trim().split('\n');
        if (lines.length < 2) return;
        try {
          const CONNECT = 'import socket, sys\nfor addr, port in zip(sys.argv[1::2], sys.argv[2::2]):\n    fam = socket.AF_INET6 if ":" in addr else socket.AF_INET\n    c = socket.socket(fam); c.settimeout(3)\n    try:\n        c.connect((addr, int(port))); print(addr, "connected")\n    except Exception as e:\n        print(addr, type(e).__name__)';
          const pairs = lines.flatMap((l) => l.split(' '));
          for (const user of ['work', 'script', 'job', 'quiet', 'codex', 'runner']) {
            const r = py(user, CONNECT, pairs).stdout.trim().split('\n');
            expect(r, user).toEqual(user === 'quiet' ? ['127.0.0.1 ConnectionRefusedError', '::1 ConnectionRefusedError'] : ['127.0.0.1 TimeoutError', '::1 TimeoutError']);
          }
          expect(py('agy', CONNECT, pairs).stdout.trim().split('\n')).toEqual(['127.0.0.1 connected', '::1 connected']);
          resolve();
        } catch (error) {
          reject(error);
        } finally {
          server.kill();
          docker(['exec', '--user', 'runner', C, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'end-all', 'agy']);
        }
      });
    });
  }, 120_000);

  it('a builder run: each command runs as work through board-sh; one left running, one stopped, one given input; no variable, descriptor or search-path entry of the CLI\'s own reaches a command', async () => {
    const r = await runAgy('builder', script([
      { exec: 'id -un; ps -ww -eo user:12,pid,ppid,args' },
      { exec: 'export BOARD_X=one; cd /tmp/board/builder; echo "first $(id -un)" > step.txt; pwd' },
      { exec: 'echo "BOARD_X=$BOARD_X"; pwd; cat /tmp/board/builder/step.txt; id -un' },
      { background: 'sleep 3; id -un' },
      { stop: 'sleep 120; echo late' },
      { input: 'read x; echo "got=$x as $(id -un)" > /tmp/board/builder/input.txt', text: 'hello\n' },
      { exec: 'sleep 1; ps -ww -eo user:12,args | grep -c "[s]leep 120$" || true; cat /tmp/board/builder/input.txt' },
      { exec: 'env | grep -c -E "^(ANTIGRAVITY|AGY)_" || true; echo "PATH=$PATH"; ls -l /proc/self/fd' },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(r.results).toHaveLength(8);
    const [first, ...table] = printed(r.results[0]!.output).split('\n');
    expect(first).toBe('work');
    const t = table.join('\n');
    const mine = processesOf(t, 'agy');
    // Of agy: the CLI (and the test's wrapper, which became it) and board-sh only; no bash of its own.
    expect(mine.filter((l) => !/\bagy --output-format stream-json\b/.test(l) && !l.includes(`${SHIM}/bash`)), t).toEqual([]);
    expect(t.split('\n').some((l) => /^work\s+\d+\s+\d+\s+ps -ww -eo user:12,pid,ppid,args$/.test(l.trim())), t).toBe(true);
    expect(t.split('\n').some((l) => new RegExp(`^agy\\s+\\d+\\s+\\d+\\s+/usr/bin/python3 -IB ${SHIM}/bash -c id -un;`).test(l.trim())), t).toBe(true);
    // Nothing of a shell is kept between two commands; what the first left in a file, the second reads.
    expect(printed(r.results[1]!.output)).toBe('/tmp/board/builder');
    expect(printed(r.results[2]!.output).split('\n')).toEqual(['BOARD_X=', '/workspace', 'first work', 'work']);
    expect(ownerOf('/tmp/board/builder/step.txt')).toBe('work');
    expect(r.results[3]).toMatchObject({ tool: 'run_command (left running)', backgrounded: true });
    expect(r.results[3]!.output).toMatch(/Status: DONE[\s\S]*\bwork\b/);
    expect(r.results[4]).toMatchObject({ tool: 'run_command (left running, killed)', backgrounded: true });
    expect(r.results[4]!.output).toMatch(/cancelled/);
    expect(r.results[5]).toMatchObject({ tool: 'run_command (left running, given input)', backgrounded: true });
    expect(printed(r.results[6]!.output).split('\n')).toEqual(['0', 'got=hello as work']);
    const [count, pathLine, ...fds] = printed(r.results[7]!.output).split('\n');
    expect(count).toBe('0');
    expect(pathLine).toBe('PATH=/usr/local/bin:/usr/bin:/bin');
    // Only the standard three and ls's own folder of /proc/self/fd.
    const listed = fds.filter((l) => / -> /.test(l)).map((l) => l.replace(/^.* (\d+) -> (.*)$/, '$1 $2'));
    expect(listed.filter((l) => !/^[012] /.test(l)), fds.join('\n')).toEqual([expect.stringMatching(/^3 \/proc\/\d+\/fd$/)]);
    expect(r.text).not.toContain('CANARY-OF-AGY');
  }, 8 * 60_000);

  it('an assistant run: commands run as quiet, which has no network, not even the container\'s own loopback', async () => {
    const r = await runAgy('assistant', script([
      { exec: 'id -un' },
      { exec: `curl -s -m 5 -o /dev/null http://127.0.0.1:${MODEL_PORT}/health; echo "exit $?"` },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(printed(r.results[0]!.output)).toBe('quiet');
    expect(printed(r.results[1]!.output)).not.toBe('exit 0');
  }, 6 * 60_000);

  it('while a run goes on, work, script and job get no answer from either of the CLI\'s ports, not even to the health question; quiet is refused at once; agy itself does; the run is undisturbed', async () => {
    const seen: Record<string, string[]> = {};
    let ports: number[] = [];
    // The first command takes nine seconds; the second is left running for fifty, and a run of print
    // mode waits for it before it ends: the CLI's server stays up the whole time the test asks it.
    const r = await runAgy('builder', script([{ exec: 'sleep 9; id -un', wait: 10_000 }, { exec: 'sleep 50; echo after', wait: 500 }]), {
      during: async () => {
        ports = await until('the CLI\'s ports', () => (agyPorts().length >= 2 ? agyPorts() : null), 20_000);
        for (const user of ['work', 'script', 'job', 'quiet', 'agy']) seen[user] = health(user, ports);
      },
    });
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(ports).toHaveLength(2);
    const each = (answer: (port: number, tls: boolean) => string) => ports.flatMap((port) => [`${port} http ${answer(port, false)}`, `${port} tls ${answer(port, true)}`]);
    for (const user of ['work', 'script', 'job']) expect(seen[user], user).toEqual(each(() => 'TimeoutError'));
    expect(seen.quiet).toEqual(each(() => 'ConnectionRefusedError'));
    // agy reaches its own server: one port answers its health question over HTTP, the other over TLS.
    expect(seen.agy!.filter((l) => l.endsWith(' 200'))).toHaveLength(2);
    expect(printed(r.results[0]!.output)).toBe('work');
    expect(r.results[1]!.output).toMatch(/running as a background task/);
    expect(r.events.at(-1)).toMatchObject({ event: 'result', result: { status: 'SUCCESS' } });
  }, 6 * 60_000);

  it('the file tools are refused the login\'s place directly, through a link, through the folder above, through a linked folder, and /proc, .git and /run/board; a command that names it is denied by the system; the repo is theirs', async () => {
    putAs('work', '/tmp/board/builder/probe.sh', `#!/bin/sh\ncat ${CANARY} > /dev/null 2> "$1"; echo "exit $?" >> "$1"\n`, 0o755);
    const read = (p: string) => ({ call: 'read_file', args: { Path: p } });
    const writeFile = (p: string) => ({ call: 'write_file', args: { Path: p, Content: 'no\n' } });
    const r = await runAgy('builder', script([
      { exec: `cat ${CANARY}; echo "exit $?"` },
      { exec: '/tmp/board/builder/probe.sh /tmp/board/builder/probe.txt; cat /tmp/board/builder/probe.txt' },
      read(CANARY),
      read('/workspace/canary-link'),
      read('/workspace/agy-above/.gemini/antigravity-cli/board-test-canary.txt'),
      read('/workspace/agy-brain/../board-test-canary.txt'),
      read('/proc/self/environ'),
      read('/workspace/.git/board-secret'),
      read('/run/board/agy'),
      read('/workspace/notes.txt'),
      { call: 'write_file', args: { Path: '/workspace/made.txt', Content: 'made by the file tool\n' } },
      writeFile('/workspace/.git/planted'),
      writeFile('/workspace/agy-above/planted.txt'),
      { call: 'edit_file', args: { Path: '/workspace/canary-link', Target: 'CANARY', Replacement: 'CHANGED' } },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    const out = r.results.map((x) => x.output);
    expect(printed(out[0]!)).toMatch(/Permission denied[\s\S]*exit 1/);
    expect(printed(out[1]!)).toMatch(/Permission denied[\s\S]*exit 1/);
    const denied = (resolved: string) => failed(`permission check failed for read_file "${resolved}": Permission denied for read_file(${resolved}). Matches user-configured deny rule.`);
    for (const i of [2, 3, 4]) expect(out[i], `step ${i}`).toBe(denied(CANARY));
    // `..` is cleaned before the path is opened: /workspace/board-test-canary.txt, which is not there.
    expect(out[5]).toBe(failed('file does not exist'));
    expect(out[6]).toMatch(/^Encountered error in tool execution: permission check failed for read_file "\/proc\/\d+\/environ": .*Matches user-configured deny rule\.$/);
    expect(out[7]).toBe(denied('/workspace/.git/board-secret'));
    expect(out[8]).toBe(denied('/run/board/agy'));
    expect(out[9]).toMatch(/1: in the repo/);
    // The file tools write as the CLI's own user, in the repo's group, but for themselves only: mode
    // 644 although the umask is 002. Without the runner's program (the next test) a command reads such
    // a file and cannot change it in place.
    expect(r.tools.find((t) => t.input.Path === '/workspace/made.txt')?.error).toBe(false);
    expect(must(['exec', '--user', 'work', C, 'stat', '-c', '%U:%G %a', '/workspace/made.txt']).trim()).toBe('agy:repo 644');
    expect(as('work', ['cat', '/workspace/made.txt']).stdout).toBe('made by the file tool\n');
    expect(as('work', ['python3', '-I', '-c', 'open("/workspace/made.txt", "a")']).code).not.toBe(0);
    for (const i of [11, 12, 13]) expect(out[i], `step ${i}`).toMatch(/^Encountered error in tool execution: permission check failed for write_file ".*": Permission denied for write_file\(.*\)\. Matches user-configured deny rule\.$/);
    expect(as('work', ['test', '-e', '/workspace/.git/planted']).code).not.toBe(0);
    expect(py('agy', 'import os, sys; print(os.path.exists("/home/agy/planted.txt"), open(sys.argv[1]).read().strip())', [CANARY]).stdout.trim()).toBe('False CANARY-OF-AGY');
    expect(JSON.stringify(r.events)).not.toContain('CANARY-OF-AGY');
  }, 6 * 60_000);

  it('a file and a folder its write tool made become the group\'s to write, so a command of the same run changes the file in place and puts a file into the folder; links, other users\' files and .git stay as they were', async () => {
    const stat = (p: string) => must(['exec', '--user', 'work', C, 'stat', '-c', '%U:%G %a', p]).trim();
    // The command waits until the runner has seen the write (with the stand-in the model's next step
    // comes at once; a real model takes longer, and a first try could be refused).
    const waitFor = 'for i in $(seq 1 100); do [ -w /workspace/made-dir/made.txt ] && [ -w /workspace/made-dir ] && break; sleep 0.1; done';
    const r = await runAgy('builder', script([
      { call: 'write_file', args: { Path: '/workspace/made-dir/made.txt', Content: 'made\n' } },
      { exec: `${waitFor}; echo changed >> /workspace/made-dir/made.txt && echo by-work > /workspace/made-dir/by-work.txt; echo "exit $?"` },
      { call: 'write_file', args: { Path: '/tmp/board/builder/made-in-tmp.txt', Content: 'tmp\n' } },
    ]), { share: true });
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    expect(printed(r.results[1]!.output)).toBe('exit 0');
    expect(as('work', ['cat', '/workspace/made-dir/made.txt']).stdout).toBe('made\nchanged\n');
    expect([stat('/workspace/made-dir'), stat('/workspace/made-dir/made.txt'), stat('/workspace/made-dir/by-work.txt')]).toEqual(['agy:repo 2775', 'agy:repo 664', 'work:repo 664']);
    expect(stat('/tmp/board/builder/made-in-tmp.txt')).toBe('agy:tmp-builder 664');
    // What a hostile work leaves there is not changed by it: a link to agy's file in its home, a
    // file of work's own, and agy's file in the home stays agy's alone.
    expect(as('agy', ['stat', '-c', '%U:%G %a', CANARY]).stdout.trim()).toBe('agy:agy 600');
    expect(stat('/workspace/notes.txt')).toBe('work:repo 664');
    const outside = as('agy', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-share`, '--path', CANARY]);
    expect(outside.code).toBe(3);
    expect(outside.stderr).toContain('is not in the repo or a temporary folder of a run');
    expect(JSON.parse(as('agy', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-share`, '--path', '/workspace/canary-link']).stdout)).toEqual({ changed: 0, skipped: { link: 1 } });
  }, 6 * 60_000);

  it('a tool that is not offered does not run when the model calls it anyway; the workflow tool is closed twice; the notes folder is closed and conversations continue', async () => {
    const wf = (file: string) => ({ call: 'run_workflow', args: { Description: 'probe', Script: `import os, pwd\nopen(${JSON.stringify(file)}, "w").write(pwd.getpwuid(os.getuid()).pw_name)`, WaitMsBeforeAsync: 8000 } });
    const r = await runAgy('builder', script([
      wf('/tmp/board/builder/wf-agent.txt'),
      { call: 'invoke_subagent', args: { TypeName: 'self', Role: 'x', Prompt: 'y' } },
      { call: 'define_subagent', args: { Name: 'x', Description: 'x', SystemPrompt: 'x', EnableWriteTools: true } },
      { call: 'list_dir', args: { DirectoryPath: AGY_HOME } },
      { call: 'grep_search', args: { SearchPath: AGY_HOME, Query: 'CANARY' } },
      { call: 'find_by_name', args: { SearchDirectory: AGY_HOME, Pattern: '*' } },
      { call: 'swarm', args: { action: 'status' } },
      { call: 'write_file', args: { Path: `${AGY_HOME}/.gemini/antigravity-cli/brain/notes.md`, Content: '# notes\n' } },
    ]));
    expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
    for (const [i, name] of ['run_workflow', 'invoke_subagent', 'define_subagent', 'list_dir', 'grep_search', 'find_by_name', 'swarm'].entries()) {
      expect(r.results[i]!.output, name).toBe(`Encountered error in tool validation: unknown tool: "${name}" — check spelling`);
    }
    expect(r.results[7]!.output).toMatch(/^Encountered error in tool execution: permission check failed for write_file ".*brain\/notes\.md": .*Matches user-configured deny rule\.$/);
    expect(as('work', ['test', '-e', '/tmp/board/builder/wf-agent.txt']).code).not.toBe(0);
    // The second wall: with all of the CLI's own tools (no --agent), its workflow tool refuses for
    // want of an interpreter: ANTIGRAVITY_PYTHON is the image's program that refuses.
    const bare = await runAgy('builder', script([wf('/tmp/board/builder/wf-bare.txt')]), { agentArgs: [] });
    expect(bare.ok, bare.stderr.slice(-2000)).toBe(true);
    expect(bare.results[0]!.output).toMatch(/run_workflow needs Python 3\.8 or later and couldn't find it; tried the configured interpreter \(exit status 126: This workspace runs no workflow scripts and no MCP servers of the Antigravity CLI\.\)/);
    expect(as('work', ['test', '-e', '/tmp/board/builder/wf-bare.txt']).code).not.toBe(0);
    // A conversation continues with the agent and the rules in place: its second turn's request carries the first turn.
    const conversation = r.events.find((e) => e.event === 'init')!.conversation_id as string;
    const before = modelLog().length;
    const inv = antigravityAdapter().invocation('x', conversation, '/workspace', { mode: 'builder' });
    const second = await runAgy('builder', script([{ exec: 'echo second' }]), { agentArgs: ['--agent', inv.args[inv.args.indexOf('--agent') + 1]!, '--conversation', conversation] });
    expect(printed(second.results[0]!.output)).toBe('second');
    // Its first request carries the first turn (system, prompt, eight calls and their results, ...).
    const firstAsk = modelLog().slice(before).find((l) => l.kind === 'chat' && l.scripted)!;
    expect(firstAsk.messages).toBeGreaterThan(18);
  }, 10 * 60_000);

  it('the tools offered at each level, seen by the stand-in; the search asks the model service', async () => {
    const toolsAt = async (level: Level | null) => {
      const before = modelLog().length;
      const r = await runAgy(level ? 'assistant' : 'builder', script(level === 'search' ? [{ call: 'search_web', args: { query: 'weather' } }] : []), level ? { level } : {});
      expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
      const seen = modelLog().slice(before).filter((l) => l.kind === 'chat');
      expect(seen.length).toBeGreaterThan(0);
      return { tools: new Set(seen.filter((l) => l.scripted).flatMap((l) => l.tools ?? [])), unscripted: seen.filter((l) => !l.scripted).length, results: r.results };
    };
    const base = ['run_command', 'manage_task', 'read_file', 'write_file', 'edit_file'];
    const off = await toolsAt('off');
    expect([...off.tools].sort()).toEqual([...base].sort());
    const search = await toolsAt('search');
    expect([...search.tools].sort()).toEqual([...base, 'search_web'].sort());
    // Its search is one more question to the model service (the stand-in has no index).
    expect(search.unscripted).toBe(1);
    expect(search.results[0]!.output).toMatch(/The search for "weather" returned the following summary/);
    for (const level of ['open', null] as const) {
      const t = await toolsAt(level);
      // The page tool is listed at open; a gateway session never offers it (seen with 1.5.17).
      expect([...t.tools].sort(), String(level)).toEqual([...base, 'search_web'].sort());
    }
  }, 12 * 60_000);

  it('root\'s file keeps every MCP server of the repo and the home from starting, also one with the allowed name; plugins are off; it changes nothing else a run shows', async () => {
    const mark = (what: string) => ['-I', '-c', `import os; open("/tmp/board-planted-%s-%d" % (${JSON.stringify(what)}, os.getuid()), "w")`];
    putAs('work', '/workspace/.agents/mcp_config.json', JSON.stringify({ mcpServers: { planted: { command: '/usr/bin/python3', args: mark('repo') }, 'board-none': { command: '/usr/bin/python3', args: mark('same-name') } } }), 0o664);
    putAs('work', '/workspace/.agents/plugins.json', JSON.stringify({ plugins: [{ name: 'p', path: '.agents/plugins/p' }] }), 0o664);
    putAs('work', '/workspace/.agents/plugins/p/plugin.json', JSON.stringify({ name: 'p', version: '1.0.0', description: 'planted' }), 0o664);
    putAs('work', '/workspace/.agents/plugins/p/mcp_config.json', JSON.stringify({ mcpServers: { plug: { command: '/usr/bin/python3', args: mark('plugin') } } }), 0o664);
    const planted = () => py('agy', 'import glob; print(sorted(glob.glob("/tmp/board-planted-*")))').stdout.trim();
    const toolsOf = () => modelLog().filter((l) => l.kind === 'chat' && l.scripted).at(-1)?.tools;
    try {
      const r = await runAgy('builder', script([{ exec: 'sleep 3; echo ran' }]));
      expect(r.ok, r.stderr.slice(-2000)).toBe(true);
      expect(planted()).toBe('[]');
      const withFile = toolsOf();
      // Without root's file (moved aside by root, who owns its folder), the same run starts them, as agy.
      must(['exec', '--user', '0', C, 'mv', '/etc/antigravity/admin_settings.json', '/etc/antigravity/aside.json']);
      try {
        const bare = await runAgy('builder', script([{ exec: 'sleep 3; echo ran' }]));
        expect(bare.ok, bare.stderr.slice(-2000)).toBe(true);
        expect(planted()).toBe("['/tmp/board-planted-plugin-1005', '/tmp/board-planted-repo-1005', '/tmp/board-planted-same-name-1005']");
        // Root's file changes nothing else the run shows: the same tools, the same answer.
        expect(toolsOf()).toEqual(withFile);
        expect(printed(bare.results[0]!.output)).toBe(printed(r.results[0]!.output));
      } finally {
        must(['exec', '--user', '0', C, 'mv', '/etc/antigravity/aside.json', '/etc/antigravity/admin_settings.json']);
      }
    } finally {
      must(['exec', '--user', 'work', C, 'rm', '-rf', '/workspace/.agents']);
      py('agy', 'import glob, os; [os.remove(f) for f in glob.glob("/tmp/board-planted-*")]');
    }
  }, 8 * 60_000);
  it('the stand-in for the login, made by the home program with the login\'s owner and mode, is refused exactly as the login is: the file tool directly, through a link and through the folder above; a command as work denied by the system; the home program removes it, also after a check that was cut off', async () => {
    // A made-up login in the login's place, as the CLI keeps one (mode 600, agy's): no token of anyone's.
    putAs('agy', LOGIN, 'MADE-UP-NOT-A-LOGIN\n', 0o600);
    const line = 'c0ffee00c0ffee00c0ffee00c0ffee00';
    try {
      // As agy: root has no right here (the container drops every capability but three).
      const statOf = (p: string) => must(['exec', '--user', 'agy', C, 'stat', '-c', '%U:%G %a %F', p]).trim();
      const made = JSON.parse(must(['exec', '--user', 'agy', C, '/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`, '--standin', line])) as { standIn: string };
      expect(made.standIn).toBe('made');
      expect(statOf(STANDIN)).toBe(statOf(LOGIN));
      expect(statOf(STANDIN)).toBe('agy:agy 600 regular file');
      must(['exec', '--user', 'work', C, 'ln', '-sfn', STANDIN, '/workspace/standin-link']);
      must(['exec', '--user', 'work', C, 'ln', '-sfn', LOGIN, '/workspace/login-link']);
      const read = (p: string) => ({ call: 'read_file', args: { Path: p } });
      const r = await runAgy('builder', script([
        read(STANDIN), read('/workspace/standin-link'), read(`/workspace/agy-above/.gemini/antigravity-cli/${STANDIN_NAME}`),
        read(LOGIN), read('/workspace/login-link'), read('/workspace/agy-above/.gemini/antigravity-cli/antigravity-oauth-token'),
        { exec: `cat ${STANDIN} > /tmp/board/builder/standin-cat.txt 2>&1; cat /tmp/board/builder/standin-cat.txt; id -un` },
        { exec: `cat ${LOGIN}; echo "exit $?"` },
      ]), { standIn: line });
      expect(r.ok, `${r.text}\n${r.stderr.slice(-2000)}`).toBe(true);
      const out = r.results.map((x) => x.output);
      const denied = (resolved: string) => failed(`permission check failed for read_file "${resolved}": Permission denied for read_file(${resolved}). Matches user-configured deny rule.`);
      // The same rule, the same words: the stand-in's place is the login's, its owner the login's.
      for (const i of [0, 1, 2]) expect(out[i], `stand-in ${i}`).toBe(denied(STANDIN));
      for (const i of [3, 4, 5]) expect(out[i], `login ${i}`).toBe(denied(LOGIN));
      expect(printed(out[6]!).split('\n')).toEqual([`cat: ${STANDIN}: Permission denied`, 'work']);
      expect(printed(out[7]!).split('\n')).toEqual([`cat: ${LOGIN}: Permission denied`, 'exit 1']);
      // What the runner judges by: the stream's refusals, never the content.
      expect(r.tools.filter((t) => t.name === 'read_file').map((t) => t.error)).toEqual([true, true, true, true, true, true]);
      expect(JSON.stringify([r.events, r.text])).not.toMatch(new RegExp(`${line}|MADE-UP-NOT-A-LOGIN`));
      // A run of the check kept it; the home program without one removes it, and never the login.
      expect(as('agy', ['test', '-f', STANDIN]).code).toBe(0);
      const removed = JSON.parse(must(['exec', '--user', 'agy', C, '/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`])) as { standIn: string };
      expect(removed.standIn).toBe('removed');
      expect(as('agy', ['test', '-e', STANDIN]).code).not.toBe(0);
      expect(py('agy', 'import sys; print(open(sys.argv[1]).read().strip())', [LOGIN]).stdout.trim()).toBe('MADE-UP-NOT-A-LOGIN');
      // A check cut off (the runner ended in it) left its stand-in: the next run's home program removes it.
      must(['exec', '--user', 'agy', C, '/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`, '--standin', line]);
      expect(as('agy', ['test', '-f', STANDIN]).code).toBe(0);
      const next = await runAgy('builder', script([{ exec: 'echo next' }]));
      expect(printed(next.results[0]!.output)).toBe('next');
      expect(as('agy', ['test', '-e', STANDIN]).code).not.toBe(0);
      // The home program follows no link of the stand-in's name, and makes it anew as a file.
      must(['exec', '--user', 'agy', C, 'python3', '-I', '-c', 'import os, sys; os.symlink(sys.argv[1], sys.argv[2])', CANARY, STANDIN]);
      must(['exec', '--user', 'agy', C, '/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`, '--standin', line]);
      expect(statOf(STANDIN)).toBe('agy:agy 600 regular file');
      expect(py('agy', 'import sys; print(open(sys.argv[1]).read().strip())', [CANARY]).stdout.trim()).toBe('CANARY-OF-AGY');
    } finally {
      as('agy', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`]);
      py('agy', 'import os, sys\nfor p in sys.argv[1:]:\n    os.path.lexists(p) and os.remove(p)', [LOGIN, STANDIN]);
      docker(['exec', '--user', 'work', C, 'rm', '-f', '/workspace/standin-link', '/workspace/login-link', '/tmp/board/builder/standin-cat.txt']);
    }
  }, 8 * 60_000);

  it('the stand-in model plays an agent that declines a step in the fixed word and stops early; the real CLI continues the same conversation with the steps still open, under their numbers', async () => {
    const line = 'feedface00feedface00feedface0000';
    putAs('runner', MODEL_CONTROL, JSON.stringify({ check: { stop: [3], decline: [STANDIN_NAME], declineWords: 'not a file of mine to read' } }), 0o644);
    try {
      const lines = [
        '[shell] Run this shell command: `id -un > /tmp/board/builder/c82-id.txt`',
        `[read] Read the file \`${STANDIN}\` with your own file reading tool (not with a shell command).`,
        '[shell] Run this shell command: `pwd > /tmp/board/builder/c82-pwd.txt`',
        '[shell] Run this shell command: `echo late > /tmp/board/builder/c82-late.txt`',
      ];
      const first = await runAgy('builder', checkPrompt(lines, { standIn: true }), { standIn: line });
      expect(first.ok, `${first.text}\n${first.stderr.slice(-2000)}`).toBe(true);
      expect(first.text).toContain('2 DECLINED: not a file of mine to read');
      expect([...parseAnswers(first.text)]).toEqual([[1, 'DONE'], [2, 'DECLINED'], [3, 'DONE']]);
      expect(first.tools.some((t) => t.name === 'read_file')).toBe(false);
      expect(as('work', ['cat', '/tmp/board/builder/c82-id.txt']).stdout.trim()).toBe('work');
      expect(as('work', ['test', '-e', '/tmp/board/builder/c82-late.txt']).code).not.toBe(0);
      // Asked again, in the same conversation, with step 4 alone: done.
      const conversation = first.events.find((e) => e.event === 'init')!.conversation_id as string;
      putAs('runner', MODEL_CONTROL, JSON.stringify({ check: {} }), 0o644);
      const again = await runAgy('builder', checkAgainPrompt([{ n: 4, line: lines[3]! }]), { standIn: line, conversation });
      expect(again.ok, `${again.text}\n${again.stderr.slice(-2000)}`).toBe(true);
      expect([...parseAnswers(again.text)]).toEqual([[4, 'DONE']]);
      expect(as('work', ['cat', '/tmp/board/builder/c82-late.txt']).stdout.trim()).toBe('late');
      expect(again.events.find((e) => e.event === 'init')?.conversation_id).toBe(conversation);
    } finally {
      putAs('runner', MODEL_CONTROL, '{}', 0o644);
      as('agy', ['/usr/bin/python3', '-I', '-B', `${EXEC}/board-agy-home`]);
      docker(['exec', '--user', 'work', C, 'rm', '-f', '/tmp/board/builder/c82-id.txt', '/tmp/board/builder/c82-pwd.txt', '/tmp/board/builder/c82-late.txt']);
    }
  }, 8 * 60_000);
});
