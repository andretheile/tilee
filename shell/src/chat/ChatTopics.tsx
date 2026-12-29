// The log with the places to jump to: marks at its edge, or a "Questions" button that opens them as a list, and below, "jump
// to the newest" while it is scrolled up from its end. Which mark is the current one follows the scroll.

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { MoveDownIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import type { ChatMessage } from '../server/index.ts';
import { TopicList } from './TopicList.tsx';
import { TopicRail } from './TopicRail.tsx';
import { topicsOf } from './topics.ts';
import type { Follow } from '../parts/use-follow.ts';
import { jumpTo, jumpToEnd, useLogSeen } from './use-log.ts';

/** The steps of the rail, at most and at least: below the least, the list stands in for the rail. */
const STEP_MAX = 8;
const STEP_MIN = 3;
const GAP = 8;
/** Fewer than these need no way to jump. */
const MARKS_MIN = 3;
/** With a finger, or where the chat is the whole screen: the list, not marks to aim at. */
const LIST_ONLY = '(pointer: coarse), (max-width: 720px)';

function useListOnly(): boolean {
  const [listOnly, setListOnly] = useState(() => window.matchMedia(LIST_ONLY).matches);
  useEffect(() => {
    const query = window.matchMedia(LIST_ONLY);
    const change = () => setListOnly(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return listOnly;
}

interface Props {
  follow: Follow;
  messages: readonly ChatMessage[];
  /** After "jump to the newest". */
  onNewest: () => void;
  /** A message to bring into view as soon as the log has it, and that it is. */
  show: string | null;
  onShown: () => void;
  /** The log. */
  children: ReactNode;
}

export function ChatTopics({ follow, messages, onNewest, show, onShown, children }: Props) {
  const topics = useMemo(() => topicsOf(messages), [messages]);
  const marks = topics.filter(({ kind }) => kind !== 'tick');
  const { overflows, height, scrollbar, isAway, current } = useLogSeen(follow.log, marks.map(({ id }) => id));
  const listOnly = useListOnly();
  const [open, setOpen] = useState(false);
  // The marks and the gaps have 60% of the log's height.
  const gaps = topics.filter(({ gap }, i) => i > 0 && gap).length;
  const step = topics.length ? Math.min(STEP_MAX, Math.floor((height * 0.6 - gaps * GAP) / topics.length)) : 0;
  const as = !overflows || marks.length < MARKS_MIN ? null : listOnly || step < STEP_MIN ? 'list' : 'rail';
  // The list closes when it is no longer there to open.
  useEffect(() => {
    if (as !== 'list') setOpen(false);
  }, [as]);
  const jump = (id: string) => jumpTo(follow, id);

  // Asked for from elsewhere: once, when its message is there. One the log no longer has is not waited for.
  const isThere = messages.length > 0;
  useEffect(() => {
    if (show === null || !isThere) return;
    const frame = window.requestAnimationFrame(() => {
      jumpTo(follow, show);
      onShown();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [follow, show, onShown, isThere]);

  return (
    <div className="chat-log-wrap" data-topics={as ?? undefined} style={{ '--chat-scrollbar': `${scrollbar}px` } as CSSProperties}>
      {children}
      {as === 'rail' && <TopicRail topics={topics} marks={marks} current={current} step={step} onJump={jump} />}
      {as === 'list' && <TopicList topics={topics} marks={marks} current={current} open={open} onOpen={setOpen} onJump={jump} />}
      {isAway && !open && (
        <button
          type="button"
          className="chat-newest"
          aria-label={t('Jump to the newest message')}
          title={t('Jump to the newest message')}
          onClick={() => {
            jumpToEnd(follow);
            onNewest();
          }}
        >
          <MoveDownIcon size={16} />
        </button>
      )}
    </div>
  );
}
