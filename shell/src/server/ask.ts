// One call of the hub, by its route: what it takes and what it answers is in api.ts, which is written from the
// hub's own routes.

import type { Routes } from './api.ts';
import { through } from './session.ts';

export type Route = keyof Routes;

/** What stands in braces in an address: `id` in `/api/rules/{id}`. */
type Named<Address extends string> = Address extends `${string}{${infer Name}}${infer Rest}` ? Name | Named<Rest> : never;

type Sent<R extends Route> = { [Name in Named<R>]: string } & (Routes[R] extends { query: infer Query } ? { query: Query } : unknown) &
  (Routes[R] extends { body: infer Body } ? { body: Body } : unknown);

/** What a call takes besides its route: what its address names, its `query` and its `body`, in one object; nothing where it has none. */
export type Sends<R extends Route> = keyof Sent<R> extends never ? [] : [sent: Sent<R>];

/** What the hub answers; nothing where a route has only its status to say (204). */
export type Answer<R extends Route> = Routes[R] extends { answer: infer Said } ? Said : undefined;

function requestOf<R extends Route>(route: R, [sent]: Sends<R>): { method: string; url: string; body: unknown } {
  const { query, body, ...named } = (sent ?? {}) as { query?: Record<string, unknown> | string; body?: unknown } & Record<string, string>;
  const [method, address] = route.split(' ') as [string, string];
  // One that is passed on as it came to the page is a string.
  const asked = typeof query === 'string' ? query : Object.entries(query ?? {}).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(String(value))}`])).join('&');
  const url = address.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(named[name]!));
  return { method, url: asked === '' ? url : `${url}?${asked}`, body };
}

/**
 * Asks the hub: `ask('PATCH /api/rules/{id}', { id, body: { on: true } })`. It waits while the hub is away as every
 * request of the page does (request.ts), and throws the HubError of a refusal.
 */
export function ask<R extends Route>(route: R, ...sends: Sends<R>): Promise<Answer<R>> {
  const { method, url, body } = requestOf(route, sends);
  return through(method, url, body);
}

/** The same, but it fails at once while the hub is away, and is never sent a second time: for a press whose answer the person waits for. */
export function askOnce<R extends Route>(route: R, ...sends: Sends<R>): Promise<Answer<R>> {
  const { method, url, body } = requestOf(route, sends);
  return through(method, url, body, false);
}

/** Sends bytes, such as sound: a body that no route in api.ts has. */
export const askWithBytes = <T>(address: string, bytes: ArrayBufferView): Promise<T> => through('POST', address, bytes);

/** The same while the page goes away: the request outlives it, and nobody learns what came of it. */
export async function askLeaving<R extends Route>(route: R, ...sends: Sends<R>): Promise<unknown> {
  const { method, url, body } = requestOf(route, sends);
  const carries = body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  return fetch(url, { method, keepalive: true, ...carries }).catch(() => {});
}
