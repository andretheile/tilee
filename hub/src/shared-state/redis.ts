// The shared state on the Redis server, on the hub's own client (../redis/).
// Loaded only with REDIS_URL set (index.ts imports it then, and only then); the rest of the hub sees
// the interfaces of types.ts and never this module or the client.
//
// Under the hub's prefix (`hub:`, the name of its ACL user), each kind has a word of its own:
//   pass:<channel>   channels of what is passed on
//   keep:<key>       what is kept: strings, counts, lists of times, small hashes
//   duty:<name>      a duty's lock: "<process> <token>", with its end
//   fence:<name>     the count a duty's tokens come from
//   released:<name>  the channel on which a holder says it gave a duty up
//   drop:<kind>      the channel of notices to drop a copy: {"from": <process>, "id": …}

import { RedisClient, RedisRefused, RedisUnavailable, type RedisHealth } from '../redis/client.ts';
import type { Reply } from '../redis/resp.ts';
import { HASH_SET, INCREMENT, LOCK_ACQUIRE, LOCK_RELEASE, LOCK_RENEW, TIMES } from '../redis/scripts.ts';
import { DutyRunner, lockValue, SYSTEM_CLOCKS, type LockBackend } from './duty.ts';
import { checkKey, checkTtl, checkValue, checkWindow } from './limits.ts';
import { FENCE_TTL_MS, newProcessId, parseHolder, parseNotice } from './memory.ts';
import { readRedisPassword, type RedisSettings } from './settings.ts';
import {
  SharedUnavailable,
  type DropListener,
  type DropNotices,
  type Duties,
  type Duty,
  type DutyEvents,
  type DutyHolder,
  type DutyOptions,
  type Kept,
  type PassOn,
  type PassOnListener,
  type SharedHealth,
  type SharedState,
  type Subscription,
  type Window,
  type WindowCount,
} from './types.ts';

/** The client's faults as the shared state's: the server away, or full (OOM), is 503 `busy` for the caller. */
async function shared<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    if (error instanceof RedisUnavailable) throw new SharedUnavailable(error.reason, error.written);
    if (error instanceof RedisRefused) {
      if (error.code === 'OOM') throw new SharedUnavailable('OOM', false);
      throw new Error(`shared state refused: ${error.code}`);
    }
    throw error;
  }
}

function integer(reply: Reply): number {
  if (typeof reply === 'number') return reply;
  if (typeof reply === 'string' && /^-?\d+$/.test(reply) && Number.isSafeInteger(Number(reply))) return Number(reply);
  throw new Error('shared state: not a number in the answer');
}

class RedisPassOn implements PassOn {
  readonly #client: RedisClient;
  constructor(client: RedisClient) {
    this.#client = client;
  }

  async publish(channel: string, message: string): Promise<void> {
    await shared(this.#client.publish(`pass:${checkKey(channel)}`, checkValue(message)));
  }

  subscribe(channel: string, listener: PassOnListener): Subscription {
    return this.#client.subscribe(`pass:${checkKey(channel)}`, listener);
  }
}

class RedisKept implements Kept {
  readonly #client: RedisClient;
  constructor(client: RedisClient) {
    this.#client = client;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    await shared(this.#client.set(`keep:${checkKey(key)}`, checkValue(value), checkTtl(ttlMs)));
  }

  add(key: string, value: string, ttlMs: number): Promise<boolean> {
    return shared(this.#client.set(`keep:${checkKey(key)}`, checkValue(value), checkTtl(ttlMs), true));
  }

  get(key: string): Promise<string | null> {
    return shared(this.#client.get(`keep:${checkKey(key)}`));
  }

  take(key: string): Promise<string | null> {
    return shared(this.#client.getDel(`keep:${checkKey(key)}`));
  }

  delete(key: string): Promise<boolean> {
    return shared(this.#client.del(`keep:${checkKey(key)}`));
  }

  touch(key: string, ttlMs: number): Promise<boolean> {
    return shared(this.#client.pexpire(`keep:${checkKey(key)}`, checkTtl(ttlMs)));
  }

  left(key: string): Promise<number | null> {
    return shared(this.#client.pttl(`keep:${checkKey(key)}`));
  }

  async increment(key: string, by: number, ttlMs: number): Promise<{ count: number; leftMs: number }> {
    if (!Number.isSafeInteger(by)) throw new RangeError('a step is a whole number');
    const reply = await shared(this.#client.run(INCREMENT, [`keep:${checkKey(key)}`], [by, checkTtl(ttlMs)]));
    const [count, left] = Array.isArray(reply) ? reply : [];
    return { count: integer(count ?? null), leftMs: integer(left ?? null) };
  }

  async times(key: string, window: Window, op: 'take' | 'add' | 'look'): Promise<WindowCount> {
    checkWindow(window);
    const reply = await shared(this.#client.run(TIMES, [`keep:${checkKey(key)}`], [window.limit, window.windowMs, op]));
    const [added, count, retry] = Array.isArray(reply) ? reply : [];
    return { added: integer(added ?? null) === 1, count: integer(count ?? null), retryAfterMs: integer(retry ?? null) };
  }

  async hashSet(key: string, fields: Record<string, string>, ttlMs: number): Promise<void> {
    const names = Object.keys(fields);
    if (names.length === 0 || names.length > 1000) throw new RangeError('a hash is set 1 to 1000 fields at a time');
    const args: (string | number)[] = [checkTtl(ttlMs)];
    for (const name of names) args.push(name, checkValue(fields[name]!));
    await shared(this.#client.run(HASH_SET, [`keep:${checkKey(key)}`], args));
  }

  hashGet(key: string, field: string): Promise<string | null> {
    return shared(this.#client.hget(`keep:${checkKey(key)}`, field));
  }

  hashAll(key: string): Promise<Record<string, string>> {
    return shared(this.#client.hgetall(`keep:${checkKey(key)}`));
  }

  hashDelete(key: string, field: string): Promise<boolean> {
    return shared(this.#client.hdel(`keep:${checkKey(key)}`, field));
  }
}

class RedisLocks implements LockBackend {
  readonly #client: RedisClient;
  constructor(client: RedisClient) {
    this.#client = client;
  }

  async acquire(name: string, owner: string, ttlMs: number): Promise<number | null> {
    const reply = await shared(this.#client.run(LOCK_ACQUIRE, [`duty:${name}`, `fence:${name}`], [owner, ttlMs, FENCE_TTL_MS]));
    return reply === null ? null : integer(reply);
  }

  async renew(name: string, owner: string, token: number, ttlMs: number): Promise<boolean> {
    const reply = await shared(this.#client.run(LOCK_RENEW, [`duty:${name}`, `fence:${name}`], [lockValue(owner, token), ttlMs, FENCE_TTL_MS]));
    return reply === 1;
  }

  async release(name: string, owner: string, token: number): Promise<boolean> {
    const reply = await shared(this.#client.run(LOCK_RELEASE, [`duty:${name}`], [lockValue(owner, token)]));
    if (reply !== 1) return false;
    // So that the next holder need not wait for its next try.
    await shared(this.#client.publish(`released:${name}`, owner)).catch(() => 0);
    return true;
  }

  async holder(name: string): Promise<DutyHolder | null> {
    const [value, left] = await shared(Promise.all([this.#client.get(`duty:${name}`), this.#client.pttl(`duty:${name}`)]));
    return value === null ? null : parseHolder(value, left ?? 0);
  }

  onReleased(name: string, listener: () => void): () => void {
    const subscription = this.#client.subscribe(`released:${name}`, { message: () => listener() });
    return () => subscription.close();
  }
}

class RedisDuties implements Duties {
  readonly #locks: RedisLocks;
  readonly #owner: string;
  readonly #log: (line: string) => void;
  readonly #duties = new Set<DutyRunner>();
  constructor(client: RedisClient, owner: string, log: (line: string) => void) {
    this.#locks = new RedisLocks(client);
    this.#owner = owner;
    this.#log = log;
  }

  hold(name: string, events: DutyEvents, options?: DutyOptions): Duty {
    checkKey(name);
    const duty = new DutyRunner(this.#locks, name, this.#owner, events, options, SYSTEM_CLOCKS, this.#log);
    this.#duties.add(duty);
    duty.start();
    const duties = this.#duties;
    return {
      name,
      get lease() {
        return duty.lease;
      },
      async stop() {
        duties.delete(duty);
        await duty.stop();
      },
    };
  }

  holder(name: string): Promise<DutyHolder | null> {
    return this.#locks.holder(checkKey(name));
  }

  async stopAll(): Promise<void> {
    const all = [...this.#duties];
    this.#duties.clear();
    await Promise.all(all.map((duty) => duty.stop()));
  }
}

class RedisDrops implements DropNotices {
  readonly #client: RedisClient;
  readonly #processId: string;
  constructor(client: RedisClient, processId: string) {
    this.#client = client;
    this.#processId = processId;
  }

  async tell(kind: string, id: string): Promise<void> {
    await shared(this.#client.publish(`drop:${checkKey(kind)}`, JSON.stringify({ from: this.#processId, id: checkValue(id) })));
  }

  listen(kind: string, listener: DropListener): Subscription {
    const own = this.#processId;
    return this.#client.subscribe(`drop:${checkKey(kind)}`, {
      message(text: string) {
        const notice = parseNotice(text);
        if (notice && notice.from !== own) listener.drop(notice.id);
      },
      // A notice may have been missed: every copy of the kind goes.
      gap() {
        listener.dropAll();
      },
    });
  }
}

interface RedisStateOptions {
  log?: (line: string) => void;
  processId?: string;
  /** The client's own times, for the tests. */
  client?: { connectTimeoutMs?: number; commandTimeoutMs?: number; pingEveryMs?: number; backoffFirstMs?: number; backoffMaxMs?: number };
}

export class RedisSharedState implements SharedState {
  readonly mode = 'redis' as const;
  readonly processId: string;
  readonly passOn: PassOn;
  readonly kept: Kept;
  readonly duties: Duties;
  readonly drops: DropNotices;
  readonly #client: RedisClient;

  /** Starts connecting at once and does not wait for the server. */
  constructor(settings: RedisSettings, options: RedisStateOptions = {}) {
    const log = options.log ?? ((line: string) => console.error(line));
    this.processId = options.processId ?? newProcessId();
    this.#client = new RedisClient({
      host: settings.host,
      port: settings.port,
      user: settings.user,
      password: () => readRedisPassword(settings.passwordFile),
      prefix: settings.prefix,
      log,
      ...options.client,
    });
    this.passOn = new RedisPassOn(this.#client);
    this.kept = new RedisKept(this.#client);
    this.duties = new RedisDuties(this.#client, this.processId, log);
    this.drops = new RedisDrops(this.#client, this.processId);
    this.#client.start();
  }

  health(): SharedHealth {
    return healthOf(this.#client.health());
  }

  onHealth(listener: (health: SharedHealth) => void): () => void {
    return this.#client.onHealth((health) => listener(healthOf(health)));
  }

  /** Resolves true once connected, false after `timeoutMs` (for the tests; the hub never waits). */
  whenReady(timeoutMs: number): Promise<boolean> {
    return this.#client.whenReady(timeoutMs);
  }

  async close(): Promise<void> {
    // Duties first, so that each held lock is given up while the connection is still there.
    await (this.duties as RedisDuties).stopAll();
    await this.#client.close();
  }
}

function healthOf(health: RedisHealth): SharedHealth {
  return { ok: health.ready, mode: 'redis', state: health.state, since: health.since, reason: health.reason };
}
