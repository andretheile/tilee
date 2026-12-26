import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { TakenOffNotice, type TakenOff } from '../components/TakenOff.tsx';
import { putBackAt, withoutTile } from '../folders.ts';
import { hasPinnedWidget } from '../shared/index.ts';
import { showTile } from './new-tiles.ts';
import type { Arrangement } from './use-arrangement.ts';

/**
 * Taking a tile off the board, with the way back to its place while the notice stands. One that is on the board again, by
 * Undo or as the change could not be saved, has none.
 */
export function useTakenOff({ layout, on: arranging, place }: Arrangement, titleOf: (tile: string) => string): { takeOff: (tile: string) => void; notice: ReactNode } {
  const [taken, setTaken] = useState<TakenOff | null>(null);
  const end = useCallback(() => setTaken(null), []);
  const shown = taken && !arranging && !hasPinnedWidget(layout, taken.widget) ? taken : null;
  useEffect(() => {
    if (taken && !shown) end();
  }, [taken, shown, end]);
  return {
    takeOff: (tile) => {
      place(withoutTile(layout, tile), '');
      setTaken({ widget: tile, title: titleOf(tile), before: layout });
    },
    notice: (
      <TakenOffNotice
        taken={shown}
        onUndo={() => {
          if (!taken) return;
          end();
          place(putBackAt(layout, taken.before, taken.widget), '');
          showTile(taken.widget);
        }}
        onEnd={end}
      />
    ),
  };
}
