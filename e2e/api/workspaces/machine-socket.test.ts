// The way to the server for its machines: a socket in a folder that they share, and a token for each. Nothing of
// it is on the network.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { Making } from '../support/making-world.ts';
import { inventoryOf, oversizedRequest, socketRequest, StandInProvisioner } from '../support/stand-in-provisioner.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const PATHS = [
  ['GET', '/api/provisioner/jobs'],
  ['POST', '/api/provisioner/jobs/pj_AAAAAAAAAAAAAAAAAAAAAA/events'],
  ['PUT', '/api/provisioner/inventory'],
  ['POST', '/api/provisioner/admin'],
] as const;
const bodyFor = (method: string) => (method === 'GET' ? undefined : { step: 'accepted' });

describe('the socket', () => {
  /** What the server says when it does not start. */
  const refusal = async (socket: string) => {
    const started = await createWorld({ env: { PROVISIONER_SOCKET: socket } }).catch((error: Error) => error);
    if (!(started instanceof Error)) throw new Error(`it started with ${socket}`);
    return started.message;
  };

  test('has a short, whole path, or is not there', async () => {
    for (const wrong of ['hub.sock', 'run/hub.sock', '/run/board-provision/', '/run/../etc/hub.sock', `/${'x'.repeat(100)}`]) expect(await refusal(wrong), wrong).toContain('PROVISIONER_SOCKET');
    await createWorld({ env: { PROVISIONER_SOCKET: '' } });
  });

  test('is its folder’s group’s, and goes with the server', async () => {
    const { world } = await Making.world();
    const socket = world.env.PROVISIONER_SOCKET!;
    const { mode, gid } = fs.lstatSync(socket);
    expect([mode & 0o777, gid]).toEqual([0o660, fs.statSync(path.dirname(socket)).gid]);
    await world.close();
    expect(fs.existsSync(socket)).toBe(false);
  });

  test('takes the place of one that a server left behind, and of nothing else', async () => {
    const folder = await tempDir('tilee-socket-');
    const socket = path.join(folder, 'hub.sock');
    // Whoever is killed leaves the socket where it listened.
    expect(spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]).signal).toBe('SIGKILL');
    expect(fs.lstatSync(socket).isSocket()).toBe(true);
    const world = await createWorld({ env: { PROVISIONER_SOCKET: socket } });
    expect((await socketRequest(socket, 'GET', '/api/provisioner/jobs')).status).toBe(401);
    await world.close();

    fs.writeFileSync(socket, 'keep me');
    expect(await refusal(socket)).toMatch(/PROVISIONER_SOCKET: .*hub\.sock: a file of that name exists and is not a socket/);
    expect(fs.readFileSync(socket, 'utf8')).toBe('keep me');
    fs.rmSync(socket);
    const other = net.createServer();
    await new Promise<void>((resolve) => other.listen(socket, resolve));
    expect(await refusal(socket)).toContain('another process listens on it');
    expect(fs.lstatSync(socket).isSocket()).toBe(true);
    await new Promise((resolve) => other.close(resolve));
    expect(await refusal(path.join(folder, 'missing', 'hub.sock'))).toMatch(/its folder .*missing does not exist/);
  });
});

test('its paths are on the socket alone, and nothing else is there', async () => {
  const { world } = await Making.world();
  const token = (await world.admin('provisioner-token')).trim();
  for (const [method, url] of [['GET', '/api/health'], ['GET', '/api/me'], ['GET', '/'], ['POST', '/api/provisioner/jobs'], ['DELETE', '/api/provisioner/inventory'], ['GET', '/api/provisioner/other']] as const) {
    expect((await socketRequest(world.env.PROVISIONER_SOCKET!, method, url, { token })).status, `${method} ${url}`).toBe(404);
  }
  for (const [method, url] of PATHS) {
    const headers = { authorization: `Bearer ${token}` };
    for (const [where, answer] of [['page', world.request(method, url, { headers, body: bodyFor(method) })], ['page, signed in', world.request(method, url, { as: 'ruth', body: bodyFor(method) })], ['tiles', world.widget(url, { headers, body: bodyFor(method) }, method)]] as const) {
      expect((await answer).status, `${method} ${url} at the ${where}`).toBe(404);
    }
  }
});

describe('a token', () => {
  test('of a machine is what the socket takes, and nothing else', async () => {
    const { world } = await Making.world();
    const socket = world.env.PROVISIONER_SOCKET!;
    await world.admin('provisioner-token');
    const basic = `Basic ${Buffer.from('a:b').toString('base64')}`;
    for (const [code, headers] of [
      ['token_required', {}],
      ['token_required', { cookie: world.cookieOf('ruth') }],
      ...[`Bearer bp_${'A'.repeat(43)}`, 'Bearer bp_short', `Bearer ${await world.tokenFor('ruth')}`, basic].map((authorization) => ['invalid_token', { authorization }] as const),
    ] as [string, Record<string, string>][]) {
      for (const [method, url] of PATHS) {
        const { status, body } = await socketRequest(socket, method, url, { headers, body: bodyFor(method) });
        expect([status, body.error.code], `${JSON.stringify(headers)} ${url}`).toEqual([401, code]);
      }
    }
  });

  test('of a machine counts nowhere else', async () => {
    const { world } = await Making.world();
    const token = (await world.admin('provisioner-token')).trim();
    for (const url of ['/api/me', '/api/workspace/triggers', '/api/check', '/api/onboarding']) expect((await world.request('GET', url, { headers: { authorization: `Bearer ${token}` } })).status, url).toBe(401);
  });

  test('is made by an operator for each machine, shown once, and ends the one before', async () => {
    const making = await Making.world();
    const { world } = making;
    const socket = world.env.PROVISIONER_SOCKET!;
    const first = await world.tryAdmin('provisioner-token');
    expect(first).toMatchObject({ code: 0, out: [expect.stringMatching(/^bp_[\w-]{43}$/)] });
    expect(first.err.join()).toContain('shown only this once');
    const token = first.out[0]!;
    expect(world.db.prepare('SELECT machine FROM provisioners').all()).toEqual([{ machine: 'main' }]);
    expect(JSON.stringify(world.db.prepare('SELECT * FROM provisioners').all())).not.toContain(token);
    const old = await making.machine('main', token);
    const renewed = await making.machine('main');
    await old.ended;
    expect([(await socketRequest(socket, 'GET', '/api/provisioner/jobs', { token })).body.error.code, old.open]).toEqual(['invalid_token', false]);
    const second = await making.machine('second');
    expect([(await second.inventory(inventoryOf('second'))).status, (await renewed.inventory(inventoryOf('main'))).status]).toEqual([200, 200]);
    for (const wrong of [['Not valid'], ['a', 'b']]) expect((await world.tryAdmin('provisioner-token', ...wrong)).code).toBe(2);
  });
});

test('what a machine says that it has is its own, whole, and not large', async () => {
  const making = await Making.world();
  const machine: StandInProvisioner = await making.machine();
  const good = inventoryOf('main', ['pia', 'quinn']) as any;
  expect((await machine.inventory(good)).body).toEqual({ ok: true });
  const withFirst = (change: object) => ({ ...good, workspaces: [{ ...good.workspaces[0], ...change }] });
  for (const body of [
    {}, { ...good, machine: 'second' }, { ...good, machine: 'Not A Machine' }, { ...good, extra: true },
    ...[{ ...good.capacity, maxWorkspaces: -1 }, { ...good.capacity, memoryBudget: 'twelve' }, { maxWorkspaces: 8 }].map((capacity) => ({ ...good, capacity })),
    ...[{ handle: '../etc' }, { running: 'yes' }, { deleteAt: 'soon' }, { memory: -5 }, { token: 'bw_x' }].map(withFirst),
    { ...good, workspaces: Array.from({ length: 1001 }, (_, i) => ({ ...good.workspaces[0], handle: `w${i}` })) },
  ]) {
    const { status, body: answer } = await machine.inventory(body);
    expect([status, answer.error.code], JSON.stringify(body).slice(0, 120)).toEqual([400, 'invalid_body']);
  }
  const large = (chunked: boolean) => oversizedRequest(machine.socketPath, 'PUT', '/api/provisioner/inventory', machine.token, 512 * 1024, chunked);
  expect((await large(false)).status).toBe(413);
  expect([0, 413]).toContain((await large(true)).status);
  expect(JSON.parse((making.world.db.prepare("SELECT inventory FROM provisioners WHERE machine = 'main'").get() as { inventory: string }).inventory)).toEqual(good);
});

test('an operator sees the open jobs, the last twenty that ended, and what each machine has', async () => {
  const making = await Making.world();
  expect(await making.world.admin('jobs')).toContain('No job is open');
  const machine = await making.machine();
  const { id } = await making.given('pia', machine);
  await machine.inventory(inventoryOf('main', ['pia']));
  for (const step of ['accepted', 'prepare'] as const) await machine.step(id, step);
  for (let i = 0; i < 22; i++) await machine.done((await making.given(`gone${i}`, machine)).id, false, 'full', `no room ${i}`);
  const jobs = await making.world.admin('jobs');
  expect(jobs).toMatch(new RegExp(`${id}\\s+create\\s+pia\\s+accepted\\s+prepare`));
  expect(jobs.match(/\bgone\d+\b/g)).toHaveLength(20);
  expect(jobs).toContain('no room 21');
  expect(jobs).toMatch(/Provisioner main: .*1 of 8 workspaces, memory 1610612736 of 12g/);
  expect(jobs).not.toMatch(/b[wp]_[\w-]{43}/);
});
