// What a window of the gallery asked the builder for, and whether it is still at it: every part of the page that shows the
// same thing says the same of it, also when the window was closed meanwhile.

import { useAction } from '../parts/action.ts';
import { held, useHeld } from '../parts/held.ts';
import { toChat } from '../parts/to-chat.ts';
import { endedRun, hear, type ChatEvent } from '../server/index.ts';

/** The last run that the builder was asked with, by what it is about, a folder of the board. */
const asks = held<Readonly<Record<string, { run: string; ended: boolean }>>>({});
hear<ChatEvent>('chat', (event) => {
  const over = endedRun(event);
  const asked = over && Object.entries(asks.get()).find(([, { run, ended }]) => run === over.id && !ended);
  if (asked) asks.set({ ...asks.get(), [asked[0]]: { ...asked[1], ended: true } });
});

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
        const begun = text === null ? null : (await toChat.send(text, 'builder')).run;
        if (begun) asks.set({ ...asks.get(), [about]: { run: begun.id, ended: false } });
      }),
  };
}
