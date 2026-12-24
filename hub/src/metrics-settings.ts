// The settings of the hub's listener for Prometheus: METRICS_PORT,
// METRICS_HOST and METRICS_TOKEN_FILE. Kept apart from config.ts so that the listener's rules are
// in one place: the hub's start checks them again (metricsTokenHash), whoever made its config.
//
// The same listener gives out the events (events-out.ts) with EVENTS_TOKEN_FILE, always with a token,
// and never with Prometheus's own: who reads numbers does not read them.
//
// The listener is reachable only where the administrator means it. On a loopback address it needs
// no credential; on any other address (one network's address, or every interface) the hub refuses to
// start without a token file, and then every request needs `Authorization: Bearer <token>`. The
// token lies in a file, as the mail's password and the bot's token do: never in the environment, a
// log or the hub's data folder. It is read once, at the start; the hub keeps only its SHA-256.

import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';

/** What the hub reads: the port (null: no listener), the address, and where the token lies. */
interface MetricsSettings {
  metricsPort: number | null;
  metricsHost: string;
  metricsTokenFile: string | null;
  eventsTokenFile: string | null;
}

export const METRICS_DEFAULT_HOST = '127.0.0.1';

/** A token: 32 to 512 printable ASCII characters without spaces (one line end after it is allowed). */
const TOKEN_PATTERN = /^[\x21-\x7e]{32,512}$/;

/** 127.0.0.0/8 or ::1: reachable from inside the hub's own container only. */
function isLoopback(host: string): boolean {
  return (net.isIPv4(host) && host.startsWith('127.')) || host === '::1';
}

const DOCUMENTED = { METRICS_TOKEN_FILE: 'docker/README.md, "Metrics for Prometheus"', EVENTS_TOKEN_FILE: 'docs/events.md' } as const;

/** The token in `file`, or an error that names the file and never its text. */
function readToken(setting: keyof typeof DOCUMENTED, file: string): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch (error) {
    throw new Error(`${setting} ${file} cannot be read by the hub's user (${(error as NodeJS.ErrnoException).code ?? 'error'}) (${DOCUMENTED[setting]})`);
  }
  if (!TOKEN_PATTERN.test(text)) {
    throw new Error(`${setting} ${file} holds no token: 32 to 512 printable ASCII characters without spaces (${DOCUMENTED[setting]})`);
  }
  return text;
}

/**
 * At the hub's start: the SHA-256 of the token, or null for a loopback address without a
 * token file. Any other address without a token file is refused.
 */
export function metricsTokenHash(host: string, tokenFile: string | null | undefined): Buffer | null {
  if (!tokenFile) {
    if (!isLoopback(host)) {
      throw new Error(`METRICS_HOST ${host} is not a loopback address: the listener for Prometheus is reachable there only with a token, so set METRICS_TOKEN_FILE (compose.metrics.yaml; docker/README.md, "Metrics for Prometheus")`);
    }
    return null;
  }
  return createHash('sha256').update(readToken('METRICS_TOKEN_FILE', tokenFile)).digest();
}

/** At the hub's start: the SHA-256 of the events' token. Prometheus's own is refused. */
export function eventsTokenHash(tokenFile: string, metricsHash: Buffer | null): Buffer {
  const hash = createHash('sha256').update(readToken('EVENTS_TOKEN_FILE', tokenFile)).digest();
  if (metricsHash?.equals(hash)) throw new Error('EVENTS_TOKEN_FILE holds the token of METRICS_TOKEN_FILE: the events need one of their own (docs/events.md)');
  return hash;
}

/** Whether `authorization` carries the token whose SHA-256 is `hash`, compared in constant time. */
export function metricsAuthorized(authorization: string | undefined, hash: Buffer | null): boolean {
  if (hash === null) return true;
  const match = /^Bearer ([\x21-\x7e]{1,512})$/.exec(authorization ?? '');
  if (!match) return false;
  return timingSafeEqual(createHash('sha256').update(match[1]!).digest(), hash);
}

/** METRICS_PORT, METRICS_HOST, METRICS_TOKEN_FILE and EVENTS_TOKEN_FILE from the environment, checked as the start will. */
export function parseMetricsSettings(env: NodeJS.ProcessEnv, shellPort: number, widgetPort: number): MetricsSettings {
  // Never in the environment: a token there would be in every listing of it.
  for (const setting of ['METRICS_TOKEN_FILE', 'EVENTS_TOKEN_FILE'] as const) {
    const name = setting.replace('_FILE', '');
    if ((env[name] ?? '') !== '') throw new Error(`${name} is set: a token is never in the environment. Put it into a file and name the file in ${setting} (${DOCUMENTED[setting]})`);
  }
  const portRaw = (env.METRICS_PORT ?? '').trim();
  const hostRaw = (env.METRICS_HOST ?? '').trim();
  const tokenFile = (env.METRICS_TOKEN_FILE ?? '').trim() || null;
  const eventsTokenFile = (env.EVENTS_TOKEN_FILE ?? '').trim() || null;
  const metricsHost = hostRaw || METRICS_DEFAULT_HOST;
  if (!net.isIP(metricsHost)) {
    throw new Error(`METRICS_HOST must be an IP address such as 127.0.0.1, got "${hostRaw}"`);
  }
  if (!portRaw) {
    if (tokenFile) throw new Error('METRICS_TOKEN_FILE is set without METRICS_PORT: set both, or neither (compose.metrics.yaml sets both)');
    if (eventsTokenFile) throw new Error('EVENTS_TOKEN_FILE is set without METRICS_PORT: the events are read at the listener for Prometheus (compose.events.yaml goes with compose.metrics.yaml)');
    return { metricsPort: null, metricsHost, metricsTokenFile: null, eventsTokenFile: null };
  }
  const metricsPort = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || !Number.isInteger(metricsPort) || metricsPort < 1 || metricsPort > 65535) {
    throw new Error(`METRICS_PORT must be a port number from 1 to 65535, got "${portRaw}"`);
  }
  if (metricsPort === shellPort || metricsPort === widgetPort) {
    throw new Error(`METRICS_PORT (${metricsPort}) must differ from PORT (${shellPort}) and WIDGET_PORT (${widgetPort})`);
  }
  const hash = metricsTokenHash(metricsHost, tokenFile);
  if (eventsTokenFile) eventsTokenHash(eventsTokenFile, hash);
  return { metricsPort, metricsHost, metricsTokenFile: tokenFile, eventsTokenFile };
}
