// The live stream of the page (`GET /api/events`, and `GET /api/talks/events` for the plain chat): the one connection by
// which the hub says what changed. The browser opens a stream again by itself after a short gap; one that it gave up is
// opened anew here.

import { useCallback, useSyncExternalStore } from 'react';
import { reconnectPause } from './reach.ts';
import { whenSignedOut } from './session.ts';

/** Whoever has the session: opens the stream, and is told how it is. */
export interface StreamHolder {
  /** Where the hub says what the page is about. */
  readonly at: '/api/events' | '/api/talks/events';
  /** The stream is up; `again`: what the hub said since the page loaded its state went past it. */
  up(again: boolean): void;
  /** It is not up: never was yet, comes back by itself, or was given up by the browser. */
  down(how: 'connecting' | 'reconnecting' | 'offline'): void;
  /** The browser gave it up, as the hub is away or ended the session: whether it is to be opened anew. */
  stillWanted(): Promise<boolean>;
}

let source: EventSource | null = null;
let retry: number | undefined;
let wasUp = false;
/**
 * A stream failed before any was up: what the hub sent meanwhile went past this page, which loaded its state
 * before. Chromium, for one, fails a request in flight with ERR_NETWORK_CHANGED when the machine's network changes
 * (a phone between networks).
 */
let missedFirst = false;

const heard: { name: string; listen: (event: Event) => void }[] = [];
const missed: (() => void)[] = [];
const firstUp: (() => void)[] = [];

/** `handle` gets every event `name` of the stream, from now on and through every gap, with what it carries. */
export function hear<T>(name: string, handle: (data: T) => void): void {
  const listen = (event: Event) => handle(JSON.parse((event as MessageEvent<string>).data) as T);
  heard.push({ name, listen });
  source?.addEventListener(name, listen);
}

/** `again` runs whenever the stream is up after a gap, in which anything may have changed. */
export function whenMissed(again: () => void): void {
  missed.push(again);
}

/** `then` runs when the stream is up the first time since the person signed in, with no gap before. */
export function whenFirstUp(then: () => void): void {
  firstUp.push(then);
}

let isUp = false;
let waiting: (() => void)[] = [];

/** `then` runs once the stream is up, at once while it is: for an answer that would be asked for a second time then, if it came sooner. */
export function onceUp(then: () => void): void {
  if (isUp) then();
  else waiting.push(then);
}

const GAPS = '';
const counted = new Map<string, { n: number; hearers: Set<() => void> }>();

/**
 * How often the hub said `event` or the stream had a gap, in a component: for an answer that only one open window shows
 * and asks for again when this is another number. Without an event the gaps alone.
 */
export function useHeard(event = GAPS): number {
  let count = counted.get(event);
  if (!count) {
    const one = { n: 0, hearers: new Set<() => void>() };
    const more = () => {
      one.n++;
      for (const hearer of [...one.hearers]) hearer();
    };
    if (event !== GAPS) hear(event, more);
    whenMissed(more);
    counted.set(event, (count = one));
  }
  const { hearers } = count;
  const subscribe = useCallback((hearer: () => void) => (hearers.add(hearer), () => hearers.delete(hearer)), [hearers]);
  return useSyncExternalStore(subscribe, () => count.n);
}

export const streamOpen = (): boolean => source !== null;

export function closeStream(): void {
  window.clearTimeout(retry);
  source?.close();
  source = null;
  isUp = false;
}

/** Opens the stream, in place of one that is there. */
export function openStream(holder: StreamHolder): void {
  closeStream();
  const events = new EventSource(holder.at);
  source = events;
  events.onopen = () => {
    isUp = true;
    const again = wasUp || missedFirst;
    wasUp = true;
    missedFirst = false;
    holder.up(again);
    for (const load of again ? missed : firstUp) load();
    for (const then of waiting.splice(0)) then();
  };
  events.onerror = () => {
    isUp = false;
    if (!wasUp) missedFirst = true;
    if (events.readyState !== EventSource.CLOSED) return holder.down(wasUp ? 'reconnecting' : 'connecting');
    holder.down('offline');
    window.clearTimeout(retry);
    void holder.stillWanted().then((wanted) => {
      if (wanted && source === events) retry = window.setTimeout(() => openStream(holder), reconnectPause());
    });
  };
  for (const { name, listen } of heard) events.addEventListener(name, listen);
}

whenSignedOut(() => {
  closeStream();
  waiting = [];
  wasUp = false;
  missedFirst = false;
});
