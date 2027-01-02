// What the scroll of a conversation says, and ways to move it.

import { useEffect, useState, type RefObject } from 'react';
import { still } from '../parts/lite.ts';
import { AT_END, watchContents, type Follow } from '../parts/use-follow.ts';

export interface LogSeen {
  /** It has more than it shows. */
  overflows: boolean;
  height: number;
  /** How wide its scrollbar is. */
  scrollbar: number;
  /** The person is away from its end. */
  isAway: boolean;
  /** Of the messages asked for, the one that is read now: the last that passed the upper third; at the end, the last in view. */
  current: string | null;
}

const NOTHING: LogSeen = { overflows: false, height: 0, scrollbar: 0, isAway: false, current: null };

const messageIn = (log: HTMLElement, id: string): HTMLElement | null => log.querySelector(`[data-message="${CSS.escape(id)}"]`);

function look(log: HTMLElement, ids: readonly string[]): LogSeen {
  const { scrollHeight, clientHeight, scrollTop, offsetWidth, clientWidth } = log;
  const overflows = scrollHeight > clientHeight + 1;
  const isAtEnd = scrollHeight - scrollTop - clientHeight < AT_END;
  const box = log.getBoundingClientRect();
  const line = box.top + box.height / 3;
  let current: string | null = null;
  for (const id of ids) {
    const top = messageIn(log, id)?.getBoundingClientRect().top;
    if (top !== undefined && (top <= line || (isAtEnd && top < box.bottom))) current = id;
  }
  return { overflows, height: clientHeight, scrollbar: offsetWidth - clientWidth, isAway: overflows && !isAtEnd, current };
}

const isSame = (a: LogSeen, b: LogSeen) => (Object.keys(a) as (keyof LogSeen)[]).every((key) => a[key] === b[key]);

/** Read once a frame, on scroll and as the log or its messages change size. */
export function useLogSeen(ref: RefObject<HTMLElement | null>, ids: readonly string[]): LogSeen {
  const [seen, setSeen] = useState(NOTHING);
  const wanted = ids.join(' ');
  useEffect(() => {
    const log = ref.current;
    if (!log) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = look(log, wanted ? wanted.split(' ') : []);
      setSeen((now) => (isSame(now, next) ? now : next));
    };
    const later = () => {
      if (!frame) frame = window.requestAnimationFrame(read);
    };
    const unwatch = watchContents(log, later);
    log.addEventListener('scroll', later, { passive: true });
    later();
    return () => {
      unwatch();
      log.removeEventListener('scroll', later);
      window.cancelAnimationFrame(frame);
    };
  }, [ref, wanted]);
  return seen;
}

const smooth = (): ScrollBehavior => (still() ? 'auto' : 'smooth');

/** Brings a message to the top of the log, marks it for a moment and gives it the focus. */
export function jumpTo({ log: { current: log }, atEnd }: Follow, id: string): void {
  const target = log && messageIn(log, id);
  if (!target) return;
  atEnd.current = false;
  // In the log's own units: the panel may be zoomed by the font size.
  const box = log.getBoundingClientRect();
  const scale = box.height ? log.clientHeight / box.height : 1;
  log.scrollTo({ top: log.scrollTop + (target.getBoundingClientRect().top - box.top) * scale - 12, behavior: smooth() });
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.dataset.flash = '';
  window.setTimeout(() => delete target.dataset.flash, 1200);
}

export function jumpToEnd({ log: { current: log }, atEnd }: Follow): void {
  if (!log) return;
  atEnd.current = true;
  log.scrollTo({ top: log.scrollHeight, behavior: smooth() });
}
