// Jobs on the board: long scripts a widget declares, which only the user starts.
//
// - On the owner's tile, a "Jobs" button lists the widget's jobs, each with how long it may run, its
//   last result and "Start" (or why it cannot start now).
// - Below the tile's title, the job that is going shows its progress and note, with "Stop"; once it
//   ended, its result with "Start again", until the user puts it away (the hub keeps that, for every
//   page of the account) or it is old: a day for one that finished, seven for one that failed or
//   was stopped.
// - In the chat, a builder's request shows under the run's answer with "Start" and "Not now", like a
//   routine's proposal. Starting is always the user's click.
// - The list, the strip and the request show what would run (the command, the names of the secrets
//   it gets, its limit), from the manifest, not only the title an agent wrote; "Start" starts only that, and a job changed after it was shown is shown again.
// - A job that asks one thing (`ask`) shows its question beside every "Start": a choice as a group to
//   pick from, a day as the browser's date field. Only an answer the question takes starts it. The
//   strip shows the answer a run was started with. The question's labels are the tile author's text,
//   shown as text only.

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { askDays, checkAnswer, type JobAsk, type JobDefinition, type JobRequest, type JobRun, type JobsResponse } from '@tilee/hub/shared';
import { errorSentence, HubError, notWoken, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useDismiss, useNow, useOnScreen } from '../hooks.ts';
import { formatDate, formatNumber, t, tx } from '../i18n/index.ts';
import { AlertIcon, CheckIcon, CloseIcon, JobIcon, PlayIcon, SpinnerIcon, StopIcon, WarningIcon } from './icons.tsx';
import { saidText } from '../i18n/said.ts';
import { useWaking, waitingWord } from './Waking.tsx';

/** An ended run stays on its tile this long, unless the user puts it away: one that failed or was stopped. */
const RESULT_SHOWN_MS = 7 * 24 * 60 * 60 * 1000;
/** A run that finished without a fault stays a day. */
const DONE_SHOWN_MS = 24 * 60 * 60 * 1000;

export function useJobs(client: BoardClient): JobsResponse | null {
  return useSyncExternalStore(client.subscribe, () => client.getState().jobs);
}

/** Why a start or a stop did not go, in the page's words. */
export function jobErrorText(error: unknown): string {
  // The start waited for a wake that failed.
  if (notWoken(error)) return t('Your workspace could not be woken, so the job did not start. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'job_running':
        return t('Another job is running in your workspace. One runs at a time.');
      case 'workspace_offline':
        return t('Your workspace is offline. Start it, then try again.');
      case 'not_protected':
        return t('Jobs need a workspace that runs with separate users. It needs an update first.');
      case 'over_allowance':
        return t('Your workspace is over its allowance for files and the database. Make room first.');
      case 'unknown_job':
        return t('This job is not in the tile any more.');
      case 'job_changed':
        return t('This job was changed after it was shown. Look at what it runs now, then start it again.');
      case 'request_expired':
        return t('This request waited more than 24 hours and has ended. Ask the builder again if you still want it.');
      case 'invalid_input':
        return t('This answer is not one the job takes. Pick another, then start it.');
      default:
        return errorSentence(error);
    }
  }
  return t("Can't reach the hub. Check your connection and try again.");
}

/** "6 h", "30 min": how long a job may run. */
function limitText(limit: string): string {
  const match = /^(\d+)([mh])$/.exec(limit);
  if (!match) return limit;
  const n = Number(match[1]);
  return match[2] === 'h' ? t('{n} h', { n }) : t('{n} min', { n });
}

/** What a job runs: its command, the secrets it gets, how long it may run. */
export function JobDefinitionView({ definition }: { definition: JobDefinition }) {
  return (
    <dl className="job-definition" data-testid="job-definition">
      <div>
        <dt>{t('Runs#job')}</dt>
        <dd>
          <code>{definition.command}</code>
        </dd>
      </div>
      <div>
        <dt>{t('Secrets')}</dt>
        <dd>{definition.secrets.length > 0 ? definition.secrets.join(', ') : t('none#secrets')}</dd>
      </div>
      <div>
        <dt>{t('May run')}</dt>
        <dd>{limitText(definition.limit)}</dd>
      </div>
      {definition.project && (
        <div>
          <dt>{t('As the project#job')}</dt>
          <dd>
            <code>{definition.project}</code>
          </dd>
        </div>
      )}
    </dl>
  );
}

/** The person's day, YYYY-MM-DD: what `today` in a job's question means on the page. */
function localDay(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The answer to a job's question while the question is shown, and whether the question takes it. */
export interface JobAnswer {
  ask: JobAsk | undefined;
  value: string;
  set: (value: string) => void;
  /** It asks nothing, or the answer is one it takes: "Start" may start it. */
  ready: boolean;
  /** What the start sends: the answer, or nothing for a job that asks nothing. */
  input: string | undefined;
}

/**
 * The answer a "Start" sends: the one proposed (the builder's, or the last run's), else the
 * question's default, as long as the question takes it today; else none until the person picks one.
 */
export function useJobAnswer(ask: JobAsk | undefined, proposed: string | null = null): JobAnswer {
  const key = ask ? JSON.stringify(ask) : '';
  const first = () => [proposed, ask?.default].find((v): v is string => typeof v === 'string' && checkAnswer(ask, v, localDay(), 0) === null) ?? '';
  const [held, setHeld] = useState(() => ({ key, proposed, value: first() }));
  const value = held.key === key && held.proposed === proposed ? held.value : first();
  return {
    ask,
    value,
    set: (next) => setHeld({ key, proposed, value: next }),
    ready: !ask || checkAnswer(ask, value, localDay(), 0) === null,
    input: ask ? value : undefined,
  };
}

/** A job's question beside its "Start": a group of choices to pick from, or the browser's date field. */
export function JobAskField({ answer, disabled }: { answer: JobAnswer; disabled?: boolean }) {
  const id = useId();
  const ask = answer.ask;
  if (!ask) return null;
  if (ask.type === 'choice') {
    return (
      <fieldset className="job-ask" data-testid="job-ask" disabled={disabled}>
        <legend className="job-ask-label">{ask.label}</legend>
        <div className="segmented job-ask-choices">
          {ask.choices.map((choice) => (
            <label key={choice.value}>
              <input type="radio" name={id} value={choice.value} checked={answer.value === choice.value} onChange={() => answer.set(choice.value)} />
              <span>{choice.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  const days = askDays(ask, localDay(), 0);
  const wrong = answer.value !== '' && !answer.ready;
  return (
    <div className="job-ask" data-testid="job-ask">
      <label className="job-ask-label" htmlFor={id}>
        {ask.label}
      </label>
      <input
        id={id}
        className="input job-ask-date"
        type="date"
        required
        min={days.min ?? undefined}
        max={days.max ?? undefined}
        value={answer.value}
        disabled={disabled}
        aria-invalid={wrong || undefined}
        aria-describedby={wrong ? `${id}-wrong` : undefined}
        onChange={(event) => answer.set(event.target.value)}
      />
      {wrong && (
        <p className="job-ask-wrong" id={`${id}-wrong`}>
          {t('The job does not take this day. Pick another one.')}
        </p>
      )}
    </div>
  );
}

/** What a run was started with, as the person reads it: the choice's label, or the day in their format. */
function answerText(ask: JobAsk | undefined, input: string | null): string | null {
  if (input === null) return null;
  if (ask?.type === 'choice') return ask.choices.find((c) => c.value === input)?.label ?? input;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  return day ? formatDate(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])), { dateStyle: 'medium' }) : input;
}

/** A job's title with the answer it was started with, where it has one. */
function titleWith(title: string, ask: JobAsk | undefined, run: JobRun): string {
  const answer = answerText(ask, run.input);
  return answer ? t('{title} ({answer})', { title, answer }) : title;
}

/** Why no job can start now, or null. `online`: the workspace takes a start now, also by waking for it (canReach). */
export function jobsBlocked(jobs: JobsResponse, online: boolean): string | null {
  if (!jobs.available) return t('Jobs need a workspace that runs with separate users; it needs an update first.');
  if (!online) return t('Your workspace is offline.');
  if (jobs.over) return t('Your workspace is over its allowance for files and the database.');
  return null;
}

/**
 * How a run ended; its message is the job's own words as they are, or the runner's or the hub's
 * sentence in the page's language by its code.
 */
function resultText(run: JobRun, title: string): string {
  const message = run.message ? saidText(run.message, run.messageSaid) : null;
  switch (run.state) {
    case 'done':
      return message ? t('{title} finished: {message}', { title, message }) : t('{title} finished.', { title });
    case 'failed':
      return message ? t('{title} failed: {message}', { title, message }) : t('{title} failed.', { title });
    case 'stopped':
      // The hub's plain "Stopped." says nothing more than the sentence, as its code tells.
      return message && run.messageSaid?.code !== 'jobs.stopped' ? t('{title} was stopped: {message}', { title, message }) : t('{title} was stopped.', { title });
    default:
      return title;
  }
}

/** "Last finished 2 hours ago": how a job's last run ended, and when. */
function lastText(run: JobRun, now: number): string {
  const when = relativeTime(run.endedAt ?? run.startedAt, now);
  switch (run.state) {
    case 'done':
      return t('Last finished {when}', { when });
    case 'failed':
      return t('Last failed {when}', { when });
    case 'stopped':
      return t('Last stopped {when}', { when });
    default:
      return t('Running since {when}', { when: relativeTime(run.startedAt, now) });
  }
}

/** The tile's "Jobs" button and its list. */
export function JobsButton({ widget, title, client, online }: { widget: string; title: string; client: BoardClient; online: boolean }) {
  const jobs = useJobs(client);
  const [at, setAt] = useState<{ top: number; above: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  const mine = jobs?.jobs.filter((j) => j.widget === widget) ?? [];
  if (!jobs || mine.length === 0) return null;
  const running = mine.some((j) => j.run?.state === 'running');
  const toggle = () => {
    if (at) return close();
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    // Under the button, and never past either edge of a narrow screen (the list is up to 340 px wide).
    const width = Math.min(340, window.innerWidth - 16);
    setAt({ top: rect.bottom + 6, above: rect.top, right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 8 - width)) });
  };
  return (
    <div className="tile-menu" data-open={at ? '' : undefined}>
      <button
        ref={button}
        type="button"
        className="tile-action tile-jobs-button"
        aria-haspopup="dialog"
        aria-expanded={at !== null}
        aria-label={t('Jobs of {title}', { title })}
        title={running ? t('A job is running') : t('Jobs')}
        data-running={running ? '' : undefined}
        onClick={toggle}
      >
        {running ? <SpinnerIcon size={13} /> : <JobIcon size={14} />}
      </button>
      {at && createPortal(<JobsPopover ref={ref} at={at} title={title} widget={widget} jobs={jobs} client={client} online={online} onClose={close} />, document.body)}
    </div>
  );
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  at: { top: number; above: number; right: number };
  title: string;
  widget: string;
  jobs: JobsResponse;
  client: BoardClient;
  online: boolean;
  onClose: () => void;
}

function JobsPopover({ ref, at, title, widget, jobs, client, online, onClose }: PopoverProps) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A start on its way while the workspace wakes is shown as started, and waiting for it.
  const waking = useWaking(client);
  const waiting = busy !== null && waking;
  useDismiss(ref, onClose, '.tile-jobs-button');
  useOnScreen(ref, at);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);
  const why = jobsBlocked(jobs, online);
  const other = jobs.running && !jobs.jobs.some((j) => j.widget === widget && j.run?.id === jobs.running);
  const start = async (job: string, digest: string, input: string | undefined) => {
    setBusy(job);
    setError(null);
    try {
      await client.startJob(widget, job, digest, input);
      onClose();
    } catch (failure) {
      setError(jobErrorText(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="menu tile-menu-popover jobs-popover" role="dialog" aria-label={t('Jobs of {title}', { title })} ref={ref} style={{ top: at.top, right: at.right }}>
      <p className="jobs-popover-head">{t('Jobs of {title}', { title })}</p>
      <ul className="jobs-list">
        {jobs.jobs
          .filter((j) => j.widget === widget)
          .map((j) => (
            <JobsItem
              key={j.job}
              job={j}
              now={now}
              busy={busy}
              waiting={waiting}
              blocked={Boolean(why) || Boolean(jobs.running)}
              title={why ?? (other ? t('Another job is running; one runs at a time') : undefined)}
              onStart={(input) => void start(j.job, j.digest, input)}
            />
          ))}
      </ul>
      {(why || other) && !waiting && (
        <p className="jobs-popover-note">{why ?? t('Another job is running in your workspace; one runs at a time.')}</p>
      )}
      {waiting && (
        <p className="jobs-popover-note" role="status" data-testid="job-waiting-wake">
          {t('Started: it runs as soon as your workspace is awake.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="jobs-popover-foot">{t('A job runs in your workspace while refresh scripts go on. What it wrote stays when it stops.')}</p>
    </div>
  );
}

interface JobsItemProps {
  job: JobsResponse['jobs'][number];
  now: number;
  /** The job whose start is on its way, if any. */
  busy: string | null;
  waiting: boolean;
  /** No job can start now. */
  blocked: boolean;
  title: string | undefined;
  onStart: (input: string | undefined) => void;
}

/** One job of the tile's list: what it runs, its question, and its "Start". */
function JobsItem({ job: j, now, busy, waiting, blocked, title, onStart }: JobsItemProps) {
  const running = j.run?.state === 'running';
  const answer = useJobAnswer(j.ask, j.run?.input ?? null);
  return (
    <li className="jobs-item" data-job={j.job} data-state={j.run?.state ?? 'idle'}>
      <div className="jobs-item-text">
        <p className="jobs-item-title">{j.title}</p>
        <p className="jobs-item-meta">
          {running ? t('Running since {when}', { when: relativeTime(j.run!.startedAt, now) }) : j.run ? lastText(j.run, now) : t('Not run yet')}
          {' · '}
          {t('may run {limit}', { limit: limitText(j.limit) })}
        </p>
        <JobDefinitionView definition={{ command: j.command, secrets: j.secrets, limit: j.limit }} />
        {!running && <JobAskField answer={answer} disabled={busy !== null} />}
      </div>
      <button
        type="button"
        className="button button-small button-primary"
        disabled={busy !== null || running || blocked || !answer.ready}
        title={title}
        data-waiting={waiting && busy === j.job ? '' : undefined}
        onClick={() => onStart(answer.input)}
      >
        {busy === j.job ? <SpinnerIcon size={12} /> : <PlayIcon size={11} />}
        {waiting && busy === j.job ? waitingWord() : j.run && !running ? t('Start again') : t('Start')}
      </button>
    </li>
  );
}

/** The job of a widget that is going, or its last result, under the tile's title. */
export function JobStrip({ widget, client, online }: { widget: string; client: BoardClient; online: boolean }) {
  const jobs = useJobs(client);
  const now = useNow(60_000);
  // The run whose result was put away here, until the hub says so too (or refuses).
  const [hidden, setHidden] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waking = useWaking(client);
  const mine = (jobs?.jobs ?? []).filter((j) => j.widget === widget && j.run);
  // The one going, else the most recent result.
  const shown = mine.find((j) => j.run?.state === 'running') ?? [...mine].sort((a, b) => Date.parse(b.run!.startedAt) - Date.parse(a.run!.startedAt))[0];
  const run = shown?.run ?? null;
  // "Start again" asks again, with the answer of the run before picked.
  const answer = useJobAnswer(shown?.ask, run?.input ?? null);
  if (!jobs || !shown || !run) return null;
  if (run.state !== 'running' && (run.putAway || hidden === run.id || now - Date.parse(run.endedAt ?? run.startedAt) > (run.state === 'done' ? DONE_SHOWN_MS : RESULT_SHOWN_MS))) return null;
  // Gone at once; when the hub refuses or cannot be reached, the result comes back with why.
  const putAway = async (id: string) => {
    setHidden(id);
    setError(null);
    try {
      await client.putAwayJob(id);
    } catch (failure) {
      setHidden(null);
      setError(jobErrorText(failure));
    }
  };
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(jobErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (run.state === 'running') {
    const percent = run.progress === null ? null : Math.round(run.progress * 100);
    return (
      <div className="tile-job" data-state="running" data-testid="tile-job" role="status">
        <div className="tile-job-line">
          <p className="tile-job-text">
            <span className="tile-job-title">{titleWith(shown.title, shown.ask, run)}</span>
            {percent !== null && <span className="tile-job-percent">{formatNumber(percent / 100, { style: 'percent' })}</span>}
            {/* The job's own note, as it wrote it. */}
            {run.note && <span className="tile-job-note">{run.note}</span>}
          </p>
          <button type="button" className="button button-small tile-job-stop" disabled={busy || run.stopping} onClick={() => void act(() => client.stopJob(run.id))}>
            {run.stopping || busy ? <SpinnerIcon size={11} /> : <StopIcon size={10} />}
            {run.stopping ? t('Stopping…') : t('Stop')}
          </button>
        </div>
        <div
          className="tile-job-bar"
          role="progressbar"
          aria-label={t('{title}: progress', { title: titleWith(shown.title, shown.ask, run) })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          data-indeterminate={percent === null ? '' : undefined}
        >
          <span style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
        {error && <p className="tile-job-error">{error}</p>}
      </div>
    );
  }
  const why = jobsBlocked(jobs, online);
  // The workspace did not start it: the job there is not the one shown.
  const changed = run.state === 'failed' && run.code === 'job_changed';
  return (
    <div className="tile-job" data-state={run.state} data-code={run.code ?? undefined} data-testid="tile-job" role="status" title={run.endedAt ? fullTime(run.endedAt) : undefined}>
      <div className="tile-job-line">
        <p className="tile-job-text">
          {run.state === 'done' ? <CheckIcon size={11} /> : run.state === 'failed' ? <AlertIcon size={11} /> : <StopIcon size={9} />}
          <span className="tile-job-result">
            {changed ? t('{title} did not start: it was changed after it was shown. This is what it runs now:', { title: shown.title }) : resultText(run, titleWith(shown.title, shown.ask, run))}{' '}
            <span className="tile-job-when">{relativeTime(run.endedAt ?? run.startedAt, now)}</span>
          </span>
        </p>
        {run.state !== 'done' && (
          <button
            type="button"
            className="button button-small"
            disabled={busy || Boolean(why) || Boolean(jobs.running) || !answer.ready}
            title={why ?? (jobs.running ? t('Another job is running') : undefined)}
            data-waiting={busy && waking ? '' : undefined}
            onClick={() => void act(() => client.startJob(widget, shown.job, shown.digest, answer.input))}
          >
            {busy ? <SpinnerIcon size={11} /> : <PlayIcon size={10} />}
            {busy && waking ? waitingWord() : t('Start again')}
          </button>
        )}
        <button type="button" className="icon-button" aria-label={t('Put this result away')} onClick={() => void putAway(run.id)}>
          <CloseIcon size={11} />
        </button>
      </div>
      {changed && <JobDefinitionView definition={{ command: shown.command, secrets: shown.secrets, limit: shown.limit }} />}
      {run.state !== 'done' && <JobAskField answer={answer} disabled={busy} />}
      {error && <p className="tile-job-error">{error}</p>}
    </div>
  );
}

/** A builder's request to start a job, under the run's answer in the chat. */
export function JobRequestCard({ request, client, widgetTitle }: { request: JobRequest; client: BoardClient; widgetTitle: string }) {
  const jobs = useJobs(client);
  const [busy, setBusy] = useState<'start' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waking = useWaking(client);
  const job = jobs?.jobs.find((j) => j.widget === request.widget && j.job === request.job);
  const title = request.title || job?.title || request.job;
  // The question as it was when the builder asked, with the answer it proposed picked.
  const answer = useJobAnswer(request.definition.ask, request.input);
  const act = async (start: boolean) => {
    setBusy(start ? 'start' : 'decline');
    setError(null);
    try {
      await client.answerJobRequest(request.id, start, start ? answer.input : undefined);
    } catch (failure) {
      setError(jobErrorText(failure));
    } finally {
      setBusy(null);
    }
  };
  if (request.state !== 'waiting') {
    const ended = request.state === 'expired' || request.state === 'changed';
    return (
      <div className="routine-proposal job-request" data-state={request.state === 'started' ? 'allowed' : ended ? 'ended' : 'declined'} data-request={request.id}>
        <p className="routine-proposal-head">
          {request.state === 'started' ? <CheckIcon size={12} /> : ended ? <WarningIcon size={12} /> : <CloseIcon size={12} />}
          <span>
            {request.state === 'started'
              ? tx('You started {title}. Its progress shows on the tile {widget}.', { title: <strong>{title}</strong>, widget: widgetTitle })
              : request.state === 'changed'
                ? tx('Ended: {title} was changed after the builder asked, so nothing starts from here. Look at what it runs now on the tile {widget}.', {
                    title: <strong>{title}</strong>,
                    widget: widgetTitle,
                  })
                : request.state === 'expired'
                  ? tx('Ended: nobody started {title} within 24 hours. You can start it on the tile {widget}.', { title: <strong>{title}</strong>, widget: widgetTitle })
                  : tx('Not started: {title}. You can start it on the tile {widget} later.', { title: <strong>{title}</strong>, widget: widgetTitle })}
          </span>
        </p>
      </div>
    );
  }
  return (
    <div className="routine-proposal job-request" data-state="waiting" data-request={request.id} role="group" aria-label={t('The builder asks to start “{title}”', { title })}>
      <p className="routine-proposal-head">
        <JobIcon size={13} />
        <span>
          {tx('The builder asks to start {title} of {widget}. It may run up to {limit}; refresh scripts go on meanwhile. Nothing runs until you start it.', {
            title: <strong>{title}</strong>,
            widget: widgetTitle,
            limit: limitText(request.definition.limit),
          })}
        </span>
      </p>
      <JobDefinitionView definition={request.definition} />
      <JobAskField answer={answer} disabled={busy !== null} />
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null || !answer.ready} data-waiting={busy === 'start' && waking ? '' : undefined} onClick={() => void act(true)}>
          {busy === 'start' ? <SpinnerIcon size={12} /> : <PlayIcon size={11} />}
          {busy === 'start' && waking ? waitingWord() : t('Start')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(false)}>
          {busy === 'decline' ? <SpinnerIcon size={12} /> : null}
          {t('Not now')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          <WarningIcon size={12} /> {error}
        </p>
      )}
    </div>
  );
}
