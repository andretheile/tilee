// Messages put into an account's chat as the hub keeps them (chat-store.ts), for what a test
// needs to be there without an agent that says it: something from long ago, or of an agent that left.

import { AccountFiles } from '../src/account-files.ts';
import { ChatStore } from '../src/chat-store.ts';
import type { ChatMessage } from '../src/shared/types.ts';
import type { World } from './world.ts';

let made = 0;

/** A message of the assistant, unless `parts` says otherwise. */
export const aMessage = (text: string, parts: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m_test${++made}`,
  conversation: 'assistant',
  role: 'agent',
  text,
  at: new Date().toISOString(),
  run: null,
  ...parts,
});

/** Every message of an account's chat, the oldest first. */
export const allMessages = (world: World, user: string): Promise<ChatMessage[]> => world.hub.context.server!.chatStore.messages(user, null, 1000);

/** The chat of a data folder that no hub of this test has open. */
export async function inChatOf<T>(dataDir: string, ask: (chat: ChatStore) => Promise<T>): Promise<T> {
  const files = new AccountFiles(dataDir);
  try {
    return await ask(new ChatStore(files));
  } finally {
    await files.close();
  }
}
