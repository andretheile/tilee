// The update of a taken tile while its window is open: what it changes, the person's yes, and how that went. The yes names
// what the window showed; when that changed meanwhile, it shows the update again and never updates by itself. What the
// person changed in the tile stays in it, unless they say otherwise; where both changed the same, their builder makes one
// tile of both first.

import { useEffect, useRef, useState } from 'react';
import { HubError } from '../request.ts';
import { askOnce, type TileUpdate, type TileUpdateRequest } from '../server/index.ts';
import { useBuilderAsk } from './builder-asks.ts';
import { askWhatItGets } from './needs.ts';
import { combineRequest } from './requests.ts';
import { useSurroundings } from './surroundings.ts';
import { outcomeText, updateErrorText } from './take-words.ts';
import { tileUpdateOf, updateTile } from './taking.ts';

/** `gets`: the secrets its scripts ask for that are set; null when that is not known. */
export type Phase =
  | { phase: 'loading' }
  /** `again`: the one shown before changed meanwhile. */
  | { phase: 'shown'; update: TileUpdate; gets: string[] | null; again: boolean }
  | { phase: 'updating'; update: TileUpdate; gets: string[] | null; installing: boolean }
  | { phase: 'done'; update: TileUpdate }
  | { phase: 'failed'; error: string; update: TileUpdate | null };

/**
 * What the yes names: the new version, the tile and its instructions as they were shown, and the word on the new ones;
 * `keeps`: also the tile with the person's own changes.
 */
export function agreed({ hash, base, merge, project, playbook }: TileUpdate, { follow, keeps }: { follow: boolean; keeps: boolean }): TileUpdateRequest {
  return {
    hash,
    base,
    ...(keeps && merge?.tile ? { merged: merge.tile.hash } : {}),
    // Whatever comes or changes of another person's scripts stood in the window; the others the tile has already.
    script: 'seen',
    ...(project ? { project: project.view.digest } : {}),
    ...(playbook?.asked ? { playbook: (follow && playbook.sha) || 'no' } : {}),
    ...(playbook ? { playbookBase: playbook.base } : {}),
  };
}

export function useUpdate(widget: string, onUpdated?: () => void) {
  const around = useSurroundings();
  const [state, setState] = useState<Phase>({ phase: 'loading' });
  /** The box of the instructions for the assistant: unticked for every update shown. */
  const [follow, setFollow] = useState(false);
  /** What the person changed stays in the tile. */
  const [keeps, setKeeps] = useState(true);
  const builder = useBuilderAsk(`updates/${widget}`);
  const there = useRef(true);

  const set = (next: Phase) => {
    if (there.current) setState(next);
  };
  const load = async (again: boolean) => {
    set({ phase: 'loading' });
    try {
      const update = await tileUpdateOf(widget);
      const gets = update.scriptFiles.length === 0 ? [] : await askWhatItGets(update.source.wantsSecrets, around.secretNames);
      if (there.current) {
        setFollow(false);
        setKeeps(update.merge !== null);
      }
      set({ phase: 'shown', update, gets, again });
    } catch (error) {
      set({ phase: 'failed', error: updateErrorText(error), update: null });
    }
  };
  // Loaded once when the window opens; a changed update loads again from the yes.
  const opened = useRef(false);
  useEffect(() => {
    there.current = true;
    if (!opened.current) {
      opened.current = true;
      void load(false);
    }
    return () => {
      there.current = false;
    };
  }, []);

  const yes = async (update: TileUpdate, gets: string[] | null) => {
    set({ phase: 'updating', update, gets, installing: false });
    try {
      const outcome = await updateTile(around, widget, agreed(update, { follow, keeps }), () => set({ phase: 'updating', update, gets, installing: true }));
      if (outcome.ok) {
        set({ phase: 'done', update });
        return onUpdated?.();
      }
      // The runner's word: the tile or its instructions changed since it was shown, or it is gone.
      const said = outcome.messageSaid?.code;
      if (said === 'update.changed' || said === 'update.playbook_changed') return await load(true);
      set({ phase: 'failed', error: outcomeText(outcome), update });
    } catch (error) {
      if (error instanceof HubError && error.code === 'changed') return load(true);
      set({ phase: 'failed', error: updateErrorText(error), update });
    }
  };

  /** Has the builder make one tile of both, as the window showed them. */
  const combine = ({ hash, base }: TileUpdate) =>
    builder.begin(async () => {
      try {
        await askOnce('POST /api/library/updates/{tile}/merge', { tile: widget, query: {}, body: { hash, base } });
      } catch (error) {
        if (!(error instanceof HubError) || (error.code !== 'changed' && error.said?.code !== 'update.changed')) throw error;
        await load(true);
        return null;
      }
      return around.startBuilder(combineRequest(widget));
    });
  // What it made is there once it has ended.
  useEffect(() => {
    if (builder.ended && state.phase === 'shown') void load(false);
  }, [builder.ended]);

  return { state, follow, setFollow, keeps, setKeeps, yes, builder, combine };
}
