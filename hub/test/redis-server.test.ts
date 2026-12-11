// The hub's shared state against the real Redis server, as compose.redis.yaml runs it (the server's
// part and the client's): the server started by Compose from the product's own files,
// with its password made by scripts/redis-password; then what Docker shows of it (no password in
// `docker inspect`, the process list or a log), the ACL, the shared state's cases of
// shared-state-cases.ts with two clients standing for two hub processes, a wrong password, a full
// server, a duty's holder paused through its lease's end and ended without giving it up (as
// processes of their own, redis-holder.ts), the server paused and restarted, and a hub that starts
// with the server away and reports itself not healthy until it is back.
//
// It starts containers, so it runs only with BOARD_REDIS_TEST=1, on the test machine, through `vm heavy`:
//   vm heavy <name> -- env BOARD_REDIS_TEST=1 pnpm --filter @tilee/hub exec vitest run test/redis-server.test.ts
//
// It uses the product's names (board-redis, its network and its volume board-redis-secret), so it
// removes them before and after: never run it on a server that runs the product.

import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HUB_COMMANDS } from '../src/redis/client.ts';
import { RedisConnection, RedisRefused } from '../src/redis/connection.ts';
import { RedisSharedState } from '../src/shared-state/redis.ts';
import type { RedisSettings } from '../src/shared-state/settings.ts';
import { SharedUnavailable } from '../src/shared-state/types.ts';
import { sharedStateCases, until, type Processes } from './shared-state-cases.ts';

const ON = process.env.BOARD_REDIS_TEST === '1';
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PROJECT = 'board-redis-test';
const CONTAINER = 'board-redis';
const NETWORK = 'board-redis';
const VOLUME = 'board-redis-secret';
const IMAGE = /\$\{REDIS_IMAGE:-([^}]+)\}/.exec(fs.readFileSync(path.join(ROOT, 'compose.redis.yaml'), 'utf8'))![1]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function docker(args: string[], options: { input?: string; allowFail?: boolean; env?: NodeJS.ProcessEnv } = {}): string {
  const res = spawnSync('docker', args, { encoding: 'utf8', input: options.input, timeout: 120_000, cwd: ROOT, env: { ...process.env, ...options.env } });
  if (res.status !== 0 && !options.allowFail) throw new Error(`docker ${args.join(' ')}: ${res.stderr || res.stdout}`);
  return `${res.stdout ?? ''}${options.allowFail ? (res.stderr ?? '') : ''}`;
}

let work: string;
let password: string;
let passwordFile: string;
let host: string;
let overrideFile: string;
let processes: Processes & { a: RedisSharedState; b: RedisSharedState };

/** The Compose project: the product's two files, and the test's own copy of docker/redis with one more user (another hub). */
const composeArgs = () => ['compose', '-p', PROJECT, '-f', 'compose.yaml', '-f', 'compose.redis.yaml', '-f', overrideFile];

function cleanUp(): void {
  if (overrideFile && fs.existsSync(overrideFile)) docker([...composeArgs(), 'down', '--remove-orphans', '--timeout', '1'], { allowFail: true });
  docker(['rm', '-f', CONTAINER], { allowFail: true });
  docker(['network', 'rm', NETWORK], { allowFail: true });
  docker(['volume', 'rm', VOLUME], { allowFail: true });
}

function settings(user = 'hub', file = passwordFile, port = 6379, at = host): RedisSettings {
  return { url: `redis://${user}@${at}:${port}`, host: at, port, user, prefix: `${user}:`, passwordFile: file };
}

const opened: RedisSharedState[] = [];
function open(user = 'hub', file = passwordFile, port = 6379, at = host, log?: (line: string) => void): RedisSharedState {
  const state = new RedisSharedState(settings(user, file, port, at), {
    log: log ?? (() => {}),
    client: { commandTimeoutMs: 1000, connectTimeoutMs: 1000, pingEveryMs: 500, backoffFirstMs: 50, backoffMaxMs: 500 },
  });
  opened.push(state);
  return state;
}

/** A connection of the test's own, signed in as `user`, for the commands the hub never sends. */
async function raw(user: string, secret = password): Promise<RedisConnection> {
  return RedisConnection.open({ host, port: 6379, user, password: secret, connectTimeoutMs: 2000, commandTimeoutMs: 2000, maxReplyBytes: 1 << 20 });
}

async function refusal(connection: RedisConnection, args: string[]): Promise<string> {
  try {
    await connection.command(args);
    return 'allowed';
  } catch (error) {
    if (!(error instanceof RedisRefused)) return String(error);
    // DEBUG is refused by the server's own setting (enable-debug-command no) before the ACL is asked.
    if (error.code === 'ERR' && /DEBUG command not allowed/.test(error.detail)) return 'NOPERM';
    return error.code;
  }
}

/**
 * Resolves true once `state` has told its listeners that the server went away and then that it is
 * back, or false after `timeoutMs`. Made before a `docker` call that ends the server: that call
 * holds this process until Docker is done, so right after it `whenReady` still answers with the
 * health from before (the client has not yet read that its connections ended), and a command then
 * finds the client reconnecting (`not-connected`, which the hub answers with 503 while the server is away).
 */
function downAndBack(state: RedisSharedState, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let wentDown = false;
    const finish = (back: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(back);
    };
    const stop = state.onHealth((health) => {
      if (!health.ok) wentDown = true;
      else if (wentDown) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

function startServer(): void {
  docker([...composeArgs(), 'up', '--detach', '--no-deps', '--wait', 'redis']);
  host = docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${NETWORK}").IPAddress}}`, CONTAINER]).trim();
}

describe.skipIf(!ON)('the Redis server of compose.redis.yaml, on real Docker', () => {
  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'board-redis-test-'));
    // The product's docker/redis, and a second hub's user (its own key prefix: two hubs on one server).
    const redisDir = path.join(work, 'redis');
    fs.cpSync(path.join(ROOT, 'docker', 'redis'), redisDir, { recursive: true });
    const acl = fs.readFileSync(path.join(redisDir, 'users.acl'), 'utf8');
    const hubLine = acl.split('\n').find((line) => line.startsWith('user hub '))!;
    fs.writeFileSync(path.join(redisDir, 'users.acl'), `${acl}${hubLine.replace('user hub ', 'user other ').replaceAll('hub:*', 'other:*')}\n`);
    fs.chmodSync(work, 0o755);
    overrideFile = path.join(work, 'compose.test.yaml');
    fs.writeFileSync(overrideFile, `services:\n  redis:\n    volumes:\n      - type: bind\n        source: ${redisDir}\n        target: /opt/board-redis\n        read_only: true\n`);
    cleanUp();
    // Made once: the second run keeps it.
    const first = execFileSync(path.join(ROOT, 'scripts', 'redis-password'), { encoding: 'utf8', env: { ...process.env, BOARD_REDIS_IMAGE: IMAGE } });
    expect(first).toContain(`Made the Redis server's password in the volume ${VOLUME}`);
    const second = execFileSync(path.join(ROOT, 'scripts', 'redis-password'), { encoding: 'utf8', env: { ...process.env, BOARD_REDIS_IMAGE: IMAGE } });
    expect(second).not.toContain('Made');
    password = docker(['run', '--rm', '--network', 'none', '--user', '0', '--mount', `type=volume,source=${VOLUME},target=/s,readonly`, '--entrypoint', 'cat', IMAGE, '/s/redis-password']);
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    expect(first + second).not.toContain(password);
    passwordFile = path.join(work, 'redis-password');
    fs.writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
    startServer();
    processes = { a: open(), b: open(), other: open('other') };
    for (const state of Object.values(processes)) expect(await state.whenReady(10_000)).toBe(true);
  }, 240_000);

  afterAll(async () => {
    await Promise.all(opened.map((state) => state.close()));
    cleanUp();
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }, 60_000);

  it('runs fenced, read-only, without a port and without persistence, and Docker shows its password nowhere: not in inspect, the process list or a log', async () => {
    const [info] = JSON.parse(docker(['inspect', CONTAINER])) as [Record<string, any>];
    expect(JSON.stringify(info)).not.toContain(password);
    expect(info.Config.User).toBe('4421:4420');
    expect(info.Config.Image).toBe(IMAGE);
    expect(info.HostConfig.ReadonlyRootfs).toBe(true);
    expect(info.HostConfig.CapDrop).toEqual(['ALL']);
    expect(info.HostConfig.CapAdd ?? []).toEqual([]);
    expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(info.HostConfig.Memory).toBe(256 * 1024 * 1024);
    expect(info.HostConfig.PidsLimit).toBe(64);
    expect(Object.keys(info.HostConfig.Tmpfs ?? {})).toEqual(['/tmp']);
    expect(Object.values(info.HostConfig.PortBindings ?? {}).flat()).toEqual([]);
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([NETWORK]);
    expect(info.State.Health.Status).toBe('healthy');
    expect(JSON.parse(docker(['network', 'inspect', NETWORK]))[0].Internal).toBe(true);
    const env = (info.Config.Env as string[]).join('\n');
    expect(env).not.toMatch(/PASS|AUTH/i);
    // Its processes, as the host sees them, with every argument: the server as 4421, no password.
    const top = docker(['top', CONTAINER, '-eo', 'uid,pid,args']);
    expect(top).not.toContain(password);
    expect(top).toMatch(/^4421 +\d+ +\S*valkey-server/m);
    expect(top).not.toMatch(/^(?!UID|4421 )\S/m);
    // What its health check and the look run leave in the log: nothing of the password.
    const look = docker(['exec', CONTAINER, 'sh', '/opt/board-redis/look', 'info', 'memory']);
    expect(look).toMatch(/maxmemory:201326592/);
    expect(look).toMatch(/maxmemory_policy:noeviction/);
    expect(docker(['exec', CONTAINER, 'sh', '/opt/board-redis/look', 'info', 'persistence'])).toMatch(/aof_enabled:0/);
    const logs = docker(['logs', CONTAINER], { allowFail: true });
    expect(logs).toMatch(/Ready to accept connections/);
    expect(logs).not.toContain(password);
    // Its ACL file, in its temporary folder, has the password's hash and not the password.
    const written = docker(['exec', CONTAINER, 'cat', '/tmp/users.acl']);
    expect(written).not.toContain(password);
    expect(written).toMatch(/^user hub on #[0-9a-f]{64} /m);
    // The password's file: root's and the group 4420's, 0440, in a folder of 0750; the server reads
    // it as its own group, the volume is mounted read-only.
    const stat = docker(['run', '--rm', '--network', 'none', '--user', '0', '--mount', `type=volume,source=${VOLUME},target=/s,readonly`, '--entrypoint', 'stat', IMAGE, '-c', '%a %u %g %n', '/s', '/s/redis-password']);
    expect(stat.trim().split('\n')).toEqual(['750 0 4420 /s', '440 0 4420 /s/redis-password']);
    expect(docker(['exec', CONTAINER, 'sh', '-c', 'touch /run/board-redis/x 2>&1; touch /x 2>&1; id -u'], { allowFail: true })).toMatch(/Read-only file system[\s\S]*Read-only file system[\s\S]*4421/);
  });

  it('gives the hub the server only with compose.redis.yaml in its files', () => {
    const without = JSON.parse(docker(['compose', '-p', PROJECT, '-f', 'compose.yaml', 'config', '--format', 'json']));
    const withRedis = JSON.parse(docker([...composeArgs(), 'config', '--format', 'json']));
    expect(without.services.hub.environment.REDIS_URL).toBeUndefined();
    expect(without.services.hub.environment.REDIS_PASSWORD_FILE).toBeUndefined();
    expect(Object.keys(without.services.hub.networks ?? {})).not.toContain('redis');
    expect(without.services.redis).toBeUndefined();
    expect(withRedis.services.hub.environment).toMatchObject({ REDIS_URL: 'redis://hub@board-redis:6379', REDIS_PASSWORD_FILE: '/run/board-redis/redis-password' });
    expect(Object.keys(withRedis.services.hub.networks)).toContain('redis');
    expect(withRedis.services.hub.group_add).toEqual(['4420']);
    expect(withRedis.services.hub.volumes).toContainEqual(expect.objectContaining({ type: 'volume', source: 'redis-secret', target: '/run/board-redis', read_only: true }));
  });

  it('lets nobody in without signing in, and the hub’s user exactly its commands on its own keys', async () => {
    // Without signing in: nothing.
    const anonymous = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(6379, host, () => socket.write('*1\r\n$4\r\nPING\r\n'));
      socket.once('data', (data: Buffer) => {
        socket.destroy();
        resolve(data.toString());
      });
      socket.once('error', reject);
    });
    expect(anonymous).toMatch(/^-NOAUTH/);
    await expect(raw('hub', 'f'.repeat(64))).rejects.toMatchObject({ code: 'WRONGPASS' });
    await expect(raw('default', password)).rejects.toMatchObject({ code: 'WRONGPASS' });
    const hub = await raw('hub');
    expect(await hub.command(['PING'])).toBe('PONG');
    expect(await hub.command(['SET', 'hub:acl-test', '1', 'PX', '5000'])).toBe('OK');
    const outside: string[][] = [
      ['FLUSHALL'],
      ['FLUSHDB'],
      ['CONFIG', 'GET', '*'],
      ['CONFIG', 'SET', 'maxmemory', '0'],
      ['KEYS', '*'],
      ['SCAN', '0'],
      ['EVAL', 'return 1', '0'],
      ['SCRIPT', 'FLUSH'],
      ['DEBUG', 'SLEEP', '0'],
      ['SHUTDOWN'],
      ['ACL', 'LIST'],
      ['ACL', 'SETUSER', 'hub', '+@all'],
      ['MONITOR'],
      ['CLIENT', 'LIST'],
      ['CLIENT', 'KILL', 'TYPE', 'normal'],
      ['INFO'],
      ['SAVE'],
      ['BGSAVE'],
      ['REPLICAOF', '127.0.0.1', '1'],
      ['MODULE', 'LIST'],
      ['SELECT', '1'],
      ['EXPIRE', 'hub:acl-test', '1'],
      ['PERSIST', 'hub:acl-test'],
      ['RENAME', 'hub:acl-test', 'other:x'],
      ['GET', 'other:x'],
      ['SET', 'acl-test', '1'],
      ['DEL', 'other:x'],
      ['PUBLISH', 'other:c', 'x'],
      ['PUBLISH', 'c', 'x'],
    ];
    const answers = await Promise.all(outside.map((args) => refusal(hub, args)));
    expect(Object.fromEntries(outside.map((args, i) => [args.join(' '), answers[i]]))).toEqual(Object.fromEntries(outside.map((args) => [args.join(' '), 'NOPERM'])));
    // Every command it is allowed is one the client or its scripts use (and the list in users.acl
    // is that list: redis-files.test.ts); a script runs only with what the user may do itself.
    expect(HUB_COMMANDS).not.toContain('eval');
    const sha = await hub.command(['SCRIPT', 'LOAD', "return redis.call('FLUSHALL')"]);
    expect(await refusal(hub, ['EVALSHA', String(sha), '0'])).toMatch(/NOPERM|ERR/);
    const sneak = await hub.command(['SCRIPT', 'LOAD', "return redis.call('GET', KEYS[1])"]);
    expect(await refusal(hub, ['EVALSHA', String(sneak), '1', 'other:x'])).toMatch(/NOPERM|ERR/);
    hub.end('closing');
    // The administrator's look reads and never writes.
    const look = await raw('look');
    expect(await look.command(['GET', 'hub:acl-test'])).toBe('1');
    expect(String(await look.command(['INFO', 'memory']))).toMatch(/used_memory:/);
    expect(await refusal(look, ['SET', 'hub:acl-test', '2'])).toBe('NOPERM');
    expect(await refusal(look, ['DEL', 'hub:acl-test'])).toBe('NOPERM');
    expect(await refusal(look, ['PUBLISH', 'hub:c', 'x'])).toBe('NOPERM');
    expect(await refusal(look, ['FLUSHALL'])).toBe('NOPERM');
    look.end('closing');
  });

  sharedStateCases('on the Redis server', () => processes, ON);

  it('with a wrong password is down for WRONGPASS and logs no password, and comes back with the right one', async () => {
    const file = path.join(work, 'wrong-password');
    fs.writeFileSync(file, 'a'.repeat(64), { mode: 0o600 });
    const log: string[] = [];
    const state = open('hub', file, 6379, host, (line) => log.push(line));
    await until(() => state.health().reason === 'WRONGPASS', 5000, 'WRONGPASS');
    expect(state.health()).toMatchObject({ ok: false, state: 'down' });
    await expect(state.kept.get('x')).rejects.toBeInstanceOf(SharedUnavailable);
    // The password is read at every connection: the right one in the file, and it is in.
    fs.writeFileSync(file, password);
    expect(await state.whenReady(5000)).toBe(true);
    expect(log.join('\n')).not.toContain(password);
    expect(log.join('\n')).not.toContain('a'.repeat(64));
    expect(log).toContain(`redis.down ${host}:6379 reason=WRONGPASS`);
  });

  it('refuses writes when full and drops no key (noeviction)', async () => {
    const { a, b } = processes;
    await a.kept.set('full-first', 'kept', 60_000);
    const block = 'x'.repeat(1024 * 1024);
    let refused: unknown = null;
    let i = 0;
    for (; i < 400 && !refused; i++) {
      try {
        await a.kept.set(`full-${i}`, block, 60_000);
      } catch (error) {
        refused = error;
      }
    }
    expect(refused).toBeInstanceOf(SharedUnavailable);
    expect((refused as SharedUnavailable).reason).toBe('OOM');
    expect(i).toBeGreaterThan(100);
    expect(await b.kept.get('full-first')).toBe('kept');
    expect(await b.kept.get('full-0')).toBe(block);
    for (let j = 0; j < i; j++) await a.kept.delete(`full-${j}`);
    await a.kept.set('full-after', 'room again', 1000);
    expect(health().ok).toBe(true);
    function health() {
      return a.health();
    }
  }, 60_000);

  describe('a duty held by processes of their own', () => {
    interface Line {
      t: number;
      event?: string;
      held?: boolean;
      token?: number | null;
      reason?: string;
    }
    interface Holder {
      child: ChildProcess;
      lines: Line[];
    }
    const holders: Holder[] = [];
    afterAll(() => {
      for (const holder of holders) holder.child.kill('SIGKILL');
    });

    function holder(name: string, ttlMs?: number, tryEveryMs?: number): Holder {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, 'redis-holder.ts'), JSON.stringify({ host, port: 6379, user: 'hub', passwordFile, name, ttlMs, tryEveryMs, sampleMs: 10 })], { stdio: ['pipe', 'pipe', 'inherit'] });
      const made: Holder = { child, lines: [] };
      let rest = '';
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (text: string) => {
        rest += text;
        const parts = rest.split('\n');
        rest = parts.pop() ?? '';
        for (const part of parts) if (part) made.lines.push(JSON.parse(part) as Line);
      });
      holders.push(made);
      return made;
    }
    const acquired = (h: Holder) => h.lines.filter((l) => l.event === 'acquired');
    const holding = (h: Holder) => {
      const last = [...h.lines].reverse().find((l) => l.held !== undefined);
      return last?.held === true;
    };

    /** Over all samples of all holders: the wall-clock spans in which each believed it held each token, and that no two overlap. */
    function spans(all: Holder[]): { who: number; token: number; from: number; to: number }[] {
      const out: { who: number; token: number; from: number; to: number }[] = [];
      all.forEach((h, who) => {
        let current: { who: number; token: number; from: number; to: number } | null = null;
        for (const line of h.lines) {
          if (line.held === undefined) continue;
          if (line.held && line.token != null) {
            if (current && current.token === line.token) current.to = line.t;
            else {
              current = { who, token: line.token, from: line.t, to: line.t };
              out.push(current);
            }
          } else current = null;
        }
      });
      return out.sort((x, y) => x.from - y.from);
    }
    function expectNoOverlap(all: Holder[]): void {
      const list = spans(all);
      for (let i = 1; i < list.length; i++) {
        const before = list[i - 1]!;
        const next = list[i]!;
        if (next.who !== before.who || next.token !== before.token) expect(next.from, `${JSON.stringify(before)} then ${JSON.stringify(next)}`).toBeGreaterThan(before.to);
        // A later holder's token is greater.
        if (next.token !== before.token) expect(next.token).toBeGreaterThan(before.token);
      }
    }

    it('is taken over within 15 seconds when its holder is ended without giving it up, at its usual times', async () => {
      const name = `takeover-${process.pid}`;
      const first = holder(name);
      await until(() => acquired(first).length === 1, 10_000, 'the first holder');
      const second = holder(name);
      await sleep(3000);
      expect(acquired(second)).toHaveLength(0);
      const ended = Date.now();
      first.child.kill('SIGKILL');
      await until(() => acquired(second).length === 1, 15_000, 'the take-over');
      const took = acquired(second)[0]!.t - ended;
      console.log(`redis-server: a holder ended by SIGKILL was replaced after ${took} ms (lease 10 s, tries every 1 s)`);
      expect(took).toBeLessThan(15_000);
      // Not before the lock's end: about 10 seconds after its last renewal.
      expect(took).toBeGreaterThan(5_000);
      expect(acquired(second)[0]!.token).toBeGreaterThan(acquired(first)[0]!.token!);
      expectNoOverlap([first, second]);
      second.child.stdin!.write('stop\n');
      await until(() => second.lines.some((l) => l.event === 'stopped'), 5000, 'the clean stop');
    }, 60_000);

    // Paused for less than its lease, about its end, and well beyond it.
    for (const pauseMs of [800, 1700, 1850, 2000, 2150, 4000]) {
      it(`has never two holders when its holder is paused for ${pauseMs} ms with a lease of 2 s, and the paused one learns at once that it lost it`, async () => {
        const name = `paused-${pauseMs}-${process.pid}`;
        const first = holder(name, 2000, 100);
        const second = holder(name, 2000, 100);
        await until(() => acquired(first).length + acquired(second).length === 1, 10_000, 'a holder');
        await sleep(1000);
        const [paused, other] = acquired(first).length === 1 ? [first, second] : [second, first];
        paused.child.kill('SIGSTOP');
        const stoppedAt = Date.now();
        await sleep(pauseMs);
        paused.child.kill('SIGCONT');
        const resumedAt = Date.now();
        await sleep(3000);
        const tookOver = acquired(other).length === 1;
        const lostLine = paused.lines.find((l) => l.event === 'lost');
        console.log(`redis-server: paused ${pauseMs} ms: ${tookOver ? `taken over after ${acquired(other)[0]!.t - stoppedAt} ms; the paused one said lost (${lostLine?.reason}) ${lostLine ? lostLine.t - resumedAt : '?'} ms after it woke` : 'kept by its holder'}`);
        if (pauseMs >= 2000) expect(tookOver).toBe(true);
        if (pauseMs <= 800) expect(tookOver).toBe(false);
        if (tookOver) {
          // What the paused one said first when it woke: it did not hold it any more.
          const woke = paused.lines.find((l) => l.t >= resumedAt && l.held !== undefined);
          expect(woke?.held).toBe(false);
          const lost = paused.lines.find((l) => l.event === 'lost');
          expect(['expired', 'gone']).toContain(lost?.reason);
          expect(lost!.t - resumedAt).toBeLessThan(500);
          expect(acquired(other)[0]!.t).toBeGreaterThan(stoppedAt);
        } else {
          expect(holding(paused)).toBe(true);
        }
        expectNoOverlap([first, second]);
        for (const h of [first, second]) h.child.stdin!.write('stop\n');
        await until(() => [first, second].every((h) => h.lines.some((l) => l.event === 'stopped')), 5000, 'the clean stops');
      }, 30_000);
    }
  });

  it('goes on after the server was paused: down, back, and every listener told it may have missed messages', async () => {
    const { a, b } = processes;
    const heard: string[] = [];
    let gaps = 0;
    const sub = b.passOn.subscribe('pause', { message: (t) => heard.push(t), gap: () => gaps++ });
    await sub.ready;
    await a.passOn.publish('pause', 'before');
    await until(() => heard.length === 1);
    docker(['pause', CONTAINER]);
    try {
      await until(() => !a.health().ok && !b.health().ok, 5000, 'both to notice');
      await expect(a.passOn.publish('pause', 'meanwhile')).rejects.toBeInstanceOf(SharedUnavailable);
    } finally {
      docker(['unpause', CONTAINER]);
    }
    expect(await a.whenReady(10_000)).toBe(true);
    expect(await b.whenReady(10_000)).toBe(true);
    await until(() => gaps === 1, 5000, 'the gap');
    for (let i = 0; i < 50; i++) await a.passOn.publish('pause', `after ${i}`);
    await until(() => heard.length === 51);
    expect(heard).toEqual(['before', ...[...Array(50).keys()].map((i) => `after ${i}`)]);
    sub.close();
  }, 30_000);

  it('goes on after the server restarted, as after a restart of its own: everything kept is gone, duties are taken again with greater tokens', async () => {
    const { a, b } = processes;
    await a.kept.set('restart', 'before', 60_000);
    const tokens: number[] = [];
    const lost: string[] = [];
    const duty = a.duties.hold('restart', { acquired: (l) => tokens.push(l.token), lost: (_l, why) => lost.push(why) }, { ttlMs: 2000, tryEveryMs: 100 });
    await until(() => tokens.length === 1, 5000);
    const heard: string[] = [];
    let gaps = 0;
    const sub = b.passOn.subscribe('restart', { message: (t) => heard.push(t), gap: () => gaps++ });
    await sub.ready;
    const back = [downAndBack(a, 30_000), downAndBack(b, 30_000)];
    docker(['restart', '--time', '1', CONTAINER]);
    expect(await Promise.all(back)).toEqual([true, true]);
    await until(() => gaps === 1, 5000, 'the gap');
    expect(await b.kept.get('restart')).toBe(null);
    await until(() => tokens.length === 2, 10_000, 'the duty taken again');
    expect(lost).toHaveLength(1);
    expect(tokens[1]).toBeGreaterThan(tokens[0]!);
    await a.passOn.publish('restart', 'after');
    await until(() => heard.length === 1);
    await duty.stop();
    sub.close();
  }, 60_000);

  it('a hub with REDIS_URL starts while the server is away, is not healthy until it is back, and logs no password', async () => {
    docker(['stop', '--time', '1', CONTAINER]);
    const data = path.join(work, 'hub-data');
    fs.mkdirSync(data);
    const port = 47_400 + (process.pid % 500);
    const log: string[] = [];
    const hub = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'hub', 'src', 'main.ts')], {
      env: { ...process.env, MODE: 'server', DATA_DIR: data, PORT: String(port), WIDGET_PORT: String(port + 1), REDIS_URL: `redis://hub@${host}:6379`, REDIS_PASSWORD_FILE: passwordFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    hub.stdout!.on('data', (d: Buffer) => log.push(d.toString()));
    hub.stderr!.on('data', (d: Buffer) => log.push(d.toString()));
    const health = async () => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/api/health`)).status;
      } catch {
        return 0;
      }
    };
    try {
      let status = 0;
      for (let i = 0; i < 100 && status === 0; i++) {
        await sleep(100);
        status = await health();
      }
      // Started, and not healthy: the server is away.
      expect(status).toBe(503);
      expect(await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).toEqual({ ok: false });
      docker(['start', CONTAINER]);
      const end = Date.now() + 20_000;
      while ((status = await health()) !== 200 && Date.now() < end) await sleep(200);
      expect(status).toBe(200);
      docker(['stop', '--time', '1', CONTAINER]);
      const down = Date.now() + 15_000;
      while ((status = await health()) !== 503 && Date.now() < down) await sleep(200);
      expect(status).toBe(503);
      docker(['start', CONTAINER]);
      const back = Date.now() + 20_000;
      while ((status = await health()) !== 200 && Date.now() < back) await sleep(200);
      expect(status).toBe(200);
    } finally {
      hub.kill('SIGTERM');
      await new Promise((r) => hub.once('exit', r));
    }
    const text = log.join('');
    expect(text).toMatch(/redis\.down \S+:6379 reason=/);
    expect(text).toMatch(/redis\.ready \S+:6379/);
    expect(text).not.toContain(password);
    host = docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${NETWORK}").IPAddress}}`, CONTAINER]).trim();
  }, 120_000);
});
