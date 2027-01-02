// Opening the chat from elsewhere, on what somebody wants to see there.

import type { Conversation } from '../server/index.ts';
import { loadOnce, viewOf } from './conversations.ts';
import { askToOpen, bringIntoView, choose } from './shown.ts';

export function openOn(conversation: Conversation): void {
  choose(conversation);
  askToOpen();
}

export function openOnMessage(conversation: Conversation, message: string): void {
  bringIntoView(conversation, message);
  openOn(conversation);
}

/** On what a run answered, once the page knows that conversation. */
export async function openOnAnswerOf(conversation: Conversation, run: string): Promise<void> {
  openOn(conversation);
  await loadOnce(conversation);
  const answer = viewOf(conversation)?.messages.findLast((message) => message.run === run && message.role === 'agent');
  if (answer) bringIntoView(conversation, answer.id);
}
