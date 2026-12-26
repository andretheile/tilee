// The first request a person makes: to the builder, or to the assistant without one.

import { useCallback } from 'react';
import { toChat } from '../../parts/to-chat.ts';
import { useSurroundings } from '../surroundings.ts';

/** Whether the person has made it, undefined while not known: it is found out while `wanted`. */
export function useHasAsked(wanted: boolean): boolean | undefined {
  const { noBuilder } = useSurroundings();
  return toChat.useHasWritten(noBuilder ? 'assistant' : 'builder', wanted);
}

/** Opens the chat where it is written. What the person typed there before stays. */
export function useBeginRequest(): () => void {
  const { noBuilder } = useSurroundings();
  return useCallback(() => (noBuilder ? toChat.askAssistant() : toChat.tellBuilder()), [noBuilder]);
}
