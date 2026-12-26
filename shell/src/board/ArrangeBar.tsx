import { useEffect, useRef, type ReactNode } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { CheckIcon, PlusIcon } from '../components/icons.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import { Segmented } from '../parts/Segmented.tsx';
import { hasPinnedWidget, parseWidgetRef, type PinnedEntry } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { withFolderTiles, withTile } from './folders.ts';
import { closeGaps } from './stack.ts';
import type { Here } from './use-here.ts';

interface ArrangeBarProps {
  here: Pick<Here, 'board' | 'look' | 'online' | 'pages' | 'narrow' | 'listed' | 'inColumn' | 'folder' | 'name' | 'arrangement' | 'titleOf'>;
}

/** What arrange mode is, Close gaps and Done; for the page, the tray of the widgets that are not on it. */
export function ArrangeBar({ here }: ArrangeBarProps) {
  const { board, online, pages, narrow, inColumn, folder, name, arrangement } = here;
  const { layout, ofPage, followBoard } = arrangement;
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
        {!inColumn && <CloseGaps layout={folder ? folder.subTiles : layout} onClose={(next, said) => arrangement.change(folder ? withFolderTiles(layout, folder.folder, next) : next, said)} />}
        <button type="button" className="button button-primary" onClick={arrangement.stop}>
          <CheckIcon size={13} />
          {t('Done')}
        </button>
      </div>
      {/* On a narrow screen only the row above stays in view (board.css). */}
      {inColumn && (choice || follow || dayOrderEnds) && (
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
  if (arrangement.ofPage) return t("Each visitor sees the tiles they may see, in this order; the others are taken out and the rest moves up. Who sees what stays in each tile's share dialog.");
  if (listed) return t('The arrows move a tile up or down. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.');
  if (inColumn) return t('The arrows move a tile up or down. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.');
  if (folder) return t('Drag a tile to move it, its corner to resize it.');
  return (
    <>
      <span className="arrange-hint-pointer">
        {t('Drag a tile to move it, its corner to resize it. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.')}
      </span>
      {/* On a touch screen (board.css): a swipe scrolls, so a tile is held first. */}
      <span className="arrange-hint-touch">{t('Hold a tile a moment, then drag it to move it; drag its corner to resize it.')}</span>
      {/* A look may have the day over the first tiles; arranging shows them where they are. */}
      {look.dayColumns !== undefined && <> {t('In this look the day stands at the top left. What it covers moves down.')}</>}
    </>
  );
}

/** Every tile up as far as it goes, in its columns and at its size (closeGaps, as on the page). */
function CloseGaps({ layout, onClose }: { layout: PinnedEntry[]; onClose: (layout: PinnedEntry[], said: string) => void }) {
  const closed = closeGaps(layout);
  const moving = closed.filter((entry, index) => entry !== layout[index]).length;
  return (
    <button
      type="button"
      className="button arrange-close-gaps"
      disabled={moving === 0}
      title={moving === 0 ? t('There is no gap to close') : t('Moves every tile up as far as it goes; columns and sizes stay as they are')}
      onClick={() => onClose(closed, t('{n} tile moved up.|{n} tiles moved up.', { n: moving }))}
    >
      {t('Close gaps')}
    </button>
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
