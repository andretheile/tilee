// What a window of the gallery asked the builder for, and whether it is still at it: every part of the page that shows the
// same thing says the same of it, also when the window was closed meanwhile.

import { useAction } from '../action.ts';
import { store } from '../parts/store.ts';
import { hear, whenSignedOut } from '../server/index.ts';
import type { ChatEvent } from '../shared/index.ts';

/** The last run that the builder was asked with, by what it is about, a folder of the board. */
const asks = store<Readonly<Record<string, { run: string; ended: boolean }>>>({});
whenSignedOut(() => asks.set({}));
hear<ChatEvent>('chat', (event) => {
  if (!('run' in event) || typeof event.run !== 'object' || event.run.status === 'queued' || event.run.status === 'running') return;
  const { id } = event.run;
  const asked = Object.entries(asks.get()).find(([, { run, ended }]) => run === id && !ended);
  if (asked) asks.set({ ...asks.get(), [asked[0]]: { run: id, ended: true } });
});

export interface BuilderAsk {
  /** The builder was asked and has not ended. */
  working: boolean;
  /** The last run that was asked for ended, with what was wanted or without. */
  ended: boolean;
  /** Why the builder could not be asked. */
  error: string | null;
  /** `start` asks the builder in a message of the person's, and says which run that began, if it began one. */
  begin: (start: () => Promise<string | null>) => void;
}

export function useBuilderAsk(about: string): BuilderAsk {
  const { busy, error, run } = useAction();
  const asked = asks.use()[about];
  return {
    working: busy !== null || asked?.ended === false,
    ended: asked?.ended === true,
    error,
    begin: (start) =>
      void run(async () => {
        const id = await start();
        if (id) asks.set({ ...asks.get(), [about]: { run: id, ended: false } });
      }),
  };
}
