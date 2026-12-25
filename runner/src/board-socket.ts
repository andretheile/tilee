// The runner's socket for bin/board. No token ever leaves the runner: a run's
// commands and a refresh or connect script call bin/board, which talks to this socket instead of
// the hub, and the runner decides by the peer of the connection with which rights the request goes
// on to the hub:
//
//   - a process that descends from the CLI process of a run that is going (a CLI's own user, as long
//     as its commands run as that user), and `work` (the builder run) or `quiet` (the assistant or
//     routine run) once they run an agent's commands: that run's token, for the paths its kind of
//     run may use (rules/run-paths.ts, the hub's own list) and nothing else;
//   - a process in the session that the script service started for a script, or the job service for
//     a job: the workspace token, for that widget's own data and its lines in Today, nothing else;
//   - anything else is refused.
//
// One path the runner answers itself, for every caller it can place: GET /runner/usage, the
// workspace's use of its allowance, which `bin/board files` shows. And one for a
// builder run only: POST /runner/offers/<widget>/check, which reads the prepared copy
// in offers/<widget>/ itself, so that the value of a secret never leaves the workspace, and asks the
// hub to judge it with that run's token. And one for a refresh script or a job only: POST
// /runner/routine-run, which asks the hub, with the workspace token, for a run of the
// routine of the widget whose script or job the caller belongs to, naming that widget itself. And
// one for a refresh script only: POST /runner/window-end, which ends the refresh window of the
// script's own widget for the day (scheduler.ts), also at a connector. And
// two for the kept originals: POST /runner/files/keep for a script or a job (the copy is read as the caller's
// own user, never the runner's), GET /runner/files/kept for every caller it can place (a page of the
// list of kept originals, from their ledger). And two for mail (mail.ts): POST /runner/mail for the
// commands of an assistant or routine run at a web level that opens no page, GET
// /runner/connections for every run, what is connected and whether that run may read it. And one for a
// run of either kind: POST /runner/intake, which has a tile's own script read a file of the file space,
// fenced and without AI, and proposes what it read (intake.ts).
//
// Node cannot ask a socket who is at its other end, so a small front (board_exec.py front, as the
// runner) accepts each connection, reads the peer's user id, process id, session and chain of
// parents while the caller waits, and passes the connection on to a socket only the runner can open,
// with that one line in front. The rest is plain HTTP, which this file answers.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import type { AgentName } from './agents/types.ts';
import { AGENT_USER, EXEC_SCRIPT, pythonCommand, type UserIds } from './exec.ts';
import { HubUnreachable, type HubClient } from './hub.ts';
import type { InternetLevel } from './internet.ts';
import { WIDGET_NAME } from './limits.ts';
import { GIVEN_FILE_MAX_BYTES, PICTURE_KEY_PATTERN } from '@tilee/rules/passed-files';
import { PACKAGE_LOCK_MAX_BYTES } from '@tilee/rules/project-request';
import { runTokenMay } from '@tilee/rules/run-paths';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

/** Who is at the other end of a connection, as the front saw it when it was accepted. */
export interface Peer {
  uid: number;
  gid: number;
  pid: number;
  /** The session the caller is in. */
  sid: number;
  /** The caller and its parents, nearest first, up to (not including) the init process. */
  chain: number[];
}

/** A run that is going, as the socket knows it. */
export interface RunPlace {
  run: string;
  mode: 'builder' | 'assistant';
  agent: AgentName;
  /** The process ids of the run's CLI processes (one per attempt). */
  pids: readonly number[];
  token: string;
  /**
   * The web level the run's agent was given: `open` for a builder run, the level its CLI can keep
   * for an assistant or routine run. Missing counts as `open`.
   */
  web?: InternetLevel;
}

/** What started a script's session: the scheduler (a refresh script), a connection (a connect script), or the job service (a job). */
type ScriptKind = 'refresh' | 'connect' | 'job';

/** A refresh or connect script, or a job, that is running: its widget, its kind, and the process that leads its session. */
export interface ScriptPlace {
  widget: string;
  kind: ScriptKind;
  pid: number;
  /**
   * The user a script or job of a project runs as (project<n>), set by `place`: what
   * the runner does for it on its word (a file kept) is done as that user, never as
   * script or job.
   */
  as?: `project${number}`;
}

export type Placement = { kind: 'run'; run: RunPlace } | { kind: 'script'; script: ScriptPlace } | { kind: 'refused'; reason: string };

/**
 * Decides who is asking. With `ids` (in a container) the user id comes first; without
 * users everything runs as one user, and only the processes decide.
 */
export function place(peer: Peer, runs: readonly RunPlace[], scripts: readonly ScriptPlace[], ids: UserIds | null, jobs: readonly ScriptPlace[] = []): Placement {
  const descends = (r: RunPlace) => r.pids.some((pid) => peer.chain.includes(pid));
  const bySession = (among: readonly ScriptPlace[] = scripts) => among.find((s) => s.pid === peer.sid);
  if (ids) {
    if (peer.uid === ids.work || peer.uid === ids.quiet) {
      const mode = peer.uid === ids.work ? 'builder' : 'assistant';
      const run = runs.find((r) => r.mode === mode);
      return run ? { kind: 'run', run } : { kind: 'refused', reason: `no ${mode === 'builder' ? 'builder' : 'assistant or routine'} run is going` };
    }
    if (peer.uid === ids.script) {
      const script = bySession();
      return script ? { kind: 'script', script } : { kind: 'refused', reason: 'this process is not part of a refresh or connect script that is running' };
    }
    if (ids.job !== undefined && peer.uid === ids.job) {
      const job = bySession(jobs);
      return job ? { kind: 'script', script: job } : { kind: 'refused', reason: 'this process is not part of a job that is running' };
    }
    // A project's user runs the scripts and jobs of the widgets that name the
    // project; a process of it is known by the session its service started, like script and job.
    // Its other processes (a fetch, a build) belong to no widget and are refused.
    if (ids.projects?.includes(peer.uid)) {
      const own = bySession() ?? bySession(jobs);
      const as = `project${ids.projects.indexOf(peer.uid) + 1}` as const;
      return own ? { kind: 'script', script: { ...own, as } } : { kind: 'refused', reason: 'this process of a project\'s user is not part of a script or job that is running' };
    }
    const cli = (Object.entries(ids.cli) as Array<[string, number]>).find(([, uid]) => uid === peer.uid)?.[0];
    if (!cli) return { kind: 'refused', reason: 'this user does not run agents or scripts' };
    const run = runs.find((r) => AGENT_USER[r.agent] === cli && descends(r));
    return run ? { kind: 'run', run } : { kind: 'refused', reason: 'this process does not belong to a run that is going' };
  }
  const run = runs.find(descends);
  if (run) return { kind: 'run', run };
  const script = bySession() ?? bySession(jobs);
  if (script) return { kind: 'script', script };
  return { kind: 'refused', reason: 'this process does not belong to a run or a script that is going' };
}

/**
 * What a script (refresh or connect) or a job may do through the socket, for its own widget alone,
 * which its placement names: read and write its data, and say its lines in Today (bin/board now say).
 */
export function scriptMay(widget: string, method: string, pathname: string): boolean {
  if (pathname === `/api/data/${widget}`) return method === 'GET' || method === 'HEAD' || method === 'PUT';
  return pathname === `/api/tile-lines/${widget}` && method === 'PUT';
}

/** The runner's own path for `bin/board routine run`. */
const ROUTINE_RUN_PATH = '/runner/routine-run';
/** The runner's own path for `bin/board window end`. */
const WINDOW_END_PATH = '/runner/window-end';
/** The runner's own paths for `bin/board file keep` and `bin/board file kept`. */
const FILE_KEEP_PATH = '/runner/files/keep';
const FILE_KEPT_PATH = '/runner/files/kept';

/**
 * Only a script (refresh or connect) or a job puts a file into /files/kept/; a
 * run of any kind and a caller the runner cannot place are refused. The reason, when not.
 */
function fileKeepRefusal(placement: Placement): string | null {
  if (placement.kind === 'script') return null;
  if (placement.kind === 'run') return placement.run.mode === 'builder' ? "a builder's run" : "an assistant's or routine's run";
  return placement.reason;
}

/** The runner's own paths for `bin/board mail` and `bin/board connections`. */
export const MAIL_PATH = '/runner/mail';
export const CONNECTIONS_PATH = '/runner/connections';
/** What `bin/board mail` sends is a question of a few fields. */
const MAIL_BODY_MAX = 8 * 1024;

/** The runner's own path for `bin/board file give`. */
export const GIVE_FILE_PATH = '/runner/files/give';
/** At most this many files on their way through the runner at once (the hub takes 2 an account). */
const GIVES_AT_ONCE = 2;
/** The runner's own path for `bin/board db` to lazily create and start PostgreSQL. */
export const DB_ENSURE_PATH = '/runner/db/ensure';

/**
 * Who may ask for a run of a widget's routine. Only a refresh script or a job, and then
 * for its own widget, which the placement says and nothing the script sends; a connect script, a
 * run of any kind and anyone else may not. The reason, for the log and the refusal, when not.
 */
export function routineRunRefusal(placement: Placement): string | null {
  if (placement.kind === 'script') return placement.script.kind === 'connect' ? `a connect script of ${placement.script.widget}` : null;
  if (placement.kind === 'run') return placement.run.mode === 'builder' ? "a builder's run" : "an assistant's or routine's run";
  return placement.reason;
}

/**
 * The body the runner sends the hub for `bin/board routine run`: the widget and the kind
 * of the script or job that asks, from its placement, and of what the script sent only `key` and
 * `note`, each text when it is there. Null when what it sent is not that.
 */
export function routineRunBody(script: ScriptPlace, sent: string): string | null {
  let parsed: unknown;
  try {
    parsed = sent.trim() === '' ? {} : JSON.parse(sent);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { key, note } = parsed as { key?: unknown; note?: unknown };
  if ((key !== undefined && typeof key !== 'string') || (note !== undefined && typeof note !== 'string')) return null;
  return JSON.stringify({ widget: script.widget, by: script.kind, ...(key !== undefined ? { key } : {}), ...(note !== undefined ? { note } : {}) });
}

const BODY_MAX = 2 * 1024 * 1024;
/** What `bin/board routine run` sends is a key and a note, far below this. */
const ROUTINE_RUN_BODY_MAX = 8 * 1024;
/** What `bin/board project` may send: a lock of packages with room for its other fields. */
const PROJECT_BODY_MAX = PACKAGE_LOCK_MAX_BYTES + 64 * 1024;
/** The runner's own path for `bin/board data propose --file`: a tile's own reader of a file (intake.ts). */
const INTAKE_PATH = '/runner/intake';
const INTAKE_BODY_MAX = 16 * 1024;
/** A project's command, which the script on an assistant run's search path asks the runner to run. */
const PROJECT_COMMAND_PATH = /^\/runner\/projects\/[^/]+\/run\/[^/]+$/;

/** An answer as the runner gives it to bin/board. */
export interface SocketAnswer {
  status: number;
  contentType: string | null;
  body: Buffer;
}

/** How long the runner answers itself after the hub's "may not", which names no time. */
export const NOT_ALLOWED_HOLD_MS = 60_000;
/** Whatever the answer, a script's requests reach the hub at most once in this long. */
export const ASK_GAP_MS = 10_000;
/** The longest it answers itself after an answer that names a time, whatever the time. */
const HOLD_MAX_MS = 24 * 60 * 60_000;
/** At most one log line a minute for the answers the runner gives itself. */
const HELD_LOG_MS = 60_000;
const GATES_MAX = 500;

export const jsonAnswer = (status: number, body: unknown): SocketAnswer => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(body)) });

/** An answer as it is, JSON unless it says otherwise. */
function sendAnswer(res: http.ServerResponse, answer: SocketAnswer): void {
  res.writeHead(answer.status, { 'content-type': answer.contentType ?? 'application/json' });
  res.end(answer.body);
}

/** A request's body, at most `max` bytes: past that it is not read further ('too_large'); 'unreadable' when reading it failed. */
async function readBody(req: http.IncomingMessage, max: number): Promise<Buffer | 'too_large' | 'unreadable'> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) return 'too_large';
      chunks.push(chunk as Buffer);
    }
  } catch {
    return 'unreadable';
  }
  return Buffer.concat(chunks);
}

/**
 * A script that asks in a loop is answered by the runner. Per script (its
 * widget, its kind and the process that leads its session): at most one request on its way to the
 * hub, a second meanwhile answered "busy" at once; and whatever the hub answered, the script's next
 * request reaches it 10 seconds later at the earliest; after an answer that names a time (a limit or
 * busy, `opensAt`) not before that time, after its "may not", which names no time, not
 * within a minute. In between the runner gives the last answer itself when it was a refusal. After
 * a start or a key already seen it says "not now" instead (409 `asked_lately`, with the time), since
 * the same answer would tell a request with another key that it was started, or done, when nothing
 * was: a script would then drop what it was about to tell.
 */
export class RoutineAskGate {
  readonly #now: () => number;
  readonly #gates = new Map<string, { inFlight: boolean; until: number; answer: SocketAnswer | null }>();

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  static key(script: ScriptPlace): string {
    return `${script.widget}\n${script.kind}\n${script.pid}`;
  }

  /** The answer to give at once without asking the hub, or null: then the request is on its way, until `left`. */
  enter(key: string): SocketAnswer | null {
    const now = this.#now();
    const gate = this.#gates.get(key);
    if (gate?.inFlight) {
      return jsonAnswer(409, {
        error: { code: 'routine_running', message: 'this script asked already, and that answer is still on its way; nothing was started or queued; ask again when it has come' },
      });
    }
    if (gate?.answer && now < gate.until) {
      if (gate.answer.status >= 400) return gate.answer;
      const opensAt = new Date(gate.until).toISOString();
      return jsonAnswer(409, { error: { code: 'asked_lately', message: `this script asked less than 10 seconds ago; nothing was started or queued; ask again from ${opensAt}`, opensAt } });
    }
    this.#prune(now);
    this.#gates.set(key, { inFlight: true, until: 0, answer: null });
    return null;
  }

  /** The answer the script got to the request that was on its way (the hub's, or the runner's own when the hub could not be asked), and what it holds back. */
  left(key: string, answer: SocketAnswer): void {
    const now = this.#now();
    let until = now + ASK_GAP_MS;
    let error: { code?: unknown; opensAt?: unknown } | undefined;
    try {
      error = (JSON.parse(answer.body.toString('utf8')) as { error?: { code?: unknown; opensAt?: unknown } }).error;
    } catch {
      error = undefined;
    }
    const opens = typeof error?.opensAt === 'string' ? Date.parse(error.opensAt) : NaN;
    if ((answer.status === 409 || answer.status === 429) && Number.isFinite(opens)) until = Math.max(until, Math.min(opens, now + HOLD_MAX_MS));
    else if (answer.status === 403 && error?.code === 'not_allowed') until = now + NOT_ALLOWED_HOLD_MS;
    this.#gates.set(key, { inFlight: false, until, answer });
  }

  #prune(now: number): void {
    if (this.#gates.size < GATES_MAX) return;
    for (const [key, gate] of this.#gates) if (!gate.inFlight && gate.until <= now) this.#gates.delete(key);
    // Still full (a flood of scripts that each hold): the oldest go first.
    for (const key of this.#gates.keys()) {
      if (this.#gates.size < GATES_MAX) break;
      if (!this.#gates.get(key)!.inFlight) this.#gates.delete(key);
    }
  }
}

const PEER_LINE_MAX = 64 * 1024;
/** `bin/board refresh` waits for the script (up to its 60 s and the hub's wait). */
const SLOW_MS = 170_000;
const NORMAL_MS = 30_000;

interface BoardSocketOptions {
  /** Where bin/board connects; null makes a private folder for it (without users). */
  listen: string | null;
  /** The socket only the runner can open, which the front passes connections on to. */
  inner: string | null;
  /**
   * In a container the start program set up the listening socket at `listen`
   * as root and handed it to the runner as this descriptor (BOARD_FRONT_FD); the front takes it
   * over instead of making one.
   */
  listenFd?: number | null;
  /** The decision for one caller. */
  decide: (peer: Peer) => Placement;
  hub: HubClient;
  /** The workspace token (a connector's token at a connector): for a script's own data only. */
  workspaceToken: string;
  /**
   * At a connector (connector.ts): a tile's script reads and writes its own tile's data, and
   * nothing else is passed on or answered; every other request gets a plain sentence.
   */
  connector?: boolean;
  /** What GET /runner/usage answers. */
  usage?: () => unknown;
  /**
   * POST /runner/offers/<widget>/check for a builder run: the answer to give, the hub's
   * as it came or the runner's own refusal.
   */
  offerCheck?: (run: RunPlace, widget: string) => Promise<{ status: number; contentType: string | null; body: Buffer }>;
  /**
   * POST /runner/files/keep for a script or a job, whose own user reads the copy;
   * `signal` ends it when the caller goes away.
   */
  fileKeep?: (caller: ScriptPlace, sourcePath: string, name: string | undefined, signal: AbortSignal) => Promise<{ status: number; body: unknown }>;
  /** GET /runner/files/kept?offset=&limit= for any caller it can place: a page of the list. */
  fileKept?: (offset: number, limit: number) => Promise<{ status: number; body: unknown }>;
  /** POST /runner/window-end for a refresh script: ends its own widget's window for the day (scheduler.ts, endWindow). */
  endWindow?: (widget: string) => { ok: true; already: boolean; until: string } | { ok: false; code: string; message: string };
  /** Lazily creates and starts PostgreSQL when a builder run or script invokes `bin/board db`. */
  ensureDatabase?: () => Promise<{ ok: boolean; error?: string }>;
  /**
   * /runner/projects/* endpoints (`bin/board project list|add|env|update`), and
   * /runner/projects/<name>/run/<command>, which a project's command on an assistant run's path asks.
   */
  projectAction?: (run: RunPlace, method: string, pathname: string, body: unknown) => Promise<SocketAnswer>;
  /** POST /runner/intake for a run: a tile's own reader reads a file (intake.ts). */
  intake?: (run: RunPlace, body: unknown) => Promise<SocketAnswer>;
  /** POST /runner/mail and GET /runner/connections (mail.ts), which decide who may themselves. */
  mail?: {
    ask: (peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>, body: string) => Promise<SocketAnswer>;
    connections: (peer: Peer, placement: Exclude<Placement, { kind: 'refused' }>) => SocketAnswer;
  };
  log: Logger;
  python?: string;
  script?: string;
  /** The clock of the holding back of a script's routine requests; tests move it. */
  now?: () => number;
}

function errorBody(code: string, message: string): string {
  return JSON.stringify({ error: { code, message } });
}

/** A connection from the front, read from just after its first line on. */
class AfterFirstLine extends Duplex {
  private readonly socket: net.Socket;

  constructor(socket: net.Socket, rest: Buffer) {
    super();
    this.socket = socket;
    if (rest.length) this.push(rest);
    socket.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) socket.pause();
    });
    socket.on('end', () => this.push(null));
    socket.on('close', () => this.destroy());
  }

  override _read(): void {
    this.socket.resume();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.socket.write(chunk, done);
  }

  override _final(done: (error?: Error | null) => void): void {
    this.socket.end();
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.socket.destroy();
    done(error);
  }
}

export class BoardSocket {
  private readonly opts: BoardSocketOptions;
  private front: ChildProcess | null = null;
  private inner: net.Server | null = null;
  private readonly server: http.Server;
  private readonly peers = new WeakMap<object, Peer>();
  /** Holds back a script that asks for routine runs in a loop. */
  private readonly asks: RoutineAskGate;
  /** The answers the runner gave itself since its last line about them, and when that was. */
  private held = { count: 0, loggedAt: -Infinity, widgets: new Set<string>() };
  /** Files on their way to the hub through this socket now. */
  private giving = 0;
  private dir: string | null = null;
  private listenPath = '';
  private stopped = false;

  constructor(opts: BoardSocketOptions) {
    this.opts = opts;
    this.asks = new RoutineAskGate(opts.now);
    this.server = http.createServer((req, res) => void this.answer(req, res));
    this.server.on('clientError', (_error, socket) => socket.destroy());
  }

  /** The socket bin/board connects to (BOARD_SOCKET). */
  get path(): string {
    return this.listenPath;
  }

  async start(): Promise<void> {
    let listen = this.opts.listen;
    let inner = this.opts.inner;
    if (!listen || !inner) {
      this.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-sock-')));
      fs.chmodSync(this.dir, 0o700);
      listen ??= path.join(this.dir, 'board.sock');
      inner ??= path.join(this.dir, 'inner.sock');
    }
    this.listenPath = listen;
    fs.mkdirSync(path.dirname(inner), { recursive: true, mode: 0o700 });
    fs.rmSync(inner, { force: true });
    this.inner = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      this.inner!.once('error', reject);
      this.inner!.listen(inner, () => resolve());
    });
    fs.chmodSync(inner, 0o600);
    const handed = typeof this.opts.listenFd === 'number' && this.opts.listenFd >= 0 ? this.opts.listenFd : null;
    const front = spawn(this.opts.python ?? pythonCommand(), ['-I', this.opts.script ?? EXEC_SCRIPT, 'front', handed === null ? listen : 'fd:3', inner], {
      cwd: '/',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' },
      stdio: handed === null ? ['pipe', 'pipe', 'inherit'] : ['pipe', 'pipe', 'inherit', handed],
    });
    this.front = front;
    await new Promise<void>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('the front of the bin/board socket did not start')), 15_000);
      front.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        out += chunk;
        if (out.includes('ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      front.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      front.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`the front of the bin/board socket exited (${code})`));
      });
    });
    front.on('exit', (code, signal) => {
      if (!this.stopped) this.opts.log.error('socket.front-exited', { code, signal, effect: 'bin/board cannot reach the runner until it restarts' });
    });
    this.opts.log.info('socket.listening', { path: listen });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.front?.stdin?.end();
    this.front?.kill('SIGTERM');
    await new Promise<void>((resolve) => (this.inner ? this.inner.close(() => resolve()) : resolve()));
    this.server.close();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** A connection from the front: one line that says who is asking, then HTTP. */
  private accept(socket: net.Socket): void {
    let head = Buffer.alloc(0);
    socket.on('error', () => socket.destroy());
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const newline = head.indexOf(0x0a);
      if (newline < 0) {
        if (head.length > PEER_LINE_MAX) socket.destroy();
        return;
      }
      socket.off('data', onData);
      let peer: Peer;
      try {
        const parsed = JSON.parse(head.subarray(0, newline).toString('utf8')) as Peer;
        if (!Number.isInteger(parsed.uid) || !Number.isInteger(parsed.pid) || !Array.isArray(parsed.chain)) throw new Error('not a peer');
        peer = { uid: parsed.uid, gid: parsed.gid, pid: parsed.pid, sid: Number(parsed.sid) || 0, chain: parsed.chain.filter((p) => Number.isInteger(p)) };
      } catch {
        socket.destroy();
        return;
      }
      // The rest is the caller's HTTP: given to the server as a stream of its own, with the peer.
      const stream = new AfterFirstLine(socket, head.subarray(newline + 1));
      this.peers.set(stream, peer);
      this.server.emit('connection', stream);
    };
    socket.on('data', onData);
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, code: string, message: string): void => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(errorBody(code, message));
    };
    const peer = this.peers.get(req.socket);
    if (!peer) return reply(500, 'no_peer', 'the runner does not know who is asking');
    const method = req.method ?? 'GET';
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://board');
    } catch {
      return reply(400, 'invalid_path', 'not a path');
    }
    if (this.opts.connector) {
      const placed = this.opts.decide(peer);
      if (placed.kind !== 'script' || !(scriptMay(placed.script.widget, method, url.pathname) || url.pathname === WINDOW_END_PATH)) {
        req.resume();
        this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method, path: url.pathname.slice(0, 120), reason: placed.kind === 'refused' ? placed.reason : 'not at a connector' });
        const own = placed.kind === 'script' ? placed.script.widget : '<widget>';
        return reply(
          403,
          'not_at_connector',
          `At the connector a tile's script reads and writes its own tile's data (bin/board data get ${own}, bin/board data set ${own}), says its lines in Today (bin/board now say ${own}), updates its declared secrets (bin/board secret update) and ends its refresh window (bin/board window end); nothing else of bin/board works here.`,
        );
      }
    }
    const offerCheck = /^\/runner\/offers\/([^/]*)\/check$/.exec(url.pathname);
    const routineRun = url.pathname === ROUTINE_RUN_PATH;
    const isProjects = url.pathname === '/runner/projects' || url.pathname.startsWith('/runner/projects/');
    const fileKeep = url.pathname === FILE_KEEP_PATH;
    const fileKept = url.pathname === FILE_KEPT_PATH;
    const giveFile = url.pathname === GIVE_FILE_PATH;
    const dbEnsure = url.pathname === DB_ENSURE_PATH;
    const mailPath = url.pathname === MAIL_PATH;
    const connectionsPath = url.pathname === CONNECTIONS_PATH;
    const windowEnd = url.pathname === WINDOW_END_PATH;
    const intake = url.pathname === INTAKE_PATH;
    const local = url.pathname === '/runner/usage' || offerCheck !== null || routineRun || windowEnd || fileKeep || fileKept || giveFile || dbEnsure || isProjects || mailPath || connectionsPath || intake;
    if (!url.pathname.startsWith('/api/') && !local) return reply(404, 'not_found', 'the runner passes on /api/ paths only');
    const placement = this.opts.decide(peer);
    const caller = placement.kind === 'run' ? `run ${placement.run.run}` : placement.kind === 'script' ? `script of ${placement.script.widget}` : 'nobody';
    if (routineRun) return this.routineRun(req, res, peer, placement, reply);
    if (windowEnd) return this.windowEnd(req, res, peer, placement, reply);
    if (fileKeep) return this.fileKeep(req, res, peer, placement, reply);
    if (placement.kind === 'refused') {
      this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method, path: url.pathname.slice(0, 120), reason: placement.reason });
      return reply(403, 'not_placed', `The runner did not pass this on: ${placement.reason}. bin/board works only from the commands of a run of the board's chat or a routine, and from a widget's refresh or connect script or job.`);
    }
    if (isProjects) {
      // The builder asks (add, update, build its environment); anyone's run may list.
      // A script, a job and a project's own processes may not use these paths at all.
      if (placement.kind !== 'run') return reply(403, 'not_for_scripts', 'bin/board project works only in a run of the board\'s chat.');
      // A project's command is an assistant's or routine's run's, which has the commands on its
      // search path; the runner runs it fenced (projects.ts, runCommand).
      const commandRun = PROJECT_COMMAND_PATH.test(url.pathname);
      if (commandRun && placement.run.mode !== 'assistant') {
        req.resume();
        return reply(403, 'token_not_allowed', 'Only an assistant\'s or routine\'s run runs a project\'s command.');
      }
      if (method !== 'GET' && placement.run.mode !== 'builder' && !commandRun) {
        return reply(403, 'token_not_allowed', 'Only a builder run may ask to add or update a project, build its environment or show a change of it.');
      }
      if (!this.opts.projectAction) return reply(404, 'not_found', 'this runner does not keep projects');
      let parsedBody: unknown = undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        // A request about packages carries its lock (PACKAGE_LOCK_MAX_BYTES).
        const read = await readBody(req, PROJECT_BODY_MAX);
        if (read === 'too_large') return reply(413, 'too_large', `a project request is at most ${PROJECT_BODY_MAX / 1024} KB`);
        try {
          if (read === 'unreadable') throw new Error('unreadable');
          const raw = read.toString('utf8').trim();
          parsedBody = raw ? JSON.parse(raw) : {};
        } catch {
          return reply(400, 'invalid_json', 'expected a JSON object');
        }
      } else {
        req.resume();
      }
      try {
        sendAnswer(res, await this.opts.projectAction(placement.run, method, url.pathname, parsedBody));
      } catch (error) {
        this.opts.log.warn('socket.project-failed', { run: placement.run.run, path: url.pathname, error: errorText(error) });
        reply(500, 'project_error', errorText(error));
      }
      return;
    }
    if (giveFile) return this.giveFile(req, res, peer, placement, reply);
    if (intake) return this.intake(req, res, placement, reply);
    if (mailPath || connectionsPath) return this.mail(req, res, peer, placement, mailPath, reply);
    if (dbEnsure) {
      // A builder run, script or job that uses the database creates it on demand;
      // an assistant or routine run only reads and does not create an empty database.
      if (placement.kind === 'run' && placement.run.mode !== 'builder') {
        req.resume();
        return reply(403, 'token_not_allowed', 'An assistant or routine run reads the database only and does not create one.');
      }
      if (method !== 'POST') {
        req.resume();
        return reply(405, 'method_not_allowed', 'POST only');
      }
      req.resume();
      if (!this.opts.ensureDatabase) return reply(404, 'not_found', 'this runner does not manage a workspace database');
      try {
        const result = await this.opts.ensureDatabase();
        sendAnswer(res, jsonAnswer(result.ok ? 200 : 503, result));
      } catch (error) {
        this.opts.log.warn('socket.db-ensure-failed', { caller, error: errorText(error) });
        reply(503, 'db_unavailable', 'The workspace database could not be started.');
      }
      return;
    }
    if (offerCheck) {
      // The builder's alone, as the hub's path it asks with that run's token.
      if (placement.kind !== 'run' || placement.run.mode !== 'builder') {
        this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method, path: url.pathname.slice(0, 120), reason: 'not a builder run' });
        return reply(403, 'token_not_allowed', 'Only a builder run checks a prepared offer.');
      }
      if (method !== 'POST') return reply(405, 'method_not_allowed', 'POST only');
      const widget = offerCheck[1] ?? ''; // a widget's name needs no encoding
      if (!WIDGET_NAME.test(widget)) return reply(400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
      if (!this.opts.offerCheck) return reply(404, 'not_found', 'this runner does not check prepared offers');
      req.resume();
      try {
        sendAnswer(res, await this.opts.offerCheck(placement.run, widget));
      } catch (error) {
        const unreachable = error instanceof HubUnreachable;
        this.opts.log.warn('socket.offer-check-failed', { run: placement.run.run, widget, error: errorText(error) });
        reply(502, unreachable ? 'hub_unreachable' : 'forward_failed', unreachable ? 'The runner cannot reach the hub right now.' : 'The runner could not check the prepared copy.');
      }
      return;
    }
    if (fileKept) {
      if (method !== 'GET') return reply(405, 'method_not_allowed', 'GET only');
      if (!this.opts.fileKept) return reply(409, 'no_file_space', 'This workspace has no file space (/files).');
      const num = (key: string, fallback: number) => {
        const v = Number(url.searchParams.get(key) ?? fallback);
        return Number.isSafeInteger(v) && v >= 0 ? v : -1;
      };
      const offset = num('offset', 0);
      const limit = num('limit', 200);
      if (offset < 0 || limit < 1 || limit > 200) return reply(400, 'invalid', 'offset is a whole number, limit 1 to 200');
      const answer = await this.opts.fileKept(offset, limit);
      sendAnswer(res, jsonAnswer(answer.status, answer.body));
      return;
    }
    if (local) {
      if (method !== 'GET') return reply(405, 'method_not_allowed', 'GET only');
      sendAnswer(res, jsonAnswer(200, this.opts.usage?.() ?? null));
      return;
    }
    let token: string;
    if (placement.kind === 'script') {
      if (!scriptMay(placement.script.widget, method, url.pathname)) {
        this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method, path: url.pathname.slice(0, 120), reason: `a script of ${placement.script.widget}` });
        return reply(403, 'not_for_scripts', `A refresh or connect script or a job may read and write the data of its own widget (${placement.script.widget}) and say its lines in Today (bin/board now say ${placement.script.widget}), and nothing else.`);
      }
      token = this.opts.workspaceToken;
    } else {
      // Only the paths its kind of run may use; everything else, a path that
      // needs no sign-in above all, is answered here and never reaches the hub with its token.
      if (!runTokenMay(placement.run.mode, method, url.pathname)) {
        this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method, path: url.pathname.slice(0, 120), reason: `not for a ${placement.run.mode === 'builder' ? 'builder' : 'assistant or routine'} run`, run: placement.run.run });
        return reply(403, 'token_not_allowed', `A ${placement.run.mode === 'builder' ? "builder's" : "assistant's or routine's"} run may not ${method} ${url.pathname.slice(0, 120)} through the runner.`);
      }
      token = placement.run.token;
    }
    const body = await readBody(req, BODY_MAX);
    if (body === 'too_large') return reply(413, 'too_large', 'the request is larger than 2 MB');
    if (body === 'unreadable') return reply(400, 'invalid_body', 'the request could not be read');
    const slow = url.pathname.startsWith('/api/workspace/refresh/') && url.searchParams.has('wait');
    try {
      sendAnswer(res, await this.opts.hub.forward(method, url.pathname + url.search, body.length ? body : undefined, req.headers['content-type'], token, slow ? SLOW_MS : NORMAL_MS));
    } catch (error) {
      const unreachable = error instanceof HubUnreachable;
      this.opts.log.warn('socket.forward-failed', { caller, path: url.pathname.slice(0, 120), error: errorText(error) });
      reply(502, unreachable ? 'hub_unreachable' : 'forward_failed', unreachable ? 'The runner cannot reach the hub right now.' : 'The runner could not pass the request on.');
    }
  }

  /** `bin/board data propose --file` of a run: which tile and which file, and what came of it. */
  private async intake(req: http.IncomingMessage, res: http.ServerResponse, placement: Exclude<Placement, { kind: 'refused' }>, reply: (status: number, code: string, message: string) => void): Promise<void> {
    if (placement.kind !== 'run') {
      req.resume();
      return reply(403, 'not_for_scripts', "A tile's own reader of a file works for a run of the board's chat or a routine, not for a script or a job.");
    }
    if (req.method !== 'POST') {
      req.resume();
      return reply(405, 'method_not_allowed', 'POST only');
    }
    if (!this.opts.intake) {
      req.resume();
      return reply(404, 'not_found', 'This runner reads no files for a tile.');
    }
    const read = await readBody(req, INTAKE_BODY_MAX);
    if (read === 'too_large') return reply(413, 'too_large', "a tile's name and a file's path are far smaller than this");
    let body: unknown;
    try {
      body = JSON.parse(read === 'unreadable' ? '' : read.toString('utf8'));
    } catch {
      return reply(400, 'invalid_json', 'expected a JSON object');
    }
    sendAnswer(res, await this.opts.intake(placement.run, body));
  }

  /** `bin/board mail` and `bin/board connections`: the body read bounded, the answer mail.ts's own. */
  private async mail(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    peer: Peer,
    placement: Exclude<Placement, { kind: 'refused' }>,
    asking: boolean,
    reply: (status: number, code: string, message: string) => void,
  ): Promise<void> {
    const mail = this.opts.mail;
    if (!mail) {
      req.resume();
      return reply(404, 'not_found', 'This runner keeps no mail.');
    }
    if (req.method !== (asking ? 'POST' : 'GET')) {
      req.resume();
      return reply(405, 'method_not_allowed', asking ? 'POST only' : 'GET only');
    }
    let answer: SocketAnswer;
    if (asking) {
      const body = await readBody(req, MAIL_BODY_MAX);
      if (body === 'too_large') return reply(413, 'too_large', 'a mail question is far smaller than this');
      if (body === 'unreadable') return reply(400, 'invalid_body', 'the request could not be read');
      answer = await mail.ask(peer, placement, body.toString('utf8'));
    } else {
      req.resume();
      answer = mail.connections(peer, placement);
    }
    if (res.destroyed) return;
    sendAnswer(res, answer);
  }

  /**
   * `bin/board routine run` from a widget's refresh script or job. The runner tells the
   * hub which widget's script or job asks, from the process it started for it (the session the
   * caller is in), with the workspace token, and passes on of the script's body only its key and
   * its note, which the hub checks and cleans. A run of any kind, a connect script and anything
   * else is refused here and never reaches the hub. Neither the key nor the note goes into the log.
   */
  private async routineRun(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    peer: Peer,
    placement: Placement,
    reply: (status: number, code: string, message: string) => void,
  ): Promise<void> {
    const refusal = routineRunRefusal(placement);
    if (refusal !== null || placement.kind !== 'script') {
      this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method: req.method ?? 'GET', path: ROUTINE_RUN_PATH, reason: `routine run: ${refusal ?? 'not a script'}`, ...(placement.kind === 'run' ? { run: placement.run.run } : {}) });
      req.resume();
      const who = placement.kind === 'refused' ? `a process the runner did not place (${refusal})` : (refusal ?? 'none of them');
      return reply(
        403,
        'not_a_widget_script',
        `Only a widget's refresh script or job asks for a run of that widget's routine, and this request came from ${who}. To try it, run the script with bin/board refresh <widget>.`,
      );
    }
    if (req.method !== 'POST') {
      req.resume();
      return reply(405, 'method_not_allowed', 'POST only');
    }
    const sent = await readBody(req, ROUTINE_RUN_BODY_MAX);
    if (sent === 'too_large') return reply(413, 'too_large', 'a key and a note are far smaller than this');
    if (sent === 'unreadable') return reply(400, 'invalid_body', 'the request could not be read');
    const body = routineRunBody(placement.script, sent.toString('utf8'));
    if (body === null) return reply(400, 'invalid_body', 'the body is { "key"?, "note"? }, each text');
    // One request of a script on its way at a time, and what the hub said holds back the next.
    const gate = RoutineAskGate.key(placement.script);
    const own = this.asks.enter(gate);
    if (own) {
      this.heldAnswer(placement.script.widget);
      return sendAnswer(res, own);
    }
    let answer: SocketAnswer;
    try {
      answer = await this.opts.hub.forward('POST', '/api/workspace/routines/run', Buffer.from(body), 'application/json', this.opts.workspaceToken, NORMAL_MS);
      this.opts.log.info('socket.routine-run', { widget: placement.script.widget, by: placement.script.kind, status: answer.status });
    } catch (error) {
      const unreachable = error instanceof HubUnreachable;
      this.opts.log.warn('socket.forward-failed', { caller: `${placement.script.kind} of ${placement.script.widget}`, path: ROUTINE_RUN_PATH, error: errorText(error) });
      answer = jsonAnswer(502, { error: { code: unreachable ? 'hub_unreachable' : 'forward_failed', message: unreachable ? 'The runner cannot reach the hub right now.' : 'The runner could not pass the request on.' } });
    }
    // Whatever it was, it holds the script's next request back.
    this.asks.left(gate, answer);
    sendAnswer(res, answer);
  }

  /**
   * `bin/board window end` from a widget's refresh script: the window of the widget whose script the
   * caller belongs to, which the placement says and nothing the script sends. A job, a connect script,
   * a run of any kind and anyone else is refused.
   */
  private windowEnd(req: http.IncomingMessage, res: http.ServerResponse, peer: Peer, placement: Placement, reply: (status: number, code: string, message: string) => void): void {
    req.resume();
    if (placement.kind !== 'script' || placement.script.kind !== 'refresh') {
      const who =
        placement.kind === 'refused' ? `a process the runner did not place (${placement.reason})`
        : placement.kind === 'run' ? (placement.run.mode === 'builder' ? "a builder's run" : "an assistant's or routine's run")
        : `a ${placement.script.kind === 'job' ? 'job' : 'connect script'} of ${placement.script.widget}`;
      this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method: req.method ?? 'GET', path: WINDOW_END_PATH, reason: `window end: ${who}` });
      return reply(403, 'not_a_refresh_script', `Only a widget's refresh script ends that widget's refresh window, and this request came from ${who}. To try it, run the script with bin/board refresh <widget>.`);
    }
    if (req.method !== 'POST') return reply(405, 'method_not_allowed', 'POST only');
    if (!this.opts.endWindow) return reply(404, 'not_found', 'This runner keeps no refresh windows.');
    const answer = this.opts.endWindow(placement.script.widget);
    if (!answer.ok) return reply(409, answer.code, answer.message);
    sendAnswer(res, jsonAnswer(200, { ended: true, already: answer.already, until: answer.until }));
  }

  /** An answer the runner gave itself, written of at most once a minute, with how many since the last line. */
  private heldAnswer(widget: string): void {
    const now = this.opts.now?.() ?? Date.now();
    this.held.count += 1;
    this.held.widgets.add(widget);
    if (now - this.held.loggedAt < HELD_LOG_MS) return;
    this.opts.log.info('socket.routine-run-held', { answered: this.held.count, widgets: [...this.held.widgets].slice(0, 10).join(',') });
    this.held = { count: 0, loggedAt: now, widgets: new Set() };
  }

  /**
   * `bin/board file keep <path> [--name <name>]` from a widget's refresh or connect
   * script or job. The runner reads nothing itself: the copy is read as the caller's own user, so only
   * what the script could read is ever kept. A caller that goes away ends its copy.
   */
  private async fileKeep(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    peer: Peer,
    placement: Placement,
    reply: (status: number, code: string, message: string) => void,
  ): Promise<void> {
    const refusal = fileKeepRefusal(placement);
    if (refusal !== null || placement.kind !== 'script') {
      this.opts.log.warn('socket.refused', { uid: peer.uid, pid: peer.pid, method: req.method ?? 'GET', path: FILE_KEEP_PATH, reason: `file keep: ${refusal ?? 'not a script'}`, ...(placement.kind === 'run' ? { run: placement.run.run } : {}) });
      req.resume();
      const who = placement.kind === 'refused' ? `a process the runner did not place (${refusal})` : (refusal ?? 'none of them');
      return reply(403, 'not_a_script_or_job', `Only a widget's script or job keeps a file in /files/kept/, and this request came from ${who}.`);
    }
    if (req.method !== 'POST') {
      req.resume();
      return reply(405, 'method_not_allowed', 'POST only');
    }
    if (!this.opts.fileKeep) {
      req.resume();
      return reply(409, 'no_file_space', 'This workspace has no file space (/files) to keep originals in.');
    }
    const body = await readBody(req, ROUTINE_RUN_BODY_MAX);
    if (body === 'too_large') return reply(413, 'too_large', 'a path and a name are far smaller than this');
    if (body === 'unreadable') return reply(400, 'invalid_body', 'the request could not be read');
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      parsed = null;
    }
    const { path: sourcePath, name } = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as { path?: unknown; name?: unknown };
    if (typeof sourcePath !== 'string' || (name !== undefined && typeof name !== 'string')) return reply(400, 'invalid_body', 'the body is { "path": "<absolute path>", "name"? }');
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    const answer = await this.opts.fileKeep(placement.script, sourcePath, name, gone.signal);
    if (res.destroyed) return;
    sendAnswer(res, jsonAnswer(answer.status, answer.body));
  }

  /**
   * `bin/board file give` from a run or a widget's script/job. The caller itself reads
   * the file under its own Unix permissions and posts the bytes here; the runner enforces widget
   * isolation (a script or job of widget A may NEVER give a picture for widget B) and uploads to
   * the hub using the workspace token.
   */
  private async giveFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    peer: Peer,
    placement: Exclude<Placement, { kind: 'refused' }>,
    reply: (status: number, code: string, message: string) => void,
  ): Promise<void> {
    if (req.method !== 'POST') {
      req.resume();
      return reply(405, 'method_not_allowed', 'POST only');
    }
    const header = (name: string): string => {
      const value = req.headers[name];
      return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
    };
    const rawName = header('x-file-name');
    let name = 'file';
    if (rawName) {
      try {
        name = decodeURIComponent(rawName).trim() || 'file';
      } catch {
        req.resume();
        return reply(400, 'invalid_name', 'x-file-name must be valid URI-encoded text');
      }
    }
    const widget = header('x-file-widget');
    const key = header('x-file-key');
    if ((widget && !key) || (!widget && key)) {
      req.resume();
      return reply(400, 'invalid_body', '--widget and --as must be given together');
    }
    if (widget) {
      if (!WIDGET_NAME.test(widget)) {
        req.resume();
        return reply(400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
      }
      if (!PICTURE_KEY_PATTERN.test(key)) {
        req.resume();
        return reply(400, 'invalid_key', 'picture keys are lowercase letters, digits, dots, hyphens and underscores, at most 64 characters');
      }
      if (placement.kind === 'script' && placement.script.widget !== widget) {
        req.resume();
        this.opts.log.warn('socket.refused', {
          uid: peer.uid,
          pid: peer.pid,
          method: 'POST',
          path: GIVE_FILE_PATH,
          reason: `script of ${placement.script.widget} tried --widget ${widget}`,
        });
        return reply(
          403,
          'wrong_widget',
          `A script or job of widget "${placement.script.widget}" may only keep pictures for "${placement.script.widget}", not for "${widget}".`,
        );
      }
      if (placement.kind === 'run' && placement.run.mode !== 'builder') {
        req.resume();
        this.opts.log.warn('socket.refused', {
          uid: peer.uid,
          pid: peer.pid,
          method: 'POST',
          path: GIVE_FILE_PATH,
          reason: `assistant run tried --widget ${widget}`,
          run: placement.run.run,
        });
        return reply(
          403,
          'not_for_assistant',
          'Only a widget script, a job, or a builder run may keep pictures for a widget; give a chat file without --widget instead.',
        );
      }
    }

    const declared = Number(req.headers['content-length'] ?? '');
    if (Number.isFinite(declared) && declared > GIVEN_FILE_MAX_BYTES) {
      req.resume();
      return reply(413, 'file_too_large', 'the file is larger than 20 MB');
    }
    // What is on its way is bounded here too, so that a script in a loop holds no
    // more than two files in the runner's memory; the hub says the same of the account.
    if (this.giving >= GIVES_AT_ONCE) {
      req.resume();
      res.setHeader('retry-after', '10');
      return reply(503, 'busy', 'Two files are on their way to the hub already; give this one again in a moment.');
    }
    this.giving++;
    try {
      await this.forwardGiven(req, res, placement, widget, key, name, reply);
    } finally {
      this.giving--;
    }
  }

  private async forwardGiven(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    placement: Exclude<Placement, { kind: 'refused' }>,
    widget: string,
    key: string,
    name: string,
    reply: (status: number, code: string, message: string) => void,
  ): Promise<void> {
    const file = await readBody(req, GIVEN_FILE_MAX_BYTES);
    if (file === 'too_large') return reply(413, 'file_too_large', 'the file is larger than 20 MB');
    if (file === 'unreadable') return reply(400, 'invalid_body', 'the file could not be read');

    const caller = placement.kind === 'run' ? `run ${placement.run.run}` : `script of ${placement.script.widget}`;
    try {
      sendAnswer(res, await this.opts.hub.postGivenFile(file, { name, ...(widget ? { widget, key } : {}) }));
    } catch (error) {
      const unreachable = error instanceof HubUnreachable;
      this.opts.log.warn('socket.give-file-failed', { caller, error: errorText(error) });
      reply(502, unreachable ? 'hub_unreachable' : 'forward_failed', unreachable ? 'The runner cannot reach the hub right now.' : 'The runner could not hand the file to the hub.');
    }
  }
}
