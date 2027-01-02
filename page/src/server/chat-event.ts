// The `chat` event of the stream: a message was added, a run is another one now, or it said or did something. A run that
// changed brings how many wait: in its conversation, and in the one queue of its mode.

import type { ChatMessage, ChatRun, Conversation, Said } from './api.ts';

export type ChatEvent =
  | { conversation: Conversation; message: ChatMessage }
  | { conversation: Conversation; run: ChatRun; queued: number; queuedInMode: number }
  /** `run`: its id. One that waits for the server's AI hears how many people come before, and null once it waits no longer. */
  | { conversation: Conversation; run: string; event: { type: 'text'; text: string } | { type: 'activity'; label: string; labelSaid?: Said } | { type: 'waits'; before: number | null } };

/** The run that an event says is over, with its conversation; null for any other event. */
export const endedRun = (event: ChatEvent): ChatRun | null => ('run' in event && typeof event.run === 'object' && event.run.status !== 'queued' && event.run.status !== 'running' ? event.run : null);
