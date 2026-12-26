// The tiles' instructions for the assistant (their playbooks, `playbooks/<widget>.md`), as the hub has them, and
// switching them on and off. Only their owner's page ever gets them.

import { useEffect, useSyncExternalStore } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { saidText } from '../i18n/said.ts';
import { ask, kept, outcomeOf, useKept, whenSignedOut, type PlaybookInfo } from '../server/index.ts';
import type { TriggerOutcome } from '../shared/index.ts';

const playbooks = kept('GET /api/playbooks');

/** They are asked for once some part of the page shows them. */
export function usePlaybooks(): { playbooks: readonly PlaybookInfo[] | null; error: string | null } {
  const { value, error } = useKept(playbooks);
  useEffect(() => void playbooks.load(), []);
  return { playbooks: value?.playbooks ?? null, error: value === null && error !== null ? errorSentence(error) : null };
}

/** The trigger of what the workspace was asked last for a tile, and what it said no to. */
const asked = new Map<string, string | null>();
const refused = new Map<string, TriggerOutcome>();
const hearers = new Set<() => void>();

const subscribe = (hearer: () => void): (() => void) => {
  hearers.add(hearer);
  return () => hearers.delete(hearer);
};

const tell = (): void => {
  for (const hearer of [...hearers]) hearer();
};

whenSignedOut(() => {
  asked.clear();
  refused.clear();
});

/** Why the workspace did not do the last switch of a tile's instructions; null when it did, or has not answered. */
export function useRefusal(tile: string): string | null {
  const refusal = useSyncExternalStore(subscribe, () => refused.get(tile) ?? null);
  return refusal && saidText(refusal.message, refusal.messageSaid);
}

/** Switches a tile's instructions off, or on again: exactly those that the person read. What the hub refuses is thrown. */
export async function switchPlaybook({ widget, sha256 }: PlaybookInfo, on: boolean): Promise<void> {
  const { playbook, trigger } = await ask('PUT /api/playbooks/{tile}', { tile: widget, body: on ? { on, sha: sha256 } : { on } });
  playbooks.change((all) => ({ playbooks: all.playbooks.map((one) => (one.widget === widget ? playbook : one)) }));
  asked.set(widget, trigger);
  refused.delete(widget);
  tell();
  if (trigger !== null) void outcomeOf(trigger).then((outcome) => outcome && !outcome.ok && refuse(widget, outcome));
}

function refuse(tile: string, outcome: TriggerOutcome): void {
  // They switched it once more meanwhile.
  if (asked.get(tile) !== outcome.id) return;
  refused.set(tile, outcome);
  tell();
}
