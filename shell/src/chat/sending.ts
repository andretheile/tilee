// Sending a message. Its key makes it safe to send again after a lost answer: the hub stores and runs a message with the
// same key once. When the server does not answer, the message waits here and goes by itself once the server, and after a
// restart the workspace, is back.

import { held } from '../parts/held.ts';
import { ask, HubError, UnreachableError, whenBack, type ChatMessage, type Conversation, type MessageTaken, type SpokenMessage } from '../server/index.ts';
import { whenWorkspaceSaid, workspace } from '../workspace/index.ts';
import { add } from './conversations.ts';

/** A file that a message carries: the id of its upload, and the preview of a picture that this page made. */
export interface Carried {
  id: string;
  preview: string | null;
}

/** A message on its way. */
interface Outgoing {
  text: string;
  key: string;
  /** What it waits for before it goes again by itself; null while it is being sent. */
  waiting: 'server' | 'workspace' | null;
  files: readonly Carried[];
  voice?: SpokenMessage;
}

/** The messages that the hub has not confirmed, one for a conversation at most. */
export const outbox = held<Readonly<Record<Conversation, Outgoing>>>({});

function put(conversation: Conversation, outgoing: Outgoing | null): void {
  const { [conversation]: _, ...others } = outbox.get();
  outbox.set(outgoing ? { ...others, [conversation]: outgoing } : others);
}

/** A key for one message, the same each time it is sent (32 random url-safe characters). */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function post(conversation: Conversation, { text, key, voice, files }: Pick<Outgoing, 'text' | 'key' | 'voice' | 'files'>): Promise<MessageTaken> {
  const carries = files.length > 0 && {
    attachments: files.map(({ id }) => id),
    previews: Object.fromEntries(files.flatMap(({ id, preview }) => (preview ? [[id, preview]] : []))),
  };
  const taken = await ask('POST /api/chat/messages', { body: { text, conversation, key, ...(voice && { voice }), ...carries } });
  // Usually the hub's events were first; this covers a stream that is reconnecting. A command the hub answers itself comes with its answer.
  add(taken.message);
  if ('notice' in taken) add(taken.notice);
  return taken;
}

/**
 * Sends what the person wrote, and resolves with it as the hub has it. While it cannot arrive it stays in the outbox; the
 * error is thrown all the same, so that the chat can say so.
 */
export async function send(text: string, conversation: Conversation, files: readonly Carried[] = [], voice?: SpokenMessage): Promise<ChatMessage> {
  const before = outbox.get()[conversation];
  const isSame = before?.text === text && before.files.map(({ id }) => id).join() === files.map(({ id }) => id).join();
  const outgoing: Outgoing = isSame ? { ...before, waiting: null } : { text, key: newKey(), waiting: null, files, voice };
  put(conversation, outgoing);
  const isStillThis = () => outbox.get()[conversation]?.key === outgoing.key;
  try {
    const { message } = await post(conversation, outgoing);
    if (isStillThis()) put(conversation, null);
    return message;
  } catch (error) {
    if (!isStillThis()) throw error;
    if (error instanceof UnreachableError) {
      put(conversation, { ...outgoing, waiting: 'server' });
      void whenBack().then(() => {
        if (!isStillThis()) return;
        put(conversation, { ...outgoing, waiting: 'workspace' });
        flush();
      });
    } else {
      const waitsOn = before?.waiting === 'workspace' && error instanceof HubError && error.code === 'workspace_offline';
      put(conversation, waitsOn ? { ...outgoing, waiting: 'workspace' } : null);
    }
    throw error;
  }
}

/** Sends a message of the page's own wording, as if the person had typed it, whatever waits in the conversation: what the hub made of it. */
export const sendAside = (text: string, conversation: Conversation): Promise<MessageTaken> => post(conversation, { text, key: newKey(), files: [] });

/** The person changed or dropped the message that waits: it no longer goes by itself. */
export const drop = (conversation: Conversation): void => put(conversation, null);

const hearers: ((conversation: Conversation, text: string) => void)[] = [];
/** `then` runs when a message that waited has gone by itself. */
export const whenDelivered = (then: (conversation: Conversation, text: string) => void): void => void hearers.push(then);

let flushing = false;
/** Another one began to wait meanwhile, or the workspace came back. */
let onceMore = false;

/** Sends the messages that wait for the workspace, while it is there. */
function flush(): void {
  if (flushing) return void (onceMore = true);
  if (!workspace.get()?.online) return;
  const waiting = Object.keys(outbox.get()).filter((conversation) => outbox.get()[conversation]?.waiting === 'workspace');
  if (waiting.length === 0) return;
  [flushing, onceMore] = [true, false];
  void (async () => {
    for (const conversation of waiting) {
      const outgoing = outbox.get()[conversation];
      if (!outgoing) continue;
      try {
        await send(outgoing.text, conversation, outgoing.files, outgoing.voice);
        for (const then of hearers) then(conversation, outgoing.text);
      } catch {
        // It waits again (for the server or the workspace), or it was refused and the chat shows why.
      }
    }
  })().finally(() => {
    flushing = false;
    if (onceMore) flush();
  });
}
whenWorkspaceSaid(flush);

/** Only these conversations are there: nothing goes to another one. */
export function dropOthers(there: ReadonlySet<Conversation>): void {
  outbox.set(Object.fromEntries(Object.entries(outbox.get()).filter(([conversation]) => there.has(conversation))));
}
