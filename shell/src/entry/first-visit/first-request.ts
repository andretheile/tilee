// The first request a person makes: to the builder, or to the assistant without one.

import { held } from '../../parts/held.ts';
import { toChat } from '../../parts/to-chat.ts';
import { session } from '../account.ts';
import { firstVisit } from './visit.ts';

/** Whether the person has made it, undefined while not known: it is found out while `wanted`. */
export const useHasAsked = (wanted: boolean): boolean | undefined => toChat.useHasWritten(session.use().noBuilder ? 'assistant' : 'builder', wanted);

/** Opens the chat where it is written. What the person typed there before stays. */
export const beginRequest = (): void => (session.get().noBuilder ? toChat.askAssistant() : toChat.tellBuilder());

/** The chat had its chance to open by itself, for the first visit. */
const settled = held(false);

/**
 * Whether the chat opens by itself as the board shows, on the first visit: settled once each time somebody signs in. Not
 * while something else on the page comes first (`later`); opened by the person it is on the builder then too, whose
 * greeting waits there. Never for a person who went on without an AI, whom nobody there could answer.
 */
export function opensChat(later: boolean): boolean {
  const { value: visit } = firstVisit.get();
  if (settled.get() || !visit?.first || visit.skipped || session.get().noBuilder) return false;
  settled.set(true);
  toChat.choose('builder');
  return !later;
}
