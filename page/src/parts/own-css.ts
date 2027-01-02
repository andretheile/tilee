// When CSS of the person's own has no say on the page (look/OwnCss.tsx). It can hide or cover anything, so it is out
// wherever the page asks them for something or tells them what they agree to: in every window over the board but an opened
// tile (windows.ts), and while a card in the chat or the day waits for their yes.

import { useEffect } from 'react';
import { store } from './store.ts';

const waiting = store(0);

/** The page is drawn without the person's own CSS for as long as this is mounted, or while `asks` says so. */
export function useWithoutOwnCss(asks = true): void {
  useEffect(() => {
    if (!asks) return;
    waiting.set(waiting.get() + 1);
    return () => waiting.set(waiting.get() - 1);
  }, [asks]);
}

/** Whether it is out now, in a component. */
export const useOwnCssIsOut = (): boolean => waiting.use() > 0;
