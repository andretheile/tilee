// The provisioner against the real hub's code (hub/src, as hub/test/world.ts starts it, with its
// socket in a temporary folder and a clock the test moves), with the stand-in docker and the real
// scripts. A job that waits for one of the two places is not accepted yet; when
// it waits longer than the hub's two minutes, the hub puts it back to queued and writes it again only
// at the provisioner's next connection, and a late `accepted` with its current token is still taken.
// No state may leave such a job stuck.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../../hub/src/admin-commands.ts';
import { Database } from '../../hub/src/sqlite-db.ts';
import { freePort, idFor, readEvents, removeTempDirs, tempDir, type EventStream } from '../../hub/test/helpers.ts';
import { BASE, createWorld, type World as HubWorld } from '../../hub/test/world.ts';
import { loadSettings } from '../src/config.ts';
import { Provisioner } from '../src/provisioner.ts';
import { cleanupTmp, FakeDocker, followed, LogLines, quiet, SCRIPTS, tmpDir, until } from './helpers.ts';

const PASSWORD = 'correct horse battery staple';
const MIN = 60_000;

interface Both {
  hub: HubWorld;
  provisioner: Provisioner;
  docker: FakeDocker;
  log: LogLines;
  /** Moves the hub's clock. */
  advance(ms: number): void;
  db(): Database;
  stop(): Promise<void>;
}

const opened: Both[] = [];
const streams: EventStream[] = [];
afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  for (const b of opened.splice(0)) await b.stop();
  cleanupTmp();
  await removeTempDirs();
});

async function both(): Promise<Both> {
  let offset = 0;
  const now = () => Date.now() + offset;
  const socket = path.join(await tempDir('pv-'), 'hub.sock');
  const hub = await createWorld({
    routineTickMs: 0,
    tokenCheckMs: 100,
    provisionSyncMs: 0,
    now,
    config: { port: await freePort(), widgetPort: await freePort(), admins: ['ruth'], maxWorkspaces: 100, provisionerSocket: socket },
  });
  await hub.hub.start();
  hub.addUser('ruth');
  const out: string[] = [];
  expect(runAdmin(['provisioner-token'], hub.hub.config, { out: (l) => out.push(l), err: () => {} }, now)).toBe(0);
  const dir = tmpDir('pv-p-');
  const tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, `${out[0]}\n`, { mode: 0o400 });
  fs.mkdirSync(path.join(dir, 'state'));
  const docker = new FakeDocker();
  docker.addHub();
  const settings = loadSettings({ PROVISION_SOCKET: socket, PROVISION_TOKEN_FILE: tokenFile, PROVISION_STATE_DIR: path.join(dir, 'state'), PROVISION_SCRIPTS_DIR: SCRIPTS, PROVISION_DOCKER: docker.program });
  const log = new LogLines();
  const provisioner = followed(new Provisioner({
    settings,
    log,
    base: { PATH: docker.searchPath, DOCKER_HOST: 'unix:///nonexistent/docker.sock', DOCKER_CONFIG: path.join(dir, 'docker-config') },
    bash: '/bin/bash',
    tickMs: 60_000,
    commandPollMs: 1000,
    inventoryMs: 60_000,
    stream: { minDelayMs: 20, maxDelayMs: 200, idleTimeoutMs: 60_000 },
  }));
  provisioner.start();
  await until('the provisioner on the hub\'s socket', () => provisioner.stream.connected);
  const b: Both = {
    hub,
    provisioner,
    docker,
    log,
    advance: (ms) => (offset += ms),
    db: () => new Database(path.join(hub.dataDir, 'hub.sqlite')),
    async stop() {
      await provisioner.stop(10_000);
      // What its stop does not wait for (the docker calls of an inventory, say), before the folders go.
      await quiet([provisioner]);
      await hub.close();
    },
  };
  opened.push(b);
  return b;
}

/** A new account made by an invitation from the page; its create is queued in the same step. */
async function invited(b: Both, handle: string): Promise<void> {
  const made = await b.hub.api('POST', '/api/admin/invitations', { as: 'ruth', body: { note: handle } });
  expect(made.status, made.text).toBe(201);
  const res = await b.hub.request('POST', `/api/invites/${String(made.body.link).split('/').at(-1)}/accept`, { body: { handle, name: `${handle} Example`, password: PASSWORD } });
  expect(res.status).toBe(201);
}

function job(b: Both, handle: string): { id: string; state: string; attempts: number; token_hash: string | null } {
  const db = b.db();
  try {
    return db.prepare('SELECT id, state, attempts, token_hash FROM workspace_jobs WHERE handle = ? ORDER BY created_at DESC LIMIT 1').get(handle) as { id: string; state: string; attempts: number; token_hash: string | null };
  } finally {
    db.close();
  }
}

/** The tokens the preparing containers got on their standard input, of one handle. */
const tokensGiven = (b: Both, handle: string) => b.docker.calls().filter((c) => c.args[0] === 'run' && c.stdin !== undefined && c.args.includes(`board-prep-${handle}`)).map((c) => c.stdin!.trim());
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

function gate(b: Both, ...names: string[]) {
  b.docker.update((s) => (s.faults.wait = names));
  return {
    waiting: (name: string) => fs.existsSync(path.join(b.docker.dir, `waiting-${name}`)),
    go: (name: string) => fs.writeFileSync(path.join(b.docker.dir, `go-${name}`), ''),
  };
}

/** The runner of the made workspace, holding its trigger stream with the token it was given: the workspace becomes ready. */
async function runner(b: Both, token: string): Promise<void> {
  const controller = new AbortController();
  const res = await b.hub.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  expect(res.status).toBe(200);
  streams.push(await readEvents(res, controller));
}

describe('with the real hub: waiting for a place is not being accepted', () => {
  it('a second create waits unaccepted while one runs; past the hub\'s two minutes it is queued again there, and its late accepted is still taken', async () => {
    const b = await both();
    const g = gate(b, 'board-ws-pia');
    await invited(b, 'pia');
    await until('pia\'s create at its docker run', () => g.waiting('board-ws-pia'), 40_000);
    await invited(b, 'rosa');
    await until('rosa written', () => job(b, 'rosa')?.state === 'sent');
    await new Promise((r) => setTimeout(r, 500));
    // Not accepted: it waits for a place, and the hub's ten minutes have not begun.
    expect(job(b, 'rosa').state).toBe('sent');
    expect(job(b, 'pia').state).toBe('accepted');
    // Past the two minutes (and far from the ten of the one that runs): back to queued, unanswered.
    b.advance(3 * MIN);
    b.hub.hub.context.server!.provisioning!.tick();
    expect(job(b, 'rosa').state).toBe('queued');
    expect(job(b, 'pia').state).toBe('accepted');
    g.go('board-ws-pia');
    // The place frees: accepted late, with the token it was written with, which is still the current one.
    await until('rosa made', () => job(b, 'rosa').state === 'done', 40_000);
    const given = tokensGiven(b, 'rosa');
    expect(given).toHaveLength(1);
    expect(job(b, 'rosa')).toMatchObject({ attempts: 0, token_hash: sha(given[0]!) });
    await runner(b, given[0]!);
    await until('ready', () => b.hub.hub.context.server!.provisioning!.setup(idFor('rosa'))?.state === 'ready');
    expect(job(b, 'pia').state).toBe('done');
  }, 120_000);

  it('a job that waits for a place and went back to queued gets its newer copy at a new connection, and runs with the newer token', async () => {
    const b = await both();
    const g = gate(b, 'board-ws-pia');
    await invited(b, 'pia');
    await until('pia\'s create at its docker run', () => g.waiting('board-ws-pia'), 40_000);
    await invited(b, 'rosa');
    await until('rosa written', () => job(b, 'rosa')?.state === 'sent');
    const first = job(b, 'rosa').token_hash;
    b.advance(3 * MIN);
    b.hub.hub.context.server!.provisioning!.tick();
    expect(job(b, 'rosa').state).toBe('queued');
    // A new connection (the provisioner's own, or after the hub went away): the hub writes rosa again, with a new token.
    b.provisioner.stream.reconnect();
    await until('rosa written anew', () => job(b, 'rosa').state === 'sent' && job(b, 'rosa').token_hash !== first, 20_000);
    g.go('board-ws-pia');
    await until('rosa made', () => job(b, 'rosa').state === 'done', 40_000);
    const given = tokensGiven(b, 'rosa');
    expect(given).toHaveLength(1);
    expect(sha(given[0]!)).toBe(job(b, 'rosa').token_hash);
    expect(sha(given[0]!)).not.toBe(first);
    await runner(b, given[0]!);
    await until('ready', () => b.hub.hub.context.server!.provisioning!.setup(idFor('rosa'))?.state === 'ready');
  }, 120_000);
});
