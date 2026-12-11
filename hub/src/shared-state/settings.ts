// REDIS_URL and REDIS_PASSWORD_FILE, read by config.ts. This module loads nothing
// of the client: a hub without REDIS_URL never loads ../redis/.
//
// REDIS_URL is `redis://<user>@<host>:<port>`: the user is the ACL user the hub signs in as, and its
// name with a colon is the prefix of every key and channel (`hub:`), so that the server's ACL, which
// gives each user exactly the keys under its own name, keeps two hubs on one server apart. It holds
// no password: that is in REDIS_PASSWORD_FILE, read at the start (a hub whose user cannot read it
// does not start) and again at every connection, so that a new password needs no restart.

import fs from 'node:fs';
import net from 'node:net';

export interface RedisSettings {
  /** As given, for messages: it holds no password. */
  url: string;
  host: string;
  port: number;
  user: string;
  /** `<user>:` */
  prefix: string;
  passwordFile: string;
}

const USER_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/;
/** What a password may be: printable ASCII without spaces, 16 to 512 of them (scripts/up makes 64 hexadecimal digits). */
const PASSWORD_PATTERN = /^[\x21-\x7e]{16,512}$/;

/**
 * The password in `file`: its text without the line ends at its end (as the server's start script
 * reads it, docker/redis/start). Throws when the file cannot be read or holds no such password.
 */
export function readRedisPassword(file: string): string {
  const text = fs.readFileSync(file, 'utf8').replace(/\n+$/, '');
  if (!PASSWORD_PATTERN.test(text)) throw new Error(`${file} does not hold a password: 16 to 512 printable characters without spaces`);
  return text;
}

/** The two settings together, or null when REDIS_URL is not set (and then neither may be). */
export function parseRedisSettings(urlValue: string | undefined, fileValue: string | undefined): RedisSettings | null {
  const raw = (urlValue ?? '').trim();
  const file = (fileValue ?? '').trim();
  if (!raw) {
    if (file) throw new Error('REDIS_PASSWORD_FILE is read only together with REDIS_URL; set both (compose.redis.yaml does) or neither');
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`REDIS_URL must be the server's address with the hub's user, such as redis://hub@board-redis:6379; got "${raw}"`);
  }
  if (url.password) throw new Error('REDIS_URL must not hold a password: the hub reads it from REDIS_PASSWORD_FILE');
  if (url.protocol !== 'redis:' || url.search || url.hash || (url.pathname !== '' && url.pathname !== '/')) {
    throw new Error(`REDIS_URL must be redis://<user>@<host>:<port> without a path, such as redis://hub@board-redis:6379; got "${raw}"`);
  }
  const user = decodeURIComponent(url.username);
  if (!USER_PATTERN.test(user)) throw new Error(`REDIS_URL must name the hub's user on the server, a lower-case word, such as redis://hub@board-redis:6379; got "${raw}"`);
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (!HOST_PATTERN.test(host) && net.isIP(host) === 0) throw new Error(`REDIS_URL must name the server's host, such as board-redis; got "${raw}"`);
  const port = url.port === '' ? 6379 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`REDIS_URL has no valid port; got "${raw}"`);
  if (!file) throw new Error('REDIS_URL is set without REDIS_PASSWORD_FILE: the hub signs in with the password in that file (compose.redis.yaml sets both)');
  try {
    readRedisPassword(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`REDIS_PASSWORD_FILE ${file} cannot be read by the hub's user (${code ?? (error as Error).message}): it holds the password of the hub's user on the Redis server (docker/README.md, "Redis")`);
  }
  return { url: `redis://${user}@${url.host}`, host, port, user, prefix: `${user}:`, passwordFile: file };
}
