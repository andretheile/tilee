// The job of a tile while it runs, under the tile's title: its progress and its own note, with "Stop". How a run ended is in
// the notices.

import { useAction } from '../parts/action.ts';
import { SpinnerIcon, StopIcon } from '../parts/icons.tsx';
import { formatNumber, t } from '../i18n/index.ts';
import { titleWith } from './JobParts.tsx';
import { jobErrorText, running, stopJob, useJobsOf } from './jobs.ts';

export function JobStrip({ tile }: { tile: string }) {
  const { busy, error, run: act } = useAction(jobErrorText);
  const shown = useJobsOf(tile).find(running);
  const run = shown?.run;
  if (!shown || !run) return null;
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
        <button type="button" className="button button-small tile-job-stop" disabled={busy !== null || run.stopping} onClick={() => void act(() => stopJob(run.id))}>
          {run.stopping || busy !== null ? <SpinnerIcon size={11} /> : <StopIcon size={10} />}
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
