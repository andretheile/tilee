// A routine of the person's that keeps a tile current, as the tile shows it, and running it now.

import { useState } from 'react';
import { ClockIcon, SpinnerIcon } from '../../components/icons.tsx';
import { waitingWord } from '../../components/Waking.tsx';
import { errorSentence, notWoken } from '../../error-sentence.ts';
import { fullTime, relativeTime } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { HubError } from '../../request.ts';
import { ask } from '../../server/index.ts';
import type { WidgetRoutine } from '../../shared/index.ts';

/** A run of a tile's routine the person starts, from the tile's menu; `error`: why it could not be, until they put that away. */
export function useRoutineRun() {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (id: string) => {
    setSending(true);
    setError(null);
    try {
      await ask('POST /api/routines/{id}/run', { id });
    } catch (error) {
      setError(runError(error));
    } finally {
      setSending(false);
    }
  };
  return { sending, run, error, putAway: () => setError(null) };
}

function runError(error: unknown): string {
  if (error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error)) return t('Your AI is offline, so the routine cannot run now.');
  if (error instanceof HubError && error.code === 'routine_running') return t('A routine is running already. Try again when it is done.');
  return errorSentence(error);
}

export interface RoutineView {
  running: boolean;
  /** An agent made or changed it, and it waits for the user. */
  waiting: boolean;
  failed: boolean;
  /** It came due behind another routine's run and waits for its turn. */
  turn: boolean;
  /** A run sent while the workspace wakes waits for it. */
  wakes: boolean;
  label: string;
  details: string[];
}

export function routineView(routine: WidgetRoutine, sending: boolean, waking: boolean, now: number): RoutineView {
  const last = routine.lastRun;
  const running = sending || (last !== null && last.ok === null && !last.skipped);
  const when = last ? relativeTime(last.at, now) : null;
  const failed = last !== null && last.ok === false;
  const waiting = !routine.approved;
  const name = routine.title;
  const turn = !running && !waiting && Boolean(routine.waitingSince);
  const label = running
    ? waking
      ? waitingWord()
      : t('Running…')
    : turn
      ? t('{name} waits for its turn', { name })
      : when
        ? t('Kept current by {name}, {when}', { name, when })
        : t('Kept current by {name}', { name });
  const lastRun = (at: string) =>
    !failed
      ? t('Last run {time}', { time: fullTime(at) })
      : // Why it failed: the hub's or the runner's sentence, in the page's language.
        last?.message
        ? t('Last run {time} ({message})', { time: fullTime(at), message: saidText(last.message, last.messageSaid) })
        : t('Last run {time} (failed)', { time: fullTime(at) });
  const details = [
    t('The routine “{name}” keeps this tile current.', { name }),
    last && lastRun(last.at),
    routine.enabled && routine.nextRun ? t('Next run {when}', { when: relativeTime(routine.nextRun, now) }) : t('It is off: it runs only when you run it.'),
  ].filter((line): line is string => Boolean(line));
  return { running, waiting, failed, turn, wakes: running && waking, label, details };
}

/**
 * "Kept current by Morning, 5 minutes ago": the words show on hover and on focus within the tile; at
 * rest only a run that goes shows, as its spinner (board/board.css). A run that failed is the tile's one
 * mark; running it now is in the tile's menu. A routine that waits for the person's yes keeps nothing
 * current yet and shows nothing: the notices say it waits.
 */
export function RoutineLine({ view }: { view: RoutineView }) {
  return (
    <span
      className="tile-refresh tile-routine"
      data-state={view.running || view.turn ? 'pending' : view.failed ? 'failing' : 'ok'}
      data-waiting={view.wakes ? '' : undefined}
      title={view.details.join('\n')}
    >
      {view.running ? <SpinnerIcon size={12} /> : <ClockIcon size={11} />}
      <span className="tile-refresh-label">{view.label}</span>
    </span>
  );
}
