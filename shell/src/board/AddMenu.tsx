// The "+" of the bar, beside the bell: every way to a new tile in one menu. Ready-made ones are in the
// gallery, "Describe it" opens the chat at the builder, what others share is under Shared with me, and
// the person's own tiles that are not on the board wait in a list, from which they go back onto it.

import { useCallback, useRef, useState } from 'react';
import { GalleryIcon, PencilIcon, PlusIcon, RemoveIcon, UsersIcon } from '../parts/icons.tsx';
import { navigate } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { type MenuEntry, MenuPopover } from '../parts/MenuPopover.tsx';
import { toChat } from '../parts/to-chat.ts';
import type { BoardResponse } from '../server/index.ts';
import type { BarPlace } from './TopBar.tsx';
import { TakenOffDialog } from './TakenOffDialog.tsx';

/** How a page puts one of the person's tiles back: the board onto itself, or into the folder that is open there. */
export interface PutBack {
  /** The name of the folder whose page is open. */
  folder: string | null;
  run: (widget: string) => void;
}

interface AddMenuProps {
  board: BoardResponse;
  /** The board lives on the hub, without a workspace. */
  onHub: boolean;
  /** There is a builder to describe a tile to. */
  hasBuilder: boolean;
  place: BarPlace;
  putBack?: PutBack;
}

export function AddMenu({ board, onHub, hasBuilder, place, putBack }: AddMenuProps) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // What opens after the menu gives the focus back to the "+", not to the menu that is gone.
  const back = useCallback(() => button.current?.focus(), []);
  const entries: MenuEntry[] = [
    { key: 'gallery', label: t('Ready-made'), icon: <GalleryIcon size={14} />, href: '/gallery', current: place === 'gallery', title: t('Tiles and looks to take, and ideas to ask for') },
    ...(hasBuilder
      ? [
          {
            key: 'describe',
            label: t('Describe it'),
            icon: <PencilIcon size={14} />,
            title: t('Tell the builder in the chat what you’d like to see'),
            onSelect: () => {
              back();
              toChat.tellBuilder();
              if (place !== 'board') navigate('/');
            },
          },
        ]
      : []),
    { key: 'shared', label: t('Shared with me'), icon: <UsersIcon size={14} />, href: '/shared', current: place === 'shared', title: t('Tiles that others share with you') },
    // The published board is only looked at.
    ...((board.view ?? 'draft') === 'draft'
      ? [
          {
            key: 'taken-off',
            label: t('Taken off the board'),
            icon: <RemoveIcon size={14} />,
            title: t('Your tiles that are not on the board now'),
            onSelect: () => {
              back();
              setListing(true);
            },
          },
        ]
      : []),
  ];
  const label = t('Add a tile');
  return (
    <div className="add-tile">
      <button
        ref={button}
        type="button"
        className="button add-tile-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        data-testid="add-tile"
        onClick={() => setOpen((was) => !was)}
      >
        <PlusIcon size={16} />
      </button>
      {open && (
        <MenuPopover ref={ref} label={label} className="add-menu" toggle=".add-tile-button" groups={[entries]} onClose={close} onEscape={() => (close(), back())}>
          <div className="menu-head">
            <p className="menu-name">{label}</p>
          </div>
        </MenuPopover>
      )}
      {listing && <TakenOffDialog board={board} onHub={onHub} putBack={putBack} onClose={() => setListing(false)} />}
    </div>
  );
}
