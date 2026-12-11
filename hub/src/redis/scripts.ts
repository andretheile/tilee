// The scripts the server runs for the hub, where two steps must be one: each is
// loaded once per connection (SCRIPT LOAD) and called by its hash (EVALSHA). Every key a script
// touches is given to it in KEYS, with the hub's prefix already in front (client.ts); a script never
// makes a key's name itself, so the ACL's key pattern (docker/redis/users.acl) covers all it does.
//
// The commands they call are in the hub's ACL too (the server checks a script's calls against the
// user who runs it): see SCRIPT_COMMANDS.

import { createHash } from 'node:crypto';

export interface RedisScript {
  readonly name: string;
  readonly source: string;
  /** The SHA-1 of the source, as the server names a loaded script. */
  readonly sha: string;
}

function script(name: string, source: string): RedisScript {
  return { name, source, sha: createHash('sha1').update(source).digest('hex') };
}

/**
 * A count that ends: KEYS[1]; ARGV[1] the step (negative to count down), ARGV[2] its end in ms, set
 * at its first step and kept. A count that comes to 0 or less is gone. Gives the count and the ms left.
 */
export const INCREMENT = script(
  'increment',
  `local n = redis.call('INCRBY', KEYS[1], ARGV[1])
if n <= 0 then
  redis.call('DEL', KEYS[1])
  return {n, 0}
end
local left = redis.call('PTTL', KEYS[1])
if left < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  left = tonumber(ARGV[2])
end
return {n, left}`,
);

/** Fields of a small hash, and its end from now: KEYS[1]; ARGV[1] the end in ms, then field, value… */
export const HASH_SET = script(
  'hash-set',
  `redis.call('HSET', KEYS[1], unpack(ARGV, 2))
redis.call('PEXPIRE', KEYS[1], ARGV[1])
return 1`,
);

/**
 * Times in a sliding window, as the hub's limiters count (limiter.ts): KEYS[1] a list of times in ms
 * of the server's clock, oldest first, at most ARGV[1] (the limit) of them; ARGV[2] the window in
 * ms; ARGV[3] `take` (adds a time only while fewer than the limit are in the window), `add` (adds one
 * in any case, the oldest beyond the limit dropped) or `look`. The list ends with its newest time's
 * window. Gives whether a time was added, how many are in the window, and the ms until the oldest
 * leaves it while the window is full (0 otherwise).
 */
export const TIMES = script(
  'times',
  `local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local stamp = t[1] .. string.sub('000' .. math.floor(tonumber(t[2]) / 1000), -3)
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local cutoff = now - window
while true do
  local first = redis.call('LINDEX', KEYS[1], 0)
  if not first or tonumber(first) > cutoff then break end
  redis.call('LPOP', KEYS[1])
end
local count = redis.call('LLEN', KEYS[1])
local added = 0
if ARGV[3] == 'add' or (ARGV[3] == 'take' and count < limit) then
  redis.call('RPUSH', KEYS[1], stamp)
  redis.call('LTRIM', KEYS[1], -limit, -1)
  redis.call('PEXPIRE', KEYS[1], window)
  count = math.min(count + 1, limit)
  added = 1
end
local retry = 0
if count >= limit then
  local oldest = redis.call('LINDEX', KEYS[1], 0)
  if oldest then retry = math.max(0, tonumber(oldest) + window - now) end
end
return {added, count, retry}`,
);

/**
 * Takes a lock that nobody holds: KEYS[1] the lock, KEYS[2] its fence (the count its tokens come
 * from); ARGV[1] the holder's name, ARGV[2] the lock's end in ms, ARGV[3] the fence's. Gives the new
 * token, or nothing when the lock is held. A fence that is not there (the first lock, or the server
 * restarted, which keeps nothing) starts at the server's clock in microseconds, so that a token is
 * always greater than every one given before, also by a server before its restart; it is read back
 * as the server writes it, so that no number passes through Lua's floating point.
 */
export const LOCK_ACQUIRE = script(
  'lock-acquire',
  `if redis.call('EXISTS', KEYS[1]) == 1 then return false end
if redis.call('EXISTS', KEYS[2]) == 0 then
  local t = redis.call('TIME')
  redis.call('SET', KEYS[2], t[1] .. string.sub('000000' .. t[2], -6))
end
redis.call('INCR', KEYS[2])
redis.call('PEXPIRE', KEYS[2], ARGV[3])
local token = redis.call('GET', KEYS[2])
redis.call('SET', KEYS[1], ARGV[1] .. ' ' .. token, 'PX', ARGV[2])
return token`,
);

/** A new end for a lock its holder still holds: KEYS[1] the lock, KEYS[2] its fence; ARGV[1] the lock's value, ARGV[2] and ARGV[3] the ends. 1, or 0 when it is not the holder's. */
export const LOCK_RENEW = script(
  'lock-renew',
  `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('PEXPIRE', KEYS[2], ARGV[3])
return 1`,
);

/** Gives a lock up: KEYS[1] the lock; ARGV[1] its value. 1, or 0 when it was not the holder's. */
export const LOCK_RELEASE = script(
  'lock-release',
  `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1`,
);

export const SCRIPTS: readonly RedisScript[] = [INCREMENT, HASH_SET, TIMES, LOCK_ACQUIRE, LOCK_RENEW, LOCK_RELEASE];

/** Every command a script above calls, lower-case: the hub's ACL allows each (and test/redis-files.test.ts checks it). */
export const SCRIPT_COMMANDS = ['incrby', 'del', 'pttl', 'pexpire', 'hset', 'time', 'lindex', 'lpop', 'llen', 'rpush', 'ltrim', 'exists', 'set', 'incr', 'get'] as const;
