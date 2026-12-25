// The tiles' instructions for the assistant (their playbooks, `playbooks/<widget>.md`), as the hub has them, and
// switching them on and off. Only their owner's page ever gets them.

import { useEffect, useSyncExternalStore } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { saidText } from '../i18n/said.ts';
import { ask, hear, kept, useKept, whenSignedOut, type PlaybookInfo } from '../server/index.ts';
import type { TriggerOutcome } from '../shared/index.ts';

const playbooks = kept('GET /api/playbooks');

/** They are asked for once some part of the page shows them. */
export function usePlaybooks(): { playbooks: readonly PlaybookInfo[] | null; error: string | null } {
  const { value, error } = useKept(playbooks);
  useEffect(() => void playbooks.load(), []);
  return { playbooks: value?.playbooks ?? null, error: value === null && error !== null ? errorSentence(error) : null };
}

/** What the workspace was asked last for a tile, and what it said no to, by what it was asked: that may come first. */
const asked = new Map<string, string>();
const refused = new Map<string, TriggerOutcome>();
const hearers = new Set<() => void>();

const subscribe = (hearer: () => void): (() => void) => {
  hearers.add(hearer);
  return () => hearers.delete(hearer);
};

const tell = (): void => {
  for (const hearer of [...hearers]) hearer();
};

hear<TriggerOutcome>('trigger', (outcome) => {
  if (outcome.type !== 'playbook-set' || outcome.ok) return;
  refused.set(outcome.id, outcome);
  tell();
});

whenSignedOut(() => {
  asked.clear();
  refused.clear();
});

/** Why the workspace did not do the last switch of a tile's instructions; null when it did, or has not answered. */
export function useRefusal(tile: string): string | null {
  const refusal = useSyncExternalStore(subscribe, () => refused.get(asked.get(tile) ?? '') ?? null);
  return refusal && saidText(refusal.message, refusal.messageSaid);
}

/** Switches a tile's instructions off, or on again: exactly those that the person read. What the hub refuses is thrown. */
export async function switchPlaybook({ widget, sha256 }: PlaybookInfo, on: boolean): Promise<void> {
  const { playbook, trigger } = await ask('PUT /api/playbooks/{tile}', { tile: widget, body: on ? { on, sha: sha256 } : { on } });
  playbooks.change((all) => ({ playbooks: all.playbooks.map((one) => (one.widget === widget ? playbook : one)) }));
  if (trigger === null) return;
  asked.set(widget, trigger);
  tell();
}
