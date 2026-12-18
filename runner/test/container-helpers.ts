// What the runner's container tests share: Docker called from the test, the workspace image built
// for a test, one workspace container with the stand-in model (fixtures/stand-in-model) on its
// loopback, a real agent CLI started in it as the runner starts it, and the clean-up. Each test file
// names its own Docker objects with its own prefix and keeps them in its own `made`, so one file's
// clean-up never touches another's.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { RUNNER_DIR } from './helpers.ts';

export const ON = process.env.BOARD_CONTAINER_TEST === '1';
export const ROOT = path.resolve(RUNNER_DIR, '..');
/** The rights a workspace container starts with, as the provisioner gives them. */
export const RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges:true'];
/** The rights of board-prep's short-lived container. */
export const PREP_RIGHTS = ['--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER', '--cap-add', 'FSETID', '--security-opt', 'no-new-privileges:true', '--user', '0', '--network', 'none'];
export const MODEL_PORT = 8899;
export const SHIM = '/opt/board/shim';
export const EXEC = '/opt/board/runner/exec';
const STAND_IN_MODEL = path.join(RUNNER_DIR, 'test', 'fixtures', 'stand-in-model');
/** The agent CLIs the workspace image may carry, each behind a WITH_<name> build argument. */
const CLIS = ['CLAUDE', 'CODEX', 'GROK', 'ANTIGRAVITY', 'COPILOT', 'OPENCODE'];

export interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  /** When it did not return in time: what was still alive in its container (also at the end of stderr). */
  alive?: string;
}
export type DockerOpts = { input?: string; timeoutMs?: number };
export type Docker = (args: string[], opts?: DockerOpts) => Run;

export function docker(args: string[], opts: DockerOpts = {}): Run {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

/** A docker call that throws when it fails; `said` is the part of its output the error carries. */
export function makeMust(run: Docker = docker, said: (r: Run) => string = (r) => (r.stderr || r.stdout).slice(-2000)) {
  return (args: string[], opts: DockerOpts = {}): string => {
    const r = run(args, opts);
    if (r.code !== 0) throw new Error(`docker ${args.slice(0, 6).join(' ')} failed (${r.code}): ${said(r)}`);
    return r.stdout;
  };
}
export const must = makeMust();

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A wait for a check to hold, looked at every `everyMs`; `explain` adds what a timeout should show. */
export function makeUntil(o: { everyMs?: number; timeoutMs?: number; explain?: () => string } = {}) {
  const every = o.everyMs ?? 250;
  return async <T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = o.timeoutMs ?? 30_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}${o.explain ? `\n${o.explain()}` : ''}`);
      await sleep(every);
    }
  };
}
export const until = makeUntil();

/** A long docker build, with its output kept only for a failure; `timeoutMs` ends it with SIGKILL. */
export function dockerBuild(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['build', '-q', ...args], { stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout?.on('data', (c) => (out += c));
    child.stderr?.on('data', (c) => (out += c));
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    const timer = opts.timeoutMs === undefined ? null : setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`docker build failed: ${out.slice(-3000)}`));
    });
  });
}

/**
 * The workspace image of this tree as `image`. `only` names the agent CLIs it carries (the others'
 * downloads are not needed then); without it, the Dockerfile's own choice.
 */
export function buildWorkspace(image: string, opts: { only?: readonly string[]; timeoutMs?: number } = {}): Promise<void> {
  const args = opts.only ? CLIS.flatMap((cli) => ['--build-arg', `WITH_${cli}=${opts.only!.includes(cli) ? 1 : 0}`]) : [];
  return dockerBuild(['-f', path.join(ROOT, 'docker', 'workspace.Dockerfile'), ...args, '-t', image, ROOT], { timeoutMs: opts.timeoutMs });
}

/** The Docker objects a test file made, all named with its own prefix. */
export interface Made {
  containers: Iterable<string>;
  volumes?: Iterable<string>;
  networks?: Iterable<string>;
  images: Iterable<string>;
}

/** Removes what a test file made: containers first, then volumes, networks and images. */
export function removeMade(made: Made, run: Docker = docker): void {
  for (const c of made.containers) run(['rm', '-f', c]);
  for (const v of made.volumes ?? []) run(['volume', 'rm', '-f', v]);
  for (const n of made.networks ?? []) run(['network', 'rm', n]);
  for (const i of made.images) run(['image', 'rm', '-f', i]);
}

/** The helpers of one container: commands as a user, files written and looked at as users. */
export function inContainer(c: string, o: { seeing?: readonly string[] } = {}) {
  const as = (user: string, cmd: readonly string[], opts: { input?: string; cwd?: string; env?: Record<string, string> } = {}): Run => {
    const root = user === 'root' || user === '0';
    return docker(['exec', '-i', '--user', user, '--workdir', opts.cwd ?? (root ? '/' : `/home/${user}`), '-e', `HOME=${root ? '/root' : `/home/${user}`}`, ...Object.entries(opts.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]), c, ...cmd], { input: opts.input });
  };
  /** Python as `user`, without a shell (an agent CLI's user may run none). */
  const py = (user: string, code: string, args: readonly string[] = [], opts: { input?: string } = {}): Run => as(user, ['python3', '-I', '-c', code, ...args], opts);
  /** Writes a file as `user` without a shell. */
  const putAs = (user: string, file: string, text: string, mode = 0o600): void => {
    const r = py(user, 'import os, sys; f = sys.argv[1]; os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(sys.stdin.read()); os.chmod(f, int(sys.argv[2], 8))', [file, mode.toString(8)], { input: text });
    if (r.code !== 0) throw new Error(`writing ${file} as ${user}: ${r.stderr}`);
  };
  /** Whether a file is there, looked at as each of `seeing`; one that sees it is enough. */
  const exists = (file: string) => (o.seeing ?? []).some((user) => docker(['exec', '--user', user, c, 'test', '-e', file]).code === 0);
  const removeAs = (user: string, file: string) => py(user, 'import shutil, os, sys; p = sys.argv[1]; shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else (os.path.lexists(p) and os.remove(p))', [file]);
  const ownerOf = (file: string) => must(['exec', '--user', 'work', c, 'stat', '-c', '%U', file]).trim();
  /** What the stand-in model was asked, one line of its log per request. */
  const modelLog = <T = { kind: string; tools?: string[]; scripted?: boolean }>(): T[] => must(['exec', '--user', 'runner', c, 'cat', '/tmp/model.log']).split('\n').filter(Boolean).map((l) => JSON.parse(l) as T);
  return { as, py, putAs, exists, removeAs, ownerOf, modelLog };
}

/**
 * The workspace image as container `c`: its own /home and /workspace, no network at all, the start
 * program's exec services and packet filter rules, `sleep` where the runner would be, and the
 * stand-in model on its loopback. `control` is the file the model reads what it plays from (written
 * first when `text` is given); `env` is the model's environment.
 */
export async function startStandInWorkspace(c: string, image: string, o: { control?: { file: string; text?: string }; env?: Record<string, string> } = {}): Promise<void> {
  docker(['rm', '-f', c]);
  must(['run', '-d', '--name', c, '--network', 'none', ...RIGHTS, '-v', `${STAND_IN_MODEL}:/model:ro`, image, 'sleep', 'infinity']);
  await until('the exec services', () => docker(['exec', '--user', '0', c, 'test', '-S', '/run/board/work/exec.sock']).code === 0 && docker(['exec', '--user', '0', c, 'test', '-S', '/run/board/quiet/exec.sock']).code === 0, 60_000);
  if (o.control?.text !== undefined) inContainer(c).putAs('runner', o.control.file, o.control.text, 0o644);
  const env = Object.entries(o.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  must(['exec', '-d', '--user', 'runner', ...env, c, 'node', '/model/server.mjs', String(MODEL_PORT), '/tmp/model.log', ...(o.control ? [o.control.file] : [])]);
  await until('the stand-in model', () => docker(['exec', '--user', 'runner', c, 'curl', '-sf', `http://127.0.0.1:${MODEL_PORT}/health`]).code === 0, 30_000);
}

export type Mode = 'builder' | 'assistant';
/** The command user whose service runs a kind of run's commands. */
export const USER_OF: Record<Mode, string> = { builder: 'work', assistant: 'quiet' };
export const OTHER: Record<Mode, Mode> = { builder: 'assistant', assistant: 'builder' };

/**
 * One run of a real CLI in container `c`, as the runner starts it: as `user` in /workspace with
 * `env`. With `go`, the CLI is held by a small wrapper until that file is there (with `umask`, the
 * wrapper sets umask 002 first, as the exec service gives it); without, it is found by `find`. Its
 * process is named to `service` (the command user's service) before it may go on, so that every
 * command it starts belongs to the run; then `stdin` is given, the hold let go, and `during` runs
 * after its wait. It has 240 s; the naming and the go file go at the end.
 */
export async function runCli(c: string, o: {
  user: string;
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  service: string;
  go?: string;
  umask?: boolean;
  find?: string;
  stdin?: string;
  onStdout?: (chunk: string) => void;
  during?: { afterMs: number; run: (pid: string) => void | Promise<void> };
  atEnd?: () => Promise<void>;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const envArgs = Object.entries(o.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const wrapper = `import os, sys, time\nwhile not os.path.exists(sys.argv[1]): time.sleep(0.05)\n${o.umask ? 'os.umask(0o002)\n' : ''}os.execvp(sys.argv[2], sys.argv[2:])`;
  const cmd = o.go ? ['python3', '-I', '-c', wrapper, o.go, o.command, ...o.args] : [o.command, ...o.args];
  const child = spawn('docker', ['exec', '-i', '--user', o.user, '--workdir', '/workspace', ...envArgs, c, ...cmd], { stdio: [o.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
    o.onStdout?.(chunk);
  });
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  let ended: number | null | undefined;
  const closed = new Promise<number | null>((resolve) => child.on('close', (code) => resolve((ended = code))));
  const find = o.go ? `^python3 -I -c import os, sys, time.* ${o.go} ` : o.find!;
  try {
    const pid = await until('the CLI process', () => {
      if (ended !== undefined) throw new Error(`the CLI ended at once (${ended}): ${stderr.slice(-2000)} ${stdout.slice(-1000)}`);
      // One run at a time: the oldest process of the user that matches.
      const r = docker(['exec', '--user', '0', c, 'pgrep', '-u', o.user, '-o', '-f', find]);
      return r.code === 0 && r.stdout.trim();
    });
    must(['exec', '--user', 'runner', c, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', o.service, pid]);
    if (o.stdin !== undefined) child.stdin!.end(o.stdin);
    if (o.go) inContainer(c).putAs('runner', o.go, 'go', 0o644);
    if (o.during) {
      await sleep(o.during.afterMs);
      await o.during.run(pid);
    }
    const code = await Promise.race([closed, sleep(240_000).then(() => 'timeout' as const)]);
    if (code === 'timeout') {
      child.kill('SIGKILL');
      throw new Error(`the CLI did not end within 240 s: ${stderr.slice(-2000)}`);
    }
    await o.atEnd?.();
    return { stdout, stderr, code };
  } finally {
    child.kill();
    docker(['exec', '--user', 'runner', c, '/usr/bin/python3', '-I', `${EXEC}/board_exec.py`, 'roots', o.service]);
    if (o.go) docker(['exec', '--user', 'runner', c, 'python3', '-I', '-c', 'import os, sys; os.path.exists(sys.argv[1]) and os.remove(sys.argv[1])', o.go]);
  }
}

/** Feeds each line of a CLI's output to its parser and returns the lines that are JSON. */
export function readEvents(stdout: string, parser: { feed(line: string): void }): Array<Record<string, any>> {
  const events: Array<Record<string, any>> = [];
  for (const line of stdout.split('\n').filter(Boolean)) {
    parser.feed(line);
    try {
      events.push(JSON.parse(line));
    } catch {
      /* not a JSON line */
    }
  }
  return events;
}

/** The stand-in model's answer in a run's text: what each step's tool returned. */
export const standInResults = (text: string): any[] => {
  const m = /STAND-IN-RESULT: (.*)$/m.exec(text);
  return m ? JSON.parse(m[1]!) : [];
};

/** A prompt the stand-in model plays step by step. */
export const script = (steps: unknown[]) => `Do the steps.\nSTAND-IN-SCRIPT: ${JSON.stringify(steps)}`;

/**
 * The processes of `user` in a table of `ps -ww -o user:12,pid,ppid,args -u <users>`, without the exec services
 * and the ps itself. `-ww`: a command may run on a pseudo-terminal, where ps cuts every line to the terminal's width
 * (80 columns on the test machine), and the services' names with it. `-u`: only the users a case is about, all of
 * whose processes it lists; the whole table (the exec services of every user, two for each project and command
 * user) would outgrow the 4000 characters the stand-in model keeps of an output.
 */
export const processesOf = (table: string, user: string) => table.split('\n').filter((l) => l.trim().split(/\s+/)[0] === user && !l.includes('board-start') && !/\bps (-ww )?-e?o\b/.test(l));
