// The hub's Redis client (hub/src/redis/), against the stand-in server of
// redis-stand-in.ts: signing in with the password read anew at every connection, the prefix, answers
// in order however many are on their way, no queue while the server is away, a server that stops
// answering or sends what is not the protocol, coming back with a growing wait, subscriptions made
// again with the listener told that it may have missed messages, and the health and the log lines,
// which never hold the password. The same behaviour against the real server: redis-server.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { RedisClient, RedisRefused, RedisUnavailable, type RedisClientOptions } from '../src/redis/client.ts';
import { RedisStandIn } from './redis-stand-in.ts';

const PASSWORD = 'f00d'.repeat(16);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function standIn(options: { password?: string; port?: number } = {}): Promise<RedisStandIn> {
  const server = await RedisStandIn.start({ password: options.password ?? PASSWORD, port: options.port });
  cleanups.push(() => server.close());
  return server;
}

function client(port: number, options: Partial<RedisClientOptions> = {}): { client: RedisClient; log: string[] } {
  const log: string[] = [];
  const made = new RedisClient({
    host: '127.0.0.1',
    port,
    user: 'hub',
    password: () => PASSWORD,
    prefix: 'hub:',
    log: (line) => log.push(line),
    commandTimeoutMs: 300,
    connectTimeoutMs: 300,
    pingEveryMs: 200,
    backoffFirstMs: 20,
    backoffMaxMs: 100,
    ...options,
  });
  cleanups.push(() => made.close());
  made.start();
  return { client: made, log };
}

const until = async (check: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('the hub’s Redis client, against a stand-in', () => {
  it('signs in as its user with the password, puts its prefix before every key and channel, and says it is ready', async () => {
    const server = await standIn();
    const { client: c, log } = client(server.port);
    expect(await c.whenReady(2000)).toBe(true);
    expect(c.health()).toMatchObject({ ready: true, state: 'ready', reason: null, commands: 'ready', subscriber: 'ready' });
    expect(await c.set('a', '1', 1000)).toBe(true);
    expect(await c.get('a')).toBe('1');
    await c.publish('ch', 'x');
    const sent = server.commands.filter((args) => args[0] !== 'AUTH' && args[0] !== 'PING' && args[0] !== 'SCRIPT');
    expect(sent).toEqual([
      ['SET', 'hub:a', '1', 'PX', '1000'],
      ['GET', 'hub:a'],
      ['PUBLISH', 'hub:ch', 'x'],
    ]);
    expect(server.commands.filter((args) => args[0] === 'AUTH')).toEqual([
      ['AUTH', 'hub', PASSWORD],
      ['AUTH', 'hub', PASSWORD],
    ]);
    expect(log).toEqual(['redis.ready 127.0.0.1:' + server.port]);
  });

  it('answers each of a thousand commands sent at once with its own answer', async () => {
    const server = await standIn();
    const { client: c } = client(server.port, { commandTimeoutMs: 3000 });
    await c.whenReady(2000);
    await Promise.all([...Array(1000).keys()].map((i) => c.set(`k${i}`, `v${i}`, 60_000)));
    const values = await Promise.all([...Array(1000).keys()].map((i) => c.get(`k${i}`)));
    expect(values).toEqual([...Array(1000).keys()].map((i) => `v${i}`));
  });

  it('reads answers that arrive one byte at a time', async () => {
    const server = await standIn();
    const { client: c } = client(server.port, { commandTimeoutMs: 3000 });
    await c.whenReady(2000);
    server.mode = 'trickle';
    await c.set('long', 'ü'.repeat(500), 1000);
    expect(await c.get('long')).toBe('ü'.repeat(500));
  });

  it('with a wrong password is down for WRONGPASS, logs it once without the password, and comes back once the file has the right one', async () => {
    const server = await standIn();
    let password = 'wrong-password-0123456789';
    const { client: c, log } = client(server.port, { password: () => password });
    await until(() => c.health().reason === 'WRONGPASS');
    expect(c.health()).toMatchObject({ ready: false, state: 'down' });
    await new Promise((r) => setTimeout(r, 300));
    expect(log).toEqual([`redis.down 127.0.0.1:${server.port} reason=WRONGPASS`]);
    password = PASSWORD;
    expect(await c.whenReady(2000)).toBe(true);
    expect(log.join('\n')).not.toContain('wrong-password');
    expect(log.join('\n')).not.toContain(PASSWORD);
  });

  it('with the server away fails every command at once, queues none, and connects when the server comes', async () => {
    const probe = await standIn();
    const port = probe.port;
    await probe.close();
    const { client: c, log } = client(port);
    await until(() => c.health().reason === 'ECONNREFUSED');
    const started = performance.now();
    const error = await c.get('a').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RedisUnavailable);
    expect(error).toMatchObject({ reason: 'not-connected', written: false });
    expect(performance.now() - started).toBeLessThan(50);
    const server = await standIn({ port });
    expect(await c.whenReady(2000)).toBe(true);
    // The command that failed was not sent later.
    expect(server.commands.some((args) => args[0] === 'GET')).toBe(false);
    expect(log[0]).toBe(`redis.down 127.0.0.1:${port} reason=ECONNREFUSED`);
    expect(log.at(-1)).toBe(`redis.ready 127.0.0.1:${port}`);
  });

  it('ends a connection whose answer does not come in time, failing what waits on it as written, and connects again', async () => {
    const server = await standIn();
    const { client: c } = client(server.port);
    await c.whenReady(2000);
    server.mode = 'silent';
    const waiting = await Promise.all([c.get('a'), c.set('b', '1', 1000)].map((p) => p.catch((e: unknown) => e)));
    for (const error of waiting) expect(error).toMatchObject({ reason: 'timeout', written: true });
    await until(() => !c.health().ready);
    server.mode = 'normal';
    expect(await c.whenReady(3000)).toBe(true);
  });

  it('notices a server that stops answering without any request, by its PING', async () => {
    const server = await standIn();
    const { client: c } = client(server.port);
    await c.whenReady(2000);
    server.mode = 'silent';
    await until(() => c.health().reason === 'timeout', 2000);
    server.mode = 'normal';
    expect(await c.whenReady(3000)).toBe(true);
  });

  it('ends a connection on what is not the protocol and connects again', async () => {
    const server = await standIn();
    const { client: c } = client(server.port);
    await c.whenReady(2000);
    server.mode = 'garbage';
    expect(await c.get('a').catch((e: unknown) => e)).toMatchObject({ reason: 'protocol', written: true });
    server.mode = 'normal';
    expect(await c.whenReady(3000)).toBe(true);
  });

  it('gives an error answer as RedisRefused with its code', async () => {
    const server = await standIn();
    const { client: c } = client(server.port);
    await c.whenReady(2000);
    const error = await c.hget('a', 'b').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RedisRefused);
    expect((error as RedisRefused).code).toBe('ERR');
    // The connection stays: an error answer is an answer.
    expect(await c.get('a')).toBe(null);
  });

  it('subscribes again after the connection was lost, and then tells the listener it may have missed messages', async () => {
    const server = await standIn();
    const { client: a } = client(server.port);
    const { client: b } = client(server.port);
    await Promise.all([a.whenReady(2000), b.whenReady(2000)]);
    const heard: string[] = [];
    let gaps = 0;
    const sub = b.subscribe('events', { message: (text) => heard.push(text), gap: () => gaps++ });
    await sub.ready;
    await a.publish('events', 'one');
    await until(() => heard.length === 1);
    server.dropAll();
    await until(() => gaps === 1, 3000);
    await until(() => a.health().ready && b.health().ready, 3000);
    await a.publish('events', 'two');
    await until(() => heard.length === 2);
    expect(heard).toEqual(['one', 'two']);
    // A subscription made while the server is away is told so once it is made.
    await server.close();
    await until(() => !b.health().ready);
    let lateGaps = 0;
    const late = b.subscribe('other', { message: () => {}, gap: () => lateGaps++ });
    const again = await standIn({ port: server.port });
    await late.ready;
    expect(lateGaps).toBe(1);
    expect(again.commands.some((args) => args[0] === 'SUBSCRIBE' && args.includes('hub:events') && args.includes('hub:other'))).toBe(true);
    sub.close();
    late.close();
    await until(() => again.commands.some((args) => args[0] === 'UNSUBSCRIBE'));
  });

  it('refuses a key or value beyond its limits and an end that is none, before sending anything', async () => {
    const server = await standIn();
    const { client: c } = client(server.port);
    await c.whenReady(2000);
    await expect(c.set('a', 'x', 0)).rejects.toThrow(RangeError);
    await expect(c.set('a', 'x', 1.5)).rejects.toThrow(RangeError);
    await expect(c.get('')).rejects.toThrow(TypeError);
    await expect(c.get('k'.repeat(1100))).rejects.toThrow(RangeError);
    expect(() => new RedisClient({ host: 'x', port: 1, user: 'hub', password: () => PASSWORD, prefix: 'hub' })).toThrow(/prefix/);
  });

  it('stops trying when closed', async () => {
    const probe = await standIn();
    const port = probe.port;
    await probe.close();
    const { client: c } = client(port);
    await until(() => c.health().state === 'down');
    await c.close();
    expect(c.health().state).toBe('closed');
    const server = await standIn({ port });
    await new Promise((r) => setTimeout(r, 300));
    expect(server.connections).toBe(0);
  });
});
