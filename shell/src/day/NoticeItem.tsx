// One entry of the list behind the bell: its words, its answers or its buttons, its time, and how it is put away.

import { useId } from 'react';
import { useAction } from '../parts/action.ts';
import { CloseIcon, SpinnerIcon } from '../parts/icons.tsx';
import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { NoticeAction } from '../parts/notice.ts';
import { timeText, type Dot, type Entry } from './notice-entries.ts';

function markOf({ group, isUnread, words }: Entry): Dot {
  if (group === 'problems') return words.isQuiet ? null : 'problem';
  return group === 'waiting' || isUnread ? 'waits' : null;
}

interface Props {
  entry: Entry;
  now: number;
  observe: (element: HTMLElement | null) => void;
  onLeave: () => void;
}

export function NoticeItem({ entry, now, observe, onLeave }: Props) {
  const { words, group, isUnread, at, putAway } = entry;
  const { busy, error, run } = useAction(words.errorText);
  const titleId = useId();
  const press = ({ run: act, stays }: NoticeAction) => {
    if (stays) return void run(act, 'action');
    onLeave();
    void act();
  };
  // Beside answers that stand right here, a button is the lesser way.
  const look = words.answers ? 'link-button notice-action' : group === 'waiting' ? 'button button-small button-primary notice-action' : 'button button-small notice-action';
  return (
    <li
      className="notice"
      ref={isUnread ? observe : undefined}
      data-key={entry.key}
      data-kind={entry.kind}
      data-unread={isUnread ? '' : undefined}
      aria-labelledby={titleId}
      data-testid="notice"
    >
      <span className="notice-dot" data-dot={markOf(entry) ?? undefined} aria-hidden="true" />
      <div className="notice-text">
        <p className="notice-title" id={titleId} title={words.title}>
          {isUnread && <span className="sr-only">{t('Unread:')} </span>}
          {words.title}
        </p>
        {words.sentence && <p className={words.isWhole ? 'notice-sentence notice-whole' : 'notice-sentence'}>{words.sentence}</p>}
        {words.quote && <p className="notice-sentence notice-quote">{words.quote}</p>}
        {words.answers?.({ busy, run: (action, key) => void run(action, key), leave: onLeave })}
        {(words.action || words.also) && (
          <div className="notice-actions">
            {[words.action, words.also].map((action, i) => action && <ActionButton key={i} action={action} look={look} busy={busy} onPress={() => press(action)} />)}
          </div>
        )}
        {error && (
          <p className="form-error notice-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="notice-side">
        {at && (
          <time className="notice-time" dateTime={at} title={fullTime(at)}>
            {timeText(at, now)}
          </time>
        )}
        {putAway && (
          <button type="button" className="icon-button notice-dismiss" aria-label={putAway.name} title={putAway.label} disabled={busy !== null} onClick={() => void run(putAway.run, 'dismiss')}>
            {busy === 'dismiss' ? <SpinnerIcon size={11} /> : <CloseIcon size={11} />}
          </button>
        )}
      </div>
    </li>
  );
}

function ActionButton({ action, look, busy, onPress }: { action: NoticeAction; look: string; busy: string | null; onPress: () => void }) {
  return (
    <button type="button" className={look} disabled={busy !== null || action.disabled} onClick={onPress}>
      {busy === 'action' && action.stays && <SpinnerIcon size={12} />}
      {action.label}
    </button>
  );
}
