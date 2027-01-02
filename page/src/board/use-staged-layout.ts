import { useCallback, useEffect, useRef, useState } from 'react';
import type { PinnedEntry } from '../shared/index.ts';

/** A finished change waits this long for the next before it is sent. */
const SEND_AFTER_MS = 450;

/**
 * The layout while arranging: changes show at once and are sent a moment after the last one, so
 * that a run of arrow keys becomes one edit. Leaving arrange mode sends what is waiting.
 */
export function useStagedLayout(pinned: PinnedEntry[], save: (layout: PinnedEntry[]) => Promise<unknown>) {
  const [staged, setStaged] = useState<PinnedEntry[] | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const waiting = useRef<PinnedEntry[] | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const send = useCallback(() => {
    window.clearTimeout(timer.current);
    const layout = waiting.current;
    waiting.current = null;
    if (!layout) return;
    // saveLayout shows the layout before it awaits anything, so the board does not flicker back.
    void saveRef.current(layout);
    setStaged(null);
  }, []);
  const stage = useCallback(
    (layout: PinnedEntry[]) => {
      waiting.current = layout;
      setStaged(layout);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(send, SEND_AFTER_MS);
    },
    [send],
  );
  useEffect(() => () => send(), [send]);
  return { layout: staged ?? pinned, stage, flush: send };
}
