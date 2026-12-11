// A pseudo-terminal without a native module: the CLI's sign-in runs in a pseudo-terminal, without a
// browser.
//
// Linux, in the workspace image: `board_exec.py pty` (runner/exec), Python's own pseudo-terminal,
// which starts the CLI directly, without a shell: Claude Code's user may run no real shell, and
// util-linux `script` would run its command with one. It sets a wide window
// and no echo of what the runner writes, and writes nothing to disk.
//
// macOS, for development and tests: BSD `script`, which refuses a socket as stdin (Node's pipes are
// sockets there), so bash feeds it from `cat` through a real pipe, and `stty` sets the window.
//
// A wide window, so that a terminal UI never wraps a long sign-in link across lines. The command and
// its arguments are fixed by the adapter; nothing from a request ever becomes part of this command
// line.

import { execFile } from 'node:child_process';
import { EXEC_SCRIPT, plainSpawn, type ExecChild, type Spawner } from './exec.ts';

const PTY_COLS = 1000;
const PTY_ROWS = 50;

interface PtyExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the terminal could not be started at all. */
  error?: string;
}

interface PtyOptions {
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Between SIGTERM and SIGKILL when stopping. */
  graceMs?: number;
  /** The terminal and the CLI in it run as the CLI's own user. */
  spawn?: Spawner;
  /** Linux: the Python and the board_exec.py of the terminal (default python3 and the runner's own). */
  python?: string;
  script?: string;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: gone already.
  }
}

/**
 * Direct children of a process (the CLI runs in its own session under `script`). Through an exec
 * service there are none here: the client stands for `script`, and the service passes the signals
 * on to every process group below it, the CLI's included.
 */
function childrenOf(pid: number): Promise<number[]> {
  return new Promise((resolve) => {
    execFile('pgrep', ['-P', String(pid)], { timeout: 3000 }, (_error, stdout) => {
      resolve(String(stdout ?? '').split(/\s+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n > 1));
    });
  });
}

export class Pty {
  readonly done: Promise<PtyExit>;
  private readonly child: ExecChild;
  private readonly graceMs: number;
  private exited = false;
  private readonly listeners: Array<(text: string) => void> = [];
  private stopping: Promise<void> | null = null;

  constructor(command: string, args: readonly string[], opts: PtyOptions) {
    this.graceMs = opts.graceMs ?? 2000;
    const setup = `stty cols ${PTY_COLS} rows ${PTY_ROWS} 2>/dev/null`;
    const env = { ...opts.env, SHELL: '/bin/sh' };
    let file: string;
    let argv: string[];
    if (process.platform === 'darwin') {
      file = '/bin/bash';
      argv = ['-c', 'exec script -q /dev/null "$@" < <(exec cat)', 'bash', '/bin/sh', '-c', `${setup}; exec "$0" "$@"`, command, ...args];
    } else {
      file = opts.python ?? 'python3';
      argv = ['-I', opts.script ?? EXEC_SCRIPT, 'pty', String(PTY_COLS), String(PTY_ROWS), '--', command, ...args];
    }
    this.child = (opts.spawn ?? plainSpawn)(file, argv, { cwd: opts.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin?.on('error', () => {});
    const decoder = new TextDecoder('utf-8');
    const deliver = (chunk: Buffer) => {
      const text = decoder.decode(chunk, { stream: true });
      if (text) for (const fn of this.listeners) fn(text);
    };
    this.child.stdout?.on('data', deliver);
    // `script` reports its own failures on stderr; the CLI's output all arrives on stdout.
    let stderr = '';
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-500);
    });
    this.done = new Promise((resolve) => {
      this.child.on('error', (error: Error) => {
        this.exited = true;
        resolve({ code: null, signal: null, error: `could not start a terminal: ${error.message}` });
      });
      this.child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        this.exited = true;
        if (this.child.pid) signalGroup(this.child.pid, 'SIGKILL'); // `cat` on macOS, strays
        resolve({ code, signal, error: code === 1 && /^(script|board-pty):/m.test(stderr) ? 'the terminal failed' : undefined });
      });
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get running(): boolean {
    return !this.exited;
  }

  onData(fn: (text: string) => void): void {
    this.listeners.push(fn);
  }

  /** Types into the terminal, as a person would. */
  write(text: string): void {
    if (!this.exited) this.child.stdin?.write(text);
  }

  /**
   * Stops the CLI and the terminal: SIGTERM to the CLI's process group and to the terminal's, then
   * SIGKILL after the grace period. Closing the terminal also hangs up the CLI's session.
   */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      const pid = this.child.pid;
      if (pid === undefined || this.exited) return;
      const kids = await childrenOf(pid);
      for (const kid of kids) signalGroup(kid, 'SIGTERM');
      signalGroup(pid, 'SIGTERM');
      const timer = setTimeout(() => {
        for (const kid of kids) signalGroup(kid, 'SIGKILL');
        signalGroup(pid, 'SIGKILL');
      }, this.graceMs);
      await this.done;
      clearTimeout(timer);
      // The CLI may outlive the terminal for a moment; it has lost its terminal and gets SIGKILL.
      for (const kid of kids) signalGroup(kid, 'SIGKILL');
    })();
    return this.stopping;
  }

  /** Ends the input; used after the terminal is gone. */
  close(): void {
    this.child.stdin?.end();
  }
}

// ------------------------------------------------------------------------------------ output

/**
 * Text as a person would read it on the screen: links from OSC 8 hyperlinks kept, every other
 * escape sequence removed, carriage returns treated as line ends.
 */
export function screenText(raw: string): string {
  return raw
    .replace(/\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g, (_m, url: string) => (url ? ` ${url} ` : ' '))
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // other OSC
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, (seq) => (/^\x1b\[\d*(?:;\d*)?[Hf]$|^\x1b\[\d*[ABEFG]$/.test(seq) ? '\n' : '')) // CSI; cursor moves split lines
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, '') // DCS, SOS, PM, APC
    .replace(/\x1b[@-Z\\-_]/g, '') // two-character escapes
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** Every https? URL on the screen, in order. */
export function findUrls(screen: string): string[] {
  const urls: string[] = [];
  for (const match of screen.matchAll(/https?:\/\/[^\s"'<>`\\{}|^\x00-\x1f\x7f]+/g)) {
    urls.push(match[0].replace(/[.,;:!?)\]]+$/, ''));
  }
  return urls;
}
