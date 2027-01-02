// The answer that a conversation by voice waits for, among a chat's messages.

import { saidText } from '../../i18n/said.ts';
import type { ChatView } from '../conversations.ts';

/** What the answer to a run says, once the run is over; null before. */
export function answerTo(run: string, { messages, run: current }: Pick<ChatView, 'messages'> & { run: { id: string } | null }): string | null {
  if (current?.id === run) return null;
  const said = messages.filter((message) => message.run === run && message.role !== 'user');
  const last = said.findLast((message) => message.role === 'agent') ?? said.at(-1);
  return last ? saidText(last.text, last.textSaid) : null;
}
