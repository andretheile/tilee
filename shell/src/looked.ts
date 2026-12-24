// When a tile counts as looked at, for the line that says what others changed since then
// (components/TileNews.tsx): it was opened, or it was in view for ten seconds in a row. The hub keeps when
// (hub/src/tile-news.ts); a change made in the tile counts too, which the client says with the change
// itself (client.ts). Never on a wall, where whoever looks is not the account.
//
// "In view" is asked for anew each second while a tile waits for its ten: the page is visible, at least
// half of the tile shows (or it fills half the window), and nothing lies over the middle of what shows, be
// it a dialog, another tile's sheet or the chat on a phone. Data that somebody else changes after that has
// to be looked at again.

import { useEffect, type RefObject } from 'react';
import type { BoardClient } from './client.ts';
import { wall } from './wall.ts';

const LOOK_SECONDS = 10;

interface Waiting {
  /** It shows at all, as the browser tells without being asked. */
  near: boolean;
  seconds: number;
  seen: () => void;
}

const waiting = new Map<HTMLElement, Waiting>();
let ticking: number | undefined;

function inView(tile: HTMLElement): boolean {
  if (document.visibilityState !== 'visible') return false;
  const box = tile.getBoundingClientRect();
  const [left, right] = [Math.max(box.left, 0), Math.min(box.right, window.innerWidth)];
  const [top, bottom] = [Math.max(box.top, 0), Math.min(box.bottom, window.innerHeight)];
  if (right <= left || bottom <= top) return false;
  if (bottom - top < Math.min(box.height, window.innerHeight) / 2 || right - left < box.width / 2) return false;
  return tile.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
}

function tick(): void {
  for (const [tile, one] of [...waiting]) {
    if (!one.near) continue;
    one.seconds = inView(tile) ? one.seconds + 1 : 0;
    if (one.seconds < LOOK_SECONDS) continue;
    waiting.delete(tile);
    one.seen();
  }
  follow();
}

/** The clock runs only while a tile that shows waits for its ten seconds. */
function follow(): void {
  const needed = [...waiting.values()].some((one) => one.near);
  if (needed) ticking ??= window.setInterval(tick, 1000);
  else {
    window.clearInterval(ticking);
    ticking = undefined;
  }
}

/**
 * Tells the client when the person has looked at a tile. `shown`: the tile shows its contents, not only
 * its bar and no card in their place; `opened`: it is its sheet, which counts at once.
 */
export function useLooked(client: BoardClient, key: string, tile: RefObject<HTMLElement | null>, { shown, opened }: { shown: boolean; opened: boolean }): void {
  useEffect(() => {
    if (opened) client.tileOpened(key);
  }, [client, key, opened]);

  useEffect(() => {
    const element = tile.current;
    if (wall || !shown || !element || typeof IntersectionObserver === 'undefined') return;
    let near = false;
    const wait = () => {
      const one = waiting.get(element);
      if (one) one.near = near;
      else waiting.set(element, { near, seconds: 0, seen: () => client.tileSeen(key) });
      follow();
    };
    const observer = new IntersectionObserver((records) => {
      near = records.at(-1)?.isIntersecting === true;
      const one = waiting.get(element);
      if (one) one.near = near;
      follow();
    });
    wait();
    observer.observe(element);
    const stop = client.subscribeData(key, (entry) => {
      if (entry.by?.id !== client.getState().me?.handle) wait();
    });
    return () => {
      stop();
      observer.disconnect();
      waiting.delete(element);
      follow();
    };
  }, [client, key, tile, shown]);
}
