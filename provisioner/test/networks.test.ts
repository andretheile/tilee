// A subnet of its own for every workspace's network, with the real scripts and the stand-in docker
// and ip (helpers.ts): which block a new network gets, the check of the host's routes, two creates
// at once, and a workspace that keeps its network through --recreate. The arithmetic alone is in
// subnets.test.ts, real Docker in workspaces-docker.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, FakeDocker, runScript, SCRIPTS, world, type FakeCall, type World } from './helpers.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.stop();
  cleanupTmp();
});

const TOKEN = `bw_${'t'.repeat(43)}`;
const MUTATING = (c: FakeCall) => ['run', 'rm', 'stop', 'exec'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!);

function fresh(): FakeDocker {
  const d = new FakeDocker();
  d.addHub();
  return d;
}
const add = (d: FakeDocker, args: string[], env: Record<string, string> = {}) => runScript(SCRIPTS, 'add-workspace', args, { docker: d, input: `${TOKEN}\n`, env });
const subnet = (d: FakeDocker, handle: string) => d.read().networks[`board-ws-${handle}`]?.subnet;

describe('a new workspace\'s network gets the first free block of the range', () => {
  it('ann, bob and carol get the first three blocks of 10.84.0.0/16, each a /28', () => {
    const d = fresh();
    for (const h of ['ann', 'bob', 'carol']) expect(add(d, [h]).code).toBe(0);
    expect(['ann', 'bob', 'carol'].map((h) => subnet(d, h))).toEqual(['10.84.0.0/28', '10.84.0.16/28', '10.84.0.32/28']);
    const create = d.calls().find((c) => c.args[1] === 'create' && c.args.includes('board-ws-ann'))!;
    expect(create.args).toEqual(['network', 'create', '--driver', 'bridge', '--subnet', '10.84.0.0/28', '--label', 'board.workspace=ann', 'board-ws-ann']);
  });

  it('a block that overlaps any network on the machine is not free, whoever made it, and a freed one is used again', () => {
    const d = fresh();
    d.addNetwork('someone-elses', {}, '10.84.0.0/27');
    d.addNetwork('another-project', {}, '10.84.0.40/29');
    expect(add(d, ['ann']).code).toBe(0);
    expect(subnet(d, 'ann')).toBe('10.84.0.48/28');
    d.update((s) => delete s.networks['someone-elses']);
    expect(add(d, ['bob']).code).toBe(0);
    expect(subnet(d, 'bob')).toBe('10.84.0.0/28');
  });

  it('BOARD_WS_SUBNETS and BOARD_WS_SUBNET_SIZE choose the range and the size', () => {
    const d = fresh();
    expect(add(d, ['ann'], { BOARD_WS_SUBNETS: '10.200.16.0/20', BOARD_WS_SUBNET_SIZE: '29' }).code).toBe(0);
    expect(subnet(d, 'ann')).toBe('10.200.16.0/29');
    expect(add(d, ['bob'], { BOARD_WS_SUBNETS: '10.200.16.0/20', BOARD_WS_SUBNET_SIZE: '/24' }).code).toBe(0);
    expect(subnet(d, 'bob')).toBe('10.200.17.0/24');
  });

  it('a range or a size that is not one stops the script before Docker is changed', () => {
    const wrong: Record<string, string>[] = [{ BOARD_WS_SUBNETS: '10.84.1.0/16' }, { BOARD_WS_SUBNETS: 'ten' }, { BOARD_WS_SUBNET_SIZE: '30' }, { BOARD_WS_SUBNET_SIZE: '12' }];
    for (const env of wrong) {
      const d = fresh();
      d.clearCalls();
      const r = add(d, ['ann'], env);
      expect(r.code, JSON.stringify(env)).toBe(1);
      expect(r.stderr).toContain('BOARD_WS_SUBNETS=');
      expect(d.calls()).toEqual([]);
    }
  });

  it('a full range stops the script before anything changes', () => {
    const d = fresh();
    d.addNetwork('everything', {}, '10.84.0.0/16');
    d.clearCalls();
    const r = add(d, ['ann']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the range 10.84.0.0/16 is full');
    expect(d.calls().filter(MUTATING)).toEqual([]);
  });
});

describe('the host\'s routes', () => {
  it('a range that overlaps a route of the host is refused with exit code 2, naming it, and nothing changes', () => {
    const d = fresh();
    d.update((s) => (s.hostRoutes = ['default via 10.0.2.2 dev eth0', '10.0.2.0/24 dev eth0 proto kernel scope link', '10.84.128.0/17 via 10.8.0.1 dev tun0']));
    d.clearCalls();
    const r = add(d, ['ann']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the range 10.84.0.0/16 (BOARD_WS_SUBNETS) overlaps these routes');
    expect(r.stderr).toContain('10.84.128.0/17 dev tun0');
    expect(d.calls().filter(MUTATING)).toEqual([]);
    // Looked at twice, a second apart, before it refuses.
    expect(d.ipCalls()).toEqual([['-4', 'route', 'show'], ['-4', 'route', 'show']]);
    // Another range goes.
    expect(add(d, ['ann'], { BOARD_WS_SUBNETS: '10.85.0.0/16' }).code).toBe(0);
    expect(subnet(d, 'ann')).toBe('10.85.0.0/28');
  });

  it('the routes of Docker\'s own bridges and the default route do not count', () => {
    const d = fresh();
    for (const h of ['ann', 'bob']) expect(add(d, [h]).code).toBe(0);
    // The stand-in ip prints a route per network, ann's and bob's inside the range among them.
    expect(add(d, ['carol']).code).toBe(0);
    expect(subnet(d, 'carol')).toBe('10.84.0.32/28');
  });

  it('a network of Docker\'s removed right after the routes were read is not taken for one of the host\'s', () => {
    const d = fresh();
    expect(add(d, ['zed']).code).toBe(0);
    // As when a removal runs beside a create: the kernel still had zed's bridge's route when the
    // routes were read, and the network is gone the moment after.
    d.update((s) => (s.faults.removeAfterRoutes = 'board-ws-zed'));
    const r = add(d, ['ann']);
    expect(r.code, r.stderr).toBe(0);
    expect(d.read().networks['board-ws-zed']).toBeUndefined();
    expect(subnet(d, 'ann')).toBe('10.84.0.0/28');
    expect(d.ipCalls()).toHaveLength(2);
  });

  it('a workspace that keeps its network does not look at the routes', () => {
    const d = fresh();
    expect(add(d, ['ann']).code).toBe(0);
    d.update((s) => (s.hostRoutes = ['10.84.0.0/16 dev tun0']));
    const r = add(d, ['ann', '--recreate']);
    expect(r.code, r.stderr).toBe(0);
    expect(d.ipCalls()).toHaveLength(1);
  });
});

/** Makes this machine look like a Mac to the scripts: `uname` says Darwin (the stand-in comes first on the search path). */
function likeAMac(d: FakeDocker): void {
  fs.writeFileSync(path.join(d.dir, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
}
const hostNetwork = (d: FakeDocker) => d.calls().filter((c) => c.args[0] === 'run' && c.args.includes('host'));

describe('where the routes are read, without starting anything', () => {
  it('a create of the provisioner\'s carries the range scripts/start-provisioner checked, and reads no route', () => {
    const d = fresh();
    d.update((s) => (s.hostRoutes = ['10.84.0.0/16 dev tun0']));
    // As in the provisioner's container: no Docker of its own machine, so no route to read.
    const r = add(d, ['ann'], { DOCKER_HOST: 'tcp://docker.example:2376', BOARD_WS_ROUTES_CHECKED: '10.84.0.0/16' });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('The range 10.84.0.0/16 was checked against the host\'s routes when the provisioner started');
    expect(d.ipCalls()).toEqual([]);
    expect(hostNetwork(d)).toEqual([]);
    expect(subnet(d, 'ann')).toBe('10.84.0.0/28');
  });

  it('a create where the routes cannot be read, without that word (a provisioner started some other way), is refused, changing nothing', () => {
    const d = fresh();
    d.clearCalls();
    const r = add(d, ['ann'], { DOCKER_HOST: 'tcp://docker.example:2376' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('cannot be read from here (inside a container, or with a Docker elsewhere)');
    expect(r.stderr).toContain('start the provisioner with it; nothing was changed');
    expect(d.calls().filter(MUTATING)).toEqual([]);
    expect(hostNetwork(d)).toEqual([]);
  });

  it('a word for another range than the create\'s is refused, changing nothing', () => {
    const d = fresh();
    d.clearCalls();
    const r = add(d, ['ann'], { DOCKER_HOST: 'tcp://docker.example:2376', BOARD_WS_ROUTES_CHECKED: '10.90.0.0/16' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the provisioner was started with the range 10.90.0.0/16 checked against the host\'s routes, and this create is for 10.84.0.0/16');
    expect(d.calls().filter(MUTATING)).toEqual([]);
  });

  it('on a Mac with Docker Desktop the check is left out, saying so in one line; so is it for a provisioner started there', () => {
    const d = fresh();
    likeAMac(d);
    d.update((s) => (s.hostRoutes = ['10.84.0.0/16 dev utun3']));
    const r = add(d, ['ann']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout.split('\n').filter((l) => l.includes('not checked against routes'))).toEqual(['This machine has no ip of the machine Docker runs on (Docker Desktop), so the range 10.84.0.0/16 was not checked against routes']);
    expect(d.ipCalls()).toEqual([]);
    expect(hostNetwork(d)).toEqual([]);
    const fromProvisioner = add(d, ['bob'], { DOCKER_HOST: 'tcp://docker.example:2376', BOARD_WS_ROUTES_CHECKED: 'left-out' });
    expect(fromProvisioner.code, fromProvisioner.stderr).toBe(0);
    expect(fromProvisioner.stdout).toContain('was not checked against routes: the provisioner was started on a machine without ip (Docker Desktop)');
  });

  it('the provisioner hands the word through: its create reads no route; without the word, where none can be read, its create is refused', async () => {
    // As scripts/start-provisioner starts it: in a container whose scripts cannot read the host's routes.
    const w = await world({ dockerHost: 'tcp://docker.example:2376', env: { PROVISION_ROUTES_CHECKED: '10.84.0.0/16' } });
    worlds.push(w);
    w.docker.update((s) => (s.hostRoutes = ['10.84.0.0/16 dev tun0']));
    const id = w.hub.queue('create', 'ann');
    const end = await w.hub.until('the end', () => w.hub.done(id), 40_000);
    expect(end).toMatchObject({ ok: true });
    expect(w.docker.ipCalls()).toEqual([]);
    expect(hostNetwork(w.docker)).toEqual([]);
    expect(w.docker.read().networks['board-ws-ann']!.subnet).toBe('10.84.0.0/28');
    // Started some other way, without the word: the create is refused, and says how to start it.
    const v = await world({ dockerHost: 'tcp://docker.example:2376' });
    worlds.push(v);
    const other = v.hub.queue('create', 'ann');
    const refused = await v.hub.until('the end', () => v.hub.done(other), 40_000);
    expect(refused).toMatchObject({ ok: false, code: 'docker_error' });
    expect(String(refused.message)).toContain('start the provisioner with');
    expect(v.docker.read().networks['board-ws-ann']).toBeUndefined();
    expect(v.docker.read().containers['board-ws-ann']).toBeUndefined();
  });

  it('route_reach: ip on the Docker host with ip, missing on one without, desktop on a Mac, elsewhere in a container or with a Docker elsewhere', () => {
    const d = fresh();
    const reach = (env: Record<string, string>, searchPath = d.searchPath) =>
      spawnSync('/bin/bash', ['-c', 'source "$0"; route_reach', path.join(SCRIPTS, 'lib.sh')], { encoding: 'utf8', env: { PATH: searchPath, ...env } }).stdout.trim();
    // A search path with the stand-in docker and the few programs lib.sh needs, without any ip.
    const bare = fs.mkdtempSync(path.join(d.dir, 'bare-'));
    for (const tool of ['uname', 'dirname', 'basename']) fs.symlinkSync(['/usr/bin', '/bin'].map((dir) => path.join(dir, tool)).find((f) => fs.existsSync(f))!, path.join(bare, tool));
    fs.symlinkSync(d.program, path.join(bare, 'docker'));
    expect(reach({})).toBe('ip');
    expect(reach({}, bare)).toBe('missing');
    expect(reach({ DOCKER_HOST: 'unix:///var/run/docker.sock' })).toBe('ip');
    expect(reach({ DOCKER_HOST: 'tcp://docker.example:2376' })).toBe('elsewhere');
    expect(reach({ DOCKER_HOST: 'ssh://admin@server' }, bare)).toBe('elsewhere');
    likeAMac(d);
    expect(reach({})).toBe('desktop');
  });
});

describe('two creates at once', () => {
  const creates = (d: FakeDocker) => d.calls().filter((c) => c.args[0] === 'network' && c.args[1] === 'create').map((c) => c.args[c.args.indexOf('--subnet') + 1]!);
  /** The first 16 blocks of 10.84.0.0/16 after 10.84.0.0/28, the ones a maker chooses among after its first block was taken. */
  const after = Array.from({ length: 16 }, (_, i) => `10.84.${(i + 1) >> 4}.${((i + 1) & 15) * 16}/28`);

  it('the first try takes the first free block; after a refusal the networks are looked at anew and a block is chosen by chance among the first 16 free', () => {
    const seconds = new Set<string>();
    for (let run = 0; run < 8; run++) {
      const d = fresh();
      d.update((s) => (s.faults.raceSubnets = ['10.84.0.0/28']));
      const r = add(d, ['ann']);
      expect(r.code, r.stderr).toBe(0);
      const tried = creates(d);
      expect(tried[0]).toBe('10.84.0.0/28');
      expect(tried).toHaveLength(2);
      expect(after).toContain(tried[1]);
      expect(subnet(d, 'ann')).toBe(tried[1]);
      seconds.add(tried[1]!);
      // A fresh look: the block another took is not tried again.
      expect(tried.slice(1)).not.toContain('10.84.0.0/28');
    }
    // By chance, not the same for all: eight makers that met do not all take one block.
    expect(seconds.size).toBeGreaterThan(1);
  });

  it('a maker alone, never refused, fills the range from its start', () => {
    const d = fresh();
    for (const h of ['a', 'b', 'c', 'd', 'e']) expect(add(d, [h]).code).toBe(0);
    expect(['a', 'b', 'c', 'd', 'e'].map((h) => subnet(d, h))).toEqual(['10.84.0.0/28', '10.84.0.16/28', '10.84.0.32/28', '10.84.0.48/28', '10.84.0.64/28']);
  });

  it('at most 20 times more; then it stops, saying so', () => {
    const d = fresh();
    // Others take whatever block it asks for, 30 times.
    d.update((s) => (s.faults.raceCount = 30));
    const r = add(d, ['ann']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Docker refused 21 blocks of 10.84.0.0/16 one after another as taken');
    const tried = creates(d);
    expect(tried).toHaveLength(21);
    expect(new Set(tried).size).toBe(21);
    expect(d.read().networks['board-ws-ann']).toBeUndefined();
  });

  it('a range that others fill while it tries is full: it says so, and not that Docker refused it 21 times', () => {
    const d = fresh();
    // 10.84.0.0/26 holds four blocks; three are taken, and another create takes the last the moment before.
    d.addNetwork('others', {}, '10.84.0.0/27');
    d.addNetwork('more', {}, '10.84.0.32/28');
    d.update((s) => (s.faults.raceCount = 1));
    const r = add(d, ['ann'], { BOARD_WS_SUBNETS: '10.84.0.0/26' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('no network was made for board-ws-ann: the range 10.84.0.0/26 is full');
    expect(r.stderr).not.toContain('refused 21');
    expect(creates(d)).toEqual(['10.84.0.48/28']);
  });

  it('every other failure of docker network create is not tried again', () => {
    const d = fresh();
    d.update((s) => (s.faults.networkCreateFails = true));
    const r = add(d, ['ann']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('docker network create said: Error response from daemon: could not find an available');
    expect(d.calls().filter((c) => c.args[0] === 'network' && c.args[1] === 'create')).toHaveLength(1);
  });
});

describe('a workspace keeps its network', () => {
  it('--recreate keeps the network as it is, whatever its subnet', () => {
    const d = fresh();
    d.addHandMade('ann');
    const before = d.read().networks['board-ws-ann']!;
    expect(before.subnet).toBe('172.18.0.0/16');
    const r = add(d, ['ann', '--recreate']);
    expect(r.code, r.stderr).toBe(0);
    expect(d.read().networks['board-ws-ann']).toMatchObject({ id: before.id, subnet: '172.18.0.0/16' });
    expect(d.calls().some((c) => c.args[0] === 'network' && ['create', 'rm'].includes(c.args[1]!))).toBe(false);
  });
});
