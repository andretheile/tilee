// The marks at the chat's edge: one per message of the person and a hollow one per routine's report
// that no message asked for, in the conversation shown (the board's assistant, the builder, each tile
// chat). Pointing at a mark or focusing it shows its question, a press jumps to it; "New
// conversation" and a new day leave a gap. The current mark follows the scroll. With a finger, or
// where the marks do not fit, a "Questions" button opens the same list instead. Below, "jump to the
// newest" while the log is scrolled up from its end. Nothing is stored: the marks are the messages
// the page holds (the newest 100), and which one is current is read from the scroll.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '@tilee/hub/shared';
import { SUGGESTION_PREFIX } from '../client.ts';
import { formatDate, t } from '../i18n/index.ts';
import { still } from '../lite.ts';
import { CloseIcon, ListIcon, MoveDownIcon } from './icons.tsx';

/** A place to jump to: a message of the person, or a routine's report. */
export interface Topic {
  /** The message's id (its element's `data-message`). */
  id: string;
  /** `tick`: a message of one or two words, a small mark without a title that is not pressed. */
  kind: 'question' | 'routine' | 'tick';
  title: string;
  at: string;
  /** A gap before it in the rail: a new conversation, or a new day. */
  gap: 'conversation' | 'day' | null;
}

const TITLE_MAX = 60;
/** The steps of the rail, at most and at least: below the least, the list stands in for the rail. */
const STEP_MAX = 8;
const STEP_MIN = 3;
const GAP = 8;
/** Where the person is at the log's end, as Chat.tsx follows it. */
export const AT_END = 48;
/** With a finger, or where the chat is the whole screen (Chat.tsx): the list, not marks to aim at. */
const LIST_ONLY = '(pointer: coarse), (max-width: 720px)';

function cut(text: string): string {
  if (text.length <= TITLE_MAX) return text;
  const head = text.slice(0, TITLE_MAX);
  const space = head.lastIndexOf(' ');
  return `${(space > TITLE_MAX / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

const dayOf = (at: string) => new Date(at).toDateString();

/** The marks of a conversation, oldest first. */
export function topicsOf(messages: readonly ChatMessage[]): Topic[] {
  const asked = new Set(messages.filter((m) => m.role === 'user' && m.run).map((m) => m.run));
  const reported = new Set<string>();
  const topics: Topic[] = [];
  let fresh = false;
  for (const message of messages) {
    if (message.notice === 'conversation') {
      fresh = topics.length > 0;
      continue;
    }
    let topic: Omit<Topic, 'gap'> | null = null;
    if (message.role === 'user') {
      // A suggestion passed on to the builder is titled by what it asks.
      const prefix = `${SUGGESTION_PREFIX}\n\n`;
      const text = message.text.startsWith(prefix) ? message.text.slice(prefix.length) : message.text;
      const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
      const file = message.attachments?.[0]?.name;
      if (!line && file) topic = { id: message.id, kind: 'question', title: cut(file), at: message.at };
      else if (line) topic = { id: message.id, kind: text.trim().split(/\s+/).length <= 2 ? 'tick' : 'question', title: cut(line), at: message.at };
    } else if (message.role === 'agent' && message.routine && !(message.run && (asked.has(message.run) || reported.has(message.run)))) {
      if (message.run) reported.add(message.run);
      topic = { id: message.id, kind: 'routine', title: cut(message.routine.title), at: message.at };
    }
    if (!topic) continue;
    const before = topics.at(-1);
    topics.push({ ...topic, gap: fresh ? 'conversation' : before && dayOf(before.at) !== dayOf(topic.at) ? 'day' : null });
    fresh = false;
  }
  return topics;
}

function dayText(at: string): string {
  return dayOf(at) === new Date().toDateString() ? t('Today') : formatDate(at, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** When it was said: the day and the time, and for a routine's report that it is one. */
function whenText(topic: Topic): string {
  const when = `${dayText(topic.at)}, ${formatDate(topic.at, { timeStyle: 'short' })}`;
  return topic.kind === 'routine' ? `${t('Routine')} · ${when}` : when;
}

function jumpLabel(topic: Topic): string {
  return topic.kind === 'routine' ? t('Jump to the routine’s report: {title}', { title: topic.title }) : t('Jump to: {title}', { title: topic.title });
}

const smooth = (): ScrollBehavior => (still() ? 'auto' : 'smooth');

interface ChatTopicsProps {
  logRef: React.RefObject<HTMLDivElement | null>;
  messages: readonly ChatMessage[];
  /** Whether the person is at the log's end (Chat.tsx follows it there). */
  atBottom: React.RefObject<boolean>;
  /** After "jump to the newest": the focus to the composer. */
  onNewest: () => void;
  /** A message to bring into view as soon as the log has it (client.showAnswer), and that it is. */
  show: string | null;
  onShown: () => void;
  /** The log. */
  children: React.ReactNode;
}

/** The log with its marks, or its "Questions" button, and "jump to the newest". */
export function ChatTopics({ logRef, messages, atBottom, onNewest, show, onShown, children }: ChatTopicsProps) {
  const topics = useMemo(() => topicsOf(messages), [messages]);
  const marks = topics.filter((topic) => topic.kind !== 'tick');
  // The list's headings: the first mark's, and one after each gap (a tick's gap passes to the next mark).
  const headings = new Map<string, 'day' | 'conversation'>();
  let pending: 'day' | 'conversation' | null = 'day';
  for (const topic of topics) {
    if (topic.gap && pending !== 'conversation') pending = topic.gap;
    if (topic.kind === 'tick' || !pending) continue;
    headings.set(topic.id, pending);
    pending = null;
  }
  const [listOnly, setListOnly] = useState(() => window.matchMedia(LIST_ONLY).matches);
  const [size, setSize] = useState({ overflows: false, height: 0, scrollbar: 0 });
  const [current, setCurrent] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [open, setOpen] = useState(false);
  const [tip, setTip] = useState<{ id: string; top: number } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const tipId = useId();
  const sheetId = useId();

  useEffect(() => {
    const query = window.matchMedia(LIST_ONLY);
    const change = () => setListOnly(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  // What the scroll says: whether the log overflows, how high it is, which mark is current and
  // whether the person is away from its end. Read once a frame, on scroll and as the log or its
  // messages change size.
  const ids = marks.map((m) => m.id).join(' ');
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const wanted = ids ? ids.split(' ') : [];
    let frame = 0;
    const read = () => {
      frame = 0;
      const overflows = log.scrollHeight > log.clientHeight + 1;
      setSize((s) => {
        const next = { overflows, height: log.clientHeight, scrollbar: log.offsetWidth - log.clientWidth };
        return s.overflows === next.overflows && s.height === next.height && s.scrollbar === next.scrollbar ? s : next;
      });
      const end = log.scrollHeight - log.scrollTop - log.clientHeight < AT_END;
      setAway(overflows && !end);
      // The current mark: the last whose message passed the upper third of the log; at the end, the
      // last whose message is in view.
      const box = log.getBoundingClientRect();
      const line = box.top + box.height / 3;
      let found: string | null = null;
      for (const id of wanted) {
        const top = log.querySelector(`[data-message="${CSS.escape(id)}"]`)?.getBoundingClientRect().top;
        if (top !== undefined && (top <= line || (end && top < box.bottom))) found = id;
      }
      setCurrent(found);
    };
    const later = () => {
      if (!frame) frame = window.requestAnimationFrame(read);
    };
    const sizes = new ResizeObserver(later);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(log);
      for (const child of log.children) sizes.observe(child);
    };
    const added = new MutationObserver(() => {
      watch();
      later();
    });
    watch();
    added.observe(log, { childList: true });
    log.addEventListener('scroll', later, { passive: true });
    later();
    return () => {
      sizes.disconnect();
      added.disconnect();
      log.removeEventListener('scroll', later);
      window.cancelAnimationFrame(frame);
    };
  }, [logRef, ids]);

  // The rail's step: the marks and the gaps within 60% of the log's height.
  const gaps = topics.filter((topic, i) => i > 0 && topic.gap).length;
  const step = topics.length ? Math.min(STEP_MAX, Math.floor((size.height * 0.6 - gaps * GAP) / topics.length)) : 0;
  const shown = !size.overflows || marks.length < 3 ? null : listOnly || step < STEP_MIN ? 'list' : 'rail';

  // The list closes when it is no longer there to open.
  useEffect(() => {
    if (shown !== 'list') setOpen(false);
  }, [shown]);
  // Opened, the focus goes to the current entry, else the newest.
  useEffect(() => {
    if (!open) return;
    const list = sheet.current;
    (list?.querySelector<HTMLElement>('[aria-current="true"]') ?? [...(list?.querySelectorAll<HTMLElement>('.chat-topics-item') ?? [])].at(-1))?.focus();
  }, [open]);

  const jump = (id: string) => {
    const log = logRef.current;
    const target = log?.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);
    if (!log || !target) return;
    atBottom.current = false;
    // In the log's own units: the panel may be zoomed by the font size.
    const box = log.getBoundingClientRect();
    const scale = box.height ? log.clientHeight / box.height : 1;
    log.scrollTo({ top: log.scrollTop + (target.getBoundingClientRect().top - box.top) * scale - 12, behavior: smooth() });
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.dataset.flash = '';
    window.setTimeout(() => delete target.dataset.flash, 1200);
  };

  // Asked for from elsewhere: once, when its message is there. One the log no longer has is not waited for.
  useEffect(() => {
    if (show === null || messages.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      jump(show);
      onShown();
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `jump` and `onShown` are this render's
  }, [show, messages.length > 0]);

  const newest = () => {
    const log = logRef.current;
    if (!log) return;
    atBottom.current = true;
    log.scrollTo({ top: log.scrollHeight, behavior: smooth() });
    onNewest();
  };

  // The rail's one focusable mark: the one the keyboard was on, else the current, else the newest.
  const roving = marks.find((m) => m.id === focusId)?.id ?? current ?? marks.at(-1)?.id ?? null;
  const onRailKey = (event: React.KeyboardEvent<HTMLElement>) => {
    const index = marks.findIndex((m) => m.id === roving);
    const to =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? Math.min(index + 1, marks.length - 1)
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? marks.length - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    const id = marks[to]!.id;
    setFocusId(id);
    event.currentTarget.querySelector<HTMLElement>(`[data-topic="${CSS.escape(id)}"]`)?.focus();
  };
  const showTip = (id: string, el: HTMLElement) => setTip({ id, top: el.offsetTop + el.offsetHeight / 2 });
  const tipped = tip ? marks.find((m) => m.id === tip.id) : undefined;

  return (
    <div className="chat-log-wrap" data-topics={shown ?? undefined} style={{ '--chat-scrollbar': `${size.scrollbar}px` } as React.CSSProperties}>
      {children}
      {shown === 'rail' && (
        <nav
          className="chat-topics"
          aria-label={t('Your questions')}
          style={{ '--step': `${step}px` } as React.CSSProperties}
          onKeyDown={onRailKey}
          // Out of the marks, the one in the tab order is the current one again.
          onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFocusId(null)}
        >
          <ol>
            {topics.map((topic) => (
              <li key={topic.id} data-gap={topic.gap ? '' : undefined} aria-hidden={topic.kind === 'tick' ? true : undefined}>
                {topic.kind === 'tick' ? (
                  <span className="chat-topic" data-kind="tick" />
                ) : (
                  <button
                    type="button"
                    className="chat-topic"
                    data-kind={topic.kind}
                    data-topic={topic.id}
                    aria-label={jumpLabel(topic)}
                    aria-current={topic.id === current ? 'true' : undefined}
                    aria-describedby={tip?.id === topic.id ? tipId : undefined}
                    tabIndex={topic.id === roving ? 0 : -1}
                    onClick={() => jump(topic.id)}
                    onPointerEnter={(event) => event.pointerType !== 'touch' && showTip(topic.id, event.currentTarget)}
                    onPointerLeave={() => setTip((now) => (now?.id === topic.id ? null : now))}
                    onFocus={(event) => {
                      setFocusId(topic.id);
                      showTip(topic.id, event.currentTarget);
                    }}
                    // Still pointed at, it keeps its title.
                    onBlur={(event) => !event.currentTarget.matches(':hover') && setTip((now) => (now?.id === topic.id ? null : now))}
                  />
                )}
              </li>
            ))}
          </ol>
          {tip && tipped && (
            <div className="chat-topic-tip" id={tipId} role="tooltip" style={{ top: tip.top }}>
              <span className="chat-topic-tip-title">{tipped.title}</span>
              <span className="chat-topic-tip-when">{whenText(tipped)}</span>
            </div>
          )}
        </nav>
      )}
      {shown === 'list' && !open && (
        <button
          ref={opener}
          type="button"
          className="chat-topics-open"
          aria-label={t('Questions')}
          title={t('Your questions')}
          aria-expanded={false}
          aria-controls={sheetId}
          onClick={() => setOpen(true)}
        >
          <ListIcon size={18} />
        </button>
      )}
      {shown === 'list' && open && (
        <div
          ref={sheet}
          id={sheetId}
          className="chat-topics-sheet"
          role="dialog"
          aria-label={t('Your questions')}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Only the list closes, not the chat.
            event.preventDefault();
            setOpen(false);
            window.requestAnimationFrame(() => opener.current?.focus());
          }}
        >
          <div className="chat-topics-head">
            <h3>{t('Your questions')}</h3>
            <button
              type="button"
              className="icon-button chat-topics-close"
              aria-label={t('Close')}
              onClick={() => {
                setOpen(false);
                window.requestAnimationFrame(() => opener.current?.focus());
              }}
            >
              <CloseIcon size={14} />
            </button>
          </div>
          <ol className="chat-topics-list">
            {marks.map((topic) => {
              const heading = headings.get(topic.id);
              return (
                <li key={topic.id}>
                  {heading && <p className="chat-topics-day">{heading === 'conversation' ? `${dayText(topic.at)} · ${t('New conversation')}` : dayText(topic.at)}</p>}
                  <button
                    type="button"
                    className="chat-topics-item"
                    data-kind={topic.kind}
                    aria-current={topic.id === current ? 'true' : undefined}
                    onClick={() => {
                      setOpen(false);
                      jump(topic.id);
                    }}
                  >
                    <span className="chat-topics-title">{topic.title}</span>
                    <span className="chat-topics-when">{topic.kind === 'routine' ? `${t('Routine')} · ${formatDate(topic.at, { timeStyle: 'short' })}` : formatDate(topic.at, { timeStyle: 'short' })}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {away && !open && (
        <button type="button" className="chat-newest" aria-label={t('Jump to the newest message')} title={t('Jump to the newest message')} onClick={newest}>
          <MoveDownIcon size={16} />
        </button>
      )}
    </div>
  );
}
