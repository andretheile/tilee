// What every call of the hub and every answer of it have in common: the person they are for.

import { send } from '../request.ts';

/** `again`: whether it waits while the hub is away, as `send` says it (request.ts). */
type Sender = <T>(method: string, url: string, body?: unknown, again?: boolean) => Promise<T>;

let sender: Sender = send;

/** Sends one request, as whoever has the session sends it. */
export const through: Sender = (method, url, body, again) => sender(method, url, body, again);

/** Whoever has the session says here how a request is sent, and what an error of it means. */
export function sendsBy(other: Sender): void {
  sender = other;
}

const forgets: (() => void)[] = [];

/** `forget` runs whenever the person is signed out: nothing of theirs may be there for whoever signs in next. */
export function whenSignedOut(forget: () => void): void {
  forgets.push(forget);
}

/** The person is signed out. */
export function signedOut(): void {
  for (const forget of forgets) forget();
}
