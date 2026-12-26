// The same places to jump to as a list behind a button: with a finger, on a phone, or where the marks do not fit.

import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { Facts } from '../components/Facts.tsx';
import { CloseIcon, ListIcon } from '../components/icons.tsx';
import { formatDate, t } from '../i18n/index.ts';
import { dayText, headingsOf, type Topic } from './topics.ts';

interface Props {
  topics: readonly Topic[];
  /** The entries: all but the ticks. */
  marks: readonly Topic[];
  current: string | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  onJump: (id: string) => void;
}

export function TopicList({ topics, marks, current, open, onOpen, onJump }: Props) {
  const opener = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const sheetId = useId();
  // Opened, the focus goes to the current entry, else the newest.
  useEffect(() => {
    if (!open) return;
    const list = sheet.current;
    (list?.querySelector<HTMLElement>('[aria-current="true"]') ?? [...(list?.querySelectorAll<HTMLElement>('.chat-topics-item') ?? [])].at(-1))?.focus();
  }, [open]);
  const close = () => {
    onOpen(false);
    window.requestAnimationFrame(() => opener.current?.focus());
  };
  if (!open) {
    return (
      <button ref={opener} type="button" className="chat-topics-open" aria-label={t('Questions')} title={t('Your questions')} aria-expanded={false} aria-controls={sheetId} onClick={() => onOpen(true)}>
        <ListIcon size={18} />
      </button>
    );
  }
  const headings = headingsOf(topics);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // Only the list closes, not the chat.
    event.preventDefault();
    close();
  };
  return (
    <div ref={sheet} id={sheetId} className="chat-topics-sheet" role="dialog" aria-label={t('Your questions')} onKeyDown={onKeyDown}>
      <div className="chat-topics-head">
        <h3>{t('Your questions')}</h3>
        <button type="button" className="icon-button chat-topics-close" aria-label={t('Close')} onClick={close}>
          <CloseIcon size={14} />
        </button>
      </div>
      <ol className="chat-topics-list">
        {marks.map(({ id, kind, title, at }) => {
          const heading = headings.get(id);
          return (
            <li key={id}>
              {heading && <Facts className="chat-topics-day" of={[dayText(at), heading === 'conversation' && t('New conversation')]} />}
              <button
                type="button"
                className="chat-topics-item"
                data-kind={kind}
                aria-current={id === current ? 'true' : undefined}
                onClick={() => {
                  onOpen(false);
                  onJump(id);
                }}
              >
                <span className="chat-topics-title">{title}</span>
                <Facts className="chat-topics-when" of={[kind === 'routine' && t('Routine'), formatDate(at, { timeStyle: 'short' })]} />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
