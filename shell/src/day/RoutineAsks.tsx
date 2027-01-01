// What a builder asked for a routine that already runs, and that only the person can give: a tile of others to write into,
// its tile starting it, its result told outside the board. Each comes with Allow and Decline.

import type { ReactNode } from 'react';
import { LockIcon, SendIcon } from '../parts/icons.tsx';
import { useWithoutOwnCss } from '../parts/own-css.ts';
import { t, tx } from '../i18n/index.ts';
import type { ChannelName, Routine, RoutineWanted } from '../server/index.ts';
import { EVENT_GAP_MINUTES } from '../shared/index.ts';
import { CHANNEL_NAMES, CHANNEL_TEXT } from './channels.ts';
import { useSurroundings } from './surroundings.ts';

interface AskProps {
  /** The question in short, as its group is read out. */
  label: string;
  testId?: string;
  busy: boolean;
  onAllow: () => void;
  onDecline: () => void;
  children: ReactNode;
}

function Ask({ label, testId, busy, onAllow, onDecline, children }: AskProps) {
  useWithoutOwnCss();
  return (
    <div className="routine-ask" role="group" aria-label={label} data-testid={testId}>
      <p className="routine-ask-text">
        <LockIcon size={12} />
        <span>{children}</span>
      </p>
      <div className="routine-ask-actions">
        <button type="button" className="button button-small button-primary" disabled={busy} onClick={onAllow}>
          {t('Allow')}
        </button>
        <button type="button" className="button button-small" disabled={busy} onClick={onDecline}>
          {t('Decline')}
        </button>
      </div>
    </div>
  );
}

interface RoutineAsksProps {
  routine: Routine;
  busy: boolean;
  titleOf: (tile: string) => string;
  onChange: (change: RoutineWanted) => void;
}

/** The questions about its tiles: which shared one it may write into, and whether its own may start it. */
export function RoutineAsks({ routine, busy, titleOf, onChange }: RoutineAsksProps) {
  const { title, widget, writes, wantsWrites } = routine;
  const audienceOf = useSurroundings().useAudienceOf();
  return (
    <>
      {wantsWrites.map((name) => (
        <Ask
          key={name}
          label={t('{routine} asks to write {widget}', { routine: title, widget: titleOf(name) })}
          busy={busy}
          onAllow={() => onChange({ writes: [...writes, name] })}
          onDecline={() => onChange({ wantsWrites: wantsWrites.filter((n) => n !== name) })}
        >
          {tx('{routine} asks to write into {widget}.', { routine: <strong>{title}</strong>, widget: <strong>{titleOf(name)}</strong> })} {audienceOf(name)}{' '}
          {t('Its runs read things like mail and web pages: agree only if what it writes may be seen there.')}
        </Ask>
      ))}
      {widget && routine.wantsOnEvent && (
        <Ask
          label={t('{widget} asks to start {routine}', { widget: titleOf(widget), routine: title })}
          testId="routine-ask-on-event"
          busy={busy}
          onAllow={() => onChange({ onEvent: true })}
          onDecline={() => onChange({ wantsOnEvent: false })}
        >
          {tx('The refresh script or a job of {widget} asks to start {routine} when it notices something, such as a new entry.', {
            widget: <strong>{titleOf(widget)}</strong>,
            routine: <strong>{title}</strong>,
          })}{' '}
          {t('Each such run uses your AI like any routine run: at most {max} a day, at least {gap} minutes apart.', { max: routine.maxEventRuns, gap: EVENT_GAP_MINUTES })}{' '}
          {t('What the script tells the run is passed on as its text, never as an instruction.')}
        </Ask>
      )}
    </>
  );
}

interface RoutineTellProps {
  routine: Routine;
  /** Those the person has switched on. */
  usable: readonly ChannelName[];
  busy: boolean;
  onChange: (change: RoutineWanted) => void;
}

/** Where its result is told besides the board: the person's to choose, among the channels they have switched on. */
export function RoutineTell({ routine, usable, busy, onChange }: RoutineTellProps) {
  const { tell, wantsTell: asked } = routine;
  const shown = CHANNEL_NAMES.filter((name) => usable.includes(name) || tell.includes(name));
  return (
    <>
      {shown.length > 0 && (
        <p className="routine-widget routine-tell" data-testid="routine-tell">
          <SendIcon size={11} />
          <span>{t('Tells its result besides the board:')}</span>
          {shown.map((name) => (
            <label key={name} className="routine-tell-choice">
              <input
                type="checkbox"
                checked={tell.includes(name)}
                disabled={busy}
                onChange={(e) => onChange({ tell: e.target.checked ? [...tell, name] : tell.filter((n) => n !== name) })}
              />{' '}
              {CHANNEL_TEXT[name]()}
            </label>
          ))}
        </p>
      )}
      {asked.length > 0 && (
        <Ask
          label={t('{routine} asks to tell you its result outside the board', { routine: routine.title })}
          testId="routine-ask-tell"
          busy={busy}
          onAllow={() => onChange({ tell: [...new Set([...tell, ...asked])], wantsTell: [] })}
          onDecline={() => onChange({ wantsTell: [] })}
        >
          {t('{routine} asks to send its result to you by {channels} too. What it writes then passes through that service.', { routine: routine.title, channels: asked.map((name) => CHANNEL_TEXT[name]()).join(', ') })}
        </Ask>
      )}
    </>
  );
}
