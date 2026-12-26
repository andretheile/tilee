// What a window of the gallery asked the builder for, and whether it is still at it: every part of the page that shows the
// same thing says the same of it, also when the window was closed meanwhile.

import { useAction } from '../parts/action.ts';
import { held, useHeld } from '../parts/held.ts';
import { toChat } from '../parts/to-chat.ts';
import { ask, endedRun, hear, whenMissed, type Chat, type ChatEvent } from '../server/index.ts';

/** The last run that the builder was asked with, by what it is about, a folder of the board. */
const asks = held<Readonly<Record<string, { run: string; ended: boolean }>>>({});

/** These runs of the builder have ended. */
const over = (are: (run: string) => boolean): void => {
  const all = Object.entries(asks.get());
  if (all.some(([, { run, ended }]) => !ended && are(run))) asks.set(Object.fromEntries(all.map(([about, { run, ended }]) => [about, { run, ended: ended || are(run) }])));
};
hear<ChatEvent>('chat', (event) => {
  const ended = endedRun(event);
  if (ended) over((run) => run === ended.id);
});
// One may have ended while the page heard nothing, as on a phone that was put away: then the hub never says it again.
whenMissed(() => {
  const waiting = new Set(Object.values(asks.get()).flatMap(({ run, ended }) => (ended ? [] : [run])));
  if (waiting.size === 0) return;
  ask('GET /api/chat', { query: { conversation: 'builder' } }).then(
    (chat) => over((run) => waiting.has(run) && hasEnded(run, chat)),
    // The next gap asks again.
    () => {},
  );
});

/** It does not go now, and either none waits its turn or the builder said something in it. */
const hasEnded = (id: string, { run, queued, messages }: Chat): boolean => run?.id !== id && (queued === 0 || messages.some((message) => message.run === id && message.role !== 'user'));

/** How the last run is that the builder was asked with about this; undefined without one. */
export const lastAsked = (about: string): { run: string; ended: boolean } | undefined => asks.get()[about];

/** Sends the builder a message of the person's about this. */
export async function askBuilder(about: string, text: string): Promise<void> {
  const { run } = await toChat.send(text, 'builder');
  if (run) asks.set({ ...asks.get(), [about]: { run: run.id, ended: false } });
}

export interface BuilderAsk {
  /** The builder was asked and has not ended. */
  working: boolean;
  /** The last run that was asked for ended, with what was wanted or without. */
  ended: boolean;
  /** Why the builder could not be asked. */
  error: string | null;
  /** Sends the builder a message of the person's, once what comes before it is done, if anything does; null sends none. */
  ask: (request: string | (() => Promise<string | null>)) => void;
}

export function useBuilderAsk(about: string): BuilderAsk {
  const { busy, error, run } = useAction();
  const asked = useHeld(asks)[about];
  return {
    working: busy !== null || asked?.ended === false,
    ended: asked?.ended === true,
    error,
    ask: (request) =>
      void run(async () => {
        const text = typeof request === 'string' ? request : await request();
        if (text !== null) await askBuilder(about, text);
      }),
  };
}
