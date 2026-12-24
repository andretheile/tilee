// A server-mode hub for the tests (agents, sign-in, chat and the rest): users with sessions and
// workspace tokens, requests through the shell app as a browser or a runner would make them, and
// the event streams of both sides.

import { runAdmin } from '../src/admin-commands.ts';
import { sessionCookieName } from '../src/auth.ts';
import type { HubConfig } from '../src/config.ts';
import type { Records } from '../src/account-records.ts';
import type { Hub, HubOptions } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { createInvite, idFor, readEvents, serverConfig, tempDir, type EventStream } from './helpers.ts';
import { noNumberIn } from './numbers.ts';

export const BASE = 'http://localhost:4400';

/** What fetch takes as its second argument (the name RequestInit is this file's own). */
type FetchInit = ConstructorParameters<typeof Request>[1];

export interface RequestInit {
  /** Act with this user's session cookie. */
  as?: string;
  /** Act with this user's workspace token. */
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Leave out the Origin a browser sends with every state-changing request. */
  noOrigin?: boolean;
  /** A body as it is, such as a file's bytes or a stream; no Content-Type is set for it. */
  raw?: NonNullable<FetchInit>['body'];
  /**
   * Asked in the hub's process, not over the web front: the hub then sends or takes exactly what the test
   * reads or gives. On the wire the system's buffers hold a few MB for a caller that takes nothing.
   */
  inProcess?: boolean;
}

export interface World {
  hub: Hub;
  dataDir: string;
  /** Every line the hub logged about sign-ins. */
  log: string[];
  addUser(handle: string, name?: string): void;
  /** A new session for an account that exists already (made in an earlier world on the same data). */
  session(handle: string): void;
  tokenFor(handle: string): string;
  /** The account's records, as the hub has them (account-records.ts). */
  records(handle: string): Promise<Records>;
  request(method: string, path: string, init?: RequestInit): Promise<Response>;
  api<T = any>(method: string, path: string, init?: RequestInit): Promise<{ status: number; body: T; text: string }>;
  /** The runner's trigger stream, held open with the user's workspace token. */
  runner(handle: string, knows?: string): Promise<EventStream>;
  /** The user's event stream, as the page holds it open. */
  shell(handle: string): Promise<EventStream>;
  /** Answers a trigger as the runner. */
  answer(handle: string, id: string, ok: boolean, message?: string): Promise<number>;
  /**
   * The administrator marks the workspace as running with separate users, or takes the mark away,
   * with the admin CLI, as scripts/add-workspace does.
   */
  separateUsers(handle: string, on?: boolean): void;
  close(): Promise<void>;
}

export async function createWorld(options: HubOptions & { config?: Partial<HubConfig>; dataDir?: string } = {}): Promise<World> {
  const { config, dataDir: given, ...hubOptions } = options;
  // A data folder of an earlier world goes on with what it holds, as a hub restarted does.
  const dataDir = given ?? (await tempDir('hub-world-'));
  const log: string[] = [];
  const hub = createHub({ ...serverConfig(dataDir), ...config }, { log: (line) => log.push(line), ...hubOptions });
  // As a hub that starts: the runs it finds go on.
  await hub.context.server!.chat.load();
  const cookies = new Map<string, string>();
  const tokens = new Map<string, string>();
  const streams: EventStream[] = [];
  const server = () => hub.context.server!;

  const world: World = {
    hub,
    dataDir,
    log,
    addUser(handle, name = `${handle[0]!.toUpperCase()}${handle.slice(1)} Example`) {
      const accounts = server().accounts;
      const result = accounts.acceptInvite(createInvite(accounts, null), { handle, name, password: 'not used in these tests' });
      if (!result.ok) throw new Error(`could not create ${handle}`);
      // The name the hub reads for its origin (`__Host-board_session` for an https PUBLIC_ORIGIN).
      cookies.set(handle, `${sessionCookieName(hub.config)}=${accounts.createSession(idFor(handle))}`);
    },
    session(handle) {
      cookies.set(handle, `${sessionCookieName(hub.config)}=${server().accounts.createSession(idFor(handle))}`);
    },
    records: (handle) => server().accountRecords.of(idFor(handle)),
    tokenFor(handle) {
      let token = tokens.get(handle);
      if (!token) {
        token = server().accounts.createWorkspaceToken(idFor(handle));
        tokens.set(handle, token);
      }
      return token;
    },
    async request(method, path, init = {}) {
      const headers = new Headers(init.headers);
      if (init.body !== undefined && init.raw === undefined) headers.set('content-type', 'application/json');
      if (init.as) headers.set('cookie', cookies.get(init.as) ?? '');
      if (init.token) headers.set('authorization', `Bearer ${world.tokenFor(init.token)}`);
      // A browser sends the hub's own origin, whatever address the test reaches it at.
      if (method !== 'GET' && !init.noOrigin && !headers.has('origin')) headers.set('origin', hub.config.publicOrigin);
      const body = init.raw ?? (init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body));
      return hub.shellApp.request(`${BASE}${path}`, { method, headers, body, ...(init.raw instanceof ReadableStream ? { duplex: 'half' } : {}) } as FetchInit, init.inProcess ? {} : undefined);
    },
    async api(method, path, init = {}) {
      const res = await world.request(method, path, init);
      const text = await res.text();
      noNumberIn(hub, text, `the answer to ${method} ${path}`);
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: res.status, body, text };
    },
    async runner(handle, knows = 'folders, notes, notes-look, intake') {
      const controller = new AbortController();
      // As a runner in its container says it (runner/src/hub.ts).
      const res = await hub.shellApp.request(`${BASE}/api/workspace/triggers`, {
        headers: { authorization: `Bearer ${world.tokenFor(handle)}`, 'x-board-knows': knows },
        signal: controller.signal,
      });
      const stream = await readEvents(res, controller);
      streams.push(stream);
      return stream;
    },
    async shell(handle) {
      const controller = new AbortController();
      const res = await hub.shellApp.request(`${BASE}/api/events`, { headers: { cookie: cookies.get(handle) ?? '' }, signal: controller.signal });
      const stream = await readEvents(res, controller);
      streams.push(stream);
      return stream;
    },
    async answer(handle, id, ok, message = '') {
      return (await world.request('POST', `/api/workspace/triggers/${id}/result`, { token: handle, body: { ok, message } })).status;
    },
    separateUsers(handle, on = true) {
      const errors: string[] = [];
      const code = runAdmin(['separate-users', handle, on ? 'on' : 'off'], hub.config, { out: () => {}, err: (line) => errors.push(line) });
      if (code !== 0) throw new Error(`separate-users ${handle}: ${errors.join(' ')}`);
    },
    async close() {
      const told = streams.flatMap((stream) => stream.events.map((event) => JSON.stringify(event)));
      for (const stream of streams.splice(0)) stream.close();
      try {
        for (const event of told) noNumberIn(hub, event, 'an event');
        for (const line of log) noNumberIn(hub, line, 'the log');
      } finally {
        await hub.close();
      }
    },
  };
  return world;
}

/** What the runner reports with every agent: the levels of internet it gives (here all of them), the way it runs it, and the models its CLI listed (none). */
export const RUNS_WITH = { internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] as string[] };

/** A runner's report with Claude Code signed in and Codex installed but not signed in. */
export const REPORT = {
  agents: {
    claude: { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '', ...RUNS_WITH },
    codex: { installed: true, version: '0.172.0', signedIn: false, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
    grok: { installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
  },
};
