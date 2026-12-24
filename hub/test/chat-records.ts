// Messages and runs put into an account's chat as the hub keeps them (chat-store.ts), for what a test
// needs to be there without an agent that says it: something from long ago, or of an agent that left.

import { AccountFiles } from '../src/account-files.ts';
import { ChatStore, type StoredRun } from '../src/chat-store.ts';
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

/** A run of the assistant that ended well, unless `parts` says otherwise. */
export const aRun = (id: string, parts: Partial<StoredRun> = {}): StoredRun => {
  const at = parts.takenAt ?? new Date().toISOString();
  return {
    id,
    conversation: 'assistant',
    origin: 'chat',
    status: 'done',
    agent: 'claude',
    startedAt: at,
    endedAt: at,
    error: null,
    message: null,
    session: 'cv_test',
    startsSession: false,
    takenAt: at,
    raw: false,
    under: {},
    told: 0,
    ...parts,
  };
};

export const keptIn = (world: World) => world.hub.context.server!.chatStore;
/** Every message of an account's chat, the oldest first. */
export const allMessages = (world: World, user: string): Promise<ChatMessage[]> => keptIn(world).messages(user, null, 1000);

/** The chat of a data folder that no hub of this test has open. */
export async function inChatOf<T>(dataDir: string, ask: (chat: ChatStore) => Promise<T>): Promise<T> {
  const files = new AccountFiles(dataDir);
  try {
    return await ask(new ChatStore(files));
  } finally {
    await files.close();
  }
}
