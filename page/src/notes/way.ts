// The opened tile, before anything of it is drawn: which pages it has, and where the person is among them, with the way
// back from a page and from another tile.

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { NotesFromOthers } from '../server/index.ts';
import { NOTEBOOK } from './Find.tsx';
import { useOthersNotes } from './from-others.ts';
import { pagesOf, useKnown, withoutAssistant, type Known } from './known.ts';
import { noteKey, pageAt, withNotebook } from './notebook.ts';
import { byWeight, newestPage, tileKey, withOthers, withoutPage, withTiles, type KnownPage, type OwnNote, type Pages, type SetKey } from './pages.ts';
import { useSurroundings } from './surroundings.ts';
import { tilesOnBoard } from './words.ts';

/** What the picture has of the notebook it stands in. */
export interface Notebook {
  /** The tile's name. */
  tile: string;
  notes: readonly OwnNote[];
  /** The note to begin with, or null for everything at once. */
  at: string | null;
  /** The tile itself again, where it was. */
  onClose: () => void;
  /** The tile again, at this note. */
  onOpen: (id: string) => void;
}

/** A page that the person deleted here, and the notes that still had it. */
export interface Gone {
  page: string;
  read: Known['outlines'];
}

export interface Shown {
  /** Why there is nothing to ask for here, or null where there is. */
  none: string | null;
  known: Known & { again: () => void };
  /** What the assistants know, of those whose notes are shown. */
  pages: Pages;
  /** The person's own: what the assistants know, and what they wrote themselves. */
  own: Pages;
  /** All in the picture: with the tiles, and what others show. */
  all: Pages;
  from: NotesFromOthers['from'] | undefined;
}

const NO_NOTES: Notebook['notes'] = [];

/** `set`: whose notes; undefined is everybody's. */
export function useShown(notebook: Notebook | undefined, set: SetKey | undefined, gone: Gone | null): Shown {
  const around = useSurroundings();
  const { board } = around;
  const none = withoutAssistant(around);
  const known = useKnown({ active: none === null, line: false });
  const others = useOthersNotes(none === null && !around.acting);
  const pages = useMemo(() => {
    const own = pagesOf(known.pages, set === NOTEBOOK ? '' : set);
    // A page the person deleted is gone at once, before the notes are read again.
    return gone && gone.read === known.outlines ? withoutPage(own, gone.page) : own;
  }, [known.pages, known.outlines, set, gone]);
  const from = set === NOTEBOOK ? undefined : others.now?.from;
  const notes = notebook && (set === undefined || set === NOTEBOOK) ? notebook.notes : NO_NOTES;
  const own = useMemo(() => withNotebook(pages, notes), [pages, notes]);
  const all = useMemo(() => withOthers(withNotebook(withTiles(pages, tilesOnBoard(board)), notes), from ?? []), [pages, notes, board, from]);
  return { none, known, pages, own, all, from };
}

export type View = 'one' | 'all' | 'check';

/** Where the person is in the opened tile. */
interface Place {
  /** Whose notes: undefined is everybody's. */
  set: SetKey | undefined;
  at: string | null;
  before: readonly string[];
  view: View;
  /** The tile that was pressed. */
  tile: string;
}

/**
 * Where the person was when they opened another tile from here, for the way back to it. The browser keeps
 * a number with its entry and nothing of the notes; the place is this page's alone, and gone with it.
 */
let left: { entry: number; place: Place } | null = null;
const PLACE_ENTRY = 'memoryPlace';

export function leave(place: Place): void {
  const entry = Date.now();
  left = { entry, place };
  const state: unknown = window.history.state;
  window.history.replaceState({ ...(typeof state === 'object' ? state : null), [PLACE_ENTRY]: entry }, '');
}

export function placeLeft(): Place | null {
  const state = window.history.state as Record<string, unknown> | null;
  return left && state?.[PLACE_ENTRY] === left.entry ? left.place : null;
}

/** The person closed the picture themselves: it begins anew the next time. */
export function forgetPlace(): void {
  left = null;
}

export type Go = (key: string, how?: { focus?: boolean; back?: boolean }) => void;

/** Where the person is among the pages: `was` where they left it for another tile. `onMoved`: another page comes to the middle. */
export function useWay({ own, all }: Pick<Shown, 'own' | 'all'>, was: Place | null, notebook: Notebook | undefined, root: RefObject<HTMLDivElement | null>, onMoved: (key: string) => void) {
  const [at, setAt] = useState<string | null>(was?.at ?? (notebook?.at ? noteKey(notebook.at) : null));
  const [before, setBefore] = useState<readonly string[]>(was?.before ?? []);
  const [view, setView] = useState<View>(was?.view ?? (notebook && notebook.at === null ? 'all' : 'one'));
  /** The page whose name takes the focus as soon as it is in the middle. */
  const [focus, setFocus] = useState<{ key: string } | null>(null);
  // The page in the middle may be gone since, or not be this assistant's, or no longer be shown.
  const asked = at !== null ? pageAt(all, at) : undefined;
  const centre: KnownPage | undefined = (asked?.kind !== 'tile' ? asked : undefined) ?? all.get(newestPage(own)?.key ?? '') ?? [...all.values()].filter((page) => page.of).sort(byWeight)[0];

  // Back from a tile the focus is on it again, as soon as it is there.
  const awaited = useRef(was);
  useEffect(() => {
    if (!awaited.current) return;
    const moved = awaited.current.at !== at || awaited.current.view !== view;
    const dot = moved ? null : root.current?.querySelector<HTMLElement>(`button[data-page="${CSS.escape(tileKey(awaited.current.tile))}"]`);
    dot?.focus({ preventScroll: true });
    if (moved || dot) awaited.current = null;
  });
  // A page put back is in the middle only once the notes were read again.
  const shownKey = view === 'one' ? centre?.key : undefined;
  useEffect(() => {
    if (!focus || focus.key !== shownKey) return;
    root.current?.querySelector<HTMLElement>('.knows-page-head h3')?.focus({ preventScroll: true });
    setFocus(null);
  }, [root, focus, shownKey]);

  /** Another page to the middle; from the list or a field its name takes the focus, from the picture the dot keeps it. */
  const go: Go = (key, { focus = true, back = false } = {}) => {
    if (!back && centre && centre.key !== key) setBefore((keys) => [...keys, centre.key].slice(-50));
    setAt(key);
    setView('one');
    if (centre?.key !== key) onMoved(key);
    setFocus(focus ? { key } : null);
  };
  const back = [...before].reverse().find((key) => all.has(key) && key !== centre?.key);
  return {
    centre,
    view,
    setView,
    go,
    /** Leads to the page before this one; undefined where there was none. */
    goBack:
      back === undefined
        ? undefined
        : () => {
            setBefore(before.slice(0, before.lastIndexOf(back)));
            go(back, { back: true });
          },
    /** The page in the middle is gone: the one before it, or whichever is first. */
    leavePage: () => setAt(back ?? null),
    /** Where the person is, for the way back from a tile. */
    place: { at: centre?.key ?? null, before, view },
  };
}
