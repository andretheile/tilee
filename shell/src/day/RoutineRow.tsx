// One routine in the settings' list: when it runs, how its last run went, what it asks, and what can be done with it.

import { useState } from 'react';
import { AskFirst } from '../parts/AskFirst.tsx';
import { Hint, littleLeft } from '../parts/Hint.tsx';
import { AlertIcon, CheckIcon, ClockIcon, GlobeIcon, PencilIcon, PlayIcon, RefreshIcon, SpinnerIcon, TrashIcon, UsersIcon, WarningIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { fullTime, relativeTime } from '../parts/hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { levelName, levelText } from '../words/internet.ts';
import { canReach, isWaking } from '../rules/workspace.ts';
import { useKept, type Routine, type RoutineRunEntry, type RoutineWanted } from '../server/index.ts';
import { ROUTINE_WAIT_MINUTES } from '../shared/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { channels, usableChannels } from './channels.ts';
import { RoutineAsks, RoutineTell } from './RoutineAsks.tsx';
import { RoutineChangeCard, RoutineProposal } from './RoutineProposal.tsx';
import { askerText, clockTime, errorText, givenText, lastState, lastText, routineInternet, scheduleText, whereToChange } from './routine-words.ts';
import { deleteRoutine, runRoutine, updateRoutine } from './routines.ts';
import { useRunner } from './runner.ts';
import { useSurroundings } from './surroundings.ts';

/** What a row does with its routine: one thing at a time in the whole list. */
interface Doing {
  /** What goes on in the list, as `<routine>:<what>`; null while nothing does. */
  busy: string | null;
  act: (what: string, action: () => Promise<void>) => void;
}

interface RoutineRowProps {
  routine: Routine;
  now: number;
  /** Today's runs are used up. */
  limited: boolean;
  busy: string | null;
  onBusy: (busy: string | null) => void;
  onEdit: () => void;
}

export function RoutineRow({ routine, now, limited, busy, onBusy, onEdit }: RoutineRowProps) {
  const around = useSurroundings();
  const workspace = useWorkspace();
  const { value: told } = useKept(channels);
  const [error, setError] = useState<string | null>(null);
  const waiting = !routine.approved;
  const titleOf = (name: string) => around.tiles().find((tile) => tile.name === name)?.title ?? name;
  const act = async (what: string, action: () => Promise<void>) => {
    onBusy(`${routine.id}:${what}`);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      onBusy(null);
    }
  };
  const doing: Doing = { busy, act: (what, action) => void act(what, action) };
  const change = (what: string) => (wanted: RoutineWanted) => void act(what, () => updateRoutine(routine.id, wanted));

  return (
    <li className="routine-row" data-routine={routine.id} data-enabled={routine.enabled ? '' : undefined} data-waiting={waiting ? '' : undefined}>
      <div className="routine-main">
        <Title routine={routine} />
        <Schedule routine={routine} now={now} />
        <LastRun routine={routine} now={now} waking={isWaking(workspace)} />
        {!waiting && <WillNotStart routine={routine} />}
        {waiting && <RoutineProposal routine={routine} titleOf={titleOf} place="panel" />}
        {!waiting && routine.change && <RoutineChangeCard routine={routine} />}
        {!waiting && <TileKept routine={routine} now={now} titleOf={titleOf} {...doing} />}
        <TilesWritten routine={routine} titleOf={titleOf} {...doing} />
        {/* What a builder asked beyond that comes once the routine itself is allowed. */}
        {!waiting && <RoutineAsks routine={routine} busy={busy !== null} titleOf={titleOf} onChange={change('ask')} />}
        {!waiting && <RoutineTell routine={routine} usable={usableChannels(told)} busy={busy !== null} onChange={change('tell')} />}
        {error && (
          <p className="form-error routine-error" role="alert">
            {error}
          </p>
        )}
        <Foot routine={routine} online={canReach(workspace)} limited={limited} onEdit={onEdit} {...doing} />
      </div>
      <OnSwitch routine={routine} busy={busy !== null} onChange={change('toggle')} />
    </li>
  );
}

function Title({ routine }: { routine: Routine }) {
  return (
    <p className="routine-title">
      <span>{routine.title}</span>
      {routine.arranges && (
        <span className="routine-quiet routine-arranges" data-testid="routine-arranges" title={t('Its runs put your tiles in the order of what matters today')}>
          {t('Arranges your board')}
        </span>
      )}
      {routine.tidies && (
        <span className="routine-quiet routine-tidies" data-testid="routine-tidies" title={t('Its runs look through what your assistant noted, and change none of it')}>
          {t('Goes through the notes')}
        </span>
      )}
      {routine.internet !== null && (
        <span className="routine-quiet routine-internet" data-level={routine.internet} title={t('Its own level of internet: {text}', { text: levelText(routine.internet) })}>
          <GlobeIcon size={10} />
          {routine.internet === 'off' ? t('No internet') : levelName(routine.internet)}
        </span>
      )}
    </p>
  );
}

function Schedule({ routine, now }: { routine: Routine; now: number }) {
  return (
    <p className="routine-schedule">
      <span>
        <ClockIcon size={12} />
        {scheduleText(routine.schedule)}
      </span>
      {!routine.approved ? (
        <span className="routine-next routine-waiting">{t('waiting for you')}</span>
      ) : routine.enabled && routine.nextRun ? (
        <span className="routine-next" title={fullTime(routine.nextRun)}>
          {t('next {when}', { when: relativeTime(routine.nextRun, now) })}
        </span>
      ) : (
        <span className="routine-next">{t('off#routine')}</span>
      )}
    </p>
  );
}

function LastRun({ routine, now, waking }: { routine: Routine; now: number; waking: boolean }) {
  const state = lastState(routine.lastRun);
  const given = givenText(routine.lastRun);
  return (
    <>
      <p className="routine-last" data-state={state} title={routine.lastRun ? fullTime(routine.lastRun.at) : undefined}>
        {state === 'running' ? <SpinnerIcon size={11} /> : state === 'ok' ? <CheckIcon size={11} /> : state === 'none' ? null : <AlertIcon size={11} />}
        <span>{state === 'running' && waking ? waitingWord() : lastText(routine.lastRun, now)}</span>
      </p>
      {given && (
        <p className="routine-given" data-testid="routine-given" data-more={given.more ? '' : undefined} role={given.more ? 'alert' : undefined}>
          {given.more ? <WarningIcon size={11} /> : <GlobeIcon size={11} />}
          <span>{given.text}</span>
        </p>
      )}
    </>
  );
}

/** A routine whose level its agent cannot keep to does not start; said before its time. */
function WillNotStart({ routine }: { routine: Routine }) {
  const internet = routineInternet(useRunner(), routine);
  if (internet?.fit.kind !== 'refuses') return null;
  return (
    <p className="routine-will-not-start" role="status" data-testid="routine-will-not-start">
      <WarningIcon size={12} />
      <span>
        <strong>{t('Will not start.')}</strong> {internet.text} {whereToChange(internet.own)}
      </span>
    </p>
  );
}

/** The tile it keeps current, which may start it too; with its last runs, where a tile or a script starts it. */
function TileKept({ routine, now, titleOf, busy, act }: { routine: Routine; now: number; titleOf: (tile: string) => string } & Doing) {
  const { widget, orphaned, waitingSince } = routine;
  return (
    <>
      {widget && !orphaned && <p className="routine-widget">{tx('Keeps {widget} current', { widget: <strong>{titleOf(widget)}</strong> })}</p>}
      {/* It came due behind another routine's run and waits for its turn. */}
      {waitingSince && (
        <p className="routine-widget routine-waits" data-testid="routine-waits" role="status">
          <ClockIcon size={11} />
          <span>
            {t('Waits for its turn since {when}: another routine is running. It is skipped if it cannot start by {until}.', {
              when: clockTime(Date.parse(waitingSince)),
              until: clockTime(Date.parse(waitingSince) + ROUTINE_WAIT_MINUTES * 60_000),
            })}
          </span>
        </p>
      )}
      {widget && routine.onEvent && !orphaned && (
        <div className="routine-on-event-box">
          <p className="routine-widget routine-on-event">
            <RefreshIcon size={11} />
            <span data-testid="routine-on-event">
              {littleLeft(routine.eventRunsToday, routine.maxEventRuns)
                ? t('Also runs when its tile asks, {runs} of {limit} today', { runs: routine.eventRunsToday, limit: routine.maxEventRuns })
                : t('Also runs when its tile asks')}
            </span>
            <button type="button" className="link-button" disabled={busy !== null} onClick={() => act('no-event', () => updateRoutine(routine.id, { onEvent: false }))}>
              {t('Take that away')}
            </button>
          </p>
          {/* A run may switch the routine on again; this it cannot give back. */}
          <Hint about={t('Take that away')}>{t('Taking this away is the stop that no run can undo; a run may switch the routine on again, but not this.')}</Hint>
        </div>
      )}
      {(routine.onEvent || routine.recentRuns.some((run) => run.by === 'refresh' || run.by === 'job')) && <RecentRuns routine={routine} now={now} />}
    </>
  );
}

const runState = (run: RoutineRunEntry) => (run.ok === null ? 'running' : run.ok ? 'ok' : 'failed');

/**
 * A routine's last runs, each with when, what asked for it and how it went. A script's note is its
 * text: shown as text in quotation marks, never as markup.
 */
function RecentRuns({ routine, now }: { routine: Routine; now: number }) {
  const runs = routine.recentRuns;
  if (runs.length === 0) return null;
  return (
    <ul className="routine-runs" aria-label={t('Recent runs of {title}', { title: routine.title })} data-testid="routine-runs">
      {runs.map((run) => (
        <li key={run.run} className="routine-run" data-by={run.by} data-state={runState(run)}>
          {run.ok === null ? <SpinnerIcon size={10} /> : run.ok ? <CheckIcon size={10} /> : <AlertIcon size={10} />}
          <span className="routine-run-when" title={fullTime(run.at)}>
            {relativeTime(run.at, now)}
          </span>
          <span className="routine-run-by">{askerText(run.by)}</span>
          {run.note !== null && <q className="routine-run-note">{run.note}</q>}
        </li>
      ))}
    </ul>
  );
}

/** The tile that is gone, and the shared ones it may write into. */
function TilesWritten({ routine, titleOf, act }: { routine: Routine; titleOf: (tile: string) => string } & Doing) {
  return (
    <>
      {routine.orphaned && (
        <div className="routine-orphan" role="status">
          <p>{tx('Its tile {widget} is gone, so it is off. Delete it, or switch it on again if the tile comes back.', { widget: <code>{routine.widget}</code> })}</p>
          <button type="button" className="button button-small button-danger" onClick={() => act('delete', () => deleteRoutine(routine.id))}>
            <TrashIcon size={12} /> {t('Delete it')}
          </button>
        </div>
      )}
      {routine.writes.map((name) => (
        <p key={name} className="routine-writes">
          <UsersIcon size={11} />
          <span>{tx('May write {widget} while it is shared.', { widget: <strong>{titleOf(name)}</strong> })}</span>
          <button type="button" className="link-button" onClick={() => act('writes', () => updateRoutine(routine.id, { writes: routine.writes.filter((n) => n !== name) }))}>
            {t('Stop that')}
          </button>
        </p>
      ))}
    </>
  );
}

/** What can be done with it, in words: while it waits for its yes, only Edit, as a proposal is discarded in its own card. */
function Foot({ routine, online, limited, onEdit, busy, act }: { routine: Routine; online: boolean; limited: boolean; onEdit: () => void } & Doing) {
  const [confirming, setConfirming] = useState(false);
  const waiting = !routine.approved;
  const { title } = routine;
  return (
    <div className="routine-foot">
      {!waiting && (
        <button
          type="button"
          className="button button-small"
          aria-label={t('Run {title} now', { title: routine.title })}
          title={!online ? t('Your AI is offline') : limited ? t('Today’s runs are used up') : undefined}
          disabled={busy !== null || !online || limited || lastState(routine.lastRun) === 'running'}
          onClick={() => act('run', () => runRoutine(routine.id))}
        >
          {busy === `${routine.id}:run` ? <SpinnerIcon size={12} /> : <PlayIcon size={12} />}
          {t('Run now')}
        </button>
      )}
      <button type="button" className="button button-small" aria-label={t('Edit {title}', { title: routine.title })} onClick={onEdit}>
        <PencilIcon size={12} />
        {t('Edit')}
      </button>
      {!waiting && (
        <button type="button" className="button button-small" aria-label={t('Delete {title}', { title })} aria-expanded={confirming} onClick={() => setConfirming(true)}>
          <TrashIcon size={12} />
          {t('Delete')}
        </button>
      )}
      {confirming && (
        <AskFirst about={t('Delete {title}?', { title })} yes={t('Delete')} busy={busy === `${routine.id}:delete`} waits={busy !== null} onYes={() => act('delete', () => deleteRoutine(routine.id))} onNo={() => setConfirming(false)}>
          {t('Delete “{title}”? This cannot be undone. To stop it for a while, switch it off.', { title })}
        </AskFirst>
      )}
    </div>
  );
}

function switchTitle(routine: Routine): string {
  if (!routine.approved) return t('Off until you allow it');
  if (!routine.enabled) return t('Off: runs only when you run it now');
  if (!routine.onEvent) return t('On: runs on its schedule');
  return t('On: runs on its schedule and when its tile asks. Taking “Also runs when its tile asks” away is the stop that no run can undo.');
}

/** Off while it waits for the person's yes: it runs on its schedule only once it is allowed. */
function OnSwitch({ routine, busy, onChange }: { routine: Routine; busy: boolean; onChange: (change: RoutineWanted) => void }) {
  return (
    <div className="routine-actions">
      <label className="switch" title={switchTitle(routine)}>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('{title} runs on its schedule', { title: routine.title })}
          checked={routine.enabled && routine.approved}
          disabled={busy || !routine.approved}
          onChange={() => onChange({ enabled: !routine.enabled })}
        />
        <span aria-hidden="true" />
      </label>
    </div>
  );
}
