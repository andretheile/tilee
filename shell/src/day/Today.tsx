// Today: the board's first row, a part that looks like a tile and is no tile (not in `pinned`, no menu, nothing to
// move). It holds the entries placed in Now first, then the lines the tiles on the board say (`board.setNow`; someone
// else's tile named with its owner) whose window is open, the soonest to end first; what a line says is overdue, and
// then what it says is due today (`due`), comes before both. At rest one row of them, at most one per tile; "Show all
// ({n})" shows every line of every tile in place, "Show less" goes back. With nothing to say it is a low bar, and on a
// board without a tile it is not there. Above the lines, the assistant's note when it wrote one, outside the count of
// one row. A line hidden or finished can be brought back for some seconds ("Undo", today.ts).

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { dayOf } from '../calendar.ts';
import { CalendarLeaf } from '../components/CalendarLeaf.tsx';
import { CloseIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { cameByKey, focusByPage } from '../focus.ts';
import { dayText, useNarrow, useNowUntil, useToday } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { useLook } from '../look/index.ts';
import { lookFonts } from '../looks/fonts.ts';
import { openFromToday } from '../sheet.ts';
import type { BoardResponse } from '../server/index.ts';
import { GRID_COLUMNS, GRID_ROW_HEIGHT, type ThemeStyle, type ThemeTokens } from '../shared/index.ts';
import { shownTitle, tileNameOutside } from '../tile/index.ts';
import { linesOf, timesOf, type LinesNow } from './today-lines.ts';
import { TodayLineItem } from './TodayLine.tsx';
import { useTodayNow, type Today, type TodayHidden } from './today.ts';

/** Today's columns of lines on a desk by the window's width; a phone (useNarrow) has one. */
const TODAY_FOUR = '(min-width: 1100px)';
const TODAY_THREE = '(min-width: 840px)';
/** How many lines Today shows at rest on a phone, one under the other. */
const TODAY_PHONE_LINES = 3;
/** A note of up to this many characters is short enough for a headline in a look that has it as one. */
const HEADLINE_MAX = 80;
/** Within this long after midnight an open page asks for Today anew. */
const TODAY_ANEW_MS = 60_000;

/** Where the board has Today stand, and what it knows of its tiles. */
export interface TodayPlace {
  /** The board as it shows here. */
  board: BoardResponse;
  tokens: ThemeTokens;
  /** A tile's title, or the name it has on the board. */
  titleOf: (tile: string) => string;
  /** The line about whose order the tiles stand in; null where it stands elsewhere. */
  arranged: ReactNode;
  /** It is the grid's first tile (the look's `dayColumns`): how wide, where it stands, and whom it tells how many rows its words need. */
  grid: { columns: number; style: CSSProperties; onRows: (rows: number) => void } | null;
  /** The tiles that stand open beside a list: at rest only what is due and no open tile shows. */
  open: ReadonlySet<string> | null;
}

function subscribeMedia(onChange: () => void): () => void {
  const lists = [TODAY_FOUR, TODAY_THREE].map((query) => window.matchMedia(query));
  for (const list of lists) list.addEventListener('change', onChange);
  return () => {
    for (const list of lists) list.removeEventListener('change', onChange);
  };
}

/**
 * How many lines Today shows at rest: one row of columns on a desk, three on a phone; two rows of two
 * where it is a tile of some of the grid's `columns` (null: as wide as the board) or stands beside a
 * calendar's leaf; one under the other in a tile of four columns or fewer.
 */
function useTodayRoom(columns: number | null, calendar: boolean): { columns: number; lines: number } {
  const narrow = useNarrow();
  const wide = useSyncExternalStore(subscribeMedia, () => (window.matchMedia(TODAY_FOUR).matches ? 4 : window.matchMedia(TODAY_THREE).matches ? 3 : 2));
  if (narrow) return { columns: 1, lines: TODAY_PHONE_LINES };
  const part = columns ?? GRID_COLUMNS;
  if (part < GRID_COLUMNS || calendar) return { columns: part > 4 ? 2 : 1, lines: 4 };
  return { columns: wide, lines: wide };
}

/**
 * Tells `onRows` how many rows of the grid the words in `part` need: when the board is drawn first and
 * the look's font is there, when the grid gets another width, when the person shows all lines or fewer,
 * and when the page goes out of sight or comes back. Not when the words change by themselves: no tile
 * moves while someone looks at the board, and what no longer fits scrolls until then.
 */
function useRowsNeeded(part: RefObject<HTMLElement | null>, style: ThemeStyle, all: boolean, onRows: ((rows: number) => void) | undefined): void {
  useLayoutEffect(() => {
    const el = part.current;
    const grid = el?.parentElement;
    if (!el || !grid || !onRows) return;
    let width = 0;
    const measure = () => {
      const { gridAutoRows, rowGap } = getComputedStyle(grid);
      const row = parseFloat(gridAutoRows) || GRID_ROW_HEIGHT;
      const gap = parseFloat(rowGap) || 0;
      width = grid.clientWidth;
      const { height, alignSelf } = el.style;
      Object.assign(el.style, { height: 'auto', alignSelf: 'start' });
      const needed = el.offsetHeight;
      Object.assign(el.style, { height, alignSelf });
      onRows(Math.ceil((needed + gap) / (row + gap)));
    };
    measure();
    let there = true;
    void lookFonts(style).then(() => there && measure());
    const watch = new ResizeObserver(() => grid.clientWidth !== width && measure());
    watch.observe(grid);
    document.addEventListener('visibilitychange', measure);
    return () => {
      there = false;
      watch.disconnect();
      document.removeEventListener('visibilitychange', measure);
    };
  }, [part, style, all, onRows]);
}

/** What Today says now, as the board, the person's last presses and the time have it. */
function useLinesNow(today: Today, board: BoardResponse): LinesNow {
  const { hidden, done } = useTodayNow(today);
  const day = useToday();
  const now = useNowUntil(timesOf(board, done, hidden));
  const lines = linesOf(board, done, hidden, now, dayOf(day));
  // A midnight passed: until when "Tomorrow" would put a line off is the hub's to say anew, once, and not of every open page at the same moment.
  const { passed } = lines;
  useEffect(() => {
    if (!passed) return;
    const timer = window.setTimeout(() => today.anew(), Math.random() * TODAY_ANEW_MS);
    return () => window.clearTimeout(timer);
  }, [passed, today]);
  return lines;
}

/** Brings the line hidden last back, and the focus to it: the press that hid it was on it. */
function useUndoHide(today: Today, part: RefObject<HTMLElement | null>): () => void {
  const { hidden } = useTodayNow(today);
  const [back, setBack] = useState<TodayHidden | null>(null);
  useEffect(() => {
    if (!back || hidden) return;
    setBack(null);
    const line =
      back.kind === 'note' ? '[data-now-note]' : `[${back.kind === 'placed' ? 'data-now-line' : 'data-now-said'}="${CSS.escape(back.widget)}"]`;
    const control = part.current?.querySelector<HTMLElement>(`${line} button`) ?? part.current?.querySelector<HTMLElement>('.today-more');
    if (control) focusByPage(control, { preventScroll: true });
  }, [back, hidden, part]);
  return () => {
    setBack(hidden);
    today.undoHide();
  };
}

/** Someone else's tile is named with whose it is: "Birthdays, shared by Alex". */
function nameOf({ board, titleOf }: TodayPlace, tile: string): string {
  const info = board.widgets[tile];
  const owner = info?.shared?.owner;
  return tileNameOutside(board, tile, owner ? t('{title}, shared by {name}', { title: shownTitle(info.manifest), name: owner.name }) : titleOf(tile));
}

export function TodayPart({ today, place }: { today: Today; place: TodayPlace }) {
  const { board, tokens, arranged, grid, open: openTiles } = place;
  // The look's `today` (looks.ts): without a tile's card, the note is the board's headline, and `arranged` shares its foot with "Show all".
  const { today: headline, calendar = false } = useLook(tokens);
  const [all, setAll] = useState(false);
  const room = useTodayRoom(grid?.columns ?? null, calendar);
  const heading = useId();
  const { hidden, error } = useTodayNow(today);
  const { note, every, first } = useLinesNow(today, board);
  // At rest as many as one row holds; beside a list only what is due and no open tile shows already.
  const atRest = (openTiles ? first.filter((line) => line.rank < 2 && !openTiles.has(line.widget)) : first).slice(0, room.lines);
  const more = every.length > atRest.length;
  const shown = all && more ? every : atRest;
  const part = useRef<HTMLElement>(null);
  useRowsNeeded(part, tokens.style, all, grid?.onRows);
  const undo = useUndoHide(today, part);

  const nothing = every.length === 0 && !note;
  // A board without a tile has no day to show yet: Today comes with the first one. What was just hidden can still be brought back.
  if (nothing && board.board.pinned.length === 0 && !hidden && error === null) return null;
  const showAll = more && (
    <button type="button" className="link-button today-more" aria-expanded={all} onClick={() => setAll((was) => !was)}>
      {all ? t('Show less') : t('Show all ({n})', { n: every.length })}
    </button>
  );
  return (
    <section
      ref={part}
      className={headline ? 'today today-open' : 'tile today'}
      aria-labelledby={heading}
      data-empty={nothing ? '' : undefined}
      // Lines are left out: "Show all" shows them, and with them what puts a line away where there is no pointer.
      data-rest={more && !all ? '' : undefined}
      data-in-grid={grid ? '' : undefined}
      data-columns={room.columns}
      style={grid?.style}
      // At the keyboard "Undo" is some steps of Tab away: it waits while the focus is in Today.
      onFocus={() => cameByKey() && today.hold(true)}
      onBlur={() => today.hold(false)}
    >
      <TodayHead id={heading} headline={headline} calendar={calendar} note={note !== null} nothing={nothing} />
      {(shown.length > 0 || note) && (
        <ul className="today-lines" style={{ '--today-columns': room.columns } as CSSProperties}>
          {note && <TodayNote text={note.text} onDismiss={() => today.hide({ kind: 'note', at: note.at })} />}
          {shown.map((line) => (
            <TodayLineItem key={line.key} line={line} name={nameOf(place, line.widget)} today={today} onOpen={() => openFromToday(board.board.pinned, line.widget)} />
          ))}
        </ul>
      )}
      <TodayUndo today={today} onUndo={undo} />
      {headline
        ? (showAll || arranged) && (
            <div className="today-foot">
              {showAll}
              {arranged}
            </div>
          )
        : showAll}
    </section>
  );
}

interface TodayHeadProps {
  id: string;
  headline: ReturnType<typeof useLook>['today'];
  calendar: boolean;
  /** The assistant's note stands under it. */
  note: boolean;
  nothing: boolean;
}

/**
 * The part's title: a tile's bar; or, in a look with a headline, in sight only as `titled`, else the date is the
 * headline where there is no note, or a calendar's leaf says it over the lines (`calendar`).
 */
function TodayHead({ id, headline, calendar, note, nothing }: TodayHeadProps) {
  const day = useToday();
  if (!headline) {
    return (
      <div className="tile-bar today-bar">
        <h2 id={id} className="tile-title today-title">
          {t('Today')}
        </h2>
        {nothing && <span className="today-quiet">{t('Nothing for today')}</span>}
      </div>
    );
  }
  return (
    <>
      <h2 id={id} className={headline === 'titled' ? 'today-name' : 'sr-only'}>
        {t('Today')}
      </h2>
      {calendar && <CalendarLeaf day={day} />}
      {!note && headline === 'headline' && !calendar && <p className="today-headline">{dayText(day)}</p>}
      {nothing && <p className="today-quiet">{t('Nothing for today')}</p>}
    </>
  );
}

/**
 * The assistant's note at the top of Today: one line of its own that belongs to no tile, across the
 * row, named as the assistant's; plain text, nothing to open. Hidden, it is gone (the hub's DELETE).
 */
function TodayNote({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <li className="today-line today-note" data-now-note="" data-long={text.length > HEADLINE_MAX ? '' : undefined}>
      <div className="today-line-open">
        <span className="today-line-name">
          <span className="today-line-title">{t('From the assistant')}</span>
        </span>
        <span className="today-line-text">{text}</span>
      </div>
      <span className="today-line-away">
        <button type="button" className="today-line-dismiss" aria-label={t("Hide the assistant's note")} title={t('Hide')} onClick={onDismiss}>
          <CloseIcon size={12} />
        </button>
      </span>
    </li>
  );
}

/** What just became of a line, with "Undo"; always there, so that a screen reader hears what comes into it. */
function TodayUndo({ today, onUndo }: { today: Today; onUndo: () => void }) {
  const { hidden, error } = useTodayNow(today);
  return (
    <p className="today-undo" role="status" data-shown={hidden || error ? '' : undefined}>
      {!hidden && error !== null && <span>{errorSentence(error)}</span>}
      {hidden && (
        <>
          <span>{hidden.kind === 'later' ? t('Back tomorrow. Nothing changes in the tile.') : t('Hidden from Today.')}</span>
          <button type="button" className="link-button" onClick={onUndo} onPointerEnter={() => today.hold(true)} onPointerLeave={() => today.hold(false)}>
            {t('Undo')}
          </button>
        </>
      )}
    </p>
  );
}
