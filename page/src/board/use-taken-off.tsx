// Taking a tile off the board, from its own menu, deletes nothing: a line at the foot of the screen offers "Undo" for some
// seconds, which puts it where it was, and after that it waits in the list "Taken off the board" of the bar's "+"
// (TakenOffDialog.tsx).

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { cameByKey } from '../parts/focus.ts';
import { putBackAt, withoutTile } from './folders.ts';
import { t } from '../i18n/index.ts';
import { hasPinnedWidget, type PinnedEntry } from '../shared/index.ts';
import { showTile } from './new-tiles.ts';
import type { Arrangement } from './use-arrangement.ts';

/** How long "Undo" stands. */
const UNDO_MS = 8000;

/** A tile just taken off: its title, and the board as it was before. */
interface TakenOff {
  widget: string;
  title: string;
  before: readonly PinnedEntry[];
}

/** Takes a tile off, with the way back to its place while the notice stands. One that is on the board again, by Undo or as the change could not be saved, has none. */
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

/**
 * What was taken off, with "Undo", for some seconds; it waits while the pointer or the focus is on it.
 * After a key the focus goes to "Undo", as the menu that had it is gone with its tile. The element is
 * always there, so that a screen reader hears what comes into it.
 */
function TakenOffNotice({ taken, onUndo, onEnd }: { taken: TakenOff | null; onUndo: () => void; onEnd: () => void }) {
  const [held, setHeld] = useState(false);
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setHeld(false);
    if (taken && cameByKey()) undo.current?.focus({ preventScroll: true });
  }, [taken]);
  useEffect(() => {
    if (!taken || held) return;
    const timer = window.setTimeout(onEnd, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [taken, held, onEnd]);
  return (
    <div
      className="taken-off-notice"
      role="status"
      data-testid="taken-off-notice"
      data-shown={taken ? '' : undefined}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      {taken && (
        <>
          <span>{t('“{title}” is off the board. You can bring it back with +.', { title: taken.title })}</span>
          <button ref={undo} type="button" className="button button-small" onClick={onUndo}>
            {t('Undo')}
          </button>
        </>
      )}
    </div>
  );
}
