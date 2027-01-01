// One line of Today, with what can be done with it.

import { useCallback, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ChevronIcon, ClockIcon, CloseIcon, MoreIcon } from '../parts/icons.tsx';
import { focusByPage } from '../parts/focus.ts';
import { t } from '../i18n/index.ts';
import { TileMenuPopover, type TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import type { TodayLine } from './today-lines.ts';
import type { Today } from './today.ts';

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
 * two. A tile's further lines stand under its first without the name (day.css), and the two beside the text, as signs. A line finished here keeps its place, ticked and struck through, with "Undo", until
 * today.finish lets it go.
 */
export function TodayLineItem({ line, name, today, onOpen }: { line: TodayLine; name: string; today: Today; onOpen: () => void }) {
  const noHover = useNoHover();
  const tick = useRef<HTMLButtonElement>(null);
  const { said, finished, tomorrow } = line;
  const done = finished === 'sending' || finished === 'done';
  const why = [line.text, line.by].filter(Boolean).join(', ');
  const hide = () => today.hide(said ? { kind: 'line', widget: line.widget, text: line.text } : { kind: 'placed', widget: line.widget });
  const later = () => tomorrow !== null && today.hide({ kind: 'later', widget: line.widget, text: line.text, until: tomorrow });
  const undo = () => {
    // "Undo" goes with the press: the focus stays on the line.
    if (tick.current) focusByPage(tick.current, { preventScroll: true });
    if (said) void today.unfinish(said);
  };
  return (
    <div className="today-line" data-finished={done ? '' : undefined} data-overdue={line.rank === 0 && !done ? '' : undefined} {...(said ? { 'data-now-said': line.widget } : { 'data-now-line': line.widget })}>
      {said && (said.tick || finished) && (
        <button
          ref={tick}
          type="button"
          role="checkbox"
          aria-checked={done}
          className="today-tick"
          aria-label={t('Done: {text}', { text: line.text })}
          title={done ? undefined : t('Done#step')}
          onClick={() => (done ? undo() : void today.finish(said))}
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
            onPointerEnter={() => today.hold(true)}
            onPointerLeave={() => today.hold(false)}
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
              <ClockIcon size={14} />
              <span>{t('Tomorrow')}</span>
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
    </div>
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
