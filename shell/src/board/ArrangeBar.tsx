import { useEffect, useRef, type ReactNode } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { CheckIcon, PlusIcon, UndoIcon } from '../parts/icons.tsx';
import { useUndoShortcut } from '../parts/shortcut.ts';
import { WaitingForWorkspace } from '../parts/Waking.tsx';
import { t } from '../i18n/index.ts';
import { Segmented } from '../parts/Segmented.tsx';
import { hasPinnedWidget, parseWidgetRef } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { withTile } from './folders.ts';
import type { Here } from './use-here.ts';

interface ArrangeBarProps {
  here: Pick<Here, 'board' | 'look' | 'online' | 'pages' | 'narrow' | 'listed' | 'inColumn' | 'folder' | 'name' | 'arrangement' | 'titleOf'>;
}

/** What arrange mode is, Undo and Done; for the page, the tray of the widgets that are not on it. */
export function ArrangeBar({ here }: ArrangeBarProps) {
  const { board, online, pages, narrow, inColumn, folder, name, arrangement } = here;
  const { ofPage, followBoard, undo } = arrangement;
  useUndoShortcut(undo !== undefined, () => undo?.());
  const { section, head } = useHeightInView(inColumn);
  const what = ofPage ? t('Arranging the page') : name ? t('Arranging the folder “{folder}”', { folder: name }) : t('Arranging the board');
  // The column stood in today's order: arranging shows the person's own, and a change ends today's.
  const dayOrderEnds = inColumn && !folder && !ofPage && board.arranged !== undefined;
  const choice = pages && !narrow && !name && (
    <Segmented
      label={t('What to arrange')}
      className="arrange-switch"
      value={arrangement.target}
      choices={[
        { value: 'board', label: t('Board') },
        { value: 'page', label: t('Page') },
      ]}
      onChoose={arrangement.switchTo}
    />
  );
  const follow = ofPage && followBoard && (
    <button type="button" className="button" onClick={followBoard} title={t("The page shows your board's order again")}>
      {t("Use the board's order")}
    </button>
  );
  return (
    <section className="arrange-bar" ref={section} data-narrow={inColumn ? '' : undefined} aria-label={ofPage ? t('Arranging the page') : t('Arranging the board')}>
      <div className="arrange-head" ref={head}>
        {!inColumn && choice}
        <div className="arrange-lead">
          <WithHint about={what} hint={howTo(here)}>
            <strong>{what}</strong>
          </WithHint>
        </div>
        {!inColumn && follow}
        {/* It keeps the focus when there is nothing more to undo. */}
        <button type="button" className="button arrange-undo" aria-disabled={undo === undefined} aria-label={t('Undo')} title={undo ? t('Undo the last change') : t('There is no change to undo')} onClick={undo}>
          <UndoIcon size={14} />
          <span className="arrange-undo-word">{t('Undo')}</span>
        </button>
        <button type="button" className="button button-primary" onClick={arrangement.stop}>
          <CheckIcon size={13} />
          {t('Done')}
        </button>
      </div>
      {/* On a narrow screen only the row above stays in view (board.css). */}
      {inColumn && (choice || follow || dayOrderEnds) && (
        <div className="arrange-how">
          {choice}
          {dayOrderEnds && <p>{t('You are changing your own order, so today’s order ends.')}</p>}
          {follow}
        </div>
      )}
      {!online && (
        <p className="arrange-offline" role="status">
          {t('Your AI is offline. Your changes are kept here and saved when it is back.')}
        </p>
      )}
      {online && arrangement.waits && <WaitingForWorkspace />}
      {ofPage && <PageTray here={here} />}
      <p className="sr-only" aria-live="polite">
        {arrangement.said}
      </p>
    </section>
  );
}

/**
 * Tells the page the height of what stays in view, for what the keyboard's focus scrolls to (board.css): the whole
 * bar under the board's own, or on a narrow screen its first row, which holds Done.
 */
function useHeightInView(narrow: boolean) {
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
  return { section, head };
}

/** How the tiles are arranged here, in the bar's hint. */
function howTo({ look, listed, inColumn, folder, arrangement }: ArrangeBarProps['here']): ReactNode {
  if (arrangement.ofPage) return t("Each visitor sees the tiles they may see, in this order. The others are left out and the rest moves up. You decide who sees what in each tile’s share dialog.");
  if (listed) return t('Hold a tile and drag it, or move it up and down with its arrows. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.');
  if (inColumn) return t('Hold a tile and drag it, or move it up and down with its arrows. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.');
  if (folder) return t('Drag a tile to move it, its corner to resize it.');
  return (
    <>
      <span className="arrange-hint-pointer">
        {t('Drag a tile to move it, its corner to resize it. Two tiles of the same size change places. Otherwise the others make room and close up again. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.')}
      </span>
      {/* On a touch screen (board.css): a swipe scrolls, so a tile is held first. */}
      <span className="arrange-hint-touch">{t('Hold a tile for a moment, then drag it to move it. Drag its corner to resize it. Two tiles of the same size change places. Otherwise the others make room and close up again.')}</span>
      {/* A look may have the day over the first tiles; arranging shows them where they are. */}
      {look.dayColumns !== undefined && <> {t('In this look, today is the large tile at the top left. The tiles under it move down.')}</>}
    </>
  );
}

/** The person's own tiles that can be on the page, as their audience reaches it, and are not. */
function PageTray({ here: { board, titleOf, arrangement } }: ArrangeBarProps) {
  const { layout, change } = arrangement;
  const shared = arrangement.pageTiles();
  const add = (tile: string) => change(withTile(layout, tile, board.widgets[tile]?.manifest.size), t('{title} is on the page.', { title: titleOf(tile) }));
  const off = Object.entries(board.widgets)
    .filter(([name]) => !parseWidgetRef(name) && !hasPinnedWidget(layout, name) && shared.includes(name))
    .sort(([, a], [, b]) => shownTitle(a.manifest).localeCompare(shownTitle(b.manifest)));
  return (
    <div className="arrange-tray" aria-label={t('Tiles not on the page')}>
      <span className="arrange-tray-label">{t('Not on the page')}</span>
      {off.length === 0 ? (
        <span className="arrange-tray-empty">{shared.length === 0 ? t('None of your tiles is shared yet.') : t('Every shared tile is on the page.')}</span>
      ) : (
        <ul className="arrange-tray-list">
          {off.map(([name, info]) => (
            <li key={name}>
              <button type="button" className="button button-small arrange-put" onClick={() => add(name)} aria-label={t('Put {title} on the page', { title: shownTitle(info.manifest) })}>
                <PlusIcon size={12} />
                {shownTitle(info.manifest)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
