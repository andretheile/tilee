// The bar at the top of the board and of the pages around it, with its one menu and what other areas have in it (inBar).

import type { ComponentType, ReactNode, RefObject } from 'react';
import { ConnectionIndicator, type Connection } from '../parts/Connection.tsx';
import { BackIcon } from '../parts/icons.tsx';
import { BarOrnament } from '../look/index.ts';
import { AccountMenu, showFirstSteps, useAccount, useWorkspaceBeingMade } from '../entry/index.ts';
import { linkTo, navigate } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { MenuEntry } from '../parts/MenuPopover.tsx';
import { offers } from '../parts/offers.ts';
import { openSettings } from '../parts/settings-window.ts';
import type { Read } from '../parts/store.ts';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { boardTitle } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import { AddMenu, type PutBack } from './AddMenu.tsx';
import { usePinnedBar } from './use-pinned-bar.ts';
import { WorkspaceMark } from './WorkspaceMark.tsx';

/** What other areas have in the bar, between the "+" and the person's menu: the page puts it here (page/). */
export const inBar = offers<ComponentType<{ board: BoardResponse }>>();

/** The page the bar stands on: its own entry in the menu of the "+" is marked as the current page. */
export type BarPlace = 'board' | 'shared' | 'lists' | 'gallery' | 'tile';

interface TopBarProps {
  bar: RefObject<HTMLElement | null>;
  board: BoardResponse;
  tokens: ThemeTokens;
  /** Heard by what says it alone: a board is not drawn again for it. */
  connection: Read<Connection>;
  place: BarPlace;
  /** What the board is called; another page has the way back to the board there. */
  heading?: ReactNode;
  /** The chat's button, in a look that has it here (looks.ts, `chat`). */
  chat?: ReactNode;
  /** The heading is a folder's, with the way back: on a wall it is all that shows of the bar. */
  folder?: boolean;
  /** The page's own entries, first in the bar's menu. */
  more?: readonly MenuEntry[];
  /** The page itself says that the workspace is being set up (the First steps card): the bar does not. */
  makingSaid?: boolean;
  /** How the board puts back a tile from the list of the "+"; another page goes to the board with it. */
  putBack?: PutBack;
}

const ConnectionNow = ({ of }: { of: Read<Connection> }) => <ConnectionIndicator connection={of.use()} />;

/**
 * The bar of the board and of the pages around it (Shared with me, the gallery, a tile's full view):
 * the heading, then one row: the workspace while it is being made or wakes, the connection while it
 * is not live, the chat in a look that has it here, the "+" with every way to a new tile (AddMenu.tsx),
 * the bell of the notices and the person's button. On a wide screen it stays in view, smaller once the
 * page scrolls; on a phone it scrolls away and the heading goes under it (board.css). The person's menu
 * holds the page's own entries, the help and First steps, and the person's; a board without accounts has
 * a "…" in its place, and no "+".
 */
export function TopBar({ bar, board, tokens, connection, place, heading = <BackToBoard board={board} />, chat = null, folder = false, more = [], makingSaid = false, putBack }: TopBarProps) {
  usePinnedBar(bar);
  const me = useAccount();
  const making = useWorkspaceBeingMade();
  // On a wall (wall.ts) the board has no bar; its name stays for a screen reader.
  if (wall && place === 'board') return <header className={folder ? 'wall-folder' : 'sr-only'}>{heading}</header>;
  const server = board.mode === 'server';
  const onHub = me?.workspaceMode === 'hub';
  /** The First steps card is on the board, and only on the person's own. */
  const showSteps = (part?: 'ai') => {
    showFirstSteps(part);
    if (place !== 'board') navigate('/');
  };
  const hasSteps = server && !me?.actor && !(place === 'board' && board.view === 'published');
  return (
    <header className="topbar board-bar" ref={bar} data-place={place}>
      <div className="topbar-heading">{heading}</div>
      {/* For the eye only (looks.ts, `mosaic`). */}
      <BarOrnament name={boardTitle(board.board.title)} tokens={tokens} />
      <div className="topbar-actions">
        {server && <WorkspaceMark workspace={board.workspace} missing={onHub} making={making} makingSaid={makingSaid} onConnectAi={() => showSteps('ai')} />}
        <ConnectionNow of={connection} />
        {chat}
        {server && <AddMenu board={board} onHub={onHub} hasBuilder={!me?.noBuilder} place={place} putBack={putBack} />}
        {inBar.all().map((Button, i) => (
          <Button key={i} board={board} />
        ))}
        {/* A board without accounts has no person: the same menu behind a "…". */}
        <AccountMenu user={server ? board.user : null} page={more} onSettings={server ? () => openSettings() : undefined} onFirstSteps={hasSteps ? () => showSteps() : undefined} />
      </div>
    </header>
  );
}

/** On a page other than the board, the bar's heading: the way back to the board, by its name. */
function BackToBoard({ board }: { board: BoardResponse }) {
  const title = boardTitle(board.board.title);
  return (
    <a className="back-link" href="/" onClick={linkTo('/')} aria-label={t('Back to the board: {title}', { title })}>
      <BackIcon size={16} />
      <span>{title}</span>
    </a>
  );
}
