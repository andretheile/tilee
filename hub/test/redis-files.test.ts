// The Redis server's files, read without Docker: compose.redis.yaml holds
// what it must (an image by its digest, a network of its own that is internal, no port, the
// password from a file and from nowhere else, no persistence, a memory limit with noeviction, a user
// that is not root, a read-only root with a temporary folder, no capability, no-new-privileges, a
// health check); the hub's ACL user may run exactly the commands its client and its scripts send,
// on the keys under its own name; scripts/up makes the password once and never prints it; the
// README and .env.example name the settings. What Docker makes of it: redis-server.test.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_COMMANDS, HUB_COMMANDS } from '../src/redis/client.ts';
import { SCRIPTS, SCRIPT_COMMANDS } from '../src/redis/scripts.ts';
import { loadConfig } from '../src/config.ts';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** The lines of a service of a compose file, from `  <name>:` to the next service or top-level key. */
function service(text: string, name: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start === -1) return '';
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end]!) && !/^\S/.test(lines[end]!)) end++;
  return lines.slice(start, end).join('\n');
}

/** The rules of one user of docker/redis/users.acl. */
function aclUser(name: string): string[] {
  const line = read('docker/redis/users.acl')
    .split('\n')
    .find((l) => l.startsWith(`user ${name} `));
  return line ? line.split(/\s+/).slice(2) : [];
}

describe('the Redis server’s files', () => {
  const compose = read('compose.redis.yaml');
  const redis = service(compose, 'redis');
  const hub = service(compose, 'hub');

  it('runs an image fixed by its digest, which REDIS_IMAGE can name otherwise', () => {
    expect(redis).toMatch(/^ {4}image: \$\{REDIS_IMAGE:-valkey\/valkey:\d+\.\d+\.\d+-trixie@sha256:[0-9a-f]{64}\}$/m);
    expect(read('.env.example')).toMatch(/^#REDIS_IMAGE=valkey\/valkey:\d+\.\d+\.\d+-trixie@sha256:[0-9a-f]{64}$/m);
    // The same default in both places.
    const inCompose = /REDIS_IMAGE:-([^}]+)\}/.exec(redis)![1];
    expect(read('.env.example')).toContain(`#REDIS_IMAGE=${inCompose}`);
  });

  it('is on a network of its own that is internal, with the hub and nothing else, and publishes no port', () => {
    expect(compose).toMatch(/\nnetworks:\n {2}redis:\n {4}name: board-redis\n {4}internal: true\n/);
    expect(redis).toMatch(/\n {4}networks:\n {6}- redis$/m);
    expect(hub).toMatch(/\n {4}networks:\n {6}- redis(\n|$)/);
    expect(compose).not.toMatch(/^\s*ports:/m);
    expect(compose).not.toMatch(/network_mode|extra_hosts/);
    // Only the hub and the server are services of the file.
    expect([...compose.matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1])).toEqual(['hub', 'redis', 'redis-secret', 'redis']);
    // No workspace is ever joined to it.
    expect(read('scripts/connect-hub')).not.toMatch(/board-redis/);
  });

  it('has its password from a file in a volume, and from nowhere else: no environment, no command line', () => {
    expect(hub).toMatch(/\n {6}REDIS_URL: redis:\/\/hub@board-redis:6379\n {6}REDIS_PASSWORD_FILE: \/run\/board-redis\/redis-password\n/);
    for (const part of [hub, redis]) {
      expect(part).toMatch(/- type: volume\n {8}source: redis-secret\n {8}target: \/run\/board-redis\n {8}read_only: true\n {8}volume:\n {10}nocopy: true/);
    }
    expect(compose).toMatch(/\nvolumes:\n(?: {2}#.*\n)* {2}redis-secret:\n {4}name: board-redis-secret\n {4}external: true\n/);
    // The server's environment and command line hold none: the start script reads the file.
    expect(redis).not.toMatch(/^ {4}(environment|command|env_file):/m);
    expect(redis).toMatch(/^ {4}entrypoint: \["\/bin\/sh", "\/opt\/board-redis\/start"\]$/m);
    for (const file of ['compose.redis.yaml', '.env.example', 'docker/redis/valkey.conf', 'docker/redis/users.acl', 'scripts/up', 'scripts/redis-password']) {
      expect(read(file), file).not.toMatch(/requirepass|masterauth|--pass\b|-a [^-]|REDIS_PASSWORD(?!_FILE)/);
    }
    // The start script hashes it through a pipe from the shell's own printf; the look gives it to
    // the client in its environment.
    const start = read('docker/redis/start');
    expect(start).toMatch(/hash=\$\(printf '%s' "\$password" \| sha256sum\)/);
    expect(start).not.toMatch(/echo[^\n]*\$password|\$\{?password\}?[^\n]*>/);
    expect(read('docker/redis/look')).toMatch(/VALKEYCLI_AUTH=\$\(cat "\$secret"\)/);
  });

  it('keeps nothing on disk, and refuses writes when full instead of dropping keys', () => {
    const conf = read('docker/redis/valkey.conf');
    expect(conf).toMatch(/^save ""$/m);
    expect(conf).toMatch(/^appendonly no$/m);
    expect(conf).toMatch(/^maxmemory-policy noeviction$/m);
    expect(conf).toMatch(/^aclfile \/tmp\/users\.acl$/m);
    expect(conf).toMatch(/^enable-debug-command no$/m);
    expect(conf).toMatch(/^enable-module-command no$/m);
    expect(conf).toMatch(/^enable-protected-configs no$/m);
    expect(read('docker/redis/start')).toMatch(/maxmemory=\$\(\(limit \/ 4 \* 3\)\)/);
    expect(redis).toMatch(/^ {4}mem_limit: \$\{REDIS_MEMORY:-256m\}$/m);
    expect(redis).toMatch(/^ {4}memswap_limit: \$\{REDIS_MEMORY:-256m\}$/m);
    expect(redis).not.toMatch(/^\s*- [a-z-]+:\/data/m);
  });

  it('runs as a user that is not root, read-only but for a temporary folder, without any capability', () => {
    expect(redis).toMatch(/^ {4}user: "4421:4420"$/m);
    expect(redis).toMatch(/^ {4}read_only: true$/m);
    expect(redis).toMatch(/^ {4}tmpfs:\n {6}- \/tmp:size=16m,mode=1777,noexec,nosuid,nodev$/m);
    expect(redis).toMatch(/^ {4}cap_drop:\n {6}- ALL$/m);
    expect(redis).not.toMatch(/cap_add|privileged|devices/);
    expect(redis).toMatch(/^ {4}security_opt:\n {6}- no-new-privileges:true$/m);
    expect(redis).toMatch(/^ {4}pids_limit: 64$/m);
    expect(redis).toMatch(/- type: bind\n {8}source: \.\/docker\/redis\n {8}target: \/opt\/board-redis\n {8}read_only: true/);
    expect(redis).toMatch(/^ {4}healthcheck:\n {6}test: \["CMD-SHELL", "sh \/opt\/board-redis\/look ping \| grep -qx PONG"\]$/m);
    // The hub reads the password as a member of the file's group, and starts without the server.
    expect(hub).toMatch(/^ {4}group_add:\n {6}- "4420"$/m);
    expect(hub).toMatch(/depends_on:\n {6}redis:\n {8}condition: service_started/);
  });

  it('gives the hub’s user exactly the commands its client and scripts send, on its own keys and channels only', () => {
    const rules = aclUser('hub');
    expect(rules.slice(0, 2)).toEqual(['on', '#@HASH@']);
    expect(rules).toContain('resetkeys');
    expect(rules).toContain('resetchannels');
    expect(rules).toContain('-@all');
    expect(rules.filter((r) => r.startsWith('~') || r.startsWith('%'))).toEqual(['~hub:*']);
    expect(rules.filter((r) => r.startsWith('&'))).toEqual(['&hub:*']);
    expect(rules.filter((r) => r.startsWith('+')).map((r) => r.slice(1)).sort()).toEqual([...HUB_COMMANDS].sort());
    expect(rules.some((r) => r.startsWith('+@') || r === 'allcommands' || r === 'allkeys' || r === 'allchannels' || r === 'nopass')).toBe(false);
    // The default user is off; the look reads and never writes.
    expect(aclUser('default')).toEqual(['off', 'resetkeys', 'resetchannels', '-@all']);
    const look = aclUser('look');
    expect(look.slice(0, 2)).toEqual(['on', '#@HASH@']);
    const writes = ['set', 'del', 'getdel', 'pexpire', 'publish', 'subscribe', 'evalsha', 'eval', 'flushall', 'config', 'hset', 'rpush', 'incr', 'incrby', 'script|load'];
    for (const command of writes) expect(look, command).not.toContain(`+${command}`);
    expect(read('docker/redis/users.acl').split('\n').filter((l) => l.startsWith('user ')).map((l) => l.split(' ')[1])).toEqual(['default', 'hub', 'look']);
  });

  it('calls in its scripts only commands of SCRIPT_COMMANDS, and only keys given to them', () => {
    const called = new Set<string>();
    for (const script of SCRIPTS) {
      for (const match of script.source.matchAll(/redis\.call\('([A-Z]+)'/g)) called.add(match[1]!.toLowerCase());
      expect(script.source, script.name).not.toMatch(/redis\.call\('[A-Z]+',\s*'/);
      expect(script.source, script.name).not.toMatch(/redis\.pcall|redis\.setresp|loadstring|dofile/);
      // Every key argument is one of KEYS.
      for (const match of script.source.matchAll(/redis\.call\('(?!TIME)[A-Z]+',\s*([^,)]+)/g)) expect(match[1], script.name).toMatch(/^KEYS\[\d\]$/);
      expect(script.sha).toMatch(/^[0-9a-f]{40}$/);
    }
    expect([...called].sort()).toEqual([...SCRIPT_COMMANDS].sort());
    expect(CLIENT_COMMANDS).toContain('evalsha');
    expect(CLIENT_COMMANDS).not.toContain('eval');
  });

  it('is started by scripts/up with its password made once, in a container without network, and never printed', () => {
    const up = read('scripts/up');
    expect(up).toMatch(/if redis_on; then "\$here\/redis-password"; fi\n\ndocker compose up/);
    const make = read('scripts/redis-password');
    expect(make).toMatch(/--network none --read-only --cap-drop ALL --cap-add CHOWN/);
    expect(make).toMatch(/head -c 32 \/dev\/urandom \| od -An -v -tx1 \| tr -d " \\n" >"\$file\.new"/);
    expect(make).toMatch(/if \[ ! -s "\$file" \]; then/);
    expect(make).toMatch(/chmod 0440 "\$file"/);
    // What the setup container prints is only the word "made".
    expect(make).toMatch(/made="\$\(docker run/);
    expect(make).not.toMatch(/cat [^\n]*redis-password/);
  });

  it('is described where the administrator looks: the README, .env.example, and the hub’s settings', () => {
    const readme = read('docker/README.md');
    for (const name of ['REDIS_IMAGE', 'REDIS_MEMORY', 'REDIS_CPUS', 'REDIS_URL', 'REDIS_PASSWORD_FILE']) expect(readme, name).toContain(`\`${name}\``);
    expect(readme).toContain('### Redis');
    expect(readme).toMatch(/lost[^.]*on purpose|on purpose[^.]*lost|empties it, on purpose/);
    const example = read('.env.example');
    for (const name of ['REDIS_IMAGE', 'REDIS_MEMORY', 'REDIS_CPUS']) expect(example).toMatch(new RegExp(`^#${name}=`, 'm'));
    expect(example).toMatch(/^#COMPOSE_FILE=.*compose\.redis\.yaml$/m);
    expect(compose).toContain('${REDIS_CPUS:-1}');
  });

  it('stops the hub’s start on a wrong REDIS_URL or REDIS_PASSWORD_FILE, and loads nothing without REDIS_URL', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redis-files-'));
    try {
      const file = path.join(dir, 'pw');
      fs.writeFileSync(file, `${'ab'.repeat(32)}\n`);
      expect(loadConfig({ MODE: 'server' }, []).redis).toBe(null);
      expect(loadConfig({ MODE: 'server', REDIS_URL: 'redis://hub@board-redis:6379', REDIS_PASSWORD_FILE: file }, []).redis).toEqual({
        url: 'redis://hub@board-redis:6379',
        host: 'board-redis',
        port: 6379,
        user: 'hub',
        prefix: 'hub:',
        passwordFile: file,
      });
      const wrong: [Record<string, string>, RegExp][] = [
        [{ REDIS_PASSWORD_FILE: file }, /only together with REDIS_URL/],
        [{ REDIS_URL: 'redis://hub@board-redis:6379' }, /without REDIS_PASSWORD_FILE/],
        [{ REDIS_URL: 'redis://hub:secret@board-redis:6379', REDIS_PASSWORD_FILE: file }, /must not hold a password/],
        [{ REDIS_URL: 'redis://board-redis:6379', REDIS_PASSWORD_FILE: file }, /name the hub's user/],
        [{ REDIS_URL: 'rediss://hub@board-redis:6379', REDIS_PASSWORD_FILE: file }, /redis:\/\/<user>@<host>:<port>/],
        [{ REDIS_URL: 'redis://hub@board-redis:6379/1', REDIS_PASSWORD_FILE: file }, /without a path/],
        [{ REDIS_URL: 'redis://Hub@board-redis:6379', REDIS_PASSWORD_FILE: file }, /lower-case word/],
        [{ REDIS_URL: 'redis://hub@board-redis:6379', REDIS_PASSWORD_FILE: path.join(dir, 'missing') }, /cannot be read by the hub's user \(ENOENT\)/],
      ];
      for (const [env, message] of wrong) expect(() => loadConfig({ MODE: 'server', ...env }, []), JSON.stringify(env)).toThrow(message);
      fs.writeFileSync(file, 'short');
      expect(() => loadConfig({ MODE: 'server', REDIS_URL: 'redis://hub@board-redis:6379', REDIS_PASSWORD_FILE: file }, [])).toThrow(/cannot be read by the hub's user \(.*16 to 512/);
      // A message never holds the password.
      fs.writeFileSync(file, 'with a space in it, so refused');
      try {
        loadConfig({ MODE: 'server', REDIS_URL: 'redis://hub@board-redis:6379', REDIS_PASSWORD_FILE: file }, []);
      } catch (error) {
        expect((error as Error).message).not.toContain('with a space');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
