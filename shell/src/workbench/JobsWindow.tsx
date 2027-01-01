// The jobs of a tile, from its menu: each with what it runs, how its last run ended and "Start", or why it cannot start now.

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { PlayIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { relativeTime, useDismiss, useNow, useOnScreen } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import { useKept, type Job, type JobRun, type Jobs } from '../server/index.ts';
import { useWorkspace, useWaking } from '../workspace/index.ts';
import { JobAskField, JobDefinitionView, useJobAnswer } from './JobParts.tsx';
import { jobErrorText, jobs, jobsBlocked, startJob } from './jobs.ts';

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

/** The tile's list of jobs, from its menu: under the menu's button, and back to it on Escape. */
export function JobsWindow({ anchor, tile, title, onClose }: { anchor: HTMLElement; tile: string; title: string; onClose: () => void }) {
  const all = useKept(jobs).value;
  const ref = useRef<HTMLDivElement>(null);
  const [at] = useState(() => {
    const rect = anchor.getBoundingClientRect();
    // Under the button, and never past either edge of a narrow screen (the list is up to 340 px wide).
    const width = Math.min(340, window.innerWidth - 16);
    return { top: rect.bottom + 6, above: rect.top, right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 8 - width)) };
  });
  const back = useCallback(() => (onClose(), anchor.focus()), [onClose, anchor]);
  if (!all?.jobs.some((job) => job.widget === tile)) return null;
  return createPortal(<JobsPopover ref={ref} at={at} title={title} tile={tile} all={all} onClose={onClose} onEscape={back} />, anchor.closest('dialog') ?? document.body);
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  at: { top: number; above: number; right: number };
  title: string;
  tile: string;
  all: Jobs;
  onClose: () => void;
  /** Escape: closed, and the focus back on the menu's button. */
  onEscape: () => void;
}

function JobsPopover({ ref, at, title, tile, all, onClose, onEscape }: PopoverProps) {
  const now = useNow(30_000);
  const workspace = useWorkspace();
  const { busy, error, run } = useAction(jobErrorText);
  // A start on its way while the workspace wakes is shown as started, and waiting for it.
  const waking = useWaking();
  const waiting = busy !== null && waking;
  useDismiss(ref, onClose, undefined, onEscape);
  useOnScreen(ref, at);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);
  const why = jobsBlocked(all, canReach(workspace));
  const own = all.jobs.filter((job) => job.widget === tile);
  const other = all.running !== null && !own.some((job) => job.run?.id === all.running);
  return (
    <div className="menu tile-menu-popover jobs-popover" role="dialog" aria-label={t('Jobs of {title}', { title })} ref={ref} style={{ top: at.top, right: at.right }}>
      <p className="jobs-popover-head">{t('Jobs of {title}', { title })}</p>
      <ul className="jobs-list">
        {own.map((job) => (
          <JobsItem
            key={job.job}
            job={job}
            now={now}
            busy={busy}
            waiting={waiting}
            blocked={why !== null || all.running !== null}
            title={why ?? (other ? t('Another job is running; one runs at a time') : undefined)}
            onStart={(input) => void run(() => startJob(job, input).then(onClose), job.job)}
          />
        ))}
      </ul>
      {(why || other) && !waiting && (
        <p className="jobs-popover-note">{why ?? t('Only one job can run at a time, and another one is running.')}</p>
      )}
      {waiting && (
        <p className="jobs-popover-note" role="status" data-testid="job-waiting-wake">
          {t('Started: it runs as soon as your AI is awake.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="jobs-popover-foot">{t('Refresh scripts go on while a job runs. What it wrote stays when it stops.')}</p>
    </div>
  );
}

interface JobsItemProps {
  job: Job;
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
