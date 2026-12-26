import { AlertIcon, CheckIcon, CloseIcon } from '../parts/icons.tsx';
import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { putAway, type Task } from './tasks.ts';

/**
 * How the last restore of the board or of a widget ended; while it runs, its version says
 * "Restoring…". Why it failed, or that a widget's tile could not be placed, is the runner's
 * sentence in the page's language, known by its code.
 */
export function RestoreNotice({
  task,
  commits,
}: {
  task: Task | undefined;
  commits: readonly { sha: string; at: string }[];
}) {
  if (!task || task.status === 'pending') return null;
  const commit = commits.find((c) => c.sha === task.sha);
  const time = commit ? fullTime(commit.at) : '';
  const sha = task.sha?.slice(0, 7) ?? '';
  const ok = task.status === 'ok';
  const reason = task.message ? saidText(task.message, task.messageSaid) : t('something went wrong on the way.');
  const text = ok
    ? task.messageSaid?.code === 'restore.widget.unplaced'
      ? reason
      : commit
        ? t('Restored the version from {time}.', { time })
        : t('Restored version {sha}.', { sha })
    : commit
      ? t('Could not restore the version from {time}: {reason}', { time, reason })
      : t('Could not restore version {sha}: {reason}', { sha, reason });
  return (
    <div className="panel-notice" data-tone={ok ? 'success' : 'danger'} role={ok ? 'status' : 'alert'}>
      {ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
      <p>{text}</p>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => putAway(task.id)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
