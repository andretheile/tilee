import { useCallback, useState } from 'react';
import { errorSentence } from './error-sentence.ts';
import { presses, type Action, type Pressed } from './press.ts';

export type { Action };

/**
 * Busy, "press once" and what went wrong, for the buttons of one part of the page. Every button of the
 * part waits while one of them runs (`disabled={busy !== null}`), and the one with that key shows the
 * spinner; a part with a single button needs no key. `sentence` says the error to the person, and is
 * asked at every render, so that a switch of the language changes what it said. What is to change on the
 * page in the moment the button is free again belongs into the action.
 *
 * Not for a button that stays busy after it worked because its row, its window or the page goes: here
 * it would be free again for a moment.
 */
export function useAction(sentence: (failure: unknown) => string = errorSentence): Action {
  const [{ busy, failed }, show] = useState<Pressed>({ busy: null, failed: null });
  const [run] = useState(() => presses(show));
  const clear = useCallback(() => show((now) => (now.failed ? { ...now, failed: null } : now)), []);
  return { busy, error: failed && sentence(failed.error), clear, run };
}
