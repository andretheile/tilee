// The chat on the board: which conversation it opens on, by what the person has open there.

import { useEffect } from 'react';
import { openSettings } from '../parts/settings-window.ts';
import { toChat, type ChatDock } from '../parts/to-chat.ts';
import { kept, useKept } from '../server/index.ts';
import { folderByKey, folderName, folderOf, parseWidgetRef, type BoardResponse, type ThemeTokens } from '../shared/index.ts';

const tileChats = kept('GET /api/chat/tiles');

interface Options {
  board: BoardResponse;
  tokens: ThemeTokens;
  /** Without a workspace, on the hub. */
  onHub: boolean;
  /** The opened tile. */
  tile: string | null;
  /** The key of the folder whose page is open. */
  folder: string | null;
  titleOf: (tile: string) => string;
  /** Shows the First steps card at its offer to connect an AI. */
  onFirstSteps: () => void;
}

export function useChatHere({ board, tokens, onHub, tile, folder, titleOf, onFirstSteps }: Options): ChatDock {
  const { pinned } = board.board;
  // Which tiles and folders have a chat of their own: the chat opens on an opened tile's, or its folder's.
  const chats = useKept(tileChats).value?.tileChats ?? null;
  const wanted = (tile !== null || folder !== null) && board.mode === 'server' && chats === null;
  useEffect(() => {
    if (wanted) void tileChats.load();
  }, [wanted]);
  const nameOf = (key: string): string | null => {
    const one = folderByKey(pinned, key);
    return one && folderName(one, titleOf);
  };
  // A tile in a folder talks in the folder's chat.
  const about = folder ?? (tile && (folderOf(pinned, tile)?.folder ?? tile));
  /**
   * On an opened tile, the chat about it (its folder's for a tile in one), started when there is none yet; the chat says so
   * when it cannot be. Someone else's tile has none, nor has a board without a workspace anyone to ask: there, as on a
   * folder's page without a chat, it is the board's.
   */
  const showAbout = (key: string) => (): boolean | void => {
    const known = chats?.find(({ widget }) => widget === key);
    if (known || !tile || parseWidgetRef(key) || onHub) return toChat.choose(known?.conversation ?? 'assistant');
    void toChat.about(key, nameOf(key) ?? titleOf(key));
    return true;
  };
  return toChat.useDock({
    tokens,
    // What lies under the chat, where its way back on a phone leads: the opened tile, else the folder.
    under: tile ? titleOf(tile) : ((folder && nameOf(folder)) ?? undefined),
    onAgents: () => openSettings('agents'),
    onFirstSteps,
    onInternet: () => openSettings('agent', 'internet'),
    onShow: about ? showAbout(about) : undefined,
  });
}
