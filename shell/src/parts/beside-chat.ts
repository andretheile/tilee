// How wide a page is while the chat stands beside it. In a wide window the page gives the chat its room (board.css, "The page
// beside the chat"), so what asks how many columns fit must ask for the page's width and not the window's. In a narrower window
// the chat lies over the page, which keeps its width.

import { createContext, useContext } from 'react';
import { useMedia } from './hooks.ts';

/** From this width of the window on the page gives way: its tiles are then no narrower than in the narrowest window that has them on a grid. As in board.css and looks/. */
const GIVES_WAY = 1160;
/** What the chat takes: its panel and its distance from the edge (chat.css). */
const CHAT_ROOM = 432;

/** Whether the chat is open beside what asks. */
export const BesideChat = createContext(false);

/** The media query for a page at least this wide. */
export function wideQuery(least: number, besideChat: boolean): string {
  if (!besideChat) return `(min-width: ${least}px)`;
  const beside = `(min-width: ${Math.max(GIVES_WAY, least + CHAT_ROOM)}px)`;
  return least < GIVES_WAY ? `(min-width: ${least}px) and (max-width: ${GIVES_WAY - 1}px), ${beside}` : beside;
}

/** Whether the page has at least this width, in a window without the chat or beside it. */
export const useWide = (least: number): boolean => useMedia(wideQuery(least, useContext(BesideChat)));
