// The marks at the chat's edge, one for each place to jump to. Pointing at a mark or focusing it shows its question.

import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { t } from '../i18n/index.ts';
import { jumpLabel, whenText, type Topic } from './topics.ts';

interface Props {
  topics: readonly Topic[];
  /** The marks that are pressed: all but the ticks. */
  marks: readonly Topic[];
  current: string | null;
  /** How far one mark is from the next. */
  step: number;
  onJump: (id: string) => void;
}

/** The mark that a key goes to from the one at `index`. */
function markBy(key: string, index: number, count: number): number | null {
  if (key === 'ArrowDown' || key === 'ArrowRight') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp' || key === 'ArrowLeft') return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  return key === 'End' ? count - 1 : null;
}

export function TopicRail({ topics, marks, current, step, onJump }: Props) {
  const [tip, setTip] = useState<{ id: string; top: number } | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const tipId = useId();
  // The one mark in the tab order: the one the keyboard was on, else the current, else the newest.
  const roving = marks.find(({ id }) => id === focused)?.id ?? current ?? marks.at(-1)?.id ?? null;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const to = markBy(event.key, marks.findIndex(({ id }) => id === roving), marks.length);
    if (to === null) return;
    event.preventDefault();
    const { id } = marks[to]!;
    setFocused(id);
    event.currentTarget.querySelector<HTMLElement>(`[data-topic="${CSS.escape(id)}"]`)?.focus();
  };
  const showTip = (id: string, el: HTMLElement) => setTip({ id, top: el.offsetTop + el.offsetHeight / 2 });
  const hideTip = (id: string) => setTip((now) => (now?.id === id ? null : now));
  const tipped = tip && marks.find(({ id }) => id === tip.id);
  return (
    <nav
      className="chat-topics"
      aria-label={t('Your questions')}
      style={{ '--step': `${step}px` } as CSSProperties}
      onKeyDown={onKeyDown}
      // Out of the marks, the one in the tab order is the current one again.
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFocused(null)}
    >
      <ol>
        {topics.map((topic) => {
          const { id, kind, gap } = topic;
          return (
            <li key={id} data-gap={gap ? '' : undefined} aria-hidden={kind === 'tick' ? true : undefined}>
              {kind === 'tick' ? (
                <span className="chat-topic" data-kind="tick" />
              ) : (
                <button
                  type="button"
                  className="chat-topic"
                  data-kind={kind}
                  data-topic={id}
                  aria-label={jumpLabel(topic)}
                  aria-current={id === current ? 'true' : undefined}
                  aria-describedby={tip?.id === id ? tipId : undefined}
                  tabIndex={id === roving ? 0 : -1}
                  onClick={() => onJump(id)}
                  onPointerEnter={(event) => event.pointerType !== 'touch' && showTip(id, event.currentTarget)}
                  onPointerLeave={() => hideTip(id)}
                  onFocus={(event) => {
                    setFocused(id);
                    showTip(id, event.currentTarget);
                  }}
                  // Still pointed at, it keeps its title.
                  onBlur={(event) => !event.currentTarget.matches(':hover') && hideTip(id)}
                />
              )}
            </li>
          );
        })}
      </ol>
      {tip && tipped && (
        <div className="chat-topic-tip" id={tipId} role="tooltip" style={{ top: tip.top }}>
          <span className="chat-topic-tip-title">{tipped.title}</span>
          <span className="chat-topic-tip-when">{whenText(tipped)}</span>
        </div>
      )}
    </nav>
  );
}
