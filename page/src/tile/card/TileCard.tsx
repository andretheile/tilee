// A tile as it stands on a page: its bar, the strips under it, what others changed in it, and its body. What is in each of
// them, the kinds of tiles say (OwnTile.tsx, SharedTile.tsx and those beside them).

import type { CSSProperties, DOMAttributes, ReactNode, Ref } from 'react';
import { t } from '../../i18n/index.ts';
import { TileNewsLine } from '../TileNews.tsx';
import type { Standing } from './standing.ts';
import { TileBar, type BarSays } from './TileBar.tsx';

/**
 * What a tile's body holds, for its height in the phone's column (tile.css): its page's frame, of
 * which it shows the band its cover draws (fit.ts); a card of the page's own (a set-up, a question, an
 * error), as high as it is; or what a tile without a page of its own shows (a site, what a script prints),
 * at the full height.
 */
export type BodyFit = 'frame' | 'card' | 'full';

interface TileCardProps extends BarSays {
  /** The tile as the board names it. */
  name: string;
  at: Standing;
  /** Its own title. The bar of a folder's cover names the folder. */
  title: string;
  /** What a screen reader calls it, where that is more than what its bar says. */
  label?: string;
  className?: string;
  /** Its colour, in a look that gives each tile one (parts/paint.ts). */
  paint?: CSSProperties;
  state?: 'ok' | 'error' | 'not-shared';
  /** What else the look tells it by. */
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
  articleRef?: Ref<HTMLElement>;
  /** For a file that is dragged onto it. */
  drag?: Pick<DOMAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;
  /** Before its bar: the hidden field that chooses a file for it. */
  field?: ReactNode;
  /** Its own menu; a folder's cover has the folder's. */
  menu: ReactNode;
  /** Under its bar. */
  strips?: ReactNode;
  /** Others may have changed it, which a line under its title says. */
  hasNews?: boolean;
  /** Below that line. */
  alert?: ReactNode;
  fit: BodyFit;
  bodyRef?: Ref<HTMLDivElement>;
  /** What it is as one line, where it has a form of one of its own. */
  lineBody?: ReactNode;
  /** The windows that are open. */
  windows?: ReactNode;
  children: ReactNode;
}

export function TileCard({ name, at, title, label, className, paint, state = 'ok', data, articleRef, drag, field, menu, strips, hasNews = false, alert, fit, bodyRef, lineBody, windows, children, ...bar }: TileCardProps) {
  const { zone, folderCover, line, onOpen } = at;
  const shownTitle = folderCover?.name ?? title;
  const collapsed = at.collapse?.collapsed === true;
  return (
    <article
      ref={articleRef}
      className={className ? `tile ${className}` : 'tile'}
      style={paint}
      data-widget={name}
      data-zone={zone}
      data-state={state}
      {...data}
      data-collapsed={collapsed ? '' : undefined}
      data-line={line === undefined ? undefined : ''}
      aria-label={label ?? shownTitle}
      {...drag}
    >
      {field}
      <TileBar {...bar} title={shownTitle} at={at} menu={folderCover ? folderCover.menu : menu} />
      {strips}
      {folderCover ? folderCover.news : hasNews && zone === 'pinned' && <TileNewsLine dataKey={name} title={title} onOpen={onOpen} />}
      {alert}
      <div className="tile-body" ref={bodyRef} data-fit={zone === 'pinned' ? fit : undefined} inert={collapsed}>
        {children}
      </div>
      {line !== undefined && (lineBody ?? <LineWords line={line} />)}
      {zone === 'pinned' && fit === 'frame' && onOpen && <TileMore title={shownTitle} onOpen={onOpen} />}
      {folderCover?.foot}
      {windows}
    </article>
  );
}

/**
 * What stands on a tile's line of the list in place of the tile itself, where its page has no form of one
 * line or shows none now (`data-line` of the body, fit.ts; the look's CSS shows one or the other).
 */
export function LineWords({ line }: { line: string | undefined }) {
  return line === undefined ? null : <p className="tile-line-words">{line}</p>;
}

/**
 * Under a cover in the phone's column whose drawn content runs below its frame: a fade over the last of
 * it, and More, which opens the tile, on a line of its own, so that it never lies over a row's date. Shown only there (board/board.css, `data-more` from fit.ts).
 */
function TileMore({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <div className="tile-more">
      <button type="button" className="tile-more-button" aria-label={t('More of {title}', { title })} onClick={onOpen}>
        {t('More')}
      </button>
    </div>
  );
}

/** Under a tile's bar while a change made in it waits, because the hub cannot be reached. */
export function ChangesWait() {
  return (
    <p className="tile-needs-workspace" role="status" data-testid="tile-changes-wait">
      {t('You’re offline. Keep this page open, and your changes will still be saved.')}
    </p>
  );
}
