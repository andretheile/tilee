// Where a long page was scrolled to, kept with its entry of the browser's history: Back shows the part of it that was left.
// The browser keeps that too, but puts it back before the page has what gives it its height, and so lands near the top.

import { useLayoutEffect } from 'react';

/** The entry's own number, among what the page keeps with it (`history.state`). */
const PLACE = 'place';
/** The last entry that was scrolled, and how far, for this tab: `<number> <pixels>`. */
const KEY = 'board-place';
/** How long it waits for the page to be high enough again. */
const WAIT_MS = 4000;
/** What a person does that moves the page, or is about to. */
const MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

const ofEntry = (): unknown => (window.history.state as Record<string, unknown> | null)?.[PLACE];

/** What an entry that is pushed over this one takes along to be at the same place, such as a window over the page. */
export const samePlace = (): Record<string, unknown> => (ofEntry() === undefined ? {} : { [PLACE]: ofEntry() });

function kept(number: unknown): number {
  try {
    const [of, down] = (window.sessionStorage.getItem(KEY) ?? '').split(' ');
    return of === String(number) ? Number(down) || 0 : 0;
  } catch {
    return 0;
  }
}

function keep(number: unknown): void {
  try {
    window.sessionStorage.setItem(KEY, `${String(number)} ${Math.round(window.scrollY)}`);
  } catch {
    // A browser that keeps nothing: Back begins at the top.
  }
}

/** Goes to `down` once the page is that high. What a person does meanwhile ends it. Gives what ends it, too. */
function goTo(down: number, then: () => void): () => void {
  const until = performance.now() + WAIT_MS;
  let frame = 0;
  const end = () => {
    window.cancelAnimationFrame(frame);
    for (const move of MOVES) window.removeEventListener(move, done, true);
  };
  const done = () => {
    end();
    then();
  };
  const look = () => {
    const room = document.documentElement.scrollHeight - window.innerHeight;
    if (room < down && performance.now() < until) {
      frame = window.requestAnimationFrame(look);
      return;
    }
    window.scrollTo(0, down);
    done();
  };
  for (const move of MOVES) window.addEventListener(move, done, { capture: true, passive: true });
  look();
  return end;
}

/** Keeps how far the page is scrolled, and is there again when the person comes back to it. */
export function useKeptPlace(): void {
  useLayoutEffect(() => {
    if (ofEntry() === undefined) window.history.replaceState({ ...(window.history.state as object | null), [PLACE]: Date.now() }, '');
    const number = ofEntry();
    // Until it is back at its place, what the browser does by itself is not kept.
    let going = false;
    const onScroll = () => {
      if (!going && ofEntry() === number) keep(number);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    const down = kept(number);
    going = down > 0;
    const end = going ? goTo(down, () => (going = false)) : undefined;
    return () => {
      end?.();
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
}
