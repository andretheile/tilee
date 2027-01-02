import type { ReactNode } from 'react';
import { BackIcon, BoardMark, ChevronIcon, FolderIcon } from '../parts/icons.tsx';
import { dayText, useToday } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { closeFolder } from '../parts/sheet.ts';

interface Find {
  /** Not while the board is arranged. */
  enabled: boolean;
  run: () => void;
}

/** In the top bar of the board: its name, which opens the list of all tiles (TileList.tsx; not on a board without any), and the day. */
export function BoardHeading({ title, find }: { title: string; find: Find | null }) {
  return (
    <>
      <Name mark={<BoardMark size={22} />} find={find}>
        {title}
      </Name>
      <p className="board-date">{dayText(useToday())}</p>
    </>
  );
}

/** In the top bar of a folder's page: the way back to the board, by its name, and the folder's name with its menu. */
export function FolderHeading({ board, name, menu }: { board: string; name: string; menu: ReactNode }) {
  return (
    <>
      <button type="button" className="folder-back" aria-label={t('Back to {board}', { board })} onClick={closeFolder}>
        <BackIcon size={13} />
        <span>{board}</span>
      </button>
      <Name mark={<FolderIcon size={20} />} after={menu}>
        {name}
      </Name>
    </>
  );
}

function Name({ mark, find = null, after, children }: { mark: ReactNode; find?: Find | null; after?: ReactNode; children: string }) {
  return (
    <div className="topbar-title-row">
      <span className="topbar-mark" aria-hidden="true">
        {mark}
      </span>
      <h1 className="board-title" tabIndex={-1}>
        {find ? (
          <button type="button" className="board-find" aria-haspopup="dialog" title={t('All tiles')} disabled={!find.enabled} onClick={find.run}>
            <span>{children}</span>
            <ChevronIcon size={14} />
          </button>
        ) : (
          children
        )}
      </h1>
      {after}
    </div>
  );
}
