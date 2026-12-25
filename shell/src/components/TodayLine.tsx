import { useCallback, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { NowLine } from '../shared/index.ts';
import type { BoardClient } from '../client.ts';
import { focusByPage } from '../focus.ts';
import { t } from '../i18n/index.ts';
import type { TodayDone } from '../today.ts';
import { CheckIcon, ChevronIcon, ClockIcon, CloseIcon, MoreIcon } from './icons.tsx';
import { TileMenuPopover, type TileMenuEntry } from './PushAddress.tsx';

/** One line of Today: where it comes from and what it says, as shown. */
export interface TodayLine {
  key: string;
  widget: string;
  text: string;
  /** Who placed it, when it was placed by someone other than the person. */
  by: string | null;
  /** A line the tile said itself; a placed entry has none. */
  said: NowLine | null;
  /** The person finished it a moment ago: it stays, struck through, while it can be undone. */
  finished: TodayDone['state'] | null;
  /** It can be taken back now. */
  undo: boolean;
  /** Until when "Tomorrow" puts it off; null where nothing of it is left to show then. */
  tomorrow: string | null;
  /** Overdue 0, due today 1, else 2 (dueRank). */
  rank: 0 | 1 | 2;
}

const NO_HOVER = '(hover: none)';

function subscribeHover(onChange: () => void): () => void {
  const media = window.matchMedia(NO_HOVER);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** Whether nothing can be shown under a pointer here: a phone, a tablet. */
const useNoHover = (): boolean => useSyncExternalStore(subscribeHover, () => window.matchMedia(NO_HOVER).matches);

/** What "Tomorrow" does and what it does not: the tile keeps its day. */
const tomorrowHint = () => t('Hides this line until tomorrow. Nothing changes in the tile.');

/**
 * A line of Today: a round tick where the tile says how the line is done and the person may change
 * the tile; the tile's name over the text, a press on which opens the tile; and at its end what puts
 * the line away, "Tomorrow" and "Hide": under the pointer or the focus, on the row of the name, so
 * that no text moves for them; on a screen without hover always there, behind one "⋯" when there are
 * two. A line finished here keeps its place, ticked and struck through, with "Undo", until
 * client.finishInToday lets it go.
 */
export function TodayLineItem({ line, name, client, onOpen }: { line: TodayLine; name: string; client: BoardClient; onOpen: () => void }) {
  const noHover = useNoHover();
  const tick = useRef<HTMLButtonElement>(null);
  const { said, finished, tomorrow } = line;
  const done = finished === 'sending' || finished === 'done';
  const why = [line.text, line.by].filter(Boolean).join(', ');
  const hide = () => client.hideInToday(said ? { kind: 'line', widget: line.widget, text: line.text } : { kind: 'placed', widget: line.widget });
  const later = () => tomorrow !== null && client.hideInToday({ kind: 'later', widget: line.widget, text: line.text, until: tomorrow });
  const undo = () => {
    // "Undo" goes with the press: the focus stays on the line.
    if (tick.current) focusByPage(tick.current, { preventScroll: true });
    if (said) void client.unfinishInToday(said);
  };
  return (
    <li className="today-line" data-finished={done ? '' : undefined} data-overdue={line.rank === 0 && !done ? '' : undefined} {...(said ? { 'data-now-said': line.widget } : { 'data-now-line': line.widget })}>
      {said && (said.tick || finished) && (
        <button
          ref={tick}
          type="button"
          role="checkbox"
          aria-checked={done}
          className="today-tick"
          aria-label={t('Done: {text}', { text: line.text })}
          title={done ? undefined : t('Done#step')}
          onClick={() => (done ? undo() : void client.finishInToday(said))}
        >
          <span className="today-tick-ring">{done && <CheckIcon size={12} />}</span>
        </button>
      )}
      <button
        type="button"
        className="today-line-open"
        aria-label={why ? t('Open {title}: {reason}', { title: name, reason: why }) : t('Open {title}', { title: name })}
        onClick={onOpen}
      >
        <span className="today-line-name">
          <span className="today-line-title">{name}</span>
          {line.by && <span className="today-line-by">{line.by}</span>}
          {/* That a press opens the tile. */}
          <ChevronIcon size={12} />
        </span>
        {line.text && <span className="today-line-text">{line.text}</span>}
      </button>
      {done ? (
        line.undo && (
          <button
            type="button"
            className="link-button today-line-undo"
            onClick={undo}
            onPointerEnter={() => client.holdToday(true)}
            onPointerLeave={() => client.holdToday(false)}
          >
            {t('Undo')}
          </button>
        )
      ) : noHover && tomorrow !== null ? (
        <LineMenu
          name={name}
          entries={[
            { key: 'tomorrow', label: t('Tomorrow'), icon: <ClockIcon size={14} />, run: later },
            { key: 'hide', label: t('Hide'), icon: <CloseIcon size={14} />, run: hide },
          ]}
        />
      ) : (
        <span className="today-line-away">
          {tomorrow !== null && (
            <button type="button" className="link-button today-line-later" aria-label={t('Tomorrow: {text}', { text: line.text })} title={tomorrowHint()} onClick={later}>
              {t('Tomorrow')}
            </button>
          )}
          <button
            type="button"
            className="today-line-dismiss"
            aria-label={said ? t('Hide this line of {title}', { title: name }) : t('Hide {title} from Today', { title: name })}
            title={t('Hide')}
            onClick={hide}
          >
            <CloseIcon size={12} />
          </button>
        </span>
      )}
    </li>
  );
}

/** "Tomorrow" and "Hide" behind one button, where both have no room beside the text. */
function LineMenu({ name, entries }: { name: string; entries: readonly TileMenuEntry[] }) {
  const [at, setAt] = useState<{ top: number; above: number; right: number } | null>(null);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  const escape = useCallback(() => (setAt(null), button.current?.focus()), []);
  const toggle = () => {
    if (at) return close();
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt({ top: rect.bottom + 6, above: rect.top, right: Math.max(8, window.innerWidth - rect.right) });
  };
  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        className="today-line-dismiss today-line-more"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={t('More for this line of {title}', { title: name })}
        title={t('More')}
        onClick={toggle}
      >
        <MoreIcon size={14} />
      </button>
      {at &&
        createPortal(
          <TileMenuPopover ref={menu} at={at} title={name} onClose={close} onEscape={escape} button={`#${CSS.escape(id)}`} notes={[tomorrowHint()]} published={null} groups={[entries]} />,
          document.body,
        )}
    </>
  );
}
