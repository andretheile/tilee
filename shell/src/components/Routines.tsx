// Server mode: the routines panel. A routine is a prompt that the
// assistant runs by itself on a schedule; its answers appear in the assistant's conversation. The
// panel lists the routines with their next run and last result, adds and edits them (title,
// schedule, prompt, quiet), switches them on and off, runs one now, deletes one, and shows today's
// runs against the daily limit.
//
// A routine that an agent made or changed is a proposal: the panel shows it
// as one, with its whole prompt and schedule, says it is waiting for the user, and offers Allow and
// Discard. The chat shows the same card under the answer of the run that proposed it.
//
// A routine may have a level of internet of its own, which the panel shows and
// the form sets; a proposal with a level other than `off` says in plain words what it wants.
//
// A routine of a widget may also run when that widget's refresh script or job asks: the panel
// says so with how often it did today against its limit, asks the user when
// a builder asked for it (as for writing a shared widget), lists its last runs with what asked for
// each and the script's note as plain text, and the form switches it on and sets the limit.

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  APP_PROPOSED,
  AGENT_LABELS,
  CHANNEL_NAMES,
  EVENT_GAP_MINUTES,
  EVENT_RUNS_DEFAULT,
  EVENT_RUNS_MAX,
  INTERNET_LEVELS,
  ROUTINE_DAY_MAX,
  ROUTINE_TIMES_MAX,
  ROUTINE_WAIT_MINUTES,
  internetFit,
  parseWidgetRef,
  type ChannelName,
  type ChannelsResponse,
  type InternetFit,
  type InternetLevel,
  type Routine,
  type RoutineAsker,
  type RoutineInput,
  type RoutineLastRun,
  type RoutineRunEntry,
  type RoutineSchedule,
  type Weekday,
} from '../shared/index.ts';
import { useAction } from '../action.ts';
import { availability, untilText } from '../availability.ts';
import { canReach, errorSentence, HubError, isWaking, notWoken, offlineSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, formatNumber, language, t, tx } from '../i18n/index.ts';
import { cannotText, inlineLevelName, levelName, levelText, ROUTINE_WANTS } from '../internet.ts';
import { AlertIcon, CheckIcon, ClockIcon, GlobeIcon, LockIcon, PencilIcon, PlayIcon, PlusIcon, RefreshIcon, SendIcon, SpinnerIcon, TrashIcon, UsersIcon, WarningIcon } from './icons.tsx';
import { givenOf } from './OtherServers.tsx';
import { audienceSentence } from './Tile.tsx';
import { saidText } from '../i18n/said.ts';
import { waitingWord } from './Waking.tsx';
import { SettingsFoot, useUnsaved } from './settings-foot.tsx';
import { settingsPlace } from '../settings-place.ts';
import { shownTitle } from '../tile-names.ts';

const TITLE_MAX = 60;
const PROMPT_MAX = 4000;
const EVERY_MIN = 15;
const WEEK: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** A time of day in the page's language and the browser's time zone: "07:05". */
function clockTime(ms: number): string {
  return formatDate(ms, { hour: '2-digit', minute: '2-digit' });
}

/** A weekday's name in the page's language: "Monday", "Mon"; "Montag", "Mo.". 1 January 2024 was a Monday. */
function dayName(day: Weekday, form: 'long' | 'short'): string {
  return formatDate(Date.UTC(2024, 0, 1 + WEEK.indexOf(day), 12), { weekday: form, timeZone: 'UTC' });
}


function errorText(error: unknown): string {
  if (notWoken(error)) return errorSentence(error);
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return offlineSentence(error);
      case 'routine_running':
        return t('A routine is running already. Try again when it is done.');
      case 'daily_limit':
        return t('Today’s routine runs are used up. Routines wait for tomorrow.');
      case 'no_active_agent':
        return t('Connect your AI first.');
      case 'not_signed_in':
        return t('Sign in to your agent again first.');
      case 'not_approved':
        return t('This routine waits for you: allow it first.');
      case 'on_event_needs_widget':
        return t('Choose the tile it keeps current first: only that tile can ask for it.');
      default:
        return errorSentence(error);
    }
  }
  return t("Can't reach the hub. Check your connection and try again.");
}

/** "07:00", "07:00 and 19:00", "07:00, 11:00, 15:00 and 19:00". */
function timesText(times: readonly string[]): string {
  if (times.length <= 1) return times.join('');
  return t('{list} and {last}', { list: times.slice(0, -1).join(', '), last: times.at(-1)! });
}

/**
 * "Every day at 07:00", "Weekdays at 07:00 and 19:00", "Mon, Wed at 18:30", "Every hour", "Every 45 minutes",
 * "On day 22 of the month at 10:00".
 * `inline` is the form inside a sentence: all lowercase in English; in German only the
 * first letter, and not of a list of days ("Mo., Mi. um 18:30"), whose names keep their capitals.
 */
export function scheduleText(schedule: RoutineSchedule, inline = false): string {
  const text = scheduleWords(schedule);
  if (!inline) return text;
  if (language() === 'en') return text.toLowerCase();
  const list = schedule.kind === 'daily' && (schedule.days?.length ?? 0) > 1 && (schedule.days?.length ?? 0) < 7 && !isWeekdays(schedule.days ?? []) && !isWeekend(schedule.days ?? []);
  return list ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

const isWeekdays = (days: readonly Weekday[]) => days.length === 5 && !days.includes('sat') && !days.includes('sun');
const isWeekend = (days: readonly Weekday[]) => days.length === 2 && days.includes('sat') && days.includes('sun');

function scheduleWords(schedule: RoutineSchedule): string {
  if (schedule.kind === 'every') {
    const { minutes } = schedule;
    if (minutes % 60 === 0) return minutes === 60 ? t('Every hour') : t('Every {hours} hours', { hours: minutes / 60 });
    return t('Every {minutes} minutes', { minutes });
  }
  if (schedule.kind === 'monthly') return t('On day {day} of the month at {time}', { day: schedule.day, time: schedule.time });
  const days = schedule.days ?? [];
  const time = timesText(schedule.times);
  if (days.length === 0 || days.length === 7) return t('Every day at {time}', { time });
  if (isWeekdays(days)) return t('Weekdays at {time}', { time });
  if (isWeekend(days)) return t('Weekends at {time}', { time });
  if (days.length === 1) return t('{day}s at {time}', { day: dayName(days[0]!, 'long'), time });
  return t('{days} at {time}', { days: WEEK.filter((day) => days.includes(day)).map((day) => dayName(day, 'short')).join(', '), time });
}

/** A time for "Add a time": the first whole hour after the last one that is not taken, else after midnight. */
function laterTime(times: readonly string[]): string {
  const last = Number((times.at(-1) ?? '07:00').slice(0, 2));
  for (let step = 1; step <= 24; step++) {
    const time = `${String((last + step) % 24).padStart(2, '0')}:00`;
    if (!times.includes(time)) return time;
  }
  return '12:00';
}

type LastState = 'none' | 'running' | 'ok' | 'failed' | 'skipped';

function lastState(last: RoutineLastRun | null): LastState {
  if (!last) return 'none';
  if (last.skipped) return 'skipped';
  if (last.ok === null) return 'running';
  return last.ok ? 'ok' : 'failed';
}

/**
 * What the last run was given of the internet, once it has ended and
 * the workspace said: as chosen, less, or more than chosen, which stopped it.
 */
function givenText(last: RoutineLastRun | null): { text: string; more: boolean } | null {
  const internet = last?.internet;
  if (!internet || !internet.given || last.ok === null) return null;
  const { asked, given } = internet;
  if (given === asked) return { text: t('Internet: {level}', { level: levelName(given) }), more: false };
  const less = INTERNET_LEVELS.indexOf(given) < INTERNET_LEVELS.indexOf(asked);
  return less
    ? { text: t('Internet: {given}, less than “{asked}”', { given: levelName(given), asked: levelName(asked) }), more: false }
    : {
        text: t('Given more internet than you chose: {given}, not “{asked}”. It was stopped at once.', { given: levelName(given), asked: levelName(asked) }),
        more: true,
      };
}

function lastText(last: RoutineLastRun | null, now: number): string {
  if (!last) return t('Not run yet');
  const when = relativeTime(last.at, now);
  // A skipped run's reason and a failed run's message: the hub's and the runner's sentences, in the
  // page's language by their codes.
  const message = last.message ? saidText(last.message, last.messageSaid) : null;
  if (last.skipped) return t('{reason} ({when})', { reason: message ?? t('Skipped'), when });
  if (last.ok === null) return t('Running now');
  if (last.ok) return t('Ran {when}', { when });
  return message ? t('Failed {when}: {message}', { when, message }) : t('Failed {when}', { when });
}

/** What asked for a run. */
function askerText(by: RoutineAsker): string {
  switch (by) {
    case 'schedule':
      return t('On its schedule');
    case 'user':
      return t('Run by you');
    case 'refresh':
      return t('Asked for by its tile’s refresh script');
    case 'job':
      return t('Asked for by a job of its tile');
  }
}

/**
 * A routine's last runs, each with when, what asked for it and how it went. A script's note is its
 * text: shown as text in quotation marks, never as markup.
 */
function RecentRuns({ routine, now }: { routine: Routine; now: number }) {
  const runs = routine.recentRuns;
  if (runs.length === 0) return null;
  const state = (run: RoutineRunEntry) => (run.ok === null ? 'running' : run.ok ? 'ok' : 'failed');
  return (
    <ul className="routine-runs" aria-label={t('Recent runs of {title}', { title: routine.title })} data-testid="routine-runs">
      {runs.map((run) => (
        <li key={run.run} className="routine-run" data-by={run.by} data-state={state(run)}>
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

/**
 * What an agent changed since the user allowed the routine: each
 * field that differs, as it was and as it is now. Empty for a routine the user never allowed.
 */
function routineChanges(routine: Routine, titleOf: (name: string) => string = (name) => name): { field: string; label: string; before: string; after: string }[] {
  const was = routine.lastAllowed;
  if (!was) return [];
  const speaks = (quiet: boolean) => (quiet ? t('only when there is something to say') : t('every time'));
  const keeps = (widget: string | null) => (widget ? titleOf(widget) : t('no tile'));
  const reaches = (level: InternetLevel | null) => (level ? levelName(level) : t('your level for routines'));
  const out: { field: string; label: string; before: string; after: string }[] = [];
  if (was.title !== routine.title) out.push({ field: 'title', label: t('Name#routine'), before: was.title, after: routine.title });
  if (JSON.stringify(was.schedule) !== JSON.stringify(routine.schedule)) {
    out.push({ field: 'schedule', label: t('When'), before: was.schedule ? scheduleText(was.schedule) : t('unknown'), after: scheduleText(routine.schedule) });
  }
  if (was.quiet !== routine.quiet) out.push({ field: 'quiet', label: t('Answers'), before: speaks(was.quiet), after: speaks(routine.quiet) });
  if (was.widget !== routine.widget) out.push({ field: 'widget', label: t('Keeps current'), before: keeps(was.widget), after: keeps(routine.widget) });
  if (was.internet !== routine.internet) out.push({ field: 'internet', label: t('Internet'), before: reaches(was.internet), after: reaches(routine.internet) });
  if (was.prompt !== routine.prompt) out.push({ field: 'prompt', label: t('What the assistant does'), before: was.prompt, after: routine.prompt });
  return out;
}

/**
 * What the agent that runs routines does with a routine's level of internet:
 * the routine's own level, else the user's level for routines. Null when the agent gives that level,
 * or its runner has not reported it.
 */
function routineInternet(state: ClientState, routine: Routine): { level: InternetLevel; fit: InternetFit; text: string; own: boolean } | null {
  const active = state.agents?.active ?? null;
  const levels = active ? state.agents?.agents[active]?.internetLevels : undefined;
  const level = routine.internet ?? state.models?.internet.routine ?? null;
  if (!active || !levels || !level) return null;
  const fit = internetFit(level, levels);
  const text = cannotText(AGENT_LABELS[active], level, levels);
  if (!fit || fit.kind === 'gives' || !text) return null;
  return { level, fit, text, own: routine.internet !== null };
}

/** Where the routine's level is changed: its own in the form, else the user's for routines in the settings. */
function whereToChange(own: boolean): string {
  return own ? t('Change its internet with Edit.') : t('It follows your level for routines, in {place}.', { place: settingsPlace('agent') });
}

/** The proposal's "When": the schedule, whether it is switched on, and whether it speaks every time. */
function proposalWhen(routine: Routine): string {
  const schedule = scheduleText(routine.schedule);
  if (routine.enabled) return routine.quiet ? t('{schedule}, quiet', { schedule }) : t('{schedule}, answers every time', { schedule });
  return routine.quiet ? t('{schedule} (switched off), quiet', { schedule }) : t('{schedule} (switched off), answers every time', { schedule });
}

interface ProposalProps {
  routine: Routine;
  client: BoardClient;
  /** The widget's title for a name, when the board knows it. */
  titleOf?: (name: string) => string;
  /** Where it is shown: the routines panel, or the chat under the run that proposed it. */
  place: 'panel' | 'chat';
}

/**
 * A routine an agent made or changed, shown in full so that the user can
 * judge it: its schedule, whether it speaks, the widget it keeps, the widgets it asks to write, and
 * its whole prompt. Allow lets it run; Discard deletes it. Once allowed, the chat's card says so.
 */
export function RoutineProposal({ routine, client, titleOf = (name) => name, place }: ProposalProps) {
  const { busy, error, run } = useAction(errorText);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  // The level the routine runs at needs the user's level for routines.
  useEffect(() => {
    if (!client.getState().models) void client.loadModels();
  }, [client]);
  const internet = routineInternet(state, routine);
  const act = (which: 'allow' | 'discard') => run(() => (which === 'allow' ? client.updateRoutine(routine.id, { approved: true }) : client.deleteRoutine(routine.id)), which);
  if (routine.approved) {
    return (
      <div className="routine-proposal" data-state="allowed" data-routine={routine.id}>
        <p className="routine-proposal-head">
          <CheckIcon size={12} />
          <span>
            {routine.enabled
              ? tx('You allowed the routine {title}: {schedule}.', { title: <strong>{routine.title}</strong>, schedule: scheduleText(routine.schedule, true) })
              : tx('You allowed the routine {title}: {schedule}, switched off for now.', { title: <strong>{routine.title}</strong>, schedule: scheduleText(routine.schedule, true) })}
          </span>
        </p>
      </div>
    );
  }
  const changes = routineChanges(routine, titleOf);
  const changed = routine.lastAllowed !== null;
  return (
    <div className="routine-proposal" data-state="waiting" data-routine={routine.id} role="group" aria-label={t('Routine “{title}”: waiting for you', { title: routine.title })}>
      <p className="routine-proposal-head">
        <WarningIcon size={13} />
        <span>
          {changed
            ? place === 'chat'
              ? tx('This run changed the routine {title} after you allowed it.', { title: <strong>{routine.title}</strong> })
              : t('Your agent changed this routine after you allowed it.')
            : place === 'chat'
              ? tx('This run proposed the routine {title}, or changed it.', { title: <strong>{routine.title}</strong> })
              : routine.proposedRun === APP_PROPOSED
                ? t('An app you connected proposed this routine.')
                : routine.proposedRun
                ? t('Your agent proposed this routine, or changed it.')
                : t('Your agent may have made this routine, or it was made before routines needed your consent.')}{' '}
          {t('It does not run until you allow it. Its runs can read what your assistant reads, such as mail and web pages.')}
        </span>
      </p>
      {routine.internet !== null && routine.internet !== 'off' && (
        <p className="routine-proposal-internet" data-testid="routine-wants-internet" data-level={routine.internet}>
          <GlobeIcon size={13} />
          <span>
            <strong>{ROUTINE_WANTS[routine.internet]()}</strong> {levelText(routine.internet)}
          </span>
        </p>
      )}
      {internet && (
        <p className="routine-proposal-internet routine-internet-fit" data-testid="routine-internet-fit" data-fit={internet.fit.kind}>
          {internet.fit.kind === 'refuses' ? <WarningIcon size={13} /> : <GlobeIcon size={13} />}
          <span>
            {internet.fit.kind === 'refuses' ? <strong>{t('As it is, it will not start.')} </strong> : null}
            {internet.text} {internet.fit.kind === 'refuses' ? whereToChange(internet.own) : ''}
          </span>
        </p>
      )}
      {changes.length > 0 && (
        <dl className="routine-proposal-what routine-proposal-changes" data-testid="routine-changes" aria-label={t('What changed')}>
          {changes.map((change) => (
            <div key={change.field} className="routine-change" data-field={change.field}>
              <dt>{t('{label}, before', { label: change.label })}</dt>
              <dd>{change.field === 'prompt' ? <pre className="routine-proposal-prompt routine-change-before">{change.before}</pre> : <span className="routine-change-before">{change.before}</span>}</dd>
              {change.field !== 'prompt' && (
                <>
                  <dt>{t('{label}, now', { label: change.label })}</dt>
                  <dd className="routine-change-after">{change.after}</dd>
                </>
              )}
            </div>
          ))}
        </dl>
      )}
      <dl className="routine-proposal-what">
        <dt>{t('When')}</dt>
        <dd>{proposalWhen(routine)}</dd>
        {routine.widget && (
          <>
            <dt>{t('Keeps current')}</dt>
            <dd>{titleOf(routine.widget)}</dd>
          </>
        )}
        {routine.wantsWrites.length > 0 && (
          <>
            <dt>{t('Asks to write')}</dt>
            <dd>{t('{widgets} (you answer that separately)', { widgets: routine.wantsWrites.map(titleOf).join(', ') })}</dd>
          </>
        )}
        {routine.widget && (routine.wantsOnEvent || routine.onEvent) && (
          <>
            <dt>{t('When its tile asks')}</dt>
            <dd>{routine.onEvent ? t('Runs then too') : t('Asks to run then too (you answer that separately)')}</dd>
          </>
        )}
        <dt>{changes.some((c) => c.field === 'prompt') ? t('What the assistant does now') : t('What the assistant does')}</dt>
        <dd>
          <pre className="routine-proposal-prompt">{routine.prompt}</pre>
        </dd>
      </dl>
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void act('allow')}>
          {busy === 'allow' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
          {t('Allow')}
        </button>
        <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void act('discard')}>
          {busy === 'discard' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />}
          {t('Discard')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

interface RoutinesPanelProps {
  state: ClientState;
  client: BoardClient;
  /** The title over the panel while a routine is made or changed; null for the entry's own. */
  onTitle: (title: string | null) => void;
}

/** The settings' Routines: the account's routines, their runs today, and making or changing one. */
export function RoutinesPanel({ state, client, onTitle }: RoutinesPanelProps) {
  const now = useNow(20_000);
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const data = state.routines;
  // A run started now wakes a sleeping workspace and waits for it in its queue,
  // and a routine that comes due wakes it too: nothing is skipped for sleeping.
  const online = canReach(state.board?.workspace);
  const waking = isWaking(state.board?.workspace);
  const limited = data ? data.runsToday >= data.dailyLimit : false;
  // While the agent is paused or its time is up, routines that come due are skipped.
  const active = state.agents?.active ?? null;
  const available = active ? availability(state.agents?.agents[active], now) : null;
  const unavailable =
    active && available?.kind === 'paused'
      ? available.until === null
        ? t('{agent} is paused until you resume it: routines that come due are skipped. Resume it in {place}.', { agent: AGENT_LABELS[active], place: settingsPlace('agents') })
        : t('{agent} is paused until {until}: routines that come due are skipped. Resume it in {place}.', { agent: AGENT_LABELS[active], until: untilText(available.until, now), place: settingsPlace('agents') })
      : active && available?.kind === 'time-up'
        ? t('The time you chose for {agent} is up: routines that come due are skipped until you sign in again.', { agent: AGENT_LABELS[active] })
        : null;
  // After a takeover, routines wait until the user chooses an agent by hand.
  const tookOver = state.agents?.activeChosenBy === 'takeover' ? active : null;
  // The user's own widgets, for the widget a routine keeps current.
  const widgets = Object.entries(state.board?.widgets ?? {})
    .filter(([name]) => !parseWidgetRef(name))
    .map(([name, info]) => ({ name, title: shownTitle(info.manifest) }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const titleOf = (name: string) => widgets.find((w) => w.name === name)?.title ?? name;
  const internetOf = (routine: Routine) => routineInternet(state, routine);
  const audienceOf = (name: string) => audienceSentence(state.shares?.widgets[name], givenOf(state, name));

  useEffect(() => {
    void client.loadRoutines();
    // The user's level for routines, which the form names.
    void client.loadModels();
    // Where a routine's result can be told besides the board.
    if (state.board?.mode === 'server') void client.loadChannels();
  }, [client]);

  const act = async (key: string, id: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setErrors(({ [id]: _, ...rest }) => rest);
    try {
      await action();
    } catch (failure) {
      setErrors((e) => ({ ...e, [id]: errorText(failure) }));
    } finally {
      setBusy(null);
    }
  };

  const title = editing === 'new' ? t('New routine') : editing ? t('Edit “{title}”', { title: editing.title }) : null;
  useEffect(() => {
    onTitle(title);
  }, [title, onTitle]);
  useEffect(() => () => onTitle(null), [onTitle]);

  return (
      <div className="settings-body routines-panel">
        {editing ? (
          <RoutineForm
            key={editing === 'new' ? 'new' : editing.id}
            routine={editing === 'new' ? null : editing}
            widgets={widgets}
            taken={new Map((data?.routines ?? []).filter((r) => r.widget).map((r) => [r.widget ?? '', r.id]))}
            routineLevel={state.models?.internet.routine ?? null}
            levelNote={(level) => {
              // What the agent that runs routines really gives here.
              const info = active ? state.agents?.agents[active] : undefined;
              if (!active || !info) return null;
              return cannotText(AGENT_LABELS[active], level, info.internetLevels);
            }}
            onCancel={() => setEditing(null)}
            onSave={async (input) => {
              if (editing === 'new') await client.createRoutine(input);
              else await client.updateRoutine(editing.id, input);
              setEditing(null);
            }}
          />
        ) : (
          <>
            {data && (
              <div className="routine-usage" data-limited={limited ? '' : undefined}>
                <div className="routine-usage-text">
                  <span>{t('Runs today')}</span>
                  <strong>{t('{runs} of {limit}', { runs: data.runsToday, limit: data.dailyLimit })}</strong>
                </div>
                <div
                  className="routine-meter"
                  role="meter"
                  aria-label={t('Routine runs today')}
                  aria-valuemin={0}
                  aria-valuemax={data.dailyLimit}
                  aria-valuenow={data.runsToday}
                >
                  <span style={{ width: `${Math.min(100, (data.runsToday / data.dailyLimit) * 100)}%` }} />
                </div>
                {limited && <p className="routine-usage-note">{t('The daily limit is reached: routines wait for tomorrow.')}</p>}
              </div>
            )}
            {data && !online && (
              <p className="dialog-notice" role="status">
                {state.workspaceMode === 'hub'
                  ? t("You don't have a workspace yet. Routines run there, with your AI.")
                  : t('Your workspace is offline: routines that come due now are skipped.')}
              </p>
            )}
            {data && online && unavailable && (
              <p className="dialog-notice" role="status" data-testid="routines-unavailable">
                {unavailable}
              </p>
            )}
            {data && !unavailable && tookOver && (
              <div className="dialog-notice routines-took-over" role="status" data-testid="routines-took-over">
                <span>
                  {t('{agent} took over the chat by itself when the agent you chose was signed out. Routines that come due are skipped until you choose the agent for them.', {
                    agent: AGENT_LABELS[tookOver],
                  })}
                </span>
                <button type="button" className="button button-small button-primary" onClick={() => void client.setActiveAgent(tookOver).catch(() => {})}>
                  {t('Choose {agent}', { agent: AGENT_LABELS[tookOver] })}
                </button>
              </div>
            )}

            {!data ? (
              <p className="share-hint">{state.routinesError ?? t('Loading…')}</p>
            ) : data.routines.length === 0 ? (
              <div className="routines-empty">
                <span className="chat-empty-icon" aria-hidden="true">
                  <ClockIcon size={18} />
                </span>
                <p className="chat-empty-title">{t('No routines yet')}</p>
                <p>{t('For example: every weekday at 07:00, look at my calendar and the weather, and put what matters into Today.')}</p>
              </div>
            ) : (
              <ul className="routine-list" aria-label={t('Your routines')}>
                {data.routines.map((routine) => {
                  const last = lastState(routine.lastRun);
                  const deleting = confirming === routine.id;
                  const waiting = !routine.approved;
                  return (
                    <li
                      key={routine.id}
                      className="routine-row"
                      data-routine={routine.id}
                      data-enabled={routine.enabled ? '' : undefined}
                      data-waiting={waiting ? '' : undefined}
                    >
                      <div className="routine-main">
                        <p className="routine-title">
                          <span>{routine.title}</span>
                          {routine.quiet && (
                            <span className="routine-quiet" title={t('Only tells you when there is something to say')}>
                              {t('Quiet')}
                            </span>
                          )}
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
                        <p className="routine-schedule">
                          <ClockIcon size={12} />
                          {scheduleText(routine.schedule)}
                          {waiting ? (
                            <span className="routine-next routine-waiting">· {t('waiting for you')}</span>
                          ) : routine.enabled && routine.nextRun ? (
                            <span className="routine-next" title={fullTime(routine.nextRun)}>
                              · {t('next {when}', { when: relativeTime(routine.nextRun, now) })}
                            </span>
                          ) : (
                            <span className="routine-next">· {t('off#routine')}</span>
                          )}
                        </p>
                        <p className="routine-last" data-state={last} title={routine.lastRun ? fullTime(routine.lastRun.at) : undefined}>
                          {last === 'running' ? <SpinnerIcon size={11} /> : last === 'ok' ? <CheckIcon size={11} /> : last === 'none' ? null : <AlertIcon size={11} />}
                          <span>{last === 'running' && waking ? waitingWord() : lastText(routine.lastRun, now)}</span>
                        </p>
                        {givenText(routine.lastRun) && (
                          <p className="routine-given" data-testid="routine-given" data-more={givenText(routine.lastRun)!.more ? '' : undefined} role={givenText(routine.lastRun)!.more ? 'alert' : undefined}>
                            {givenText(routine.lastRun)!.more ? <WarningIcon size={11} /> : <GlobeIcon size={11} />}
                            <span>{givenText(routine.lastRun)!.text}</span>
                          </p>
                        )}
                        {/* A routine whose level its agent cannot keep to does not start; said before its time. */}
                        {!waiting && internetOf(routine)?.fit.kind === 'refuses' && (
                          <p className="routine-will-not-start" role="status" data-testid="routine-will-not-start">
                            <WarningIcon size={12} />
                            <span>
                              <strong>{t('Will not start.')}</strong> {internetOf(routine)!.text} {whereToChange(internetOf(routine)!.own)}
                            </span>
                          </p>
                        )}
                        {waiting && <RoutineProposal routine={routine} client={client} titleOf={titleOf} place="panel" />}
                        {routine.widget && !routine.orphaned && !waiting && (
                          <p className="routine-widget">{tx('Keeps {widget} current', { widget: <strong>{titleOf(routine.widget)}</strong> })}</p>
                        )}
                        {/* Started by its widget too, with today's count against its limit. */}
                        {/* It came due behind another routine's run and waits for its turn. */}
                        {routine.waitingSince && !waiting && (
                          <p className="routine-widget routine-waits" data-testid="routine-waits" role="status">
                            <ClockIcon size={11} />
                            <span>
                              {t('Waits for its turn since {when}: another routine is running. It is skipped if it cannot start by {until}.', {
                                when: clockTime(Date.parse(routine.waitingSince)),
                                until: clockTime(Date.parse(routine.waitingSince) + ROUTINE_WAIT_MINUTES * 60_000),
                              })}
                            </span>
                          </p>
                        )}
                        {routine.widget && routine.onEvent && !routine.orphaned && !waiting && (
                          <div className="routine-on-event-box">
                            <p className="routine-widget routine-on-event">
                              <RefreshIcon size={11} />
                              <span data-testid="routine-on-event">
                                {t('Also runs when its tile asks')}
                                {' · '}
                                {t('{runs} of {limit} today', { runs: routine.eventRunsToday, limit: routine.maxEventRuns })}
                              </span>
                              <button
                                type="button"
                                className="link-button"
                                disabled={busy !== null}
                                onClick={() => void act(`no-event:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { onEvent: false }))}
                              >
                                {t('Take that away')}
                              </button>
                            </p>
                            {/* A run may switch the routine on again; this it cannot give back. */}
                            <p className="routine-on-event-hint" data-testid="routine-on-event-hint">
                              {t('Taking this away is the stop that no run can undo; a run may switch the routine on again, but not this.')}
                            </p>
                          </div>
                        )}
                        {(routine.onEvent || routine.recentRuns.some((run) => run.by === 'refresh' || run.by === 'job')) && !waiting && <RecentRuns routine={routine} now={now} />}
                        {routine.orphaned && (
                          <div className="routine-orphan" role="status">
                            <p>
                              {tx('Its tile {widget} is gone, so it is off. Delete it, or switch it on again if the tile comes back.', { widget: <code>{routine.widget}</code> })}
                            </p>
                            <button
                              type="button"
                              className="button button-small button-danger"
                              onClick={() => void act(`delete:${routine.id}`, routine.id, () => client.deleteRoutine(routine.id))}
                            >
                              <TrashIcon size={12} /> {t('Delete it')}
                            </button>
                          </div>
                        )}
                        {routine.writes.map((name) => (
                          <p key={name} className="routine-writes">
                            <UsersIcon size={11} />
                            <span>{tx('May write {widget} while it is shared.', { widget: <strong>{titleOf(name)}</strong> })}</span>
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => void act(`writes:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { writes: routine.writes.filter((n) => n !== name) }))}
                            >
                              {t('Stop that')}
                            </button>
                          </p>
                        ))}
                        {/* The question about a shared widget comes once the routine itself is allowed. */}
                        {!waiting && routine.wantsWrites.map((name) => (
                          <div key={name} className="routine-ask" role="group" aria-label={t('{routine} asks to write {widget}', { routine: routine.title, widget: titleOf(name) })}>
                            <p className="routine-ask-text">
                              <LockIcon size={12} />
                              <span>
                                {tx('{routine} asks to write into {widget}.', { routine: <strong>{routine.title}</strong>, widget: <strong>{titleOf(name)}</strong> })} {audienceOf(name)}{' '}
                                {t('Its runs read things like mail and web pages: agree only if what it writes may be seen there.')}
                              </span>
                            </p>
                            <div className="routine-ask-actions">
                              <button
                                type="button"
                                className="button button-small button-primary"
                                disabled={busy !== null}
                                onClick={() =>
                                  void act(`allow:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { writes: [...routine.writes, name] }))
                                }
                              >
                                {t('Allow')}
                              </button>
                              <button
                                type="button"
                                className="button button-small"
                                disabled={busy !== null}
                                onClick={() =>
                                  void act(`decline:${routine.id}`, routine.id, () =>
                                    client.updateRoutine(routine.id, { wantsWrites: routine.wantsWrites.filter((n) => n !== name) }),
                                  )
                                }
                              >
                                {t('Decline')}
                              </button>
                            </div>
                          </div>
                        ))}
                        {/* A builder asked that the widget may start it; the user answers, as for writing a shared widget. */}
                        {!waiting && routine.widget && routine.wantsOnEvent && (
                          <div className="routine-ask" role="group" aria-label={t('{widget} asks to start {routine}', { widget: titleOf(routine.widget), routine: routine.title })} data-testid="routine-ask-on-event">
                            <p className="routine-ask-text">
                              <LockIcon size={12} />
                              <span>
                                {tx('The refresh script or a job of {widget} asks to start {routine} when it notices something, such as a new entry.', {
                                  widget: <strong>{titleOf(routine.widget)}</strong>,
                                  routine: <strong>{routine.title}</strong>,
                                })}{' '}
                                {t('Each such run uses your agent like any routine run: at most {max} a day, at least {gap} minutes apart.', { max: routine.maxEventRuns, gap: EVENT_GAP_MINUTES })}{' '}
                                {t('What the script tells the run is passed on as its text, never as an instruction.')}
                              </span>
                            </p>
                            <div className="routine-ask-actions">
                              <button
                                type="button"
                                className="button button-small button-primary"
                                disabled={busy !== null}
                                onClick={() => void act(`event:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { onEvent: true }))}
                              >
                                {t('Allow')}
                              </button>
                              <button
                                type="button"
                                className="button button-small"
                                disabled={busy !== null}
                                onClick={() => void act(`no-event:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { wantsOnEvent: false }))}
                              >
                                {t('Decline')}
                              </button>
                            </div>
                          </div>
                        )}
                        {/* Where its result is told besides the board, the user's to choose. */}
                        {!waiting && <RoutineTell routine={routine} channels={state.channels} busy={busy !== null} onChange={(patch) => void act(`tell:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, patch))} />}
                        {errors[routine.id] && (
                          <p className="form-error routine-error" role="alert">
                            {errors[routine.id]}
                          </p>
                        )}
                        {/* What can be done with it, in words: while it waits for its yes, only Edit. */}
                        <div className="routine-foot">
                          {!waiting && (
                            <button
                              type="button"
                              className="button button-small"
                              aria-label={t('Run {title} now', { title: routine.title })}
                              title={!online ? t('Your workspace is offline') : limited ? t('Today’s runs are used up') : undefined}
                              disabled={busy !== null || !online || limited || last === 'running'}
                              onClick={() => void act(`run:${routine.id}`, routine.id, () => client.runRoutine(routine.id))}
                            >
                              {busy === `run:${routine.id}` ? <SpinnerIcon size={12} /> : <PlayIcon size={12} />}
                              {t('Run now')}
                            </button>
                          )}
                          <button type="button" className="button button-small" aria-label={t('Edit {title}', { title: routine.title })} onClick={() => setEditing(routine)}>
                            <PencilIcon size={12} />
                            {t('Edit')}
                          </button>
                          {/* A proposal is discarded in its own card. */}
                          {waiting ? null : deleting ? (
                            <button
                              type="button"
                              className="button button-small button-danger"
                              onBlur={() => setConfirming(null)}
                              onClick={() => void act(`delete:${routine.id}`, routine.id, () => client.deleteRoutine(routine.id))}
                            >
                              <TrashIcon size={12} />
                              {t('Delete')}
                            </button>
                          ) : (
                            <button type="button" className="button button-small" aria-label={t('Delete {title}', { title: routine.title })} onClick={() => setConfirming(routine.id)}>
                              <TrashIcon size={12} />
                              {t('Delete')}
                            </button>
                          )}
                        </div>
                      </div>
                      {/* Off while it waits for the person's yes: it runs on its schedule only once it is allowed. */}
                      <div className="routine-actions">
                        <label
                          className="switch"
                          title={
                            waiting
                              ? t('Off until you allow it')
                              : routine.enabled
                                ? routine.onEvent
                                  ? t('On: runs on its schedule and when its tile asks. Taking “Also runs when its tile asks” away is the stop that no run can undo.')
                                  : t('On: runs on its schedule')
                                : t('Off: runs only when you run it now')
                          }
                        >
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={t('{title} runs on its schedule', { title: routine.title })}
                            checked={routine.enabled && !waiting}
                            disabled={busy !== null || waiting}
                            onChange={() => void act(`toggle:${routine.id}`, routine.id, () => client.updateRoutine(routine.id, { enabled: !routine.enabled }))}
                          />
                          <span aria-hidden="true" />
                        </label>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="entry-actions">
              <button type="button" className="button" disabled={!data || data.routines.length >= 20} onClick={() => setEditing('new')}>
                <PlusIcon size={13} />
                {t('Add a routine')}
              </button>
            </div>
          </>
        )}
      </div>
  );
}

interface RoutineFormProps {
  routine: Routine | null;
  /** The user's widgets, and which have a routine of their own already. */
  widgets: { name: string; title: string }[];
  taken: Map<string, string>;
  /** The user's level of internet for routines, which a routine without its own follows. */
  routineLevel: InternetLevel | null;
  /** What the workspace gives of a level instead, or null when it gives it. */
  levelNote: (level: InternetLevel) => string | null;
  onSave: (input: RoutineInput) => Promise<void>;
  onCancel: () => void;
}

function RoutineForm({ routine, widgets, taken, routineLevel, levelNote, onSave, onCancel }: RoutineFormProps) {
  const initial = routine?.schedule;
  const [title, setTitle] = useState(routine?.title ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [kind, setKind] = useState<RoutineSchedule['kind']>(initial?.kind ?? 'daily');
  const [times, setTimes] = useState<string[]>(initial?.kind === 'daily' ? initial.times : ['07:00']);
  const [days, setDays] = useState<Weekday[]>(initial?.kind === 'daily' ? (initial.days ?? []) : []);
  const [minutes, setMinutes] = useState(String(initial?.kind === 'every' ? initial.minutes : 60));
  const [monthDay, setMonthDay] = useState(String(initial?.kind === 'monthly' ? initial.day : 1));
  const [monthTime, setMonthTime] = useState(initial?.kind === 'monthly' ? initial.time : '10:00');
  const [quiet, setQuiet] = useState(routine?.quiet ?? true);
  const [widget, setWidget] = useState(routine?.widget ?? '');
  const [internet, setInternet] = useState<InternetLevel | ''>(routine?.internet ?? '');
  const effectiveLevel: InternetLevel | null = internet || routineLevel;
  // Whether its widget may start it, and how often a day.
  const [onEvent, setOnEvent] = useState(routine?.onEvent ?? false);
  const [maxEventRuns, setMaxEventRuns] = useState(String(routine?.maxEventRuns ?? EVENT_RUNS_DEFAULT));
  // Whether it arranges the board each morning: at most one routine does, and the hub moves the mark.
  const [arranges, setArranges] = useState(routine?.arranges ?? false);
  // Whether it goes through the assistant's notes: at most one does, and none that keeps a tile current.
  const [tidies, setTidies] = useState(routine?.tidies ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // "Every [ 60 ] minutes": one sentence with the field in its place, in each language.
  const [everyBefore = '', everyAfter = ''] = t('Every {minutes} minutes#field', { minutes: '{minutes}' }).split('{minutes}').map((part) => part.trim());
  // "On day [ 22 ] of the month at [ 10:00 ]", as a sentence too.
  const month = t('On day {day} of the month at {time}#field', { day: '{day}', time: '{time}' }).split(/(\{day\}|\{time\})/).map((part) => part.trim()).filter(Boolean);

  useEffect(() => titleRef.current?.focus(), []);
  const formId = useId();
  const typed = JSON.stringify([title, prompt, kind, times, days, minutes, monthDay, monthTime, quiet, widget, internet, onEvent, maxEventRuns, arranges, tidies]);
  const [untouched] = useState(typed);
  useUnsaved(!busy && typed !== untouched);

  const schedule = (): RoutineSchedule | string => {
    if (kind === 'every') {
      const n = Number(minutes);
      if (!Number.isInteger(n) || n < EVERY_MIN) return t('Run it every {minutes} minutes or less often.', { minutes: EVERY_MIN });
      return { kind: 'every', minutes: n };
    }
    const isTime = (time: string) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time);
    if (kind === 'monthly') {
      const day = Number(monthDay);
      if (!Number.isInteger(day) || day < 1 || day > ROUTINE_DAY_MAX) return t('Choose a day from 1 to {max}: every month has it.', { max: ROUTINE_DAY_MAX });
      return isTime(monthTime) ? { kind: 'monthly', day, time: monthTime } : t('Choose a time of day.');
    }
    if (!times.every(isTime)) return t('Choose a time of day.');
    // Each time once, in order; no day, or all of them, is every day.
    const chosen = [...new Set(times)].sort();
    return days.length === 0 || days.length === 7 ? { kind: 'daily', times: chosen } : { kind: 'daily', times: chosen, days };
  };

  const submit = async () => {
    const chosen = schedule();
    if (typeof chosen === 'string') return setError(chosen);
    if (!title.trim()) return setError(t('Give it a title.'));
    if (!prompt.trim()) return setError(t('Write what the assistant should do.'));
    const max = Number(maxEventRuns);
    if (widget && onEvent && (!Number.isInteger(max) || max < 1 || max > EVENT_RUNS_MAX)) return setError(t('Let its tile start it 1 to {max} times a day.', { max: EVENT_RUNS_MAX }));
    setBusy(true);
    setError(null);
    try {
      await onSave({
        title: title.trim(),
        prompt: prompt.trim(),
        schedule: chosen,
        quiet,
        widget: widget || null,
        internet: internet || null,
        // A question a builder asked stays open unless it is answered here by switching it on.
        onEvent: Boolean(widget) && onEvent,
        ...(widget && onEvent ? { maxEventRuns: max } : {}),
        ...(arranges !== (routine?.arranges ?? false) ? { arranges } : {}),
        ...((!widget && tidies) !== (routine?.tidies ?? false) ? { tidies: !widget && tidies } : {}),
      });
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };

  return (
    <form
      id={formId}
      className="routine-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="field">
        <span className="field-label">{t('Title')}</span>
        <input ref={titleRef} className="input" name="title" maxLength={TITLE_MAX} placeholder={t('Morning')} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>

      <fieldset className="field routine-when">
        <legend className="field-label">{t('When')}</legend>
        <div className="segmented segmented-wrap" role="radiogroup" aria-label={t('Kind of schedule')}>
          <label>
            <input type="radio" name="kind" checked={kind === 'daily'} onChange={() => setKind('daily')} />
            <span>{t('At a time of day')}</span>
          </label>
          <label>
            <input type="radio" name="kind" checked={kind === 'every'} onChange={() => setKind('every')} />
            <span>{t('Every few minutes')}</span>
          </label>
          <label>
            <input type="radio" name="kind" checked={kind === 'monthly'} onChange={() => setKind('monthly')} />
            <span>{t('Once a month')}</span>
          </label>
        </div>
        {kind === 'daily' ? (
          <div className="routine-daily">
            <div className="routine-times" role="group" aria-label={t('Times of day')}>
              {times.map((time, i) => (
                <span key={i} className="routine-time-item">
                  <input
                    className="input routine-time"
                    type="time"
                    aria-label={times.length > 1 ? t('Time of day {n}', { n: i + 1 }) : t('Time of day')}
                    step={60}
                    required
                    value={time}
                    onChange={(e) => setTimes((list) => list.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                  {times.length > 1 && (
                    <button type="button" className="icon-button" aria-label={t('Remove {time}', { time: time || t('this time') })} title={t('Remove')} onClick={() => setTimes((list) => list.filter((_, j) => j !== i))}>
                      <TrashIcon size={13} />
                    </button>
                  )}
                </span>
              ))}
              {times.length < ROUTINE_TIMES_MAX && (
                <button type="button" className="button button-small" onClick={() => setTimes((list) => [...list, laterTime(list)])}>
                  <PlusIcon size={13} /> {t('Add a time')}
                </button>
              )}
            </div>
            <div className="day-chips" role="group" aria-label={t('Days (none means every day)')}>
              {WEEK.map((day) => (
                <label key={day} className="day-chip" title={dayName(day, 'long')}>
                  <input
                    type="checkbox"
                    aria-label={dayName(day, 'long')}
                    checked={days.includes(day)}
                    onChange={(e) => setDays((d) => (e.target.checked ? [...d, day] : d.filter((x) => x !== day)))}
                  />
                  <span>{dayName(day, 'short')}</span>
                </label>
              ))}
            </div>
            <span className="field-hint">{days.length === 0 || days.length === 7 ? t('Every day.') : t('Only on the days you picked.')}</span>
          </div>
        ) : kind === 'monthly' ? (
          <div className="routine-every">
            {month.map((part) =>
              part === '{day}' ? (
                <input
                  key={part}
                  className="input routine-minutes"
                  type="number"
                  aria-label={t('Day of the month')}
                  min={1}
                  max={ROUTINE_DAY_MAX}
                  step={1}
                  inputMode="numeric"
                  value={monthDay}
                  onChange={(e) => setMonthDay(e.target.value)}
                />
              ) : part === '{time}' ? (
                <input key={part} className="input routine-time" type="time" aria-label={t('Time of day')} step={60} required value={monthTime} onChange={(e) => setMonthTime(e.target.value)} />
              ) : (
                <span key={part}>{part}</span>
              ),
            )}
          </div>
        ) : (
          <div className="routine-every">
            {everyBefore && <span>{everyBefore}</span>}
            <input
              className="input routine-minutes"
              type="number"
              aria-label={t('Minutes between runs')}
              min={EVERY_MIN}
              step={5}
              inputMode="numeric"
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
            {everyAfter && <span>{everyAfter}</span>}
          </div>
        )}
      </fieldset>

      <label className="field">
        <span className="field-label">{t('What the assistant does')}</span>
        <textarea
          className="input routine-prompt"
          name="prompt"
          rows={5}
          maxLength={PROMPT_MAX}
          placeholder={t('Look at my calendar and the weather, and put what matters today into Today.')}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <span className="field-hint">
          {t('The assistant reads your data and may change it and what is in Today; it never changes your tiles.')}
          {prompt.length > PROMPT_MAX - 500 ? ` ${formatNumber(prompt.length)} / ${formatNumber(PROMPT_MAX)}` : ''}
        </span>
      </label>

      <label className="field">
        <span className="field-label">{t('Keeps a tile current')}</span>
        <select className="input" value={widget} onChange={(e) => setWidget(e.target.value)}>
          <option value="">{t('No tile of its own')}</option>
          {widgets.map((w) => (
            <option key={w.name} value={w.name} disabled={taken.has(w.name) && taken.get(w.name) !== routine?.id}>
              {taken.has(w.name) && taken.get(w.name) !== routine?.id ? t('{title} (has a routine)', { title: w.title }) : w.title}
            </option>
          ))}
        </select>
        <span className="field-hint">{t('Its tile then says it is kept current by this routine, and refreshing the tile runs it.')}</span>
      </label>

      <label className="share-option routine-quiet-option routine-on-event-option">
        <input type="checkbox" checked={Boolean(widget) && onEvent} disabled={!widget} onChange={(e) => setOnEvent(e.target.checked)} />
        <span className="share-option-text">
          <span className="share-option-name">{t('Also runs when its tile asks')}</span>
          <span className="share-option-meta">
            {widget
              ? t('Its refresh script or a job may start it when it notices something, at least {gap} minutes apart.', { gap: EVENT_GAP_MINUTES })
              : t('Choose the tile it keeps current first.')}
          </span>
        </span>
      </label>
      {widget && onEvent && (
        <label className="field routine-event-limit">
          <span className="field-label">{t('Times a day its tile may start it')}</span>
          <input
            className="input routine-minutes"
            type="number"
            name="maxEventRuns"
            min={1}
            max={EVENT_RUNS_MAX}
            step={1}
            inputMode="numeric"
            value={maxEventRuns}
            onChange={(e) => setMaxEventRuns(e.target.value)}
          />
          <span className="field-hint">{t('1 to {max}. They count toward the daily limit of routine runs too.', { max: EVENT_RUNS_MAX })}</span>
        </label>
      )}

      <label className="field">
        <span className="field-label">{t('Internet')}</span>
        <select className="input" aria-label={t('Internet for this routine')} value={internet} onChange={(e) => setInternet(e.target.value as InternetLevel | '')}>
          <option value="">{routineLevel ? t('Your level for routines ({level})', { level: inlineLevelName(routineLevel) }) : t('Your level for routines')}</option>
          {INTERNET_LEVELS.map((level) => (
            <option key={level} value={level}>
              {levelName(level)}
            </option>
          ))}
        </select>
        <span className="field-hint">
          {effectiveLevel ? [levelText(effectiveLevel), levelNote(effectiveLevel)].filter(Boolean).join(' ') : t('Your level for routines is in {place}.', { place: settingsPlace('agent') })}
        </span>
      </label>

      <label className="share-option routine-quiet-option">
        <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} />
        <span className="share-option-text">
          <span className="share-option-name">{t('Quiet')}</span>
          <span className="share-option-meta">{t('Only tell me when there is something to say. An answer of “NOTHING” leaves no message.')}</span>
        </span>
      </label>

      <label className="page-switch routine-arranges-option">
        <span className="switch">
          <input type="checkbox" role="switch" aria-label={t('Arranges your board')} checked={arranges} onChange={(e) => setArranges(e.target.checked)} />
          <span aria-hidden="true" />
        </span>
        <span className="page-switch-text">
          <span className="page-switch-name">{t('Arranges your board')}</span>
          <span className="field-hint">{t('Its runs also put your tiles in the order of what matters today. One routine arranges your board: switched on here, it no longer does in another.')}</span>
        </span>
      </label>

      {!widget && (
        <label className="page-switch routine-arranges-option">
          <span className="switch">
            <input type="checkbox" role="switch" aria-label={t('Goes through the notes')} checked={tidies} onChange={(e) => setTidies(e.target.checked)} />
            <span aria-hidden="true" />
          </span>
          <span className="page-switch-text">
            <span className="page-switch-name">{t('Goes through the notes')}</span>
            <span className="field-hint">{t('Its runs look through what your assistant noted and change none of it: what disagrees, is over or stands there twice then waits for you under “To check”. One routine does this: switched on here, it no longer does in another.')}</span>
          </span>
        </label>
      )}

      <SettingsFoot>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="button" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" form={formId} className="button button-primary" disabled={busy}>
          {busy && <SpinnerIcon size={13} />}
          {routine ? t('Save') : t('Create routine')}
        </button>
      </SettingsFoot>
    </form>
  );
}

const CHANNEL_TEXT: Record<ChannelName, () => string> = { telegram: () => t('Telegram'), mail: () => t('Mail'), device: () => t('My devices') };

/**
 * The channels a routine's result is told on, which only the person
 * sets, among those the account has switched on; and a builder's question for more, with Allow and
 * Decline, as for `onEvent`.
 */
function RoutineTell({ routine, channels, busy, onChange }: { routine: Routine; channels: ChannelsResponse | null; busy: boolean; onChange: (patch: { tell: ChannelName[]; wantsTell?: ChannelName[] } | { wantsTell: ChannelName[] }) => void }) {
  const tell = routine.tell;
  const asked = routine.wantsTell;
  const usable = CHANNEL_NAMES.filter((name) => (name === 'telegram' ? channels?.telegram?.paired === true : name === 'mail' ? channels?.mail?.on === true : (channels?.device?.devices.length ?? 0) > 0));
  const shown = CHANNEL_NAMES.filter((name) => usable.includes(name) || tell.includes(name));
  if (shown.length === 0 && asked.length === 0) return null;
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
        <div className="routine-ask" role="group" aria-label={t('{routine} asks to tell you its result outside the board', { routine: routine.title })} data-testid="routine-ask-tell">
          <p className="routine-ask-text">
            <LockIcon size={12} />
            <span>
              {t('{routine} asks to send its result to you by {channels} too. What it writes then passes through that service.', { routine: routine.title, channels: asked.map((name) => CHANNEL_TEXT[name]()).join(', ') })}
            </span>
          </p>
          <div className="routine-ask-actions">
            <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => onChange({ tell: [...new Set([...tell, ...asked])], wantsTell: [] })}>
              {t('Allow')}
            </button>
            <button type="button" className="button button-small" disabled={busy} onClick={() => onChange({ wantsTell: [] })}>
              {t('Decline')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
