// Who runs as whom, from the runner's side.
//
// In a workspace container every program the runner starts runs as a user of its own: each agent
// CLI as that CLI's user (claude, codex, grok, agy, copilot, opencode), refresh and connect scripts as `script`, jobs
// as `job`, git as `work`, the mail helper as `imap`, a project's command for an assistant run as the
// slot's `projcmd<n>`. The runner cannot switch user itself; it asks the exec service of that user
// (runner/exec/board_exec.py), through a small client that it starts with the program's standard
// input, output and error and that passes them on over the service's socket. That client behaves
// like the program: it exits as the program did, and the signals the runner sends to its process
// group reach every process group of the program. Its process is what the runner signals; the
// program's own process id arrives as `started`.
//
// Without the users (development and tests on one machine) every program runs as the runner
// itself, through a plain spawn; everything else stays the same.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Duplex, Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { AgentName } from './agents/types.ts';
import { IMAGE_HELPER, RepoFiles, type MemoryKept } from './repo-files.ts';

/** The image's users for projects, one per project (project1 to project4). */
type ProjectUser = `project${number}`;
/** The fenced user of each project slot (projcmd1 to projcmd4), whose service starts the command helper alone. */
type CommandUser = `projcmd${number}`;
/** The image's users for the tiles a connector runs, one per tile (home1 to home4). */
type HomeUser = `home${number}`;
export type ExecUser = 'claude' | 'codex' | 'grok' | 'agy' | 'copilot' | 'opencode' | 'work' | 'quiet' | 'script' | 'job' | 'imap' | ProjectUser | CommandUser | HomeUser;
/** The users whose sessions in the workspace's database end with their processes; and every project's user. */
const DB_USERS: ReadonlySet<string> = new Set(['work', 'quiet', 'script', 'job']);
const dbUser = (user: string) => DB_USERS.has(user) || /^project[0-9]+$/.test(user);
export type CliUser = 'claude' | 'codex' | 'grok' | 'agy' | 'copilot' | 'opencode';

/** The Unix user each agent CLI runs as. */
export const AGENT_USER: Readonly<Record<AgentName, CliUser>> = { claude: 'claude', codex: 'codex', grok: 'grok', antigravity: 'agy', copilot: 'copilot', opencode: 'opencode' };
/**
 * The image's program that tells whether the Antigravity CLI's login file
 * holds a login, and removes it on a sign-out, run as agy by its full path.
 */
export const IMAGE_AGY_LOGIN = '/opt/board/runner/exec/board-agy-login';
/**
 * The same for GitHub Copilot CLI: whether its state file (~/.copilot/config.json) holds a
 * login, and its removal on a sign-out, run as copilot by its full path.
 */
export const IMAGE_COPILOT_LOGIN = '/opt/board/runner/exec/board-copilot-login';
/** The user of a short command, by the binary an adapter names (the image's login programs by their full path). */
export const BINARY_USER: Readonly<Record<string, CliUser>> = {
  claude: 'claude', codex: 'codex', grok: 'grok', agy: 'agy', [IMAGE_AGY_LOGIN]: 'agy', copilot: 'copilot', [IMAGE_COPILOT_LOGIN]: 'copilot', opencode: 'opencode',
};

/** runner/exec/board_exec.py, next to src/ and dist/. */
export const EXEC_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'exec', 'board_exec.py');

/**
 * The Python the runner's helpers run with: BOARD_PYTHON where it is set, else `python3` from PATH.
 * `preferSystem`: /usr/bin/python3, where it exists, before PATH's.
 */
export function pythonCommand(preferSystem = false): string {
  return process.env.BOARD_PYTHON ?? (preferSystem && fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3');
}

/** A stream with a descriptor of its own (a pipe of another child) is handed to the program as it is (a kept file's copy). */
type Stdio = 'pipe' | 'ignore' | Readable | Writable;

interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Its own process group (and, through a service, its own session in any case). */
  detached?: boolean;
  stdio: [Stdio, Stdio, Stdio];
}

/** What the runner uses of a started program; a ChildProcess without the users. */
export interface ExecChild {
  /** The process to signal: the program itself, or the client that stands for it. */
  readonly pid: number | undefined;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /** The program's own process id once it runs; null when it never started. */
  readonly started: Promise<number | null>;
  on(event: string, listener: (...args: any[]) => void): this;
  once(event: string, listener: (...args: any[]) => void): this;
}

export type Spawner = (command: string, args: readonly string[], opts: SpawnOptions) => ExecChild;

/** A program started as the runner itself. */
export const plainSpawn: Spawner = (command, args, opts) => {
  const child = spawn(command, [...args], { cwd: opts.cwd, env: opts.env, detached: opts.detached, stdio: opts.stdio }) as ChildProcess & { started: Promise<number | null> };
  child.started = Promise.resolve(child.pid ?? null);
  return child as unknown as ExecChild;
};

/** A program started as `user` through that user's exec service. */
class ServiceChild extends EventEmitter implements ExecChild {
  readonly pid: number | undefined;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly started: Promise<number | null>;

  constructor(setup: { python: string; script: string; dir: string; user: ExecUser; onUnreachable: (user: ExecUser, message: string) => void; answerWaitMs: number }, command: string, args: readonly string[], opts: SpawnOptions) {
    super();
    let resolveStarted!: (pid: number | null) => void;
    this.started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    // The client needs nothing from the runner's environment; the program's goes in the request.
    const helper = spawn(setup.python, ['-I', setup.script, 'ask', ...(setup.dir === '/run/board' ? [] : ['--dir', setup.dir]), setup.user], {
      cwd: '/',
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      detached: opts.detached,
      stdio: [...opts.stdio, 'pipe'],
    });
    this.pid = helper.pid;
    this.stdin = helper.stdin;
    this.stdout = helper.stdout;
    this.stderr = helper.stderr;
    const control = helper.stdio[3] as Duplex | null;
    let spawnError: NodeJS.ErrnoException | null = null;
    let exitArgs: [number | null, NodeJS.Signals | null] | null = null;
    let controlClosed = control === null;
    let exitEmitted = false;
    // The service answers a request at once: the program's id once it runs, or why it does not. The
    // program may then take as long as it takes. A service that gives no answer in time has been
    // stopped (a process of a CLI's user can do that to its service) or hangs, and is taken for gone.
    let answered = false;
    const unanswered = setTimeout(() => {
      if (answered || exitEmitted) return;
      const message = `the ${setup.user} service did not answer within ${setup.answerWaitMs / 1000} seconds`;
      spawnError = Object.assign(new Error(`${command}: ${message}`), { code: 'ESERVICE' });
      helper.kill('SIGKILL');
      setup.onUnreachable(setup.user, message);
    }, setup.answerWaitMs);
    unanswered.unref?.();
    const flushExit = () => {
      if (exitEmitted || !exitArgs || !controlClosed) return;
      exitEmitted = true;
      resolveStarted(null);
      if (spawnError) this.emit('error', spawnError);
      else this.emit('exit', ...exitArgs);
    };
    if (control) {
      let buffer = '';
      control.setEncoding('utf8');
      control.on('data', (chunk: string) => {
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          let msg: { started?: unknown; error?: unknown; message?: unknown };
          try {
            msg = JSON.parse(line) as typeof msg;
          } catch {
            continue;
          }
          if (typeof msg.started === 'number') {
            answered = true;
            resolveStarted(msg.started);
          } else if (typeof msg.error === 'string') {
            answered = true;
            const message = typeof msg.message === 'string' ? msg.message : msg.error;
            spawnError = Object.assign(new Error(`${command}: ${message}`), { code: msg.error });
            if (msg.error === 'ESERVICE') setup.onUnreachable(setup.user, message);
          }
        }
      });
      control.on('error', () => {});
      control.on('close', () => {
        controlClosed = true;
        flushExit();
      });
      control.end(`${JSON.stringify({ argv: [command, ...args], env: opts.env, cwd: opts.cwd })}\n`);
    }
    helper.on('error', (error) => {
      clearTimeout(unanswered);
      resolveStarted(null);
      exitEmitted = true;
      this.emit('error', error);
    });
    helper.on('exit', (code, signal) => {
      clearTimeout(unanswered);
      exitArgs = [code, signal];
      flushExit();
    });
    helper.on('close', (code, signal) => {
      controlClosed = true;
      exitArgs ??= [code, signal];
      flushExit();
      this.emit('close', code, signal);
    });
  }
}

/** The ids of the users programs run as, read from the image's /etc/passwd and /etc/group. */
export interface UserIds {
  runner: number;
  cli: Readonly<Record<CliUser, number>>;
  work: number;
  quiet: number;
  script: number;
  /** The jobs' user (left out where a test builds the ids by hand). */
  job?: number;
  /** The mail helper's user (left out where a test builds the ids by hand). */
  imap?: number;
  /** The projects' users, project1 first (none in an image without them, or in a test's list). */
  projects?: readonly number[];
  /** The users of the tiles a connector runs, home1 first (none in an image without them). */
  homes?: readonly number[];
  repoGroup: number;
  memoryGroup: number;
}

export function readUserIds(passwd = '/etc/passwd', group = '/etc/group'): UserIds {
  const ids = new Map<string, number>();
  for (const line of fs.readFileSync(passwd, 'utf8').split('\n')) {
    const [name, , id] = line.split(':');
    if (name && id) ids.set(name, Number(id));
  }
  const gids = new Map<string, number>();
  for (const line of fs.readFileSync(group, 'utf8').split('\n')) {
    const [name, , id] = line.split(':');
    if (name && id) gids.set(name, Number(id));
  }
  const need = (map: Map<string, number>, name: string, what: string) => {
    const id = map.get(name);
    if (id === undefined || !Number.isInteger(id)) throw new Error(`the ${what} ${name} is missing from this image`);
    return id;
  };
  const user = (name: string) => need(ids, name, 'user');
  return {
    runner: user('runner'),
    cli: { claude: user('claude'), codex: user('codex'), grok: user('grok'), agy: user('agy'), copilot: user('copilot'), opencode: user('opencode') },
    work: user('work'),
    quiet: user('quiet'),
    script: user('script'),
    // The jobs' user: an image always has it, a test's list of users may not.
    job: ids.get('job'),
    // The mail helper's user: an image has it, a test's list of users may not.
    imap: ids.get('imap'),
    // The projects' users: an image without them, or a test's list, has none.
    ...(projectUids(ids).length ? { projects: projectUids(ids) } : {}),
    ...(numbered(ids, 'home').length ? { homes: numbered(ids, 'home') } : {}),
    repoGroup: need(gids, 'repo', 'group'),
    memoryGroup: need(gids, 'memory', 'group'),
  };
}

/** The uids of project1, project2, ... as long as they follow one another. */
function projectUids(ids: Map<string, number>): number[] {
  return numbered(ids, 'project');
}

/** The uids of <stem>1, <stem>2, ... as long as they follow one another. */
function numbered(ids: Map<string, number>, stem: string): number[] {
  const out: number[] = [];
  for (let n = 1; ids.has(`${stem}${n}`); n++) out.push(ids.get(`${stem}${n}`)!);
  return out;
}

/** How the runner starts programs, and what it knows about the users. */
export interface Exec {
  /** The users' ids in a container; null without users. */
  readonly ids: UserIds | null;
  spawner(user: ExecUser): Spawner;
  /**
   * Ends every process of `user` with one signal, sent by that user's service:
   * before and after a run of that kind for work and quiet, after a script for script. Resolves to
   * how many there were; rejects when any is left, and then, but for a project's user, takes the
   * service for gone (its user's processes may have stopped it). Nothing without users.
   */
  endAll(user: 'work' | 'quiet' | 'script' | 'job' | CliUser | ProjectUser | HomeUser): Promise<number>;
  /**
   * The files of memory/ (paths relative to the repo, `memory/...`), changed
   * and read through the repo's helper as quiet, which work cannot be there; without users as the
   * runner. Calls wait while every process of quiet is being ended.
   */
  memoryFiles(repo: string): RepoFiles;
  /**
   * Makes `repo`'s memory/ the runner's folder of the group memory again where it is not (work, the
   * repo's owner, can rename it and put a folder of its own in its place), through the repo's helper
   * started as the runner itself: what it did, or a rejection when it could not. Null without users.
   */
  keepMemory(repo: string): Promise<MemoryKept | null>;
  /**
   * Tells the service of `work` or `quiet` which CLI processes belong to the run whose commands it
   * runs (the builder run's, or the assistant or routine run's); a CLI user's request from any other
   * process is refused. An empty list refuses every one. Nothing without users.
   */
  setRoots(user: 'work' | 'quiet', pids: readonly number[]): Promise<void>;
  /**
   * How many of Codex's environments the service of `user` started for the run
   * it was last told of (setRoots). Null without users, where there is no bridge.
   */
  bridged(user: 'work' | 'quiet'): Promise<number | null>;
  /**
   * Sets a CLI's home before a run, by running the image's program `helper` (a
   * full path) as that CLI's user, through its service. Rejects with the helper's words when it
   * fails. Nothing without users: the CLI then runs as the developer, with their own settings.
   * With `standIn`, the program also makes the stand-in for the CLI's login that
   * "Check" names, holding that line; without it, it removes a stand-in that is there.
   */
  prepareHome(user: CliUser, helper: string, opts?: { standIn?: string }): Promise<void>;
  /**
   * Has `helper` (a writeSharer, by its full path) give the group its right to write what
   * `user`'s file tools wrote: the named absolute paths, or everything (null). Nothing without users.
   */
  shareWrites(user: CliUser, helper: string, paths: readonly string[] | null): Promise<void>;
  /** The working folder of a CLI's checks, sign-ins and sign-outs: that user's home. */
  home(user: CliUser): string;
  /** A kind of run's temporary folder, which its CLI and its command user share; null without users. */
  tmp(kind: 'builder' | 'assistant'): string | null;
  /**
   * The folder of board-sh (as bash, sh and zsh), which a CLI whose commands run apart
   * from its login gets first on its search path and as its shell; null without users.
   */
  readonly shim: string | null;
  /** The git the runner starts: by its full path in a container (the work service starts no other). */
  readonly git: string;
}

/** The image's git: the only program the runner may have `work` start (runner/exec/board_exec.py). */
export const IMAGE_GIT = '/usr/bin/git';
/** Where the image installs board-sh. */
const IMAGE_SHIM = '/opt/board/shim';
/** The image's program that sets Codex's home before a run, as codex. */
export const IMAGE_CODEX_HOME = '/opt/board/runner/exec/board-codex-home';
/** The image's program that sets GitHub Copilot CLI's home before a run, as copilot. */
export const IMAGE_COPILOT_HOME = '/opt/board/runner/exec/board-copilot-home';
/** The image's program that sets the Antigravity CLI's home before a run, as agy. */
export const IMAGE_AGY_HOME = '/opt/board/runner/exec/board-agy-home';
/** The image's program that clears OpenCode's home before a run, as opencode. */
export const IMAGE_OPENCODE_HOME = '/opt/board/runner/exec/board-opencode-home';

/** The image's program that clears Grok Build's home before a run, as grok. */
export const IMAGE_GROK_HOME = '/opt/board/runner/exec/board-grok-home';
/** The image's program that makes what agy's file tools wrote writable for the group, as agy. */
export const IMAGE_AGY_SHARE = '/opt/board/runner/exec/board-agy-share';
/** The image's program that refuses whatever it is asked to run (agy's workflow interpreter). */
export const IMAGE_AGY_REFUSE = '/opt/board/runner/exec/board-agy-refuse';

/** Without users: everything runs as the runner, in the runner's home. */
export function plainExec(home: string): Exec {
  return {
    ids: null,
    spawner: () => plainSpawn,
    endAll: async () => 0,
    memoryFiles: (repo) => new RepoFiles({ root: repo }),
    keepMemory: async () => null,
    setRoots: async () => {},
    bridged: async () => null,
    prepareHome: async () => {},
    shareWrites: async () => {},
    home: () => home,
    tmp: () => null,
    shim: null,
    git: 'git',
  };
}

interface ContainerExecOptions {
  /** /run/board: one folder per user, with the service's socket in it. */
  dir: string;
  ids: UserIds;
  python?: string;
  script?: string;
  /**
   * A service could not be reached, did not answer, or could not end every process of its user: it
   * has died or was stopped, and nothing in the container can start it again.
   */
  onUnreachable?: (user: ExecUser, message: string) => void;
  /**
   * The service of a project's user or command user (keptSlot) could not be reached or did not
   * answer: its keeper starts it again, and meanwhile that project fails.
   */
  onProjectGone?: (slot: number, user: ExecUser, message: string) => void;
  /** board-sh's folder (default the image's). */
  shim?: string;
  /**
   * Ends every session of a user in the workspace's database, after its processes were
   * ended (nothing outlives its run, a statement that still runs included).
   */
  endSessions?: (user: string) => Promise<void>;
  /** How long an end of every process of a user may take (END_ALL_WAIT_MS; tests give less). */
  endAllWaitMs?: number;
  /** How long a service may take to answer a request (ANSWER_WAIT_MS; tests give less). */
  answerWaitMs?: number;
}

/**
 * Calls that may run side by side (track), and a section that waits until none is going and lets
 * none start meanwhile (exclusive): ending every process of a user must not cut off a call of the
 * runner's own as that user.
 */
class Gate {
  private active = 0;
  private gate: Promise<void> | null = null;
  private drained: Array<() => void> = [];

  async track<T>(fn: () => Promise<T>): Promise<T> {
    while (this.gate) await this.gate;
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      if (this.active === 0) for (const resolve of this.drained.splice(0)) resolve();
    }
  }

  async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this.gate) await this.gate;
    let release!: () => void;
    this.gate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      if (this.active > 0) await new Promise<void>((resolve) => this.drained.push(resolve));
      return await fn();
    } finally {
      this.gate = null;
      release();
    }
  }
}

/** How long the runner waits for a service's end of every process of its user (board_exec: 10 s, its client 30 s). */
const END_ALL_WAIT_MS = 35_000;
/**
 * How long the runner waits for a service to answer a request: the program's id, or the answer to a
 * control request. A service's listener answers at once, but for the 10 seconds an end of every
 * process of its user may take, and the 5 in which it reads the runner's request.
 */
const ANSWER_WAIT_MS = 30_000;
/**
 * The slot of a project's user or command user, whose service a keeper starts again when it goes
 * (board-start, RESTARTED); null for every other user. Such a service that is gone, or an end of its
 * user's processes that fails, fails that project, not the workspace. (The services of work, quiet,
 * script and job also run with a keeper's id, which their own processes cannot stop, but nothing
 * starts them again: one of them gone restarts the container.)
 */
export function keptSlot(user: string): number | null {
  const slot = /^(?:project|projcmd)(\d+)$/.exec(user)?.[1];
  return slot === undefined ? null : Number(slot);
}

/** The image's Python, which runs the services' client and the helpers. */
const pythonOf = (opts: ContainerExecOptions) => opts.python ?? '/usr/bin/python3';

export function containerExec(opts: ContainerExecOptions): Exec {
  const quietGate = new Gate();
  // The client checks that root set up every listener under /run/board; it
  // is told another folder only in tests, where the folder's owner must have.
  const dirArgs = opts.dir === '/run/board' ? [] : ['--dir', opts.dir];
  const setup = (user: ExecUser) => {
    const slot = keptSlot(user);
    return {
      python: opts.python ?? '/usr/bin/python3',
      script: opts.script ?? EXEC_SCRIPT,
      dir: opts.dir,
      user,
      onUnreachable: slot === null ? (opts.onUnreachable ?? (() => {})) : (gone: ExecUser, message: string) => opts.onProjectGone?.(slot, gone, message),
      answerWaitMs: opts.answerWaitMs ?? ANSWER_WAIT_MS,
    };
  };
  /**
   * A control request (roots, bridged) is answered by the listener itself, at once; one that gets
   * no answer in time ends its client, fails, and the service is taken for gone.
   */
  const answerWithin = (user: ExecUser, child: ChildProcess, what: string, fail: (error: Error) => void) => {
    const config = setup(user);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      const message = `the ${user} service did not answer within ${config.answerWaitMs / 1000} seconds (${what})`;
      config.onUnreachable(user, message);
      fail(new Error(message));
    }, config.answerWaitMs);
    timer.unref?.();
    child.on('close', () => clearTimeout(timer));
  };
  const spawners = new Map<ExecUser, Spawner>();
  return {
    ids: opts.ids,
    spawner(user) {
      let s = spawners.get(user);
      if (!s) {
        const config = setup(user);
        s = (command, args, spawnOpts) => new ServiceChild(config, command, args, spawnOpts);
        spawners.set(user, s);
      }
      return s;
    },
    endAll(user) {
      const config = setup(user);
      const end = () => new Promise<number>((resolve, reject) => {
        const child = spawn(config.python, ['-I', config.script, 'end-all', ...dirArgs, user], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
        child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
        // Never longer than this (the service gives up after its
        // own 10 seconds, its client after 30): what did not answer by then is said, and the caller goes on.
        const waitMs = opts.endAllWaitMs ?? END_ALL_WAIT_MS;
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`ending the processes of ${user} did not answer within ${waitMs / 1000} seconds`));
        }, waitMs);
        timer.unref?.();
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          let answer: { ended?: unknown; left?: unknown } = {};
          try {
            answer = JSON.parse(out) as typeof answer;
          } catch {
            // no answer: the exit code says why
          }
          if (Number(answer.left) > 0) return reject(new Error(`${Number(answer.left)} processes of ${user} are still there after ending them`));
          if (code !== 0) return reject(new Error(err.trim() || `ending the processes of ${user} failed (exit ${code})`));
          resolve(Number(answer.ended) || 0);
        });
      });
      const all = async () => {
        let ended: number;
        try {
          ended = await end();
        } catch (error) {
          // A service that could not end every process of its user can no longer be trusted to: a
          // process of that user may have stopped the child that sends the end (or, for a CLI's user,
          // the service itself), and what is left of a run, a script or a job would then outlive it.
          // Only a restart of the container ends them now. (For a project's users the project fails
          // instead.)
          if (keptSlot(user) === null) config.onUnreachable(user, `ending every process of ${user} failed: ${error instanceof Error ? error.message : String(error)}`);
          throw error;
        }
        if (opts.endSessions && dbUser(user)) await opts.endSessions(user);
        return ended;
      };
      return user === 'quiet' ? quietGate.exclusive(all) : all();
    },
    memoryFiles(repo) {
      return new RepoFiles({ root: repo, spawner: this.spawner('quiet'), command: IMAGE_HELPER, wrap: (fn) => quietGate.track(fn) });
    },
    keepMemory(repo) {
      // As the runner: the folder's owner, and a member of the groups repo and memory.
      return new RepoFiles({ root: repo, command: IMAGE_HELPER }).keepMemory(opts.ids.memoryGroup);
    },
    setRoots(user, pids) {
      const config = setup(user);
      return new Promise((resolve, reject) => {
        const child = spawn(config.python, ['-I', config.script, 'roots', ...dirArgs, user, ...pids.map(String)], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'pipe'] });
        answerWithin(user, child, 'roots', reject);
        let err = '';
        child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `naming the run's processes to ${user} failed (exit ${code})`))));
      });
    },
    bridged(user) {
      const config = setup(user);
      return new Promise((resolve, reject) => {
        const child = spawn(config.python, ['-I', config.script, 'bridged', ...dirArgs, user], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] });
        answerWithin(user, child, 'bridged', reject);
        let out = '';
        let err = '';
        child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
        child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
        child.on('error', reject);
        child.on('close', (code) => {
          let answer: { bridged?: unknown } = {};
          try {
            answer = JSON.parse(out) as typeof answer;
          } catch {
            // no answer: the exit code says why
          }
          if (code === 0 && typeof answer.bridged === 'number') resolve(answer.bridged);
          else reject(new Error(err.trim() || `asking ${user} about Codex's environment failed (exit ${code})`));
        });
      });
    },
    prepareHome(user, helper, how) {
      return new Promise((resolve, reject) => {
        let err = '';
        const child = this.spawner(user)(pythonOf(opts), ['-I', '-B', helper, ...(how?.standIn ? ['--standin', how.standIn] : [])], { cwd: `/home/${user}`, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'ignore', 'pipe'] });
        child.stderr?.setEncoding('utf8').on('data', (c: string) => (err += c));
        child.on('error', (error: Error) => reject(error));
        child.on('close', (code: number | null) => (code === 0 ? resolve() : reject(new Error(err.trim().slice(0, 500) || `${helper} failed as ${user} (exit ${code})`))));
      });
    },
    shareWrites(user, helper, paths) {
      return new Promise((resolve, reject) => {
        let err = '';
        const args = paths === null ? ['--all'] : paths.flatMap((p) => ['--path', p]);
        const child = this.spawner(user)(pythonOf(opts), ['-I', '-B', helper, ...args], { cwd: `/home/${user}`, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'ignore', 'pipe'] });
        child.stderr?.setEncoding('utf8').on('data', (c: string) => (err += c));
        child.on('error', (error: Error) => reject(error));
        child.on('close', (code: number | null) => (code === 0 ? resolve() : reject(new Error(err.trim().slice(0, 500) || `${helper} failed as ${user} (exit ${code})`))));
      });
    },
    home: (user) => `/home/${user}`,
    tmp: (kind) => `/tmp/board/${kind}`,
    shim: opts.shim ?? IMAGE_SHIM,
    git: IMAGE_GIT,
  };
}
