// The arithmetic of the workspaces' subnets, as a unit of its own: scripts/subnets.sh's functions,
// run with bash and nothing else (no docker, no ip).

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCRIPTS } from './support/docker.ts';

/** Runs one function of scripts/subnets.sh with its arguments and standard input. */
function fn(name: string, args: string[], input = '') {
  const r = spawnSync('/bin/bash', ['-c', `set -euo pipefail; source "$0"; ${name} "$@"`, path.join(SCRIPTS, 'subnets.sh'), ...args], { encoding: 'utf8', input, env: { PATH: '/usr/bin:/bin', LANG: 'C' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const choose = (range: string, size: string, taken: string[] = []) => fn('choose_block', [range, size], taken.map((t) => `${t}\n`).join(''));

describe('choose_block: the first free block of the range', () => {
  it('is the range\'s first block when nothing is taken, for every size from the range\'s own to /29', () => {
    expect(choose('10.84.0.0/16', '28')).toEqual({ code: 0, out: '10.84.0.0/28\n', err: '' });
    expect(choose('10.84.0.0/16', '/28').out).toBe('10.84.0.0/28\n');
    expect(choose('10.84.0.0/16', '16').out).toBe('10.84.0.0/16\n');
    expect(choose('10.84.0.0/16', '29').out).toBe('10.84.0.0/29\n');
    expect(choose('192.168.240.0/20', '24').out).toBe('192.168.240.0/24\n');
  });

  it('skips every block that overlaps a taken subnet, whatever its size, and fills a gap', () => {
    expect(choose('10.84.0.0/16', '28', ['10.84.0.0/28']).out).toBe('10.84.0.16/28\n');
    expect(choose('10.84.0.0/16', '28', ['10.84.0.0/28', '10.84.0.16/28', '10.84.0.48/28']).out).toBe('10.84.0.32/28\n');
    // A larger subnet, a smaller one, a single address, in any order.
    expect(choose('10.84.0.0/16', '28', ['10.84.0.0/24']).out).toBe('10.84.1.0/28\n');
    expect(choose('10.84.0.0/16', '28', ['10.84.0.5/32']).out).toBe('10.84.0.16/28\n');
    expect(choose('10.84.0.0/16', '28', ['10.84.0.40/29', '10.84.0.0/27', '10.84.0.20/30']).out).toBe('10.84.0.48/28\n');
    // A subnet written with host bits (as a route may be) counts as its network.
    expect(choose('10.84.0.0/16', '28', ['10.84.0.7/28']).out).toBe('10.84.0.16/28\n');
    // One that covers the whole range and more.
    expect(choose('10.84.0.0/16', '28', ['10.0.0.0/8']).code).toBe(1);
  });

  it('ignores what lies outside the range, IPv6 subnets and lines that are no subnet', () => {
    expect(choose('10.84.0.0/16', '28', ['172.17.0.0/16', '10.83.255.240/28', '10.85.0.0/28', 'fd00:dead::/64', '', '  ', 'garbage', '300.1.1.1/8', '10.84.0.0/33']).out).toBe('10.84.0.0/28\n');
  });

  it('gives the range\'s last block when only it is free', () => {
    const allButLast = ['10.84.0.0/17', '10.84.128.0/18', '10.84.192.0/19', '10.84.224.0/20', '10.84.240.0/21', '10.84.248.0/22', '10.84.252.0/23', '10.84.254.0/24', '10.84.255.0/25', '10.84.255.128/26', '10.84.255.192/27', '10.84.255.224/28'];
    expect(choose('10.84.0.0/16', '28', allButLast)).toEqual({ code: 0, out: '10.84.255.240/28\n', err: '' });
    // The last block of the whole address space too.
    expect(choose('255.255.255.0/24', '29', ['255.255.255.0/25', '255.255.255.128/26', '255.255.255.192/27', '255.255.255.224/28', '255.255.255.240/29']).out).toBe('255.255.255.248/29\n');
  });

  it('ends with exit code 1, saying so, when the range is full, also by many small subnets and by the range\'s end', () => {
    const full = choose('10.84.0.0/16', '28', ['10.84.0.0/16']);
    expect(full.code).toBe(1);
    expect(full.out).toBe('');
    expect(full.err).toContain('the range 10.84.0.0/16 is full: no block of /28 is free');
    const blocks = Array.from({ length: 16 }, (_, i) => `10.84.0.${i * 16}/28`);
    expect(choose('10.84.0.0/24', '28', blocks).code).toBe(1);
    expect(choose('10.84.0.0/24', '28', blocks.slice(0, 15)).out).toBe('10.84.0.240/28\n');
    // A subnet that reaches past the range's end leaves nothing at the end.
    expect(choose('10.84.0.0/24', '28', [...blocks.slice(0, 14), '10.84.0.224/27', '10.84.1.0/24']).code).toBe(1);
  });

  it('free_blocks: the first so many free blocks in the order of the range, fewer when fewer are free', () => {
    const free = (range: string, size: string, count: string, taken: string[] = []) => fn('free_blocks', [range, size, count], taken.map((t) => `${t}\n`).join(''));
    expect(free('10.84.0.0/16', '28', '3').out).toBe('10.84.0.0/28\n10.84.0.16/28\n10.84.0.32/28\n');
    // Around taken subnets of every size, in any order.
    expect(free('10.84.0.0/24', '28', '6', ['10.84.0.64/26', '10.84.0.16/28']).out).toBe('10.84.0.0/28\n10.84.0.32/28\n10.84.0.48/28\n10.84.0.128/28\n10.84.0.144/28\n10.84.0.160/28\n');
    expect(free('10.84.0.0/16', '28', '3', ['10.84.0.40/29', '10.84.0.0/27', '10.84.0.20/30']).out).toBe('10.84.0.48/28\n10.84.0.64/28\n10.84.0.80/28\n');
    // The range's end: fewer than asked for, and the last one.
    expect(free('10.84.0.0/26', '28', '9').out).toBe('10.84.0.0/28\n10.84.0.16/28\n10.84.0.32/28\n10.84.0.48/28\n');
    expect(free('10.84.0.0/26', '28', '9', ['10.84.0.0/27', '10.84.0.32/28']).out).toBe('10.84.0.48/28\n');
    // Full: exit code 1, saying so.
    const full = free('10.84.0.0/26', '28', '16', ['10.84.0.0/27', '10.84.0.32/28', '10.84.0.48/28']);
    expect(full.code).toBe(1);
    expect(full.err).toContain('the range 10.84.0.0/26 is full');
    // One is choose_block's.
    for (const taken of [[], ['10.84.0.0/28'], ['10.84.0.0/24', '10.84.1.0/28']]) expect(free('10.84.0.0/16', '28', '1', taken).out).toBe(choose('10.84.0.0/16', '28', taken).out);
    for (const count of ['0', '-1', 'x', '1x']) expect(free('10.84.0.0/16', '28', count).code, count).toBe(2);
    // Not given: one.
    expect(free('10.84.0.0/16', '28', '').out).toBe('10.84.0.0/28\n');
  });

  it('handles 4,096 blocks taken but one, in reasonable time', () => {
    const taken = Array.from({ length: 4096 }, (_, i) => `10.84.${i >> 4}.${(i & 15) * 16}/28`).filter((s) => s !== '10.84.200.48/28');
    const started = Date.now();
    expect(choose('10.84.0.0/16', '28', taken).out).toBe('10.84.200.48/28\n');
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it('refuses a range or a size that is not one, with exit code 2', () => {
    for (const range of ['10.84.1.0/16', '10.84.0.0', '10.84.0.0/', '10.84.0.0/33', '10.84.0/16', '010.84.0.0/16', '10.84.0.256/24', 'x', '']) {
      const r = choose(range, '28');
      expect(r.code, range).toBe(2);
      expect(r.err, range).toContain('is not a network written as a.b.c.d/n');
    }
    for (const size of ['15', '30', '32', 'x', '', '2 8', '-28']) {
      const r = choose('10.84.0.0/16', size);
      expect(r.code, size).toBe(2);
    }
  });
});

describe('the host\'s routes', () => {
  const IP_ROUTE = [
    'default via 10.0.2.2 dev enp0s2 proto dhcp src 10.0.2.15 metric 100 ',
    '10.0.2.0/24 dev enp0s2 proto kernel scope link src 10.0.2.15 metric 100 ',
    '10.0.2.2 dev enp0s2 proto dhcp scope link src 10.0.2.15 metric 100 ',
    '172.17.0.0/16 dev docker0 proto kernel scope link src 172.17.0.1 linkdown ',
    '10.84.0.0/28 dev br-0123456789ab proto kernel scope link src 10.84.0.1',
    '10.84.3.0/24 via 10.8.0.1 dev tun0',
    'blackhole 10.80.0.0/12',
    'unreachable 192.0.2.0/24 metric 5',
    'local 10.84.9.9 dev lo',
    '',
  ].join('\n');

  it('parse_ip_route keeps every route but the default one, with its device', () => {
    expect(fn('parse_ip_route', [], IP_ROUTE).out.split('\n').filter(Boolean)).toEqual([
      '10.0.2.0/24 enp0s2',
      '10.0.2.2/32 enp0s2',
      '172.17.0.0/16 docker0',
      '10.84.0.0/28 br-0123456789ab',
      '10.84.3.0/24 tun0',
      '10.80.0.0/12 -',
      '192.0.2.0/24 -',
    ]);
  });

  it('route_conflicts names the routes that overlap the range and are not Docker\'s own', () => {
    const routes = fn('parse_ip_route', [], IP_ROUTE).out;
    // Docker's own: exactly the subnet of a Docker network on the machine.
    const r = fn('route_conflicts', ['10.84.0.0/16', '10.84.0.0/28', '172.17.0.0/16', 'fd00::/64'], routes);
    expect(r.code).toBe(0);
    expect(r.out.split('\n').filter(Boolean)).toEqual(['10.84.3.0/24 dev tun0', '10.80.0.0/12 dev -']);
    // Without Docker's networks, its bridge's route in the range counts too.
    expect(fn('route_conflicts', ['10.84.0.0/16'], routes).out).toContain('10.84.0.0/28 dev br-0123456789ab');
    // A range that overlaps no route: nothing, and exit code 0.
    expect(fn('route_conflicts', ['10.200.0.0/16', '10.84.0.0/28'], routes)).toEqual({ code: 0, out: '', err: '' });
    // A single address of the host's inside the range, and a route that only touches its last address.
    expect(fn('route_conflicts', ['10.0.2.0/30'], routes).out.split('\n').filter(Boolean)).toEqual(['10.0.2.0/24 dev enp0s2', '10.0.2.2/32 dev enp0s2']);
    expect(fn('route_conflicts', ['10.84.0.0/16'], '10.84.255.255/32 eth1\n10.85.0.0/16 eth1\n10.83.255.255 eth1\n').out).toBe('10.84.255.255/32 dev eth1\n');
  });
});
