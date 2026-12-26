// How something ended that a workspace was asked to do. The hub takes such a request with the id of a trigger, and the
// stream brings its outcome, at times before the answer with that id is here.

import type { TriggerOutcome } from '../shared/index.ts';
import { hear } from './stream.ts';

/** The hub gives up a trigger by itself a while before this. */
const WAIT_MS = 75_000;
/** So many outcomes that nobody asked for are kept, the newest. */
const KEPT = 100;

const waiting = new Map<string, (outcome: TriggerOutcome) => void>();
const early = new Map<string, TriggerOutcome>();

hear<TriggerOutcome>('trigger', (outcome) => {
  const waits = waiting.get(outcome.id);
  if (waits) return waits(outcome);
  early.set(outcome.id, outcome);
  if (early.size > KEPT) early.delete(early.keys().next().value!);
});

/** The outcome that is here already, given once; null while there is none. */
export function outcomeThere(trigger: string): TriggerOutcome | null {
  const outcome = early.get(trigger) ?? null;
  early.delete(trigger);
  return outcome;
}

/** The outcome once it is here; null when none came in `ms`. */
export function outcomeOf(trigger: string, ms = WAIT_MS): Promise<TriggerOutcome | null> {
  return new Promise((resolve) => {
    const there = outcomeThere(trigger);
    if (there) return resolve(there);
    const end = (outcome: TriggerOutcome | null) => {
      window.clearTimeout(timer);
      waiting.delete(trigger);
      resolve(outcome);
    };
    const timer = window.setTimeout(end, ms, null);
    waiting.set(trigger, end);
  });
}
