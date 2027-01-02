// The bar of a tile, which the page draws outside the tile's frame: its title, its marks, and at its end the buttons that
// show under the pointer and on keyboard focus.

import type { ReactNode } from 'react';
import { AlertIcon, BackIcon, ChevronIcon, CloseIcon, ExpandIcon, FolderIcon, ShrinkIcon } from '../../parts/icons.tsx';
import { initials } from '../../parts/people.ts';
import { t } from '../../i18n/index.ts';
import type { AccountUser } from '../../server/index.ts';
import { isFarOwner } from '../../shared/index.ts';
import { wall } from '../../parts/wall.ts';
import type { Standing } from './standing.ts';

/** What a tile's bar says of it besides its title. */
export interface BarSays {
  /** The title's tooltip: what the bar shows only on hover or focus, such as how current the tile is. */
  hint?: string;
  /** Someone else's tile: the error its script ran into, as its mark's tooltip. */
  error?: string | null;
  /** One of the person's own tiles, or a folder's tile, has something wrong: its one mark; the notices say what. */
  mark?: boolean;
  owner?: AccountUser;
  /** Someone else's widget whose data the user may change. */
  editable?: boolean;
  /** Someone else's widget that the user may only look at: said in words, all the time. */
  viewOnly?: boolean;
  /** Its page says it has nothing to show: collapsed, the bar says "Nothing yet" after the title, so it differs from one the person collapsed. */
  quiet?: boolean;
  /** Its marks: what it shows, who sees it, how current it is. */
  marks?: ReactNode;
}

interface TileBarProps extends BarSays {
  title: string;
  at: Standing;
  /** The tile's three dots and their menu, after full screen, before the arrow. */
  menu: ReactNode;
}

export function TileBar({ title, at, menu, hint, error, mark, owner, editable = false, viewOnly = false, quiet = false, marks }: TileBarProps) {
  const { onClose, collapse } = at;
  return (
    <header className="tile-bar">
      {/* Where the sheet is the whole screen its way out is before the title, else at the end. */}
      {onClose && (
        <button type="button" className="tile-action tile-sheet-back" aria-label={t('Close {title}', { title })} title={t('Close')} onClick={onClose}>
          <BackIcon size={16} />
        </button>
      )}
      <Title title={title} hint={hint} at={at} />
      {collapse?.collapsed && quiet && <span className="tile-quiet-note">{t('Nothing yet')}</span>}
      {error && (
        <span className="tile-alert" role="img" aria-label={t('Error: {error}', { error })} title={error}>
          <AlertIcon size={14} />
        </span>
      )}
      {mark && !wall && (
        <span className="tile-alert tile-mark" role="img" aria-label={t('Something’s wrong with {title}. Check your notifications.', { title })} title={t('Something’s wrong. Check your notifications.')}>
          <AlertIcon size={14} />
        </span>
      )}
      {owner && <OwnerMark owner={owner} editable={editable} />}
      {viewOnly && <span className="tile-view-only">{t('View only')}</span>}
      {marks}
      <Actions title={title} at={at} menu={menu} />
      <CollapseButton title={title} collapse={collapse} />
    </header>
  );
}

/** At rest a button that opens the tile, or the folder whose cover it is; in the sheet its heading. */
function Title({ title, hint, at: { onOpen, onClose, titleId, folderCover } }: { title: string; hint: string | undefined; at: Standing }) {
  if (onOpen) {
    return (
      <button type="button" className="tile-title tile-title-button" aria-label={t('Open {title}', { title })} title={hint || undefined} onClick={onOpen}>
        {folderCover && <FolderIcon size={14} />}
        {title}
      </button>
    );
  }
  return onClose ? (
    <h2 className="tile-title" id={titleId} title={hint || undefined}>
      {title}
    </h2>
  ) : (
    <h3 className="tile-title" title={hint || undefined}>
      {title}
    </h3>
  );
}

/** The buttons that show under the pointer and on keyboard focus; at rest they take no room (board/board.css). In the same order on the board and in the opened tile. */
function Actions({ title, at: { onClose, onFull, full }, menu }: { title: string; at: Standing; menu: ReactNode }) {
  // On a wall (wall.ts) only the way out of an opened tile: the rest is for the board's owner, not for passers-by.
  if (!onClose && (wall || !(onFull || menu || full))) return null;
  return (
    <span className="tile-actions">
      {!wall && onFull && (
        <button type="button" className="tile-action tile-full-open" aria-label={t('Open {title} in full screen', { title })} title={t('Full screen')} onClick={onFull}>
          <ExpandIcon size={14} />
        </button>
      )}
      {!wall && full && (
        <button
          type="button"
          className="tile-action tile-sheet-full"
          aria-label={full.on ? t('Leave full screen') : t('Full screen')}
          title={full.on ? t('Leave full screen') : t('Full screen')}
          aria-pressed={full.on}
          onClick={full.toggle}
        >
          {full.on ? <ShrinkIcon size={14} /> : <ExpandIcon size={14} />}
        </button>
      )}
      {!wall && menu}
      {onClose && (
        <button type="button" className="tile-action tile-sheet-close" aria-label={t('Close {title}', { title })} title={t('Close')} onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      )}
    </span>
  );
}

/** The arrow that collapses the tile to its bar and opens it again. It is last: there at rest on a collapsed tile, and in the same place under the pointer. */
function CollapseButton({ title, collapse }: { title: string; collapse: Standing['collapse'] }) {
  if (wall || !collapse) return null;
  return (
    <button
      type="button"
      className="tile-action tile-collapse"
      aria-label={collapse.collapsed ? t('Expand {title}', { title }) : t('Collapse {title}', { title })}
      aria-expanded={!collapse.collapsed}
      title={collapse.disabled ? t('Your AI is offline. You can change this when it’s back') : collapse.collapsed ? t('Expand') : t('Collapse')}
      disabled={collapse.disabled}
      onClick={collapse.onToggle}
    >
      <ChevronIcon size={14} />
    </button>
  );
}

/** Who shares someone else's tile with the user, and whether they may change its data. */
export function ownerSentence(owner: AccountUser, editable: boolean): string {
  return editable
    ? t('Shared with you by {name} (@{handle}). You can add and change things.', { name: owner.name, handle: owner.handle })
    : t('Shared with you by {name} (@{handle}). You can only look.', { name: owner.name, handle: owner.handle });
}

/**
 * Someone else's tile: their initials at rest, drawn by the shell outside the frame, so that the tile
 * can neither hide nor imitate them. Display names are not unique, so on hover and on focus within the
 * tile the name and the whole handle show beside them (board/board.css); the tooltip and the tile's name for
 * screen readers say both all the time.
 */
function OwnerMark({ owner, editable }: { owner: AccountUser; editable: boolean }) {
  return (
    <span className="tile-owner" title={ownerSentence(owner, editable)}>
      <span className="avatar avatar-xs" aria-hidden="true">
        {initials(owner.name)}
      </span>
      <span className="tile-owner-name">{owner.name}</span>
      <span className={isFarOwner(owner.handle) ? 'tile-owner-handle far-address' : 'tile-owner-handle'}>@{owner.handle}</span>
    </span>
  );
}
