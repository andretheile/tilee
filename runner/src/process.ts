// Starts a refresh script in its own process group, so that the time limit and shutdown stop the
// script together with everything it started. In a workspace container it runs as the user
// `script`, through that user's exec service, and never with a token in its
// environment: bin/board reaches the hub through the runner's socket.

import { plainSpawn, type ExecChild, type ExecUser, type Spawner } from './exec.ts';
import type { ScriptSpec } from './manifest.ts';

export interface ScriptExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The end of the script's error output. */
  stderr: string;
  /** Set when the script could not be started at all. */
  error?: string;
}

export interface ScriptHandle {
  done: Promise<ScriptExit>;
  /** Asks the whole process group to stop, and forces it after a grace period. */
  kill(): void;
  /** The script's own process id, which leads its session, once it runs. */
  started?: Promise<number | null>;
}

/** Starts a script; `extraEnv` (its secrets) is added to the launcher's environment. */
export type Launch = (spec: ScriptSpec, extraEnv?: Readonly<Record<string, string>>) => ScriptHandle;

const STDERR_KEEP = 4096;

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: the group is already gone.
  }
}

/** An environment without the tokens: no script ever gets one. */
export function withoutTokens(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  delete out.BOARD_TOKEN;
  return out;
}

/**
 * `spawnerOf`: the script of a widget that names a project runs as that
 * project's user (`spec.user`), through that user's service; every other as `script` (`spawner`).
 */
export function createLauncher(env: NodeJS.ProcessEnv, graceMs = 3000, spawner: Spawner = plainSpawn, spawnerOf?: (user: ExecUser) => Spawner): Launch {
  const base = withoutTokens(env);
  return (spec, extraEnv) => {
    const spawn = spec.user && spawnerOf ? spawnerOf(spec.user) : spawner;
    let stderr = '';
    let pid: number | undefined;
    let exited = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveStarted!: (pid: number | null) => void;
    const started = new Promise<number | null>((resolve) => {
      resolveStarted = resolve;
    });

    const done = new Promise<ScriptExit>((resolve) => {
      let child: ExecChild;
      try {
        child = spawn(spec.script, spec.args, { cwd: spec.cwd, env: extraEnv ? withoutTokens({ ...base, ...extraEnv }) : base, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        resolveStarted(null);
        resolve({ code: null, signal: null, stderr: '', error: (error as Error).message });
        return;
      }
      pid = child.pid;
      void child.started.then(resolveStarted);
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_KEEP);
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        exited = true;
        const reason =
          error.code === 'EACCES' ? 'the script is not executable (chmod +x)'
          : error.code === 'ENOENT' ? 'the script or its interpreter (#! line) was not found'
          : error.code === 'ENOEXEC' ? 'the script has no #! line'
          : error.message;
        resolve({ code: null, signal: null, stderr, error: reason });
      });
      child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        exited = true;
        if (forceTimer) clearTimeout(forceTimer);
        // Anything the script left running in its group goes with it.
        if (child.pid) signalGroup(child.pid, 'SIGKILL');
        // Collect what is still in the pipe, but do not wait for a stray holder of it.
        const finish = () => resolve({ code, signal, stderr });
        const wait = setTimeout(finish, 200);
        child.stderr?.once('close', () => {
          clearTimeout(wait);
          finish();
        });
      });
    });

    return {
      done,
      started,
      kill() {
        if (pid === undefined || exited) return;
        const group = pid;
        signalGroup(group, 'SIGTERM');
        forceTimer ??= setTimeout(() => signalGroup(group, 'SIGKILL'), graceMs);
      },
    };
  };
}

/**
 * Refresh and connect scripts run one after the other, as the one user
 * `script`. This is the one turn they share. Whoever holds it gives it back when its script has
 * ended; only then is every process of `script` ended (`settle`), and only after that does
 * the next one get the turn. So no script can read another one's environment, its secrets or its
 * file for new secrets, and no refresh can end a connect script that the user is in the middle of:
 * ending the processes of `script` happens only between two holders.
 *
 * A connect script asks with `urgent`: it goes before the refresh scripts that wait (never before
 * the one that runs). The user is waiting on the page with a code from the service in hand, for at
 * most 10 minutes; a refresh runs again at its next interval anyway.
 */
export class ScriptSlot {
  private readonly settle: () => Promise<unknown>;
  private busy = false;
  private readonly urgent: Array<() => void> = [];
  private readonly normal: Array<() => void> = [];

  constructor(settle: () => Promise<unknown>) {
    this.settle = settle;
  }

  /** Resolves with the turn, as the function that gives it back (once; a second call does nothing). */
  acquire(urgent = false): Promise<() => Promise<void>> {
    return new Promise((resolve) => {
      const grant = () => {
        this.busy = true;
        let given = false;
        resolve(async () => {
          if (given) return;
          given = true;
          try {
            await this.settle();
          } catch {
            // What is left is the next script's to find; the turn moves on all the same.
          }
          this.busy = false;
          (this.urgent.shift() ?? this.normal.shift())?.();
        });
      };
      if (!this.busy && !this.urgent.length && !this.normal.length) grant();
      else (urgent ? this.urgent : this.normal).push(grant);
    });
  }
}

/** Refresh scripts in the turn of `script` (ScriptSlot): one after the other, behind a connect that waits. */
export function oneAtATime(launch: Launch, slotOrSettle: ScriptSlot | (() => Promise<unknown>)): Launch {
  const slot = slotOrSettle instanceof ScriptSlot ? slotOrSettle : new ScriptSlot(slotOrSettle);
  return (spec, extraEnv) => {
    let inner: ScriptHandle | null = null;
    let killed = false;
    let resolveStarted!: (pid: number | null) => void;
    const started = new Promise<number | null>((resolve) => {
      resolveStarted = resolve;
    });
    const done = slot.acquire(false).then(async (giveBack): Promise<ScriptExit> => {
      try {
        if (killed) {
          resolveStarted(null);
          return { code: null, signal: 'SIGTERM', stderr: '', error: 'stopped before it started' };
        }
        inner = launch(spec, extraEnv);
        void (inner.started ?? Promise.resolve(null)).then(resolveStarted);
        return await inner.done;
      } finally {
        void giveBack();
      }
    });
    return {
      done,
      started,
      kill() {
        killed = true;
        inner?.kill();
      },
    };
  };
}
