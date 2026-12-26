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

const says: (() => void)[] = [];

/** `say` runs right after everything was forgotten: what a person is told about that is not forgotten with it. */
export function onceForgotten(say: () => void): void {
  says.push(say);
}

/** The person is signed out. */
export function signedOut(): void {
  for (const one of [...forgets, ...says]) one();
}

const begins: (() => unknown)[] = [];

/** `begin` runs whenever somebody signs in on this page; the sign-in is over once what it promises is there. */
export function whenSignedIn(begin: () => unknown): void {
  begins.push(begin);
}

/** Somebody signed in. Another account may have been open here before: nothing of it stays. */
export async function signedIn(): Promise<void> {
  signedOut();
  await Promise.all(begins.map((begin) => begin()));
}

const parts: { part: () => Promise<unknown>; switching: boolean }[] = [];

/**
 * `part` runs before the person signs out, while the hub still knows them; with `switching` also before the session goes
 * on to another account.
 */
export function whenLeaving(part: () => Promise<unknown>, { switching = false } = {}): void {
  parts.push({ part, switching });
}

/** The person is about to sign out, or to go on with another account (`switching`): each part after the other. None of them keeps the person from it. */
export async function leaving({ switching = false } = {}): Promise<void> {
  for (const one of parts) if (!switching || one.switching) await one.part().catch(() => {});
}
