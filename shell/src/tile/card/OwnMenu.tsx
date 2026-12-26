// The menu of a tile of the person's own, and the windows that it opens.

import { Fragment, useState, type ReactNode } from 'react';
import { t } from '../../i18n/index.ts';
import { KnowsWindow } from '../../parts/knows-window.ts';
import { toChat } from '../../parts/to-chat.ts';
import type { TileRefresh } from '../../parts/TileMenuPopover.tsx';
import { hasAssistantHere, notesOfTile } from '../../rules/assistants.ts';
import { canReach } from '../../rules/workspace.ts';
import type { BoardResponse } from '../../server/index.ts';
import { hasOwnPage, isFolder } from '../../shared/index.ts';
import { changeRequest } from '../../words/taken-tiles.ts';
import { around, useAround } from '../around.ts';
import { assistantName } from '../names.ts';
import { phoneSwitch } from '../now-lines.ts';
import { newsSwitch } from '../TileNews.tsx';
import { WidgetHistoryDialog } from '../WidgetHistory.tsx';
import type { Added } from './places.ts';
import type { TileInfo } from './refresh.tsx';
import type { Standing } from './standing.ts';
import { TileMenu } from './TileMenu.tsx';

/**
 * A menu's way into the chat about a tile, or about a folder by its key. None once the account has the most chats of tiles
 * and this is not among them.
 */
export const chatAbout = (key: string, title: string): (() => void) | undefined => (toChat.canBeAbout(key) ? () => void toChat.about(key, title) : undefined);

/** The same for a tile that stands on the board: one inside a folder talks in the folder's chat, which the folder's own menu offers. */
function chatAboutTile({ mode, board }: BoardResponse, name: string, title: string): (() => void) | undefined {
  return mode === 'server' && board.pinned.some((entry) => !isFolder(entry) && entry.widget === name) ? chatAbout(name, title) : undefined;
}

/**
 * "Change this tile…": the chat at the builder, with the request for this tile begun in its field and
 * nothing sent. On the owner's draft board, where there is a builder to ask: not on a board that lives
 * on the hub, nor where an administrator switched it off.
 */
export function changeTile(board: BoardResponse, name: string): (() => void) | undefined {
  return board.mode === 'server' && (board.view ?? 'draft') === 'draft' && around().hasBuilder() ? () => toChat.tellBuilder(changeRequest(name)) : undefined;
}

interface OwnMenuOf {
  name: string;
  /** Its title, and what its bar says, which is its folder's name on the folder's cover. */
  title: string;
  shownTitle: string;
  board: BoardResponse;
  info: TileInfo;
  at: Standing;
  notes: readonly string[];
  /** Runs what keeps it current. */
  onRefresh: TileRefresh | undefined;
  onFile: (() => void) | undefined;
  onAsk: (() => void) | undefined;
  added: Added;
}

export function useOwnMenu({ name, title, shownTitle, board, info, at, notes, onRefresh, onFile, onAsk, added }: OwnMenuOf): { menu: ReactNode; windows: ReactNode } {
  const onHub = useAround((page) => page.onHub());
  const [open, setOpen] = useState<'history' | 'knows' | null>(null);
  const close = () => setOpen(null);
  const hasPage = hasOwnPage(info.manifest);
  const menu = board.mode === 'server' && (
    <TileMenu
      title={shownTitle}
      notes={notes}
      // A widget or site a source published from outside.
      published={info.manifest.published ?? info.site?.from ?? null}
      site={info.site?.public ?? undefined}
      onRefresh={onRefresh}
      onChat={chatAboutTile(board, name, shownTitle)}
      onFile={onFile}
      // A script of the person's own is changed in its form.
      onChange={info.manifest.kind === 'script' ? undefined : changeTile(board, name)}
      onShare={added.onShare}
      onAsk={onAsk}
      phone={phoneSwitch(board, name, !hasPage)}
      news={newsSwitch(board, name)}
      commands={added.commands}
      // Only on the owner's draft board, for a tile of their own: a tile in a folder has the folder's assistant.
      onKnows={hasAssistantHere(board, onHub) ? { label: t('What “{title}” knows', { title: assistantName(board, name, title) }), open: () => setOpen('knows') } : undefined}
      onHistory={() => setOpen('history')}
      places={at.places}
    />
  );
  return {
    menu,
    windows: (
      <>
        {open === 'history' && <WidgetHistoryDialog name={name} title={title} online={canReach(board.workspace)} onClose={close} onPush={added.onPush} contents={hasPage} />}
        {open === 'knows' && <KnowsWindow set={notesOfTile(board, name)} onClose={close} />}
        {added.windows.map((windows, i) => (
          <Fragment key={i}>{windows}</Fragment>
        ))}
      </>
    ),
  };
}
