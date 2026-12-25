// Starts a refresh script in its own process group, so that the time limit and shutdown stop the
// script together with everything it started. In a workspace container it runs as the user
// `script`, through that user's exec service, and never with a token in its
// environment: bin/board reaches the hub through the runner's socket.

import { plainSpawn, type ExecChild, type ExecUser, type Spawner } from './exec.ts';
import type { ScriptSpec } from './manifest.ts';
import { SECRET_VALUE_MAX_BYTES } from '@tilee/rules/secret-names';
import { SCRIPT_OUTPUT_MAX } from '@tilee/rules/tile-script';

export interface ScriptExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The end of the script's error output. */
  stderr: string;
  /** The end of what it printed, of a script whose tile shows that (`spec.output`). */
  stdout?: string;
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
/** Characters kept of what a script printed: more than its tile shows, so that a secret's value cut in half at the start is never shown. */
const STDOUT_KEEP = SCRIPT_OUTPUT_MAX + SECRET_VALUE_MAX_BYTES;

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: the group is already gone.
  }
}

/**
 * The variable that lets the test suite start a runner without separate users.
 * Only tests set it; the image's start program, compose.workspace.yaml and every command the page or
 * the docs show never do.
 */
export const UNSEPARATED_FOR_TESTS = 'BOARD_UNSEPARATED_FOR_TESTS';

/**
 * What the start program gives the runner, and the runner's own settings: no process the runner
 * starts (a script, a job, an agent's CLI) gets any of them, in a workspace and in a connector alike.
 */
const RUNNER_KEYS: readonly string[] = [
  // The token and the file it is in: bin/board reaches the hub through the runner's socket.
  'BOARD_TOKEN',
  'BOARD_TOKEN_FILE',
  // The runner's own folder, the descriptors the start program hands it (the page's socket, the
  // database's supervisor) and whether it runs as a connector.
  'BOARD_EXEC_DIR',
  'BOARD_FRONT_FD',
  'BOARD_DB_FD',
  'BOARD_ROLE',
  // What the runner checks and keeps itself: the file space's state, the allowance, the one host
  // the token may go to over plain http.
  'BOARD_FILES_STATE',
  'BOARD_ALLOWANCE',
  'BOARD_HUB_PLAIN_HTTP_HOST',
  // Settings of the test suite: a runner without separate users, a stand-in git host for projects,
  UNSEPARATED_FOR_TESTS,
  'BOARD_PROJECTS_TEST_HOSTS',
  'BOARD_PROJECTS_TEST_CA',
  'BOARD_PROJECTS_TEST_PYPI',
  // and a stand-in mail server.
  'BOARD_MAIL_TEST_HOSTS',
  'BOARD_MAIL_TEST_CA',
];

/**
 * An environment without RUNNER_KEYS. With `token`, also without any variable whose value is the
 * token, whatever its name: an agent's CLI gets this, so that a token copied into another variable
 * still does not reach it.
 */
export function withoutRunnerKeys(env: NodeJS.ProcessEnv, token?: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) if (!RUNNER_KEYS.includes(key) && (token === undefined || value !== token)) out[key] = value;
  return out;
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
    let stdout = '';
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
        child = spawn(spec.script, spec.args, { cwd: spec.cwd, env: extraEnv ? withoutTokens({ ...base, ...extraEnv }) : base, detached: true, stdio: ['ignore', spec.output ? 'pipe' : 'ignore', 'pipe'] });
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
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdout = (stdout + chunk).slice(-STDOUT_KEEP);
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
        // Collect what is still in the pipes, but do not wait for a stray holder of one.
        const finish = () => resolve({ code, signal, stderr, ...(spec.output ? { stdout } : {}) });
        const wait = setTimeout(finish, 200);
        const open = [child.stderr, child.stdout].filter((pipe) => pipe !== null && !pipe.closed);
        let closed = 0;
        for (const pipe of open) {
          pipe!.once('close', () => {
            if (++closed < open.length) return;
            clearTimeout(wait);
            finish();
          });
        }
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
 *
 * A settle that fails leaves processes of `script` that could read the next script's environment and
 * secrets: the turn then goes to nobody any more. Whoever waits for it, and whoever asks later, is
 * refused; the workspace restarts (Exec.endAll takes the service for gone).
 */
export class ScriptSlot {
  private readonly settle: () => Promise<unknown>;
  private busy = false;
  private failed: Error | null = null;
  private readonly urgent: Array<() => void> = [];
  private readonly normal: Array<() => void> = [];

  constructor(settle: () => Promise<unknown>) {
    this.settle = settle;
  }

  /**
   * Resolves with the turn, as the function that gives it back (once; a second call does nothing).
   * Rejects once a settle has failed.
   */
  acquire(urgent = false): Promise<() => Promise<void>> {
    return new Promise((resolve, reject) => {
      const grant = () => {
        if (this.failed) return reject(this.failed);
        this.busy = true;
        let given = false;
        resolve(async () => {
          if (given) return;
          given = true;
          try {
            await this.settle();
          } catch (error) {
            this.failed = new Error(`not every process of script could be ended (${error instanceof Error ? error.message : String(error)}); the workspace restarts`);
          }
          this.busy = false;
          if (this.failed) for (const waiting of this.urgent.splice(0).concat(this.normal.splice(0))) waiting();
          else (this.urgent.shift() ?? this.normal.shift())?.();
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
    }, (error: unknown): ScriptExit => {
      // No turn after a settle that failed: the script does not start.
      resolveStarted(null);
      return { code: null, signal: null, stderr: '', error: error instanceof Error ? error.message : String(error) };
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
