// Whether the chat of a page is open, and what goes with that. On a phone, where the chat is the whole screen, opening it
// pushes a history entry, so that the back gesture closes the chat and leaves the page where it was; closing it in the page
// goes back over that entry, as the settings window does (parts/settings-window.ts). A second close before the browser went back does not
// go back again. On a wide screen the chat is a panel beside the page and makes no entry. When the chat closes, the focus
// returns to what had it before, else to the chat button.
//
// While it is open the address says so, with its conversation (`?chat=builder`), on whichever page it lies beside: a reload
// or a link opens the page with it. Under the settings window the address is that window's alone.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { session } from '../entry/index.ts';
import { pushedEntry, replaceSearch, searchWith, usePath, useSearch } from '../parts/hooks.ts';
import { useHeld } from '../parts/held.ts';
import type { Conversation } from '../server/index.ts';
import { settingsOfPath } from '../words/settings-place.ts';
import { isConversation } from '../shared/index.ts';
import { underSheet } from '../parts/sheet.ts';
import { choose, openedOrClosed, shown } from './shown.ts';

/** The marker of the history entry pushed while the chat is the whole screen (a phone). */
const CHAT_ENTRY = 'chat';
/** The part of the address that says the chat is open, and on which conversation. */
const CHAT_PART = 'chat';

/** Where the chat is the whole screen (chat.css). */
const WHOLE_SCREEN = '(max-width: 720px)';
export const isWholeScreen = (): boolean => window.matchMedia(WHOLE_SCREEN).matches;

/** The conversation the page's address opens the chat on; null: it says nothing of a chat. */
function chatOfAddress(): Conversation | null {
  const asked = new URLSearchParams(window.location.search).get(CHAT_PART);
  return isConversation(asked) ? asked : null;
}

export interface Opening {
  open: boolean;
  show: () => void;
  close: () => void;
}

/** The history entry of a phone. `pushed`: there is one, as the page that was loaded again finds it too. */
function useEntry(open: boolean, isPushed: boolean, closed: () => void): { close: () => void } {
  const pushed = useRef(isPushed);
  const closing = useRef(false);
  const latest = useRef(closed);
  latest.current = closed;
  useEffect(() => {
    // The settings window has its own entry and lies over the chat; it is not left by this one.
    if (!open || pushed.current || !isWholeScreen() || settingsOfPath(window.location.pathname) !== null) return;
    window.history.pushState({ ...underSheet(), [CHAT_ENTRY]: true }, '', window.location.href);
    pushed.current = true;
  }, [open]);
  useEffect(() => {
    const onPop = () => {
      closing.current = false;
      if (!pushed.current || pushedEntry(CHAT_ENTRY)) return;
      pushed.current = false;
      latest.current();
    };
    window.addEventListener('popstate', onPop);
    // Whoever went back between the first drawing and now, in a page that was loaded again, was not heard.
    onPop();
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const close = useCallback(() => {
    if (closing.current) return;
    if (pushed.current && pushedEntry(CHAT_ENTRY)) {
      closing.current = true;
      window.history.back();
    } else {
      pushed.current = false;
      latest.current();
    }
  }, []);
  return { close };
}

/** `there`: the page can have a chat. `button`: what gets the focus when nothing on the page had it. */
export function useOpening(there: boolean, button: RefObject<HTMLElement | null>): Opening {
  const [linked] = useState(() => (there ? chatOfAddress() : null));
  const [open, setOpen] = useState(linked !== null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (linked) choose(linked === 'builder' && session.get().noBuilder ? 'assistant' : linked);
  }, [linked]);

  const show = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) opener.current = document.activeElement;
    setOpen(true);
  }, []);
  const { close } = useEntry(open, linked !== null && pushedEntry(CHAT_ENTRY), () => setOpen(false));

  // The address follows the chat, also onto the next page it stays open beside. After the entry above, so that on a phone
  // the entry under the chat keeps the address without it.
  const path = usePath();
  const search = useSearch();
  const conversation = useHeld(shown).tab;
  useEffect(() => {
    if (!there || settingsOfPath(path) !== null) return;
    replaceSearch(searchWith(CHAT_PART, open ? conversation : null));
  }, [there, open, conversation, path, search]);

  // Back where the focus was when the chat opened.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open || !wasOpen.current) {
      wasOpen.current = open;
      return;
    }
    wasOpen.current = false;
    const back = opener.current?.isConnected ? opener.current : button.current;
    opener.current = null;
    // Only where the focus went with the panel: what the chat closed for may have taken it (First steps).
    if (!document.activeElement || document.activeElement === document.body) back?.focus({ preventScroll: true });
  }, [open, button]);

  // What a routine writes to the open chat is read, and the open chat has no news to tell.
  useEffect(() => {
    if (!there) return;
    openedOrClosed(open);
    return () => openedOrClosed(false);
  }, [there, open]);
  return { open, show, close };
}
