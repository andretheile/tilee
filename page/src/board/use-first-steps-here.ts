// What stands over or in place of the tiles while a board is new: the First steps card, and that the workspace is not ready
// yet; and whether the chat opens by itself beside it.

import { useCallback, useEffect } from 'react';
import { firstVisit, useFirstSteps, type FirstStepsCard } from '../entry/index.ts';
import { closeSettings } from '../parts/settings-window.ts';
import type { ChatDock } from '../parts/to-chat.ts';
import { useKept } from '../server/index.ts';
import type { Said } from '../shared/index.ts';
import { closeFolder, folderOfPath } from '../parts/sheet.ts';
import { wall } from '../parts/wall.ts';
import type { Here } from './use-here.ts';

/** The First steps card: on the person's own board, not while acting for a page account, arranging or in a folder. Asked for, it closes what covers it. */
export function useFirstStepsHere({ board, own, acting, folder, arrangement }: Here, { close }: ChatDock): FirstStepsCard {
  const { on: arranging, stop } = arrangement;
  const uncover = useCallback(() => {
    close();
    closeSettings();
    if (folderOfPath(window.location.pathname)) closeFolder();
    if (arranging) stop();
  }, [arranging, stop, close]);
  return useFirstSteps({ user: board.user, board: board.board, eligible: !wall && own && !acting && !arranging && !folder, onAsked: uncover });
}

/**
 * The First steps come first, and lead to the builder at their end. Only for a person who put them away, and until the
 * account's first chat message, the chat opens by itself as the page shows the board; not on a narrow screen, where it
 * covers the tiles.
 */
export function useOpeningChat(server: boolean, { putAway }: FirstStepsCard, { show }: ChatDock, opensChat: (later: boolean) => boolean): void {
  useEffect(() => {
    if (wall || !server) return;
    if (opensChat(!putAway || window.matchMedia('(max-width: 760px)').matches)) show();
  }, [opensChat, server, putAway, show]);
}

interface Wait {
  /** A board without tiles says it in their place. */
  shown: boolean;
  /** The First steps card says that the workspace could not be made: there is no board to show or to fill below it. */
  inCard: boolean;
  /** What the hub says of a workspace that could not be made. */
  failure: { text: string; said?: Said | null } | null;
}

/**
 * While the workspace is not ready, it is said in one place: the card, a board without tiles, or the bar. A board on the
 * hub has no workspace to wait for, also after a request for one that ended without it.
 */
export function useWorkspaceWait({ board, server, onHub, arrangement }: Here, card: FirstStepsCard): Wait {
  const setup = useKept(firstVisit).value?.workspace;
  const notReady = !wall && server && setup !== undefined && setup.state !== 'ready' && !onHub && !arrangement.on;
  const failure = setup?.message ? { text: setup.message, said: setup.messageSaid } : null;
  return { shown: notReady && !card.shown && (failure !== null || isEmpty(board)), inCard: notReady && card.shown && failure !== null, failure };
}

/** Nothing is on the board, nor in its Today. */
export const isEmpty = ({ board }: Here['board']): boolean => board.now.length === 0 && board.pinned.length === 0;
