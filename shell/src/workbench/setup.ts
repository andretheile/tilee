// A tile's set-up: the steps that its widget.json names (`setup`; shared/setup.ts), and which of them are done. That comes
// from the tile's data, read as data from outside. A key's step is done also once the workspace, or the connector that the
// tile runs at, says the key is stored. The step of its project's settings is done only as the hub knows it, never by the
// tile's data: every required setting has a value and the person saved them once.

import { useCallback, useEffect, useState } from 'react';
import { accountMark } from '../parts/account-mark.ts';
import { useLoaded } from '../server/index.ts';
import { settingsStepDone, setupAction, setupDone, type TileRunInfo, type WidgetSetupStep } from '../shared/index.ts';
import { ensureData, subscribeData } from '../tile/index.ts';
import { connectors } from './connectors.ts';
import { useProject } from './projects.ts';
import { secrets } from './secrets.ts';
import { useSurroundings } from './surroundings.ts';

export interface TileSetup {
  steps: readonly WidgetSetupStep[];
  /** The ids of the steps that are done. */
  done: ReadonlySet<string>;
  /** Whether the tile's data has been read (or could not be). */
  known: boolean;
  /** A step is not done. */
  open: boolean;
  /** The card shows in the place of the tile's page. */
  card: boolean;
  /** Counts each time the card was asked for in the tile's menu, so that it takes the focus. */
  asked: number;
  showTile: () => void;
  showCard: () => void;
}

interface Setting {
  tile: string;
  /** The steps, where the card may show: the owner's own board, where the steps can be started. */
  steps: readonly WidgetSetupStep[] | undefined;
  /** Its script runs at the person's connector: its keys are the connector's. */
  runsAt?: TileRunInfo;
  /** The project the tile names: a `settings` step is its settings. */
  project?: string;
}

/** What a tile's data says of itself; null while it is not known. */
function useTileData(tile: string, wanted: boolean): { value: unknown } | null {
  const [data, setData] = useState<{ value: unknown } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const off = subscribeData(tile, (entry) => live && setData({ value: entry.data }));
    ensureData(tile).then(
      (entry) => live && setData({ value: entry.data }),
      // Data that cannot be read says nothing is done; the card then shows, never an error.
      () => live && setData((now) => now ?? { value: null }),
    );
    return () => {
      live = false;
      off();
    };
  }, [tile, wanted]);
  return data;
}

/** The names of the keys that are stored where the tile's script runs; `wanted`: only while somebody needs them. */
function useStoredKeys(runsAt: TileRunInfo | undefined, wanted: boolean): ReadonlySet<string> {
  const own = useLoaded(secrets, wanted && !runsAt).value?.secrets;
  const theirs = useLoaded(connectors, wanted && runsAt !== undefined).value?.connectors.find(({ name }) => name === runsAt?.connector)?.secrets;
  return new Set((runsAt ? theirs : own)?.map(({ name }) => name));
}

/** Whether a tile shows its set-up card, and what it knows of its steps; null for a tile without steps. */
export function useTileSetup({ tile, steps = [], runsAt, project }: Setting): TileSetup | null {
  const { handle } = useSurroundings();
  const has = steps.length > 0;
  const does = (kind: string) => steps.some((step) => setupAction(step.does)?.kind === kind);
  const [chosen, setChosen] = useState(() => has && pageChosen(handle, tile));
  const [asked, setAsked] = useState(0);
  const data = useTileData(tile, has);
  const stored = useStoredKeys(runsAt, does('secret'));
  const settings = project !== undefined && does('settings');
  const its = useProject(settings ? project : undefined);
  const showTile = useCallback(() => {
    keepPageChosen(handle, tile, true);
    setChosen(true);
  }, [handle, tile]);
  const showCard = useCallback(() => {
    keepPageChosen(handle, tile, false);
    setChosen(false);
    setAsked((n) => n + 1);
  }, [handle, tile]);
  if (!has) return null;
  const fromData = setupDone(data?.value);
  const isDone = (step: WidgetSetupStep) => {
    const action = setupAction(step.does);
    if (action?.kind === 'settings') return settingsStepDone(its?.settings);
    return fromData.has(step.id) || (action?.kind === 'secret' && stored.has(action.name));
  };
  const done = new Set(steps.filter(isDone).map(({ id }) => id));
  const known = data !== null && (!settings || its !== undefined);
  const open = known && done.size < steps.length;
  return { steps, done, known, open, card: open && !chosen, asked, showTile, showCard };
}

// "Show the tile" while a step is open: this browser keeps it, per account and tile, and never sends it to the hub. The key
// holds a hash of the handle (marks.ts), so that the storage names nobody.

const pageKey = (handle: string, tile: string) => `tilee.tile-setup:${accountMark(handle)}:${tile}`;

/** Whether the person chose to see the tile's page before its steps are done. */
function pageChosen(handle: string, tile: string): boolean {
  try {
    return window.localStorage.getItem(pageKey(handle, tile)) === 'page';
  } catch {
    // No storage: the card shows while a step is open.
    return false;
  }
}

/** Keeps that choice, or takes it away. */
function keepPageChosen(handle: string, tile: string, chosen: boolean): void {
  try {
    if (chosen) window.localStorage.setItem(pageKey(handle, tile), 'page');
    else window.localStorage.removeItem(pageKey(handle, tile));
  } catch {
    // No storage: the choice holds for this page only.
  }
}
