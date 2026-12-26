// The steps of a tile's Share dialog: one at a time, each applied and logged by the hub at once.

import { useEffect, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { useKept, type ShareAccess } from '../server/index.ts';
import { audienceIn, setAudience, shares } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

const notFinished = (error: unknown): boolean => error instanceof HubError && error.code === 'not_published';

function messageFor(error: unknown): string {
  if (notFinished(error)) return t('The builder is still working on this tile. You can share it when it is finished.');
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

export interface Steps {
  /** The step on its way; nothing else can be pressed meanwhile. */
  busy: string | null;
  /** What went wrong with the last one, in a sentence. */
  error: string | null;
  /** Whether the builder finished the tile, so that it can be shared; null while that is not known. */
  finished: boolean | null;
  /** Nothing here can be changed now. */
  still: boolean;
  /** Does one step, and says at the end of the dialog when it was refused. */
  run: (key: string, act: () => Promise<unknown>) => Promise<void>;
  /** The same for whoever says themself why it was refused: it rejects with that. */
  step: <T>(key: string, act: () => Promise<T>) => Promise<T>;
}

export function useSteps(tile: string): Steps {
  const { finishedTiles } = useSurroundings();
  const [finished, setFinished] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    let here = true;
    finishedTiles().then(
      (tiles) => here && setFinished(tiles.has(tile)),
      () => here && setFinished(null),
    );
    return () => {
      here = false;
    };
  }, [finishedTiles, tile]);
  const step: Steps['step'] = async (key, act) => {
    setBusy(key);
    setFailed(null);
    try {
      return await act();
    } catch (error) {
      if (notFinished(error)) setFinished(false);
      throw error;
    } finally {
      setBusy(null);
    }
  };
  const run: Steps['run'] = async (key, act) => {
    try {
      await step(key, act);
    } catch (error) {
      setFailed({ error });
    }
  };
  return { busy, error: failed && messageFor(failed.error), finished, still: finished === false || busy !== null, run, step };
}

/** Whom the tile is shared with besides the people named one by one: the lists, everyone here and the page; and whether it knows its people. */
export interface Choice {
  lists: { id: string; access: ShareAccess }[];
  instance: false | ShareAccess;
  page: boolean;
  people: boolean;
}

/** That choice as it is, or as the person just made it until the hub has answered, and how it changes. */
export function useChoice(tile: string, { run }: Steps): [Choice, (key: keyof Choice, to: Partial<Choice>) => void] {
  const audience = audienceIn(useKept(shares).value, tile);
  const [pending, setPending] = useState<Choice | null>(null);
  const now = pending ?? { lists: audience.lists.map(({ id, access }) => ({ id, access })), instance: audience.instance, page: audience.page, people: audience.people === true };
  const change = (key: keyof Choice, to: Partial<Choice>) => {
    const { people, ...next } = { ...now, ...to };
    setPending({ ...next, people });
    // The switch goes along only where it was pressed: without it the hub leaves it as it is.
    void run(key, () => setAudience(tile, key === 'people' ? { ...next, people } : next)).finally(() => setPending(null));
  };
  return [now, change];
}
