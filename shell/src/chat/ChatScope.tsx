// What the assistant's chat is about: the whole board, or a tile or folder that has a chat of its own. One menu chooses
// among them, opens the chat of one more tile, and holds what a tile chat has besides: its Telegram topic, and its removal,
// which asks first.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAction, type Action } from '../action.ts';
import { CheckIcon, ChevronIcon, ExternalIcon, PlusIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { MenuPopover, type MenuEntry } from '../parts/MenuPopover.tsx';
import { useKept, type Conversation, type TileChat, type BoardResponse } from '../server/index.ts';
import { folderByKey, folderName, hasPinnedWidget, isFolder, parseWidgetRef, TILE_CHATS_MAX } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { useShownBoard } from './around.ts';
import { useIsNew } from './ChatHead.tsx';
import { conversations, tileChats } from './conversations.ts';
import { choose, shown } from './shown.ts';
import { openTileChat, removeTileChat } from './tile-chats.ts';

/**
 * The board's own tiles and its folders without a chat yet, in their order, a folder by its name: a tile in a folder talks
 * in the folder's chat, and a tile of someone else has none.
 */
function withoutChat({ board, widgets }: BoardResponse, chats: readonly TileChat[]): { key: string; title: string }[] {
  if (chats.length >= TILE_CHATS_MAX) return [];
  const titleOf = (tile: string) => shownTitle(widgets[tile]?.manifest) || tile;
  const found = new Map<string, string>();
  for (const entry of board.pinned) {
    if (isFolder(entry)) found.set(entry.folder, folderName(entry, titleOf));
    else if (!parseWidgetRef(entry.widget) && widgets[entry.widget]) found.set(entry.widget, titleOf(entry.widget));
  }
  for (const { widget } of chats) found.delete(widget);
  return [...found].map(([key, title]) => ({ key, title }));
}

const isOnBoard = ({ board: { pinned } }: BoardResponse, { widget }: TileChat): boolean => hasPinnedWidget(pinned, widget) || folderByKey(pinned, widget) !== null;

/** The entries of the menu: the chats that there are, the tiles that can have one, and what the one that shows has besides. */
function useEntries(board: BoardResponse, tileChat: TileChat | null, { busy, run }: Action, onRemove: () => void): MenuEntry[][] {
  const { tab } = useHeld(shown);
  const { views } = useHeld(conversations);
  const isNew = useIsNew();
  const chats = useKept(tileChats).value?.tileChats ?? [];
  const chat = (conversation: Conversation, label: string): MenuEntry => ({
    key: conversation,
    label,
    checked: tab === conversation,
    icon: views[conversation]?.run ? (
      <span className="chat-tab-running" role="img" aria-label={t('working')}>
        <SpinnerIcon size={13} />
      </span>
    ) : tab === conversation ? (
      <CheckIcon size={13} />
    ) : (
      <span className="chat-scope-mark">{isNew(conversation) && <span className="chat-tab-dot" role="img" aria-label={t('new')} />}</span>
    ),
    onSelect: () => choose(conversation),
  });
  const besides: MenuEntry[] = [];
  if (tileChat?.telegramLink) besides.push({ key: 'telegram', label: t('Open its topic in Telegram'), icon: <ExternalIcon size={13} />, href: tileChat.telegramLink, external: true });
  if (tileChat) besides.push({ key: 'remove', label: t('Remove this tile chat'), icon: <TrashIcon size={13} />, disabled: busy !== null, onSelect: onRemove });
  return [
    [chat('assistant', t('Whole board')), ...chats.map((one) => chat(one.conversation, isOnBoard(board, one) ? one.title : t('{title} (not on the board)', { title: one.title })))],
    withoutChat(board, chats).map(({ key, title }) => ({
      key: `open:${key}`,
      label: title,
      title: t('Open a chat for {title}', { title }),
      icon: <PlusIcon size={13} />,
      disabled: busy !== null,
      onSelect: () => void run(() => openTileChat(key, title)),
    })),
    besides,
  ].filter((group) => group.length > 0);
}

/** The question before a tile chat is removed. It takes the focus. */
function Removal({ tileChat, isFolderChat, action: { busy, run }, onKeep }: { tileChat: TileChat; isFolderChat: boolean; action: Action; onKeep: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  const { title, telegramLink, widget } = tileChat;
  return (
    <div className="secret-confirm chat-tile-confirm" role="group" aria-label={t('Remove this tile chat?')}>
      <p>
        {telegramLink
          ? t('Remove the chat of {title}? Its messages here and its waiting and running answers end, and your AI forgets it; its Telegram topic stays, marked as removed, for you to delete there if you like.', { title })
          : t('Remove the chat of {title}? Its messages here and its waiting and running answers end, and your AI forgets it.', { title })}{' '}
        {isFolderChat ? t('What it noted about you stays, and a new chat of this folder finds it.') : t('What it noted about you stays, and a new chat of this tile finds it.')}
      </p>
      <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => void run(() => removeTileChat(widget))}>
        {t('Remove')}
      </button>
      <button ref={keep} type="button" className="button" disabled={busy !== null} onClick={onKeep}>
        {t('Keep')}
      </button>
    </div>
  );
}

export function ChatScope({ tileChat }: { tileChat: TileChat | null }) {
  const board = useShownBoard();
  return board && <ScopeChoice board={board} tileChat={tileChat} />;
}

function ScopeChoice({ board, tileChat }: { board: BoardResponse; tileChat: TileChat | null }) {
  const { tab, notOpened } = useHeld(shown);
  const isNew = useIsNew();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // The question belongs to the tile chat it was asked for.
  useEffect(() => setAsking(false), [tab]);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const groups = useEntries(board, tileChat, action, () => setAsking(true));
  // An empty board has nothing to choose from.
  if (groups.flat().length === 1) return null;
  const title = tileChat?.title ?? t('Whole board');
  const chats = groups[0]!.map(({ key }) => key);
  const error = action.error ?? (notOpened !== null ? errorSentence(notOpened) : null);
  return (
    <div className="chat-scope-choice">
      <button ref={button} type="button" className="chat-scope-button" aria-haspopup="menu" aria-expanded={open} aria-label={t('Chat about: {title}', { title })} onClick={() => setOpen((now) => !now)}>
        <span className="chat-scope-name">{title}</span>
        {tileChat && !isOnBoard(board, tileChat) && (
          <span className="chat-scope-gone" title={t('This tile is no longer on your board. Its chat stays; if the tile comes back, it goes on here.')}>
            {t('not on the board')}
          </span>
        )}
        {chats.some((conversation) => conversation !== tab && isNew(conversation)) && <span className="chat-tab-dot" aria-hidden="true" />}
        <ChevronIcon size={12} />
      </button>
      {open && <MenuPopover ref={menu} label={t('Chat about')} className="chat-scope-menu" toggle=".chat-scope-button" groups={groups} onClose={close} onEscape={closeAndReturn} />}
      {tileChat && asking && (
        <Removal
          tileChat={tileChat}
          isFolderChat={folderByKey(board.board.pinned, tileChat.widget) !== null}
          action={action}
          onKeep={() => {
            setAsking(false);
            button.current?.focus();
          }}
        />
      )}
      {error !== null && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
