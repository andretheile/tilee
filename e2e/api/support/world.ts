// A server for one test, as the page, a runner, a stranger and an operator meet it: people with sessions
// and workspace tokens, requests as a browser or a runner makes them, the event streams of both sides, and
// the admin CLI. Nothing here knows which server it is, nor anything of its inside (README.md).

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AccountFile } from './account-file.ts';
import { freePort, tempDir } from './folders.ts';
import { idFor, noNumberIn } from './numbers.ts';
import { theTrial, type AdminRun, type NewPerson, type Round, type TrialHub, type TrialSettings, type WorkspaceMode } from './trial.ts';
import { readEvents, send, type EventStream, type Live } from './wire.ts';

export interface RequestInit {
  /** Act with this person's session cookie. */
  as?: string;
  /** Act with this account's workspace token, or with this token of a workspace, a run or an app (`bw_…`, `br_…`, `bma_…`). */
  token?: string;
  /** Come from this address; else from this machine. */
  from?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Leave out the Origin a browser sends with every state-changing request. */
  noOrigin?: boolean;
  /** A body as it is, such as a file's bytes or a stream; no Content-Type is set for it. */
  raw?: NonNullable<ConstructorParameters<typeof Request>[1]>['body'];
  signal?: AbortSignal;
}

export interface Answer<T> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export interface WorldOptions extends TrialSettings {
  /** Settings of the server, beside those of every world (ENV); `undefined` takes one of them away. */
  env?: Record<string, string | undefined>;
  /** The data folder of an earlier world, to go on with what it holds, as a server that starts again. */
  dataDir?: string;
  /** The clock stands at this time (ISO, or ms) until it is moved. Left out, it is the real time and goes on. */
  at?: string | number;
}

/** What the tests' servers have set: accounts, pages, room for many people, and callers believed about where they come from. */
const ENV = {
  MODE: 'server',
  PAGES: 'on',
  // Tests make many accounts; the default of 8 places is tested in entry/places.test.ts.
  MAX_WORKSPACES: '100',
  TRUSTED_PROXIES: '127.0.0.1',
  DEVICE_NOTIFICATIONS: 'off',
};

/** One moment for every test. */
export const DAY_MS = 24 * 60 * 60 * 1000;

const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class World {
  readonly dataDir: string;
  /** The addresses of the page and of the tiles, as people see them. */
  readonly origin: string;
  readonly widgetOrigin: string;
  /** Every line the server logged. */
  readonly log: string[] = [];
  env: Readonly<Record<string, string>>;
  readonly #ports: { page: number; tiles: number };
  readonly #settings: TrialSettings;
  #hub: TrialHub;
  readonly #cookies = new Map<string, string>();
  readonly #tokens = new Map<string, Promise<string>>();
  readonly #streams: EventStream[] = [];
  readonly #lives = new Set<Live>();
  #marks = 0;
  #db: DatabaseSync | null = null;
  #closed = false;

  constructor(hub: TrialHub, env: Record<string, string>, settings: TrialSettings) {
    this.#hub = hub;
    this.#settings = settings;
    this.env = env;
    this.dataDir = env.DATA_DIR!;
    this.#ports = { page: Number(env.PORT), tiles: Number(env.WIDGET_PORT) };
    this.origin = env.PUBLIC_ORIGIN!;
    this.widgetOrigin = env.WIDGET_ORIGIN!;
  }

  // --- people --------------------------------------------------------------------------------

  /** Somebody with an account and a workspace of their own to connect, signed in here. */
  async addUser(handle: string, name = `${handle[0]!.toUpperCase()}${handle.slice(1)} Example`, more: Omit<NewPerson, 'handle' | 'name'> = {}): Promise<void> {
    const { session } = await this.#hub.person({ handle, name, ...more });
    this.#cookies.set(handle, this.cookie(session));
  }

  async addUsers(...handles: string[]): Promise<void> {
    for (const handle of handles) await this.addUser(handle);
  }

  /** A new session for an account that is there already, which `as` uses from now on. Its cookie. */
  async session(handle: string): Promise<string> {
    const { session } = await this.#hub.session(handle);
    this.#cookies.set(handle, this.cookie(session));
    return this.cookie(session);
  }

  /** The cookie of a session, with the name it has at this address. */
  cookie(session: string): string {
    return `${this.origin.startsWith('https:') ? '__Host-board_session' : 'board_session'}=${session}`;
  }

  /** The Cookie header that `as` sends for this person. */
  cookieOf(handle: string): string {
    return this.#cookies.get(handle) ?? '';
  }

  /** The account's workspace token, made when it is first asked for. */
  tokenFor(handle: string): Promise<string> {
    let token = this.#tokens.get(handle);
    if (!token) this.#tokens.set(handle, (token = this.newToken(handle)));
    return token;
  }

  /** A new workspace token, which ends the one before. */
  async newToken(handle: string): Promise<string> {
    const token = /\bbw_[\w-]{43}\b/.exec(await this.admin('workspace-token', handle))?.[0];
    if (!token) throw new Error(`no workspace token for ${handle}`);
    if (this.#tokens.has(handle)) this.#tokens.set(handle, Promise.resolve(token));
    return token;
  }

  /** Moves an account's workspace: its board to the server (`hub`; the board of a new account, if it had none), to a machine of its own (`byo`), or to one the server makes. */
  workspace(handle: string, to: WorkspaceMode): Promise<void> {
    return this.#hub.workspace(handle, to);
  }

  /** The administrator marks the workspace as running with separate users, or takes the mark away, as scripts/add-workspace does. */
  async separateUsers(handle: string, on = true): Promise<void> {
    await this.admin('separate-users', handle, on ? 'on' : 'off');
  }

  /** Whether the account's workspace is connected, as its page has it. */
  async online(handle: string): Promise<boolean> {
    return (await this.api('GET', '/api/agents', { as: handle })).body.workspace.online;
  }

  // --- requests ------------------------------------------------------------------------------

  /** A request to the page's address. An address in place of a path goes there as it is, with its own Host. */
  request(method: string, path: string, init: RequestInit = {}): Promise<Response> {
    return this.#send(this.#ports.page, this.origin, method, path, init);
  }

  /** A request to the tiles' address. */
  widget(path: string, init: RequestInit = {}, method = 'GET'): Promise<Response> {
    return this.#send(this.#ports.tiles, this.widgetOrigin, method, path, init);
  }

  async #send(port: number, origin: string, method: string, path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && init.raw === undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
    if (init.as) headers.set('cookie', this.cookieOf(init.as));
    if (init.token) headers.set('authorization', `Bearer ${/^b[a-z]+_/.test(init.token) ? init.token : await this.tokenFor(init.token)}`);
    if (init.from) headers.set('x-forwarded-for', init.from);
    // A browser sends the server's own origin, whatever address the test reaches it at.
    if (method !== 'GET' && !init.noOrigin && !headers.has('origin')) headers.set('origin', this.origin);
    const body = init.raw ?? (init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body));
    const answer = await send({ port, lives: this.#lives }, path.startsWith('/') ? `${origin}${path}` : path, { method, headers, body, signal: init.signal });
    await this.caughtUp();
    return answer;
  }

  async api<T = any>(method: string, path: string, init: RequestInit = {}): Promise<Answer<T>> {
    const res = await this.request(method, path, init);
    const text = await res.text();
    this.noNumberIn(text, `the answer to ${method} ${path}`);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    // Two answers that are alike are equal, whatever second each was given in.
    res.headers.delete('date');
    return { status: res.status, body, text, headers: res.headers };
  }

  // --- event streams -------------------------------------------------------------------------

  /** Reads an event stream of the page's address until the test or the world ends. */
  async events(path: string, init: RequestInit = {}): Promise<EventStream> {
    const controller = new AbortController();
    const stream = await readEvents(await this.request('GET', path, { ...init, signal: controller.signal }), controller);
    this.#streams.push(stream);
    return stream;
  }

  /** The runner's trigger stream, held open with the account's workspace token; `knows` as a runner in its container says it (crates/runner/src/hub). */
  runner(handle: string, knows = 'intake'): Promise<EventStream> {
    return this.events('/api/workspace/triggers', { token: handle, headers: { 'x-board-knows': knows } });
  }

  /** The person's event stream, as the page holds it open. */
  shell(handle: string): Promise<EventStream> {
    return this.events('/api/events', { as: handle });
  }

  /** Answers a trigger as the runner. */
  async answer(handle: string, id: string, ok: boolean, message = ''): Promise<number> {
    return (await this.request('POST', `/api/workspace/triggers/${id}/result`, { token: handle, body: { ok, message } })).status;
  }

  /**
   * Waits until every open stream has what the server said on it until now, and `log` its lines. Every
   * request does so before it answers, so that a test can say right after it what a page or a runner was
   * told, or that they were told nothing. On the wire they are connections of their own, in no order.
   */
  async caughtUp(): Promise<void> {
    if (this.#closed) return;
    const mark = ++this.#marks;
    const waiting = [...this.#lives];
    this.log.push(...(await this.#hub.told(mark)).log.map(plainLine));
    // A stream is not waited for longer: its test reads nothing of it.
    const until = performance.now() + 500;
    for (const live of waiting) while (!live.over && live.mark < mark && performance.now() < until) await later(1);
    // Who reads a stream takes what has come in this turn.
    await new Promise((resolve) => setImmediate(resolve));
  }

  /** The lines of the log of one event, or of those that begin so (`takedown.`). */
  logged(event: string): string[] {
    return this.log.filter((line) => (event.endsWith('.') ? line.startsWith(event) : line.split(/[\s:]/, 1)[0] === event));
  }

  // --- time ----------------------------------------------------------------------------------

  /** Makes one round of something the server otherwise does again and again by itself, or of all of that. */
  async round(name?: Round): Promise<void> {
    await this.#hub.round(name);
    await this.caughtUp();
  }

  /** Waits until nothing goes on that the server began by itself or after an answer, and that waits for nobody and no time. */
  async settled(): Promise<void> {
    await this.#hub.settled();
    await this.caughtUp();
  }

  /** What the server asked of its database since the last time, and how SQLite answers each statement. */
  plans(): Promise<Record<string, string[]>> {
    return this.#hub.plans();
  }

  /** Moves the clock on. */
  async pass(ms: number): Promise<number> {
    return (await (await theTrial()).clock({ by: ms })).now;
  }

  /** Sets the clock, which stands there from now on. */
  async setClock(at: string | number): Promise<number> {
    return (await (await theTrial()).clock({ at: typeof at === 'string' ? Date.parse(at) : at })).now;
  }

  /** The server's time. */
  async now(): Promise<number> {
    return this.pass(0);
  }

  // --- the operator --------------------------------------------------------------------------

  /** A command of the admin CLI, whatever it ends with. */
  async tryAdmin(...args: string[]): Promise<AdminRun> {
    return this.adminReading('', ...args);
  }

  /** The same for a command that reads its standard input, such as the import of an account. */
  async adminReading(input: string, ...args: string[]): Promise<AdminRun> {
    const run = await (await theTrial()).admin(this.env, this.#settings, args, input);
    await this.caughtUp();
    return run;
  }

  /** A command of the admin CLI that must do what it was asked; what it said. */
  async admin(...args: string[]): Promise<string> {
    const { code, out, err } = await this.tryAdmin(...args);
    if (code !== 0) throw new Error(`admin ${args.join(' ')} ended with ${code}: ${err.join('\n')}`);
    return out.join('\n');
  }

  /**
   * The server's own database, for what nobody can ask it: what is left of an account, or a row as an
   * earlier version left it. Its form is kept on the disk (docs/architecture/08-concepts.md), so it is no inside.
   */
  get db(): DatabaseSync {
    if (!this.#db) {
      this.#db = new DatabaseSync(path.join(this.dataDir, 'hub.sqlite'));
      this.#db.exec('PRAGMA busy_timeout = 5000');
    }
    return this.#db;
  }

  /** What is kept of one account, in the file of its own. */
  file(handle: string): AccountFile {
    return new AccountFile(this.dataDir, idFor(handle));
  }

  noNumberIn(text: string, where: string): void {
    noNumberIn(() => this.db, text, where);
  }

  /** The server stops and starts again with what it keeps, after `meanwhile`, and with these settings changed. Event streams end; people and runners have to come back. */
  async restart(meanwhile: () => void | Promise<void> = () => {}, env: Record<string, string> = {}): Promise<void> {
    await this.#stop();
    await meanwhile();
    this.env = { ...this.env, ...env };
    this.#hub = await (await theTrial()).hub({ ...this.env }, this.#settings);
    this.#closed = false;
    await this.caughtUp();
  }

  /** Stops the server; its data stays until the test file ends. */
  close(): Promise<void> {
    return this.#stop();
  }

  async #stop(): Promise<void> {
    if (this.#closed) return;
    await this.caughtUp();
    this.#closed = true;
    const told = this.#streams.flatMap((stream) => stream.events.map((event) => JSON.stringify(event)));
    for (const stream of this.#streams.splice(0)) stream.close();
    try {
      for (const event of told) this.noNumberIn(event, 'an event');
      for (const line of this.log) this.noNumberIn(line, 'the log');
    } finally {
      this.#db?.close();
      this.#db = null;
      await this.#hub.close();
    }
  }
}

/** A line of the log without its time and level. */
function plainLine(line: string): string {
  return line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z (?:info|warn) +/, '');
}

const open: World[] = [];
/** Those that were made last, of which a test that failed shows what their servers said. */
const latest: World[] = [];

export const latestLogs = (): string[] => latest.map(({ log }) => log.slice(-100).join('\n'));

export async function createWorld({ env = {}, dataDir, at, ...settings }: WorldOptions = {}): Promise<World> {
  const trial = await theTrial();
  await trial.clock({ at: at === undefined ? null : typeof at === 'string' ? Date.parse(at) : at });
  const [port, widgetPort] = [await freePort(), await freePort()];
  const folder = dataDir ?? (await tempDir('tilee-world-'));
  const all = {
    ...ENV,
    PORT: String(port),
    WIDGET_PORT: String(widgetPort),
    PUBLIC_ORIGIN: `http://localhost:${port}`,
    WIDGET_ORIGIN: `http://localhost:${widgetPort}`,
    DATA_DIR: folder,
    SHELL_DIST_DIR: path.join(folder, 'no-shell'),
    ...env,
  };
  const given = Object.fromEntries(Object.entries(all).filter((one): one is [string, string] => one[1] !== undefined));
  const world = new World(await trial.hub(given, settings), given, settings);
  open.push(world);
  latest.unshift(world);
  latest.length = Math.min(latest.length, 2);
  await world.caughtUp();
  return world;
}

/** Closes every world a test left open. */
export async function closeWorlds(): Promise<void> {
  for (const world of open.splice(0)) await world.close();
}

export { idFor };
