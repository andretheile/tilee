// The list behind the bell: a popover under it on a wide screen, the whole screen on a phone.
//
// Whatever is new and every problem can be put away, one by one or all at once ("Clear all"): a problem stays away until
// it happens again, and its tile's own mark stays. What waits for an answer and the administrator's entries stay until
// they are answered. The hub keeps what was put away, the page's own problems too, so that it holds on every device.

import { useCallback, useEffect, useId, useRef } from 'react';
import { useAction } from '../action.ts';
import { BackIcon, SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import type { NoticeGroup } from '../server/index.ts';
import { GROUPS, type Entry } from './notice-entries.ts';
import { NoticeItem } from './NoticeItem.tsx';
import { clearNotices, seeNotices } from './notices.ts';

const GROUP_TITLES: Record<NoticeGroup, () => string> = {
  waiting: () => t('Waiting for you'),
  problems: () => t('Problems'),
  new: () => t('New'),
  admin: () => t('For the administrator'),
};

/** How long something new is in view before it counts as seen. */
const SEEN_AFTER_MS = 1000;

/** `onClose(back)`: whether the focus goes back to the bell. */
export function NoticesPanel({ entries, isLoaded, now, onClose }: { entries: readonly Entry[]; isLoaded: boolean; now: number; onClose: (back: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const seen = useSeen(ref);
  const { busy, error, run } = useAction();
  useClosing(ref, onClose);
  // What the panel shows that can go: an entry that came meanwhile is not cleared unseen.
  const canGo = entries.filter(({ putAway }) => putAway !== null).map(({ key }) => key);
  const groups = GROUPS.map((group) => ({ group, shown: entries.filter((entry) => entry.group === group) })).filter(({ shown }) => shown.length > 0);
  return (
    <div className="notices-panel" role="dialog" aria-labelledby={titleId} tabIndex={-1} ref={ref} data-testid="notices-panel">
      <header className="notices-head">
        <button type="button" className="notices-back" aria-label={t('Back')} onClick={() => onClose(true)}>
          <BackIcon size={18} />
        </button>
        <h2 id={titleId}>{t('Notifications')}</h2>
        {canGo.length > 0 && (
          <button type="button" className="notices-clear" disabled={busy !== null} onClick={() => void run(() => clearNotices(canGo))} data-testid="notices-clear">
            {busy && <SpinnerIcon size={12} />}
            {t('Clear all')}
          </button>
        )}
      </header>
      {error && (
        <p className="form-error notices-clear-error" role="alert">
          {error}
        </p>
      )}
      {!isLoaded && entries.length === 0 ? (
        <LoadingRows />
      ) : groups.length === 0 ? (
        <p className="notices-empty" data-testid="notices-empty">
          {t('Nothing new. Nothing waits for you.')}
        </p>
      ) : (
        groups.map(({ group, shown }) => (
          <section key={group} className="notices-group" data-group={group} aria-label={GROUP_TITLES[group]()}>
            <h3 className="notices-group-title">{GROUP_TITLES[group]()}</h3>
            <ul className="notices-list">
              {shown.map((entry) => (
                <NoticeItem key={entry.key} entry={entry} now={now} observe={seen} onLeave={() => onClose(false)} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

/**
 * The focus goes into the panel when it opens. Escape closes it and the focus goes back to the bell; a press outside
 * closes it.
 */
function useClosing(panel: React.RefObject<HTMLElement | null>, onClose: (back: boolean) => void): void {
  useEffect(() => {
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      onClose(true);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element;
      if (panel.current?.contains(target) || target.closest?.('.notices-button, dialog')) return;
      onClose(false);
    };
    // Before the open chat's own Escape, which would close the chat with the panel.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [panel, onClose]);
}

/**
 * The unread entries in view for SEEN_AFTER_MS while the panel is open, marked seen when it closes: their dots stay while
 * the person reads them, and the next open shows them read.
 */
function useSeen(panel: React.RefObject<HTMLElement | null>): (element: HTMLElement | null) => void {
  const keys = useRef(new Set<string>());
  const timers = useRef(new Map<Element, number>());
  const observer = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    const shownSince = timers.current;
    observer.current = new IntersectionObserver(
      (changes) => {
        for (const change of changes) {
          const key = (change.target as HTMLElement).dataset.key;
          if (!key) continue;
          if (change.isIntersecting) {
            if (!shownSince.has(change.target)) shownSince.set(change.target, window.setTimeout(() => keys.current.add(key), SEEN_AFTER_MS));
          } else {
            window.clearTimeout(shownSince.get(change.target));
            shownSince.delete(change.target);
          }
        }
      },
      { root: panel.current, threshold: 0.6 },
    );
    // The entries rendered with the panel came before the observer.
    for (const element of panel.current?.querySelectorAll('.notice[data-unread]') ?? []) observer.current.observe(element);
    const seenKeys = keys.current;
    return () => {
      observer.current?.disconnect();
      for (const timer of shownSince.values()) window.clearTimeout(timer);
      shownSince.clear();
      void seeNotices([...seenKeys]).catch(() => {});
    };
  }, [panel]);
  return useCallback((element: HTMLElement | null) => {
    if (element) observer.current?.observe(element);
  }, []);
}
