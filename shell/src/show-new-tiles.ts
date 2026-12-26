// A tile that has just come onto the board: the board scrolls to it, puts the keyboard's focus on it,
// and marks it until the person has had some seconds to see it. A tile that came by another way while
// the board was in view (the builder, another device) is marked where it stands and nothing scrolls.

import { useEffect, useRef } from 'react';
import { toChat } from './parts/to-chat.ts';
import { allPinnedWidgets, folderOf, hasPinnedWidget, isFolder, type PinnedEntry } from './shared/index.ts';
import type { BoardClient, ClientState } from './client.ts';
import { useFirstStepsAsked } from './entry/index.ts';
import { showWhenThere } from './show-place.ts';

/** How long a new tile stays marked once it is on the screen. */
const MARK_MS = 8000;

interface Options {
  client: BoardClient;
  state: ClientState;
  layout: readonly PinnedEntry[];
  /** The key of the folder whose page is open. */
  folder: string | null;
  /** The person's own board is in view, with nothing of the page over it, and is not being arranged. */
  active: boolean;
}

/** Which of an entry's tiles are new, for its cell's `data-new`; undefined for none. */
export function useNewTiles({ client, state, layout, folder, active }: Options): (entry: PinnedEntry) => string | undefined {
  const { newTiles, tileToShow } = state;
  // The chat opens with the board, with text for its field, which takes the focus: the tile does not.
  const chatOpens = useRef(toChat.waits());
  // Back on the board after a tile was added elsewhere (the gallery, Shared with me): to the one added
  // last, unless the person asked for the First steps card.
  const stepsAsked = useRef(useFirstStepsAsked());
  useEffect(() => {
    if (stepsAsked.current) return;
    const now = client.getState();
    const last = now.newTiles.at(-1);
    if (active && last !== undefined && now.tileToShow === null) client.showTile(last);
    // Once, as the board comes into view.
  }, []);

  const there = active && tileToShow !== null && hasPinnedWidget(layout, tileToShow);
  useEffect(() => {
    if (!there || tileToShow === null) return;
    const inside = folderOf(layout, tileToShow)?.folder ?? null;
    // In a folder that is not open: its cover.
    const cover = inside !== null && inside !== folder;
    showWhenThere(`.zone-pinned ${cover ? `.cell[data-folder="${inside}"] > .tile` : `.tile[data-widget="${CSS.escape(tileToShow)}"]`}`, { focus: !chatOpens.current });
    chatOpens.current = false;
    client.tileShown(tileToShow);
  }, [there, tileToShow]);

  // It is still on its way, and the person does something else meanwhile: the page stays where they are.
  const awaited = active && !there ? tileToShow : null;
  useEffect(() => {
    if (awaited === null) return;
    const busy = () => client.tileShown(awaited);
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const name of events) window.addEventListener(name, busy, { capture: true, passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, busy, { capture: true });
    };
  }, [client, awaited]);

  const here = active ? newTiles.filter((widget) => hasPinnedWidget(layout, widget)) : [];
  const known = here.join(' ');
  useEffect(() => {
    if (known === '') return;
    const timers = new Map<Element, number>();
    const observer = new IntersectionObserver((changes) => {
      for (const { target, isIntersecting } of changes) {
        if (!isIntersecting || timers.has(target)) continue;
        timers.set(target, window.setTimeout(() => client.tilesSeen((target as HTMLElement).dataset.new?.split(' ') ?? []), MARK_MS));
      }
    });
    for (const cell of document.querySelectorAll('.cell[data-new]')) observer.observe(cell);
    return () => {
      observer.disconnect();
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [client, known, folder]);

  return (entry) => {
    const names = (isFolder(entry) ? allPinnedWidgets([entry]) : [entry.widget]).filter((widget) => here.includes(widget));
    return names.length > 0 ? names.join(' ') : undefined;
  };
}
