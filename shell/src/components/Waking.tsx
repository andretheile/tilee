// What waits for the workspace's wake says so beside itself, with one
// word everywhere: a control whose request the hub holds while the workspace wakes shows its pending
// state as it does, with "Waiting for your workspace…" in its words (a button's label, the line of a
// dialog that starts something), or this line where it has none. A request whose wake failed says so
// with notWokenSentence (error-sentence.ts). Without sleeping (no `workspace.sleep`) none of it shows.

import { useSyncExternalStore } from 'react';
import { isWaking, type BoardClient } from '../client.ts';
import { t } from '../i18n/index.ts';
import { SpinnerIcon } from './icons.tsx';

/** The one word of everything that waits for the workspace's wake. */
export const waitingWord = () => t('Waiting for your workspace…');

/** Whether the workspace is waking now, so that a request sent for it waits (isWaking). */
export function useWaking(client: BoardClient): boolean {
  return useSyncExternalStore(client.subscribe, () => isWaking(client.getState().board?.workspace));
}

/** The word as a line of its own, with the spinner, where a control has no words to put it in. */
export function WaitingForWorkspace({ className }: { className?: string }) {
  return (
    <p className={className ? `waiting-wake ${className}` : 'waiting-wake'} role="status" data-testid="waiting-wake">
      <SpinnerIcon size={12} />
      <span>{waitingWord()}</span>
    </p>
  );
}
