import { useEffect, useRef } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { CheckIcon, PlusIcon } from '../components/icons.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import type { BoardResponse } from '../server/index.ts';
import { closeGaps, hasPinnedWidget, parseWidgetRef, type PinnedEntry } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';

/** What is being arranged: the board, or the page's own arrangement. */
export type ArrangeTarget = 'board' | 'page';

interface ArrangeBarProps {
  board: BoardResponse;
  layout: PinnedEntry[];
  /** The name of the folder being arranged; null on the board and the page. */
  folderName?: string | null;
  /** The workspace takes the arrangement now, also by waking for it (canReach). */
  online: boolean;
  /** The arrangement sent last waits for the workspace's wake. */
  waiting?: boolean;
  announcement: string;
  /** Puts a widget on the page, from the tray. */
  onAdd: (name: string) => void;
  onDone: () => void;
  target: ArrangeTarget;
  /** Switches between the board and the page; absent where there is no page to arrange. */
  onTarget?: (target: ArrangeTarget) => void;
  /** The widgets that can be on the page: the user's own with an audience that reaches it. */
  pageWidgets?: string[];
  /** The page has its own arrangement: go back to the board's order. */
  onFollowBoard?: () => void;
  /** Takes the layout being arranged with its gaps closed, as every other change of it. */
  onCloseGaps: (layout: PinnedEntry[], said: string) => void;
  /** A narrow screen: the column's order is arranged, and nothing of the grid (no gaps to close). */
  narrow?: boolean;
  /** The look shows the board as a list (looks.ts, `list`), whose order is the same column's. */
  list?: boolean;
  /** On a narrow screen, the board stood in today's order when arranging began: the note says that today's order ends. */
  dayOrderEnds?: boolean;
  /** The look shows the day over the first tiles (looks.ts, `dayColumns`); arranging shows them where they are. */
  dayCovers?: boolean;
}

/** What arrange mode is, Close gaps and Done; for the page, the tray of the widgets that are not on it. */
export function ArrangeBar({ board, layout, folderName = null, online, waiting = false, announcement, onAdd, onDone, target, onTarget, pageWidgets = [], onFollowBoard, onCloseGaps, narrow = false, list = false, dayOrderEnds = false, dayCovers = false }: ArrangeBarProps) {
  const onPage = target === 'page';
  // The height of what stays in view, for what the keyboard's focus scrolls to (board.css): the whole
  // bar under the board's own, or on a narrow screen its first row, which holds Done.
  const section = useRef<HTMLElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = narrow ? head.current : section.current;
    const root = document.documentElement;
    if (!el) return;
    const observer = new ResizeObserver(() => root.style.setProperty('--arrange-bar', `${el.getBoundingClientRect().height}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--arrange-bar');
    };
  }, [narrow]);
  // Every tile up as far as it goes, in its columns and at its size (closeGaps, as on the page).
  const closed = closeGaps(layout);
  const moving = closed.filter((entry, index) => entry !== layout[index]).length;
  const off = !onPage
    ? []
    : Object.entries(board.widgets)
        .filter(([name]) => !parseWidgetRef(name) && !hasPinnedWidget(layout, name) && pageWidgets.includes(name))
        .sort(([, a], [, b]) => shownTitle(a.manifest).localeCompare(shownTitle(b.manifest)));
  const what = onPage ? t('Arranging the page') : folderName ? t('Arranging the folder “{folder}”', { folder: folderName }) : t('Arranging the board');
  const choice = onTarget && !folderName && (
    <div className="segmented arrange-switch" role="radiogroup" aria-label={t('What to arrange')}>
      {(['board', 'page'] as const).map((value) => (
        <label key={value}>
          <input type="radio" name="arrange-target" checked={target === value} onChange={() => onTarget(value)} />
          <span>{value === 'board' ? t('Board') : t('Page')}</span>
        </label>
      ))}
    </div>
  );
  const how = onPage ? (
    t("Each visitor sees the tiles they may see, in this order; the others are taken out and the rest moves up. Who sees what stays in each tile's share dialog.")
  ) : narrow ? (
    list
      ? t('The arrows move a tile up or down. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.')
      : t('The arrows move a tile up or down. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.')
  ) : folderName ? (
    t('Drag a tile to move it, its corner to resize it.')
  ) : (
    <>
      <span className="arrange-hint-pointer">
        {t('Drag a tile to move it, its corner to resize it. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.')}
      </span>
      {/* On a touch screen (board.css): a swipe scrolls, so a tile is held first. */}
      <span className="arrange-hint-touch">{t('Hold a tile a moment, then drag it to move it; drag its corner to resize it.')}</span>
      {dayCovers && <> {t('In this look the day stands at the top left. What it covers moves down.')}</>}
    </>
  );
  const follow = onPage && onFollowBoard && (
    <button type="button" className="button" onClick={onFollowBoard} title={t("The page shows your board's order again")}>
      {t("Use the board's order")}
    </button>
  );
  return (
    <section className="arrange-bar" ref={section} data-narrow={narrow ? '' : undefined} aria-label={onPage ? t('Arranging the page') : t('Arranging the board')}>
      <div className="arrange-head" ref={head}>
        {!narrow && choice}
        <div className="arrange-lead">
          <WithHint about={what} hint={how}>
            <strong>{what}</strong>
          </WithHint>
        </div>
        {!narrow && follow}
        {!narrow && (
          <button
            type="button"
            className="button arrange-close-gaps"
            disabled={moving === 0}
            title={moving === 0 ? t('There is no gap to close') : t('Moves every tile up as far as it goes; columns and sizes stay as they are')}
            onClick={() => onCloseGaps(closed, t('{n} tile moved up.|{n} tiles moved up.', { n: moving }))}
          >
            {t('Close gaps')}
          </button>
        )}
        <button type="button" className="button button-primary" onClick={onDone}>
          <CheckIcon size={13} />
          {t('Done')}
        </button>
      </div>
      {/* On a narrow screen only the row above stays in view (board.css). */}
      {narrow && (choice || follow || dayOrderEnds) && (
        <div className="arrange-how">
          {choice}
          {dayOrderEnds && <p>{t('You are changing your own order; today’s order ends.')}</p>}
          {follow}
        </div>
      )}
      {!online && (
        <p className="arrange-offline" role="status">
          {t('Your AI is offline: changes wait here and are not saved until it is back.')}
        </p>
      )}
      {online && waiting && <WaitingForWorkspace />}
      {onPage && (
        <div className="arrange-tray" aria-label={t('Tiles not on the page')}>
          <span className="arrange-tray-label">{t('Not on the page')}</span>
          {off.length === 0 ? (
            <span className="arrange-tray-empty">{pageWidgets.length === 0 ? t('None of your tiles is shared yet.') : t('Every shared tile is on the page.')}</span>
          ) : (
            <ul className="arrange-tray-list">
              {off.map(([name, info]) => (
                <li key={name}>
                  <button type="button" className="button button-small arrange-put" onClick={() => onAdd(name)} aria-label={t('Put {title} on the page', { title: shownTitle(info.manifest) })}>
                    <PlusIcon size={12} />
                    {shownTitle(info.manifest)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}
