// Protection of the local hub by Host header: unknown hosts get 421 (against
// DNS rebinding), and pages opened on another of the hub's addresses are sent to PUBLIC_ORIGIN,
// because widget frames only embed in that origin.

import type { MiddlewareHandler } from 'hono';
import type { HubConfig } from './config.ts';

/** Host headers a listener accepts: its public origin, plus its loopback and bind addresses. */
export function allowedHosts(origin: string, port: number, bindHost?: string): Set<string> {
  const hosts = new Set([new URL(origin).host, `localhost:${port}`, `127.0.0.1:${port}`]);
  if (bindHost && bindHost !== '0.0.0.0' && bindHost !== '::') {
    hosts.add(bindHost.includes(':') ? `[${bindHost}]:${port}` : `${bindHost}:${port}`);
  }
  return hosts;
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

type ShellDecision = { kind: 'ok' } | { kind: 'unknown-host'; host: string } | { kind: 'redirect'; location: string };

/**
 * What to do with a request to the shell origin, given its Host header and path (with query).
 * ALLOWED_HOSTS are accepted as they are: requests on them come from
 * workspace containers, so they are never redirected.
 */
export function shellDecision(config: HubConfig, host: string | undefined, pathWithQuery: string): ShellDecision {
  const name = (host ?? '').toLowerCase();
  if (config.extraHosts.includes(name)) return { kind: 'ok' };
  if (!allowedHosts(config.publicOrigin, config.port, config.host).has(name)) return { kind: 'unknown-host', host: name };
  const pathname = pathWithQuery.split('?')[0] ?? '/';
  if (name === new URL(config.publicOrigin).host || isApiPath(pathname)) return { kind: 'ok' };
  return { kind: 'redirect', location: `${config.publicOrigin}${pathWithQuery.startsWith('/') ? pathWithQuery : '/'}` };
}

function hostOf(c: Parameters<MiddlewareHandler>[0]): string {
  return c.req.header('host') ?? new URL(c.req.url).host;
}

/** Shell origin: 421 for unknown hosts, 307 to PUBLIC_ORIGIN for pages on another address. */
export function shellHostGuard(config: HubConfig): MiddlewareHandler {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const decision = shellDecision(config, hostOf(c), url.pathname + url.search);
    if (decision.kind === 'unknown-host') return c.text(`Unknown host "${decision.host}"`, 421);
    if (decision.kind === 'redirect') return c.redirect(decision.location, 307);
    await next();
  };
}

/** Widget origin: 421 for unknown hosts. */
export function hostGuard(allowed: Set<string>): MiddlewareHandler {
  return async (c, next) => {
    const host = hostOf(c).toLowerCase();
    if (!allowed.has(host)) return c.text(`Unknown host "${host}"`, 421);
    await next();
  };
}
