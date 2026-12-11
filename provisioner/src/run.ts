// Starting programs: always with an argument array, never through a shell, with an environment
// built from scratch here and never the provisioner's own. Output is bounded, and a program that
// does not end in time is ended with its whole process group.

import { spawn } from 'node:child_process';

/** What every program the provisioner starts gets as its environment, and nothing else. */
export interface BaseEnvironment {
  /** The search path, fixed: the image's own folders. */
  PATH: string;
  /** The Docker socket, named so that nothing inherited can point the docker program elsewhere. */
  DOCKER_HOST: string;
  /** An empty, read-only folder, so that no docker configuration (proxies, credential helpers) applies. */
  DOCKER_CONFIG: string;
}

export function baseEnvironment(base: BaseEnvironment, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: base.PATH,
    HOME: '/tmp',
    TMPDIR: '/tmp',
    LANG: 'C.UTF-8',
    DOCKER_HOST: base.DOCKER_HOST,
    DOCKER_CONFIG: base.DOCKER_CONFIG,
    ...extra,
  };
}

interface RunOptions {
  env: Record<string, string>;
  /** Written to standard input, which is then closed. Never an argument, never an environment variable. */
  input?: string;
  timeoutMs: number;
  /** The most bytes of each output kept; the end is kept, which is where a failure is told. */
  maxOutput?: number;
  /** Called for every complete line of standard output, cut to 4096 characters. */
  onLine?: (line: string) => void;
}

export interface RunResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The program could not be started at all. */
  error?: string;
}

const LINE_LIMIT = 4096;

function keepEnd(current: string, chunk: string, max: number): string {
  const next = current + chunk;
  return next.length > max ? next.slice(next.length - max) : next;
}

export function runProgram(program: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const max = opts.maxOutput ?? 1024 * 1024;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let partial = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(program, [...args], {
      env: opts.env,
      cwd: '/',
      stdio: ['pipe', 'pipe', 'pipe'],
      // A group of its own, so that a time limit ends what it started too.
      detached: true,
      shell: false,
      windowsHide: true,
    });
    const end = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killer);
      resolve(result);
    };
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        /* gone already */
      }
    };
    let killer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup('SIGTERM');
      killer = setTimeout(() => signalGroup('SIGKILL'), 10_000);
    }, opts.timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout = keepEnd(stdout, chunk, max);
      if (!opts.onLine) return;
      partial += chunk;
      let index: number;
      while ((index = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, index);
        partial = partial.slice(index + 1);
        opts.onLine(line.slice(0, LINE_LIMIT));
      }
      if (partial.length > LINE_LIMIT) partial = partial.slice(0, LINE_LIMIT);
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = keepEnd(stderr, chunk, max);
    });
    child.on('error', (error) => end({ code: null, signal: null, stdout, stderr, timedOut, error: error.message }));
    child.on('close', (code, signal) => {
      if (partial && opts.onLine) opts.onLine(partial.slice(0, LINE_LIMIT));
      end({ code, signal, stdout, stderr, timedOut });
    });
    // A program that does not read its input must not fail the write.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}
