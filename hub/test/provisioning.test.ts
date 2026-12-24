// Making workspaces, over a real Unix socket in a temporary folder with a stand-in provisioner
// (stand-in-provisioner.ts): the setting and the listener, who gets in, the job stream and its
// tokens, every report and every refusal of the four paths, the 404 on TCP, the times (with a clock
// the tests move, and once with real timers), trying again and failing for good, the restart of the
// hub in every state, at most one open job per handle, the first visit's and the administrators'
// view of it, the mail that is only logged, and the admin CLI.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig, type HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import { EVENT_BODY_MAX, INVENTORY_BODY_MAX, ProvisionerSocketError } from '../src/provisioner-api.ts';
import { newJobId, PROVISION_TIMES, type JobRow } from '../src/provisioning.ts';
import { hashSecret } from '../src/secrets.ts';
import type { AdminAccountsResponse, NewInvitationResponse, Notice, OnboardingResponse, WorkspaceSetup } from '../src/shared/types.ts';
import { Database } from '../src/sqlite-db.ts';
import { cookiesFrom, freePort, idFor, readEvents, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { inventoryOf, oversizedRequest, socketRequest, StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import { BASE, createWorld, type World } from './world.ts';

const PASSWORD = 'correct horse battery staple';
const MIN = 60_000;
const FAILED_TEXT = "Your workspace couldn't be set up. The person who runs Tilee has been told and will fix it.";

let world: World;
let socket: string;
let ports: { port: number; widgetPort: number };
/** The hub's clock: real time, moved on by the tests. */
let offset = 0;
const now = () => Date.now() + offset;
const advance = (ms: number) => {
  offset += ms;
};
const streams: { close(): void }[] = [];
const provisioners: StandInProvisioner[] = [];

async function startWorld(config: Partial<HubConfig> = {}, options: HubOptions = {}): Promise<World> {
  const created = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 400,
    tokenCheckMs: 100,
    now,
    provisionSyncMs: 0,
    ...options,
    config: { ...ports, admins: ['ruth'], maxWorkspaces: 100, provisionerSocket: socket, ...config },
  });
  await created.hub.start();
  return created;
}

beforeEach(async () => {
  offset = 0;
  socket = path.join(await tempDir('hub-prov-'), 'hub.sock');
  ports = { port: await freePort(), widgetPort: await freePort() };
  world = await startWorld();
  world.addUser('ruth');
});

afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  for (const provisioner of provisioners.splice(0)) await provisioner.disconnect();
  await world.close();
});
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
const provisioning = () => server().provisioning!;

function admin(...args: string[]): { code: number; out: string[]; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, world.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line) }, now);
  return { code, out, err: err.join('\n') };
}

/** A provisioner's token from the admin CLI. */
function provisionerToken(machine?: string): string {
  const res = admin('provisioner-token', ...(machine ? [machine] : []));
  expect(res.code, res.err).toBe(0);
  return res.out[0]!;
}

/** A stand-in provisioner with a new token, holding its stream. */
async function provisioner(machine?: string, token = provisionerToken(machine)): Promise<StandInProvisioner> {
  const stand = new StandInProvisioner(socket, token);
  provisioners.push(stand);
  expect(await stand.connect()).toBe(200);
  return stand;
}

/** A new account made by an invitation from the page; its cookie. */
async function invited(handle: string): Promise<string> {
  const made = await world.api<NewInvitationResponse>('POST', '/api/admin/invitations', { as: 'ruth', body: { note: handle } });
  expect(made.status, made.text).toBe(201);
  const res = await world.request('POST', `/api/invites/${made.body.link.split('/').at(-1)}/accept`, { body: { handle, name: 'Pia Example', password: PASSWORD } });
  expect(res.status).toBe(201);
  return cookiesFrom(res).cookie;
}

async function call<T = any>(cookie: string, method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await world.request(method, url, { headers: { cookie }, body });
  return { status: res.status, body: (await res.json()) as T };
}

const workspaceOf = async (cookie: string): Promise<WorkspaceSetup> => (await call<OnboardingResponse>(cookie, 'GET', '/api/onboarding')).body.workspace;
const listed = async (handle: string) => (await world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'ruth' })).body.accounts.find((a) => a.handle === handle)!.workspace;

/** The runner of a workspace, holding its trigger stream with the token a create carried. */
async function runnerWith(token: string): Promise<EventStream> {
  const controller = new AbortController();
  const res = await world.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  const stream = await readEvents(res, controller);
  streams.push(stream);
  return stream;
}

/** The account's event stream, as the page holds it. */
async function pageStream(cookie: string): Promise<EventStream> {
  const controller = new AbortController();
  const res = await world.hub.shellApp.request(`${BASE}/api/events`, { headers: { cookie }, signal: controller.signal });
  const stream = await readEvents(res, controller);
  streams.push(stream);
  return stream;
}

function rows(sql: string, ...params: (string | number | null)[]): any[] {
  const db = new Database(path.join(world.hub.config.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

const jobsOf = (handle: string): JobRow[] => rows('SELECT * FROM workspace_jobs WHERE handle = ? ORDER BY created_at, rowid', handle) as JobRow[];
const jobOf = (handle: string): JobRow => jobsOf(handle).at(-1)!;
const tokenWorks = (token: string) => server().accounts.tokenAccount(token) !== null;

/** Accepts an invitation with a provisioner connected; the job it got. */
async function created(handle: string, stand: StandInProvisioner): Promise<{ cookie: string; job: StandInJob }> {
  const from = stand.jobs.length;
  const cookie = await invited(handle);
  const job = await stand.waitForJob((j) => j.handle === handle, 4000, from);
  return { cookie, job };
}

/** Closes the hub and starts it again on the same data and socket, as an update does. */
async function restart(): Promise<void> {
  const dataDir = world.hub.config.dataDir;
  for (const provisioner of provisioners.splice(0)) await provisioner.disconnect();
  for (const stream of streams.splice(0)) stream.close();
  await world.close();
  world = await startWorld({ dataDir });
  world.session('ruth');
}

// ---------------------------------------------------------------------------------------------

describe('the setting PROVISIONER_SOCKET', () => {
  it('is none when not set or empty; set, it is an absolute path short enough for a socket; a local hub never reads it', () => {
    expect(loadConfig({ MODE: 'server' }, []).provisionerSocket).toBeNull();
    expect(loadConfig({ MODE: 'server', PROVISIONER_SOCKET: '' }, []).provisionerSocket).toBeNull();
    expect(loadConfig({ MODE: 'server', PROVISIONER_SOCKET: ' /run/board-provision/hub.sock ' }, []).provisionerSocket).toBe('/run/board-provision/hub.sock');
    for (const bad of ['hub.sock', 'run/hub.sock', '/run/board-provision/', '/run/../etc/hub.sock', `/${'x'.repeat(100)}`]) {
      expect(() => loadConfig({ MODE: 'server', PROVISIONER_SOCKET: bad }, []), bad).toThrow(/PROVISIONER_SOCKET/);
    }
    expect(loadConfig({ PROVISIONER_SOCKET: '/run/board-provision/hub.sock' }, []).provisionerSocket).toBeNull();
  });

  it('not set, nothing of the provisioning is active: no socket, no job, and the retry path says so', async () => {
    const dataDir = world.hub.config.dataDir;
    await world.close();
    world = await startWorld({ dataDir, provisionerSocket: null });
    world.session('ruth');
    expect(fs.existsSync(socket)).toBe(false);
    expect(server().provisioning).toBeNull();
    const pia = await invited('pia');
    expect(jobsOf('pia')).toEqual([]);
    expect((await workspaceOf(pia)).state).toBe('none');
    const retry = await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('no_provisioner');
    // The provisioner's paths do not exist on TCP either.
    expect((await fetch(`http://127.0.0.1:${ports.port}/api/provisioner/jobs`)).status).toBe(404);
  });
});

describe('the listener', () => {
  it('listens on the socket with mode 660, and removes the socket when it stops', async () => {
    const stat = fs.lstatSync(socket);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o660);
    // Its group is its folder's: the group of the provisioner's process on a server.
    expect(stat.gid).toBe(fs.statSync(path.dirname(socket)).gid);
    await world.close();
    expect(fs.existsSync(socket)).toBe(false);
    world = await startWorld({ dataDir: world.hub.config.dataDir });
  });

  it('removes a socket an earlier run left behind, and only that', async () => {
    const dataDir = world.hub.config.dataDir;
    await world.close();
    // A process that listened there and was killed leaves its socket file.
    const killed = spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]);
    expect(killed.signal).toBe('SIGKILL');
    expect(fs.lstatSync(socket).isSocket()).toBe(true);
    world = await startWorld({ dataDir });
    expect(world.log.some((line) => line.includes('removed the socket an earlier run left'))).toBe(true);
    const res = await socketRequest(socket, 'GET', '/api/provisioner/jobs');
    expect(res.status).toBe(401);
  });

  it('refuses to start, and says why, when it cannot listen there; a file that is not a socket is left alone', async () => {
    const dataDir = world.hub.config.dataDir;
    await world.close();
    const attempt = async (config: Partial<HubConfig>): Promise<Error> => {
      const created = await createWorld({ routineTickMs: 0, provisionSyncMs: 0, config: { ...ports, dataDir, ...config } });
      try {
        await created.hub.start();
      } catch (error) {
        return error as Error;
      } finally {
        await created.close();
      }
      throw new Error('it started');
    };
    // A file of that name.
    fs.writeFileSync(socket, 'keep me');
    let error = await attempt({ provisionerSocket: socket });
    expect(error).toBeInstanceOf(ProvisionerSocketError);
    expect(error.message).toMatch(/PROVISIONER_SOCKET: the hub cannot listen on .*hub\.sock: a file of that name exists and is not a socket/);
    expect(fs.readFileSync(socket, 'utf8')).toBe('keep me');
    fs.rmSync(socket);
    // Another process listens on it.
    const other = net.createServer();
    await new Promise<void>((resolve) => other.listen(socket, resolve));
    try {
      error = await attempt({ provisionerSocket: socket });
      expect(error.message).toMatch(/another process listens on it/);
      expect(fs.lstatSync(socket).isSocket()).toBe(true);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
    // Its folder is not there.
    error = await attempt({ provisionerSocket: path.join(path.dirname(socket), 'missing', 'hub.sock') });
    expect(error.message).toMatch(/its folder .*missing does not exist/);
    // The TCP listeners did not start either.
    await expect(fetch(`http://127.0.0.1:${ports.port}/api/health`)).rejects.toThrow();
    world = await startWorld({ dataDir });
  });

  it('the hub’s own start says why and stops, without listening anywhere', async () => {
    const dir = await tempDir('hub-prov-main-');
    const missing = path.join(dir, 'no-such-folder', 'hub.sock');
    const started = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'main.ts')], {
      env: { ...process.env, MODE: 'server', DATA_DIR: path.join(dir, 'data'), PORT: String(await freePort()), WIDGET_PORT: String(await freePort()), PROVISIONER_SOCKET: missing },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(started.status).toBe(1);
    // A line of its own: a part that got ready beside it may have logged one too.
    expect(started.stderr.trim().split('\n')).toContain(`PROVISIONER_SOCKET: the hub cannot listen on ${missing}: its folder ${path.dirname(missing)} does not exist (on a server, the volume board-provision)`);
    expect(started.stdout).not.toMatch(/Board/);
  });

  it('serves the four paths and nothing else; on both TCP listeners they answer 404', async () => {
    const token = provisionerToken();
    for (const [method, url] of [
      ['GET', '/api/health'],
      ['GET', '/api/me'],
      ['GET', '/'],
      ['POST', '/api/provisioner/jobs'],
      ['DELETE', '/api/provisioner/inventory'],
      ['GET', '/api/provisioner/other'],
    ] as const) {
      const res = await socketRequest(socket, method, url, { token });
      expect(res.status, `${method} ${url}`).toBe(404);
    }
    for (const [method, url] of [
      ['GET', '/api/provisioner/jobs'],
      ['POST', '/api/provisioner/jobs/pj_AAAAAAAAAAAAAAAAAAAAAA/events'],
      ['PUT', '/api/provisioner/inventory'],
      ['POST', '/api/provisioner/admin'],
      ['GET', '/api/provisioner'],
    ] as const) {
      for (const port of [ports.port, ports.widgetPort]) {
        const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
        expect(res.status, `${method} ${url} on ${port}`).toBe(404);
      }
      // Also signed in, and through the app itself.
      expect((await world.api(method, url, { as: 'ruth', body: method === 'GET' ? undefined : {} })).status).toBe(404);
    }
  });
});

describe('who gets in', () => {
  it('only a provisioner’s token: none, a wrong one, a workspace token or a session get 401', async () => {
    provisionerToken();
    world.tokenFor('ruth');
    const session = `board_session=${server().accounts.createSession(idFor('ruth'))}`;
    const tries: [string, Record<string, string>][] = [
      ['token_required', {}],
      ['invalid_token', { authorization: `Bearer bp_${'A'.repeat(43)}` }],
      ['invalid_token', { authorization: 'Bearer bp_short' }],
      ['invalid_token', { authorization: `Bearer ${world.tokenFor('ruth')}` }],
      ['invalid_token', { authorization: `Basic ${Buffer.from('a:b').toString('base64')}` }],
      ['token_required', { cookie: session }],
    ];
    for (const [code, headers] of tries) {
      for (const [method, url] of [
        ['GET', '/api/provisioner/jobs'],
        ['POST', '/api/provisioner/jobs/pj_AAAAAAAAAAAAAAAAAAAAAA/events'],
        ['PUT', '/api/provisioner/inventory'],
      ] as const) {
        const res = await socketRequest(socket, method, url, { headers, body: method === 'GET' ? undefined : { step: 'accepted' } });
        expect(res.status, `${JSON.stringify(headers)} ${method} ${url}`).toBe(401);
        expect(res.body.error.code).toBe(code);
      }
    }
  });

  it('a revoked token is refused, and the stream it holds ends', async () => {
    const old = await provisioner();
    const fresh = provisionerToken();
    await old.ended;
    expect(old.open).toBe(false);
    const res = await socketRequest(socket, 'GET', '/api/provisioner/jobs', { token: old.token });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_token');
    const renewed = new StandInProvisioner(socket, fresh);
    provisioners.push(renewed);
    expect(await renewed.connect()).toBe(200);
    // Each machine has a token of its own; the earlier one of `main` stays revoked.
    const other = provisionerToken('second');
    expect((await socketRequest(socket, 'PUT', '/api/provisioner/inventory', { token: other, body: inventoryOf('second') })).status).toBe(200);
    expect((await socketRequest(socket, 'PUT', '/api/provisioner/inventory', { token: fresh, body: inventoryOf('main') })).status).toBe(200);
  });

  it('the provisioner’s token counts nowhere else', async () => {
    const token = provisionerToken();
    for (const url of ['/api/me', '/api/workspace/triggers', '/api/check', '/api/onboarding']) {
      const res = await world.api('GET', url, { headers: { authorization: `Bearer ${token}` } });
      expect(res.status, url).toBe(401);
    }
  });
});

describe('the job stream', () => {
  it('accepting an invitation queues the create job in the same transaction; a provisioner connected gets it at once, with a new token', async () => {
    const stand = await provisioner();
    const pia = await invited('pia');
    const job = await stand.waitForJob();
    expect(job.raw).toEqual({ id: expect.stringMatching(/^pj_[A-Za-z0-9_-]{22}$/), type: 'create', handle: 'pia', token: expect.stringMatching(/^bw_[A-Za-z0-9_-]{43}$/) });
    const row = jobOf('pia');
    expect(row).toMatchObject({ id: job.id, type: 'create', state: 'sent', machine: 'main', attempts: 0, token_hash: hashSecret(job.token!) });
    // The job was made with the account: at the same moment.
    expect(row.created_at).toBe(server().accounts.user(idFor('pia'))!.createdAt);
    // The token is the account's workspace token, kept only as its hash, and never logged.
    expect(server().accounts.tokenAccount(job.token!)).toMatchObject({ account: idFor('pia') });
    expect(JSON.stringify(rows('SELECT * FROM workspace_jobs'))).not.toContain(job.token);
    expect(JSON.stringify(rows('SELECT * FROM workspace_tokens'))).not.toContain(job.token);
    expect(world.log.join('\n')).not.toContain(job.token);
    expect(world.log.join('\n')).not.toContain(stand.token);
    expect(await workspaceOf(pia)).toEqual({ state: 'queued', step: null, requestedAt: row.created_at, since: expect.any(String), message: null });
  });

  it('without a provisioner the job waits; at every connection all jobs that have not ended come first, oldest first, each with a new token', async () => {
    await invited('pia');
    await invited('quinn');
    expect(jobsOf('pia').map((j) => j.state)).toEqual(['queued']);
    const first = await provisioner();
    await first.waitForJob((j) => j.handle === 'quinn');
    expect(first.jobs.map((j) => j.handle)).toEqual(['pia', 'quinn']);
    const [piaToken, quinnToken] = first.jobs.map((j) => j.token!);
    // Again at the next connection: the same jobs, new tokens, and the earlier ones stop working.
    await first.disconnect();
    const second = await provisioner('main', first.token);
    await second.waitForJob((j) => j.handle === 'quinn');
    expect(second.jobs.map((j) => [j.id, j.handle])).toEqual(first.jobs.map((j) => [j.id, j.handle]));
    expect(second.jobs[0]!.token).not.toBe(piaToken);
    expect(tokenWorks(piaToken!)).toBe(false);
    expect(tokenWorks(quinnToken!)).toBe(false);
    expect(tokenWorks(second.jobs[0]!.token!)).toBe(true);
    // A newer stream of the same machine replaces the older one.
    const third = new StandInProvisioner(socket, first.token);
    provisioners.push(third);
    expect(await third.connect()).toBe(200);
    await second.ended;
    expect(second.open).toBe(false);
    await third.waitForJob((j) => j.handle === 'quinn');
  });

  it('at most one job per handle is open', async () => {
    await invited('pia');
    expect(() => server().db.ask({ workspaces: { queueCreate: { handle: 'pia', job: newJobId() } } }, Date.now())).toThrow(/UNIQUE/);
    const retry = await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('not_failed');
    expect(jobsOf('pia')).toHaveLength(1);
  });
});

describe('what the provisioner reports', () => {
  it('refuses every body that is not one of the three, with 400 invalid_body, and a body too large with 413', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    const bad: unknown[] = [
      {},
      [],
      'accepted',
      null,
      { step: 'begin' },
      { step: 'accepted', extra: 1 },
      { step: 'accepted', held: true },
      { step: 'network', token: '0123456789abcdef' },
      { step: 'accepted', token: '0123456789abcde' },
      { step: 'accepted', token: '0123456789abcdefa' },
      { step: 'accepted', token: 'not-hexadecimal!' },
      { step: 'accepted', token: null },
      { held: false, until: null },
      { held: true, until: 'tomorrow' },
      { held: true, until: '2026-13-45T99:00:00Z' },
      { held: true, until: 42 },
      { done: false, ok: true },
      { done: true },
      { done: true, ok: 'yes' },
      { done: true, ok: true, code: 'docker_error', message: '', image: 'x' },
      { done: true, ok: false, code: null, message: '', image: null },
      { done: true, ok: false, message: 'no code' },
      { done: true, ok: false, code: 'no_connect', message: '', image: null },
      { done: true, ok: false, code: 'timeout', message: '', image: null },
      { done: true, ok: false, code: 'something', message: '', image: null },
      { done: true, ok: true, code: null, message: 'x'.repeat(501), image: null },
      { done: true, ok: true, code: null, message: 42, image: null },
      { done: true, ok: true, code: null, message: '', image: `board-workspace:${'x'.repeat(300)}` },
      { done: true, ok: true, code: null, message: '', image: 'board workspace' },
      { done: true, ok: true, code: null, message: '', image: '' },
      { done: true, ok: true, code: null, message: '', image: null, machine: 'main' },
    ];
    for (const body of bad) {
      const res = await stand.report(job.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('invalid_body');
    }
    const notJson = await stand.request('POST', `/api/provisioner/jobs/${job.id}/events`, { raw: '{ nope' });
    expect(notJson.status).toBe(400);
    expect(notJson.body.error.code).toBe('invalid_body');
    // A body over the limit: by its declared length, 413 before it is read; chunked, read only up to
    // the limit, after which the hub stops reading it and the connection closes.
    const declared = await oversizedRequest(socket, 'POST', `/api/provisioner/jobs/${job.id}/events`, stand.token, 4 * EVENT_BODY_MAX);
    expect(declared.status).toBe(413);
    expect(declared.body.error.code).toBe('payload_too_large');
    expect([0, 413]).toContain((await oversizedRequest(socket, 'POST', `/api/provisioner/jobs/${job.id}/events`, stand.token, 4 * EVENT_BODY_MAX, true)).status);
    // Nothing of it was taken.
    expect(jobOf('pia')).toMatchObject({ state: 'sent', step: null, message: null, image: null });
    // 500 characters are allowed, also when each takes more bytes.
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    expect((await stand.done(job.id, true, null, 'ü'.repeat(500))).status).toBe(200);
  });

  it('404 unknown_job for an id that names no job of this machine; 409 job_ended for one that ended', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    for (const id of ['pj_AAAAAAAAAAAAAAAAAAAAAA', 'nope', 'pj_short', `${job.id}x`]) {
      const res = await stand.step(id, 'accepted');
      expect(res.status, id).toBe(404);
      expect(res.body.error.code).toBe('unknown_job');
    }
    // Another machine's provisioner does not know this one's jobs.
    const other = new StandInProvisioner(socket, provisionerToken('second'));
    expect((await other.step(job.id, 'accepted')).body.error.code).toBe('unknown_job');
    // A job queued but never written to any stream is unknown to every provisioner.
    await stand.disconnect();
    await invited('quinn');
    expect((await stand.step(jobOf('quinn').id, 'accepted')).body.error.code).toBe('unknown_job');
    expect((await stand.done(job.id, false, 'full')).status).toBe(200);
    for (const body of [{ step: 'start' }, { held: true, until: null }, { done: true, ok: true, code: null, message: '', image: null }]) {
      const res = await stand.report(job.id, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error.code).toBe('job_ended');
    }
  });

  it('steps make it `making` with the last step; the account and the administrators hear each change', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    const page = await pageStream(cookie);
    const admins = await world.shell('ruth');
    expect((await stand.step(job.id, 'accepted')).body).toEqual({ ok: true });
    expect(await workspaceOf(cookie)).toMatchObject({ state: 'making', step: 'accepted' });
    await page.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).workspace.state === 'making');
    for (const step of ['network', 'volumes', 'prepare', 'start'] as const) {
      expect((await stand.step(job.id, step)).status).toBe(200);
      expect(await workspaceOf(cookie)).toMatchObject({ state: 'making', step });
      await page.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).workspace.step === step);
    }
    // A late `accepted` keeps the last step.
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    expect((await workspaceOf(cookie)).step).toBe('start');
    expect((await listed('pia')).setup).toMatchObject({ state: 'making', step: 'start' });
    await waitFor(() => (admins.events.filter((e) => e.event === 'invitations').length >= 5 ? true : undefined));
    // A step for a job that was sent and not yet accepted does not accept it.
    const second = await created('quinn', stand);
    const early = await stand.step(second.job.id, 'network');
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('not_accepted');
    expect(jobOf('quinn')).toMatchObject({ state: 'sent', step: null });
  });

  it('done with ok sets the administrator\'s mark of separate users, and the hub waits for the runner: `starting`, then `ready`', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    await stand.steps(job.id);
    expect(server().secretReports.marked(idFor('pia'))).toBe(false);
    expect((await stand.done(job.id, true, null, 'started board-ws-pia', 'board-workspace@sha256:0123')).status).toBe(200);
    expect(server().secretReports.marked(idFor('pia'))).toBe(true);
    expect(jobOf('pia')).toMatchObject({ state: 'done', code: null, message: 'started board-ws-pia', image: 'board-workspace@sha256:0123', ready_at: null });
    const done = jobOf('pia').updated_at;
    expect(await workspaceOf(cookie)).toEqual({ state: 'starting', step: null, requestedAt: jobOf('pia').created_at, since: done, message: null });
    expect((await listed('pia')).setup!.state).toBe('starting');
    const page = await pageStream(cookie);
    await runnerWith(job.token!);
    await page.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).workspace.state === 'ready');
    const ready = await workspaceOf(cookie);
    expect(ready).toEqual({ state: 'ready', step: null, requestedAt: jobOf('pia').created_at, since: jobOf('pia').ready_at, message: null });
    expect((await listed('pia')).setup!.state).toBe('ready');
    // The 3 minutes are over: nothing happens any more.
    advance(PROVISION_TIMES.connectMs + 1);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'done' });
  });

  it('a runner that connected before the end makes it ready at the end', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    await stand.steps(job.id);
    await runnerWith(job.token!);
    expect((await workspaceOf(cookie)).state).toBe('making');
    expect((await stand.done(job.id, true)).status).toBe(200);
    expect((await workspaceOf(cookie)).state).toBe('ready');
  });

  it('held: no limit counts while the provisioner holds a job; it reads as queued', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    const until = new Date(now() + 6 * 60 * MIN).toISOString();
    expect((await stand.held(job.id, until)).status).toBe(200);
    expect(jobOf('pia')).toMatchObject({ state: 'held', held_until: until });
    expect((await workspaceOf(cookie)).state).toBe('queued');
    advance(24 * 60 * MIN);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('held');
    // Released by the administrator: it runs.
    expect((await stand.held(job.id, null)).status).toBe(200);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    expect(jobOf('pia')).toMatchObject({ state: 'accepted', held_until: null });
  });

  it('a provisioner’s message never reaches the person or a page, and is kept without what a terminal would act on', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    await stand.steps(job.id);
    const message = '<b>disk</b> \u001b[31mfull\u001b[0m\nline two ‮evil';
    expect((await stand.done(job.id, false, 'memory_budget', message, null)).status).toBe(200);
    const kept = jobOf('pia').message!;
    expect(kept).not.toMatch(/[\u0000-\u001f‮]/);
    expect(kept).toContain('disk');
    const person = JSON.stringify((await call(cookie, 'GET', '/api/onboarding')).body);
    const admins = JSON.stringify((await world.api('GET', '/api/admin/accounts', { as: 'ruth' })).body);
    for (const shown of [person, admins]) {
      expect(shown).not.toContain('disk');
      expect(shown).not.toContain('memory_budget');
    }
    expect((await workspaceOf(cookie)).message).toBe(FAILED_TEXT);
    const listing = admin('jobs');
    expect(listing.code).toBe(0);
    expect(listing.out.join('\n')).toContain('memory_budget');
    expect(listing.out.join('\n')).toContain('disk');
    expect(listing.out.join('\n')).not.toMatch(/[\u001b‮]/);
  });
});

describe('a job whose script may run', () => {
  /** The fields of a job that a report must leave alone when it is refused. */
  const kept = (handle: string) => {
    const { state, step, updated_at, token_hash, held_until } = jobOf(handle);
    return { state, step, updated_at, token_hash, held_until };
  };

  it('a reconnection while a job is accepted writes nothing of it, and its token keeps working', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    await stand.step(job.id, 'prepare');
    const before = kept('pia');
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(again.jobs).toEqual([]);
    expect(kept('pia')).toEqual(before);
    expect(tokenWorks(job.token!)).toBe(true);
    // The script goes on, and ends.
    expect((await again.step(job.id, 'start')).status).toBe(200);
    expect((await again.done(job.id, true)).status).toBe(200);
    await runnerWith(job.token!);
    expect(jobOf('pia')).toMatchObject({ state: 'done', ready_at: expect.any(String) });
  });

  it('a reconnection while a job is sent or held writes it again with a new token, and the old one stops working', async () => {
    const stand = await provisioner();
    const sent = await created('sent', stand);
    const held = await created('held', stand);
    expect((await stand.held(held.job.id, null)).status).toBe(200);
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    await again.waitForJob((j) => j.handle === 'held');
    expect(again.jobs.map((j) => [j.id, j.handle])).toEqual([
      [sent.job.id, 'sent'],
      [held.job.id, 'held'],
    ]);
    const pairs: [StandInJob, StandInJob][] = [
      [sent.job, again.copy(sent.job.id)!],
      [held.job, again.copy(held.job.id)!],
    ];
    for (const [old, copy] of pairs) {
      expect(copy.token).not.toBe(old.token);
      expect(tokenWorks(old.token!)).toBe(false);
      expect(tokenWorks(copy.token!)).toBe(true);
      expect(jobOf(copy.handle)).toMatchObject({ state: 'sent', token_hash: hashSecret(copy.token!) });
    }
  });

  it('accepted with the token of an older copy is 409 stale_token, and the job stays sent; with the newest it is taken', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    const newer = await again.waitForJob((j) => j.id === job.id);
    const before = kept('pia');
    const stale = await again.report(job.id, { step: 'accepted', token: StandInProvisioner.tokenRef(job.token) });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('stale_token');
    expect(kept('pia')).toEqual(before);
    // Upper case names the same token.
    const upper = await again.report(job.id, { step: 'accepted', token: StandInProvisioner.tokenRef(newer.token)!.toUpperCase() });
    expect(upper.status).toBe(200);
    expect(jobOf('pia')).toMatchObject({ state: 'accepted', step: 'accepted' });
  });

  it('accepted without a token, or with one that is no copy’s, is 409 stale_token for a create', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    const before = kept('pia');
    for (const body of [{ step: 'accepted' }, { step: 'accepted', token: '0123456789abcdef' }]) {
      const res = await stand.report(job.id, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error.code).toBe('stale_token');
    }
    expect(kept('pia')).toEqual(before);
  });

  it('before accepted, the other steps and a good end are 409 not_accepted and change nothing; held and a refusal are taken', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    const before = kept('pia');
    for (const body of [{ step: 'network' }, { step: 'volumes' }, { step: 'prepare' }, { step: 'start' }, { done: true, ok: true, code: null, message: 'made', image: null }]) {
      const res = await stand.report(job.id, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error.code).toBe('not_accepted');
    }
    expect(kept('pia')).toEqual(before);
    expect(server().secretReports.marked(idFor('pia'))).toBe(false);
    // Held before it runs, and then accepted with its token.
    expect((await stand.held(job.id, null)).status).toBe(200);
    expect(jobOf('pia').state).toBe('held');
    expect((await stand.step(job.id, 'network')).body.error.code).toBe('not_accepted');
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    // A refusal comes without accepting.
    const refused = await created('quinn', stand);
    expect((await stand.done(refused.job.id, false, 'full', 'no room')).status).toBe(200);
    expect(jobOf('quinn')).toMatchObject({ state: 'failed', code: 'full' });
  });

  it('held for a job that is accepted is 409 already_accepted; accepted again with its token is 200 and changes nothing', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    expect((await stand.step(job.id, 'prepare')).status).toBe(200);
    const before = kept('pia');
    advance(1000);
    for (const until of [null, new Date(now() + MIN).toISOString()]) {
      const res = await stand.held(job.id, until);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_accepted');
    }
    // Said again after a lost answer: the step and the time it was accepted stay.
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    expect(kept('pia')).toEqual(before);
    // With another token it is still refused.
    expect((await stand.report(job.id, { step: 'accepted', token: '0123456789abcdef' })).body.error.code).toBe('stale_token');
  });

  it('a removal carries no token, and its accepted names none; the same order holds', async () => {
    const db = new Database(path.join(world.hub.config.dataDir, 'hub.sqlite'));
    const id = 'pj_RemovalRemovalRemova22';
    const at = new Date(now()).toISOString();
    db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES (?, 'gone', 'remove', 'queued', ?, ?)").run(id, at, at);
    db.close();
    const tokens = rows('SELECT * FROM workspace_tokens');
    const stand = await provisioner();
    const job = await stand.waitForJob((j) => j.id === id);
    expect(job.raw).toEqual({ id, type: 'remove', handle: 'gone' });
    expect(rows('SELECT * FROM workspace_tokens')).toEqual(tokens);
    expect((await stand.step(id, 'start')).body.error.code).toBe('not_accepted');
    expect((await stand.report(id, { step: 'accepted', token: '0123456789abcdef' })).body.error.code).toBe('stale_token');
    expect((await stand.step(id, 'accepted')).status).toBe(200);
    expect((await stand.step(id, 'accepted')).status).toBe(200);
    expect((await stand.held(id, null)).body.error.code).toBe('already_accepted');
    expect((await stand.done(id, true, null, 'removed', null)).status).toBe(200);
    expect(rows('SELECT state, token_hash FROM workspace_jobs WHERE id = ?', id)).toEqual([{ state: 'done', token_hash: null }]);
  });

  it('a job the provisioner had accepted when it restarted comes back as interrupted, and is tried again with a new token', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    await stand.step(job.id, 'volumes');
    // The provisioner restarts: its new stream gets nothing of the job, and it says what happened.
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    expect((await again.interrupted(job.id)).status).toBe(200);
    expect(jobOf('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'docker_error', message: 'interrupted by a restart' });
    expect((await workspaceOf(cookie)).state).toBe('queued');
    advance(PROVISION_TIMES.retryMs + 1);
    provisioning().tick();
    const retry = await again.waitForJob((j) => j.id === job.id);
    expect(retry.token).not.toBe(job.token);
    expect(tokenWorks(job.token!)).toBe(false);
    await again.steps(job.id);
    expect((await again.done(job.id, true)).status).toBe(200);
    await runnerWith(retry.token!);
    expect((await workspaceOf(cookie)).state).toBe('ready');
  });
});

describe('the inventory', () => {
  it('is kept for the machine of the token; every field is checked, and the body has a limit', async () => {
    const stand = await provisioner();
    expect((await stand.inventory(inventoryOf('main', ['pia', 'quinn']))).body).toEqual({ ok: true });
    const kept = rows('SELECT inventory, reported_at FROM provisioners WHERE machine = ?', 'main')[0];
    expect(JSON.parse(kept.inventory)).toEqual(inventoryOf('main', ['pia', 'quinn']));
    expect(kept.reported_at).toEqual(expect.any(String));
    const good = inventoryOf('main', ['pia']) as any;
    const withWorkspace = (change: object) => ({ ...good, workspaces: [{ ...good.workspaces[0], ...change }] });
    const bad: unknown[] = [
      {},
      { ...good, machine: 'second' },
      { ...good, machine: 'Not A Machine' },
      { ...good, extra: true },
      { ...good, capacity: { ...good.capacity, maxWorkspaces: -1 } },
      { ...good, capacity: { ...good.capacity, memoryBudget: 'twelve' } },
      { ...good, capacity: { maxWorkspaces: 8 } },
      withWorkspace({ handle: '../etc' }),
      withWorkspace({ running: 'yes' }),
      withWorkspace({ deleteAt: 'soon' }),
      withWorkspace({ memory: -5 }),
      withWorkspace({ token: 'bw_x' }),
      { ...good, workspaces: Array.from({ length: 1001 }, (_, i) => ({ ...good.workspaces[0], handle: `w${i}` })) },
    ];
    for (const body of bad) {
      const res = await stand.inventory(body);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(res.body.error.code).toBe('invalid_body');
    }
    expect((await oversizedRequest(socket, 'PUT', '/api/provisioner/inventory', stand.token, 2 * INVENTORY_BODY_MAX)).status).toBe(413);
    expect([0, 413]).toContain((await oversizedRequest(socket, 'PUT', '/api/provisioner/inventory', stand.token, 2 * INVENTORY_BODY_MAX, true)).status);
    // What was kept is still the good one.
    expect(JSON.parse(rows('SELECT inventory FROM provisioners WHERE machine = ?', 'main')[0].inventory)).toEqual(inventoryOf('main', ['pia', 'quinn']));
  });
});

describe('several machines', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  /** An inventory of a machine with `places`, of which `handles` take some, and memory for them all. */
  const roomFor = (machine: string, places: number, handles: string[] = []) => {
    const inventory = inventoryOf(machine, handles) as { capacity: object };
    return { ...inventory, capacity: { ...inventory.capacity, maxWorkspaces: places, memoryBudget: `${places * 1536}m` } };
  };
  /** Two machines that have reported how much room they have. */
  async function two(main: Record<string, unknown>, east: Record<string, unknown>): Promise<{ main: StandInProvisioner; east: StandInProvisioner }> {
    const stands = { main: await provisioner('main'), east: await provisioner('east') };
    expect((await stands.main.inventory(main)).status).toBe(200);
    expect((await stands.east.inventory(east)).status).toBe(200);
    return stands;
  }
  const machineOf = (handle: string) => jobOf(handle).machine;
  /** A create that ended well on whichever of the two it went to. */
  async function made(handle: string, stands: { main: StandInProvisioner; east: StandInProvisioner }): Promise<void> {
    await invited(handle);
    await waitFor(() => (machineOf(handle) === null ? undefined : true));
    const stand = stands[machineOf(handle) as 'main' | 'east'];
    const job = await stand.waitForJob((j) => j.handle === handle);
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
  }

  it('a new workspace goes where most more fit, counting those on their way there', async () => {
    const stands = await two(roomFor('main', 3, ['a', 'b']), roomFor('east', 4, ['c']));
    for (const handle of ['pia', 'quinn', 'rosa', 'sam']) await invited(handle);
    // Three fit on east and one on main: east has more room until one is left on each, then the first connected.
    expect(['pia', 'quinn', 'rosa', 'sam'].map(machineOf)).toEqual(['east', 'east', 'main', 'east']);
    // The jobs travel to the machines on their own streams.
    await stands.main.waitForJob();
    expect(stands.main.jobs.map((j) => j.handle)).toEqual(['rosa']);
  });

  it('memory counts as much as places', async () => {
    const full = roomFor('main', 8, ['a']);
    await two({ ...full, capacity: { ...full.capacity, memoryBudget: '2g' } }, roomFor('east', 2));
    await invited('pia');
    expect(machineOf('pia')).toBe('east');
  });

  it('a start, a stop and a removal go to the machine that has the workspace, and wait while it is away', async () => {
    const stands = await two(roomFor('main', 2), roomFor('east', 4));
    await made('pia', stands);
    // Since then main has more room, and east names the workspace.
    expect((await stands.main.inventory(roomFor('main', 9))).status).toBe(200);
    expect((await stands.east.inventory(roomFor('east', 4, ['pia']))).status).toBe(200);
    await stands.east.disconnect();
    await waitFor(() => (provisioning().connectedTo('east') ? undefined : true));
    expect(provisioning().noStopOf('pia')).toBe("its machine's provisioner is not connected");
    expect(provisioning().queueRemove('pia', true)).toMatch(/^pj_/);
    provisioning().sync();
    await settle();
    expect(stands.main.jobs).toEqual([]);
    expect(jobOf('pia')).toMatchObject({ type: 'remove', state: 'queued', machine: null });
    const back = await provisioner('east', stands.east.token);
    expect(await back.waitForJob()).toMatchObject({ type: 'remove', handle: 'pia' });
  });

  it('without an inventory that names it, the machine its create ran on has it', async () => {
    const stands = await two(roomFor('main', 2), roomFor('east', 9));
    await made('pia', stands);
    expect(machineOf('pia')).toBe('east');
    const queued = provisioning().queueSleepJob('pia', 'stop');
    expect(queued.ok).toBe(true);
    expect(await stands.east.waitForJob((j) => j.type === 'stop')).toMatchObject({ handle: 'pia' });
    expect(stands.main.jobs).toEqual([]);
  });

  it('a machine that connects gets no job of a workspace of another one that is away, until that one is forgotten', async () => {
    const { east } = await two(roomFor('main', 2), roomFor('east', 4));
    await provisioners[0]!.disconnect();
    const { job } = await created('pia', east);
    // Its script had begun when it failed, so east may hold a part of the workspace: the next try is for east.
    await east.steps(job.id);
    await east.inventory(roomFor('east', 4, ['pia']));
    await east.disconnect();
    await waitFor(() => (provisioning().connectedTo('east') ? undefined : true));
    advance(16 * MIN);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'queued', code: 'timeout' });
    advance(2 * MIN);
    const main = await provisioner('main');
    await settle();
    expect(main.jobs).toEqual([]);
    expect(admin('forget-inventory', 'east').code).toBe(0);
    await main.disconnect();
    provisioning().sync();
    const again = await provisioner('main', main.token);
    expect(await again.waitForJob()).toMatchObject({ type: 'create', handle: 'pia' });
  });

  it("a machine's scripts may ask the hub about the workspaces it had made there, whatever the machine reports", async () => {
    const stands = await two(roomFor('main', 2), roomFor('east', 4));
    await made('pia', stands);
    await stands.east.disconnect();
    await waitFor(() => (provisioning().connectedTo('east') ? undefined : true));
    await made('quinn', { main: stands.main, east: stands.main });
    expect(['pia', 'quinn'].map(machineOf)).toEqual(['east', 'main']);
    // East says that it has both.
    await socketRequest(socket, 'PUT', '/api/provisioner/inventory', { token: stands.east.token, body: roomFor('east', 4, ['pia', 'quinn']) });
    const ask = async (...args: string[]) => {
      const answer = await socketRequest(socket, 'POST', '/api/provisioner/admin', { token: stands.east.token, body: { args } });
      expect(answer.status).toBe(200);
      return answer.body as { code: number; out: string[]; err: string[] };
    };
    expect(await ask('busy', 'pia')).toEqual({ code: 0, out: [], err: [] });
    expect((await ask('agents', 'pia')).out).toEqual(['reported never']);
    const token = await ask('workspace-token', 'pia');
    expect(token.code).toBe(0);
    expect(server().accounts.tokenAccount(token.out[0]!)).toMatchObject({ account: idFor('pia') });
    for (const command of ['workspace-token', 'busy', 'hold', 'revoke-token']) {
      expect(await ask(command, 'quinn'), command).toEqual({ code: 1, out: [], err: ['the hub had no workspace of "quinn" made on this machine'] });
    }
    for (const args of [['invite'], ['reset-password', 'pia'], ['provisioner-token', 'main'], ['agents']]) expect((await ask(...args)).code, args[0]).toBe(2);
    // The list of all says nothing of the others.
    for (const handle of ['pia', 'quinn']) expect(admin('wake', handle).code).toBe(0);
    const names = (lines: string[]) => lines.map((line) => line.split(' ')[0]).sort();
    expect(names(admin('workspaces').out)).toEqual(['pia', 'quinn']);
    expect(names((await ask('workspaces')).out)).toEqual(['pia']);
    expect((await socketRequest(socket, 'POST', '/api/provisioner/admin', { token: stands.east.token, body: { args: [] } })).status).toBe(400);
  });

  it('a create a machine had no room for goes to the next one, and fails for good only when none has room', async () => {
    const stands = await two(roomFor('main', 5), roomFor('east', 4));
    const { cookie } = await created('pia', stands.main);
    const id = jobOf('pia').id;
    const first = stands.main.jobs[0]!.token!;
    expect((await stands.main.done(id, false, 'memory_budget', 'no room here')).status).toBe(200);
    const moved = await stands.east.waitForJob((j) => j.id === id);
    expect(jobOf('pia')).toMatchObject({ state: 'sent', machine: 'east', attempts: 0 });
    expect(tokenWorks(first)).toBe(false);
    expect(tokenWorks(moved.token!)).toBe(true);
    expect((await workspaceOf(cookie)).state).toBe('queued');
    expect((await stands.east.done(id, false, 'full', 'no room here either')).status).toBe(200);
    expect(jobOf('pia')).toMatchObject({ state: 'failed', code: 'full', machine: 'east', attempts: 1 });
    expect(await workspaceOf(cookie)).toMatchObject({ state: 'failed', message: FAILED_TEXT });
    // The administrators' retry asks both again: a machine that had no room holds nothing of it.
    expect((await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' })).status).toBe(202);
    expect(await stands.main.waitForJob((j) => j.id !== id)).toMatchObject({ handle: 'pia' });
  });
});

describe('the times', () => {
  it('a job sent and not accepted within 2 minutes goes back to queued, and is written again only at the provisioner’s next connection', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    advance(PROVISION_TIMES.sentMs - 1000);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('sent');
    advance(2000);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('queued');
    expect((await workspaceOf(cookie)).state).toBe('queued');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stand.jobs).toHaveLength(1);
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    const second = await again.waitForJob();
    expect(second.id).toBe(job.id);
    expect(second.token).not.toBe(job.token);
    expect(jobOf('pia').state).toBe('sent');
    // A late answer to the job that waited is taken.
    expect((await again.step(job.id, 'accepted')).status).toBe(200);
  });

  it('a job with no end 10 minutes after accepted fails with timeout, is queued once more after 60 seconds with a new token, and fails for good the second time', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    // Steps do not move the limit: it counts from accepted.
    advance(5 * MIN);
    expect((await stand.step(job.id, 'prepare')).status).toBe(200);
    advance(5 * MIN - 1000);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('accepted');
    advance(2000);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'timeout', step: null });
    // The person sees no failure: it is tried again by itself.
    expect((await workspaceOf(cookie)).state).toBe('queued');
    expect(tokenWorks(job.token!)).toBe(true);
    advance(PROVISION_TIMES.retryMs - 1000);
    provisioning().tick();
    expect(stand.jobs).toHaveLength(1);
    advance(2000);
    provisioning().tick();
    const retry = await stand.waitForJob(() => true, 4000, 1);
    expect(retry.id).toBe(job.id);
    expect(retry.token).not.toBe(job.token);
    expect(tokenWorks(job.token!)).toBe(false);
    expect((await stand.step(job.id, 'accepted')).status).toBe(200);
    advance(PROVISION_TIMES.acceptedMs + 1);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'failed', attempts: 2, code: 'timeout' });
    // For good: the token it made is revoked, the administrators are told (logged while mail is not set up).
    expect(tokenWorks(retry.token!)).toBe(false);
    expect(world.log).toContain('mail.not-set-up workspace-failed @pia');
    expect(await workspaceOf(cookie)).toEqual({
      state: 'failed',
      step: null,
      requestedAt: jobOf('pia').created_at,
      since: jobOf('pia').updated_at,
      message: FAILED_TEXT,
      messageSaid: { code: 'workspace.failed', values: { app: 'Tilee' } },
    });
    expect((await listed('pia')).setup).toMatchObject({ state: 'failed', message: FAILED_TEXT });
  });

  it('a runner not connected 3 minutes after done fails the job with no_connect; tried once more, then for good', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    advance(PROVISION_TIMES.connectMs - 1000);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('done');
    advance(2000);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'no_connect' });
    expect((await workspaceOf(cookie)).state).toBe('queued');
    advance(PROVISION_TIMES.retryMs + 1);
    provisioning().tick();
    const retry = await stand.waitForJob(() => true, 4000, 1);
    await stand.steps(retry.id);
    expect((await stand.done(retry.id, true)).status).toBe(200);
    advance(PROVISION_TIMES.connectMs + 1);
    provisioning().tick();
    expect(jobOf('pia')).toMatchObject({ state: 'failed', attempts: 2, code: 'no_connect' });
    expect(tokenWorks(retry.token!)).toBe(false);
    expect((await workspaceOf(cookie)).state).toBe('failed');
  });

  it('docker_error, prepare_failed and start_failed are tried once more; every other code fails for good at once', async () => {
    const stand = await provisioner();
    let n = 0;
    for (const code of ['docker_error', 'prepare_failed', 'start_failed']) {
      const handle = `again${n++}`;
      const { job } = await created(handle, stand);
      expect((await stand.done(job.id, false, code)).status).toBe(200);
      expect(jobOf(handle)).toMatchObject({ state: 'queued', attempts: 1, code });
      expect(tokenWorks(job.token!)).toBe(true);
    }
    for (const code of ['invalid_job', 'busy', 'exists_unmanaged', 'not_managed', 'full', 'memory_budget', 'image_missing', 'hub_missing']) {
      const handle = `once${n++}`;
      const { job } = await created(handle, stand);
      expect((await stand.done(job.id, false, code)).status).toBe(200);
      expect(jobOf(handle), code).toMatchObject({ state: 'failed', attempts: 1, code });
      expect(tokenWorks(job.token!)).toBe(false);
      expect(world.log).toContain(`mail.not-set-up workspace-failed @${handle}`);
    }
  });

  it('the hub’s own timers fire by themselves', async () => {
    const dataDir = world.hub.config.dataDir;
    await world.close();
    world = await startWorld({ dataDir }, { now: undefined, provisionTimes: { sentMs: 500, acceptedMs: 1500, connectMs: 300, retryMs: 300 } });
    world.session('ruth');
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    // Sent, not accepted: back to queued.
    await waitFor(() => (jobOf('pia').state === 'queued' ? true : undefined));
    await stand.disconnect();
    const again = await provisioner('main', stand.token);
    await again.waitForJob((j) => j.id === job.id);
    expect((await again.step(job.id, 'accepted')).status).toBe(200);
    // Accepted, no end: timeout, then after the wait it goes out again by itself.
    await waitFor(() => (jobOf('pia').code === 'timeout' ? true : undefined));
    const retry = await again.waitForJob((j) => j.id === job.id, 4000, 1);
    expect((await again.step(retry.id, 'accepted')).status).toBe(200);
    expect((await again.done(retry.id, true)).status).toBe(200);
    // Done, no runner: fails for good, this second time.
    await waitFor(() => (jobOf('pia').state === 'failed' ? true : undefined));
    expect(jobOf('pia').code).toBe('no_connect');
  });
});

describe('trying again', () => {
  /** An account whose create failed for good. */
  async function failedFor(handle: string, stand: StandInProvisioner): Promise<{ cookie: string; job: StandInJob }> {
    const made = await created(handle, stand);
    expect((await stand.done(made.job.id, false, 'image_missing', 'board-workspace:latest is not there')).status).toBe(200);
    return made;
  }

  it('the retry path: 202 with a new job for a create that failed for good; 409 not_failed while it is open, once it ended well, or without one', async () => {
    const stand = await provisioner();
    const { cookie, job } = await failedFor('pia', stand);
    // The administrators' notices say so until it is tried again.
    const failures = async () => (await world.api('GET', '/api/notices', { as: 'ruth' })).body.notices.filter((n: Notice) => n.kind === 'admin-workspace-failed');
    expect(await failures()).toMatchObject([{ key: 'admin-workspace-failed:pia', group: 'admin', handle: 'pia' }]);
    const page = await pageStream(cookie);
    const res = await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ job: expect.stringMatching(/^pj_[A-Za-z0-9_-]{22}$/) });
    expect(res.body.job).not.toBe(job.id);
    const retry = await stand.waitForJob((j) => j.id === res.body.job);
    expect(await failures()).toEqual([]);
    await page.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).workspace.state === 'queued');
    // requestedAt stays when the first create was queued.
    expect((await workspaceOf(cookie)).requestedAt).toBe(jobsOf('pia')[0]!.created_at);
    for (const state of ['open', 'done', 'ready']) {
      if (state === 'done') {
        await stand.steps(retry.id);
        expect((await stand.done(retry.id, true)).status).toBe(200);
      }
      if (state === 'ready') await runnerWith(retry.token!);
      const refused = await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' });
      expect(refused.status, state).toBe(409);
      expect(refused.body.error.code).toBe('not_failed');
    }
    // A later try that succeeded after one failed for good: the person would be told by mail.
    expect(world.log).toContain('mail.not-set-up workspace-ready @pia');
    // Never had one: an account made without provisioning.
    world.addUser('olds');
    expect((await world.api('POST', '/api/admin/workspaces/olds/retry', { as: 'ruth' })).body.error.code).toBe('not_failed');
    expect((await world.api('POST', '/api/admin/workspaces/nobody/retry', { as: 'ruth' })).body.error.code).toBe('unknown_account');
  });

  it('a workspace made by hand after a failure is ready, and is not tried again', async () => {
    const stand = await provisioner();
    const { cookie } = await failedFor('pia', stand);
    // The administrator makes it with scripts/add-workspace, which asks for a token.
    await runnerWith(server().accounts.createWorkspaceToken(idFor('pia')));
    expect((await workspaceOf(cookie)).state).toBe('ready');
    expect((await world.api('POST', '/api/admin/workspaces/pia/retry', { as: 'ruth' })).body.error.code).toBe('not_failed');
  });

  it('the admin CLI’s provision does the same, and the hub gives the job out within its next look', async () => {
    const stand = await provisioner();
    const { cookie } = await failedFor('pia', stand);
    const page = await pageStream(cookie);
    const res = admin('provision', 'pia');
    expect(res.code, res.err).toBe(0);
    expect(res.out).toEqual([expect.stringMatching(/^pj_/)]);
    expect(jobOf('pia')).toMatchObject({ id: res.out[0], state: 'queued' });
    provisioning().sync();
    await stand.waitForJob((j) => j.id === res.out[0]);
    await page.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).workspace.state === 'queued');
    const again = admin('provision', 'pia');
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/has not failed/);
    expect(admin('provision', 'nobody').code).toBe(1);
    expect(admin('provision').code).toBe(2);
  });
});

describe('a restart of the hub', () => {
  it('in every state: the times count from what the database says, and the provisioner gets every job that has not ended when it connects again', async () => {
    const stand = await provisioner();
    // queued (never written), sent, accepted, held, done and waiting, a retry waiting its 60 seconds, failed, ready.
    const sent = await created('sent', stand);
    const accepted = await created('accepted', stand);
    await stand.step(accepted.job.id, 'accepted');
    await stand.step(accepted.job.id, 'prepare');
    const held = await created('held', stand);
    await stand.held(held.job.id, null);
    const waiting = await created('waiting', stand);
    await stand.steps(waiting.job.id);
    await stand.done(waiting.job.id, true);
    const again = await created('again', stand);
    await stand.done(again.job.id, false, 'docker_error');
    const failed = await created('failed', stand);
    await stand.done(failed.job.id, false, 'full');
    const ready = await created('ready', stand);
    await stand.steps(ready.job.id);
    await stand.done(ready.job.id, true);
    await runnerWith(ready.job.token!);
    await stand.disconnect();
    const queued = await invited('queued');
    const states = () => Object.fromEntries(['queued', 'sent', 'accepted', 'held', 'waiting', 'again', 'failed', 'ready'].map((h) => [h, jobOf(h).state]));
    expect(states()).toEqual({ queued: 'queued', sent: 'sent', accepted: 'accepted', held: 'held', waiting: 'done', again: 'queued', failed: 'failed', ready: 'done' });

    advance(30_000);
    await restart();
    // Nothing was due yet.
    provisioning().tick();
    expect(states()).toEqual({ queued: 'queued', sent: 'sent', accepted: 'accepted', held: 'held', waiting: 'done', again: 'queued', failed: 'failed', ready: 'done' });
    expect((await workspaceOf(queued)).state).toBe('queued');

    // The provisioner connects again: every job that has not ended, oldest first, but the retry only after its wait.
    const back = await provisioner('main', stand.token);
    await back.waitForJob((j) => j.handle === 'queued');
    // The accepted one is not: its script runs with the token it was given, which still works.
    expect(back.jobs.map((j) => j.handle)).toEqual(['sent', 'held', 'queued']);
    expect(states()).toMatchObject({ sent: 'sent', accepted: 'accepted', held: 'sent', queued: 'sent' });
    expect(tokenWorks(accepted.job.token!)).toBe(true);
    expect(tokenWorks(sent.job.token!)).toBe(false);
    // The provisioner goes on with what it was doing.
    expect((await back.step(accepted.job.id, 'start')).status).toBe(200);
    await back.held(held.job.id, null);

    // 3 minutes after done, the workspace that waits for its runner fails with no_connect; the retry's
    // 60 seconds are over: both go out.
    advance(PROVISION_TIMES.connectMs);
    provisioning().tick();
    expect(jobOf('waiting')).toMatchObject({ state: 'queued', code: 'no_connect' });
    await back.waitForJob((j) => j.handle === 'again');
    advance(PROVISION_TIMES.retryMs + 1);
    provisioning().tick();
    await back.waitForJob((j) => j.handle === 'waiting', 4000, 4);
    // What ended stays as it was.
    expect(jobOf('failed').state).toBe('failed');
    expect(jobOf('ready')).toMatchObject({ state: 'done', ready_at: expect.any(String) });
  });

  it('the limits of jobs from before a restart fire by themselves', async () => {
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    await stand.step(job.id, 'accepted');
    await stand.disconnect();
    const dataDir = world.hub.config.dataDir;
    await world.close();
    // Accepted 10 minutes ago, while the hub was down: due at once when it starts.
    advance(PROVISION_TIMES.acceptedMs + 1);
    world = await startWorld({ dataDir });
    await waitFor(() => (jobOf('pia').code === 'timeout' ? true : undefined));
    expect(jobOf('pia')).toMatchObject({ state: 'queued', attempts: 1 });
  });

  it('a runner that connects after a restart makes a workspace that waited ready', async () => {
    const stand = await provisioner();
    const { cookie, job } = await created('pia', stand);
    await stand.steps(job.id);
    await stand.done(job.id, true);
    advance(MIN);
    await restart();
    expect((await call(cookie, 'GET', '/api/onboarding')).body.workspace.state).toBe('starting');
    await runnerWith(job.token!);
    expect((await call(cookie, 'GET', '/api/onboarding')).body.workspace.state).toBe('ready');
    advance(PROVISION_TIMES.connectMs);
    provisioning().tick();
    expect(jobOf('pia').state).toBe('done');
  });
});

describe('the admin CLI', () => {
  it('provisioner-token prints a new token once for a machine, main when none is named, and keeps only its hash', () => {
    const first = admin('provisioner-token');
    expect(first.code, first.err).toBe(0);
    expect(first.out).toEqual([expect.stringMatching(/^bp_[A-Za-z0-9_-]{43}$/)]);
    expect(first.err).toMatch(/shown only this once/);
    const stored = rows('SELECT machine, token_hash FROM provisioners');
    expect(stored).toEqual([{ machine: 'main', token_hash: hashSecret(first.out[0]!) }]);
    expect(JSON.stringify(rows('SELECT * FROM provisioners'))).not.toContain(first.out[0]);
    expect(provisioning().machineFor(first.out[0]!)).toBe('main');
    const second = admin('provisioner-token', 'main');
    expect(provisioning().machineFor(first.out[0]!)).toBeNull();
    expect(provisioning().machineFor(second.out[0]!)).toBe('main');
    expect(admin('provisioner-token', 'Not valid').code).toBe(2);
    expect(admin('provisioner-token', 'a', 'b').code).toBe(2);
  });

  it('jobs lists the open jobs and the last 20 that ended, with their codes and messages', async () => {
    const empty = admin('jobs');
    expect(empty.code).toBe(0);
    expect(empty.out.join('\n')).toMatch(/No job is open/);
    const stand = await provisioner();
    const { job } = await created('pia', stand);
    // After pia's account: a handle a machine's report names is taken by no new account.
    await stand.inventory(inventoryOf('main', ['pia']));
    await stand.step(job.id, 'accepted');
    await stand.step(job.id, 'prepare');
    for (let i = 0; i < 22; i++) {
      const made = await created(`gone${i}`, stand);
      await stand.done(made.job.id, false, 'full', `no room ${i}`);
    }
    const res = admin('jobs');
    expect(res.code, res.err).toBe(0);
    const text = res.out.join('\n');
    expect(text).toMatch(new RegExp(`${job.id}\\s+create\\s+pia\\s+accepted\\s+prepare`));
    expect(text).toContain('no room 21');
    expect(text).not.toContain('no room 1\n');
    expect(res.out.filter((line) => /\bgone\d+\b/.test(line))).toHaveLength(20);
    expect(text).toMatch(/Provisioner main: .*1 of 8 workspaces, memory 1610612736 of 12g/);
    // Never a token.
    expect(text).not.toMatch(/b[wp]_[A-Za-z0-9_-]{43}/);
  });
});
