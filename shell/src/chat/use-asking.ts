// What the person asks of a conversation, one thing after the other, and why the last one did not work.

import { useCallback, useState } from 'react';
import { UnreachableError } from '../reach.ts';
import type { Conversation } from '../server/index.ts';
import { sendErrorText } from './send-words.ts';
import { outbox } from './sending.ts';

export interface Asking {
  /** One sentence, until the person does something else. */
  error: string | null;
  say: (error: string | null) => void;
  /** Does it, and says why when it did not work; the answer is whether it did. */
  attempt: (does: () => Promise<unknown>, sentence?: (failure: unknown) => string) => Promise<boolean>;
}

/** `named`: the AI that answers, null while none does. */
export function useAsking(conversation: Conversation, named: string | null): Asking {
  const [error, say] = useState<string | null>(null);
  const attempt = useCallback(
    async (does: () => Promise<unknown>, sentence = (failure: unknown) => sendErrorText(failure, named)) => {
      say(null);
      try {
        await does();
        return true;
      } catch (failure) {
        // A message that waits here for the server has a line of its own that says so.
        if (!(failure instanceof UnreachableError && outbox.get()[conversation])) say(sentence(failure));
        return false;
      }
    },
    [conversation, named],
  );
  return { error, say, attempt };
}
