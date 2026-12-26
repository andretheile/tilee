import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { AlertIcon, CheckIcon, CloseIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { relativeTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { useHeld } from '../parts/held.ts';
import type { HistoryCommit, HistoryResponse } from '../server/index.ts';
import { putAway, restoreTile, tasks, type Task } from '../tile/index.ts';
import { restoreFailure } from './restore-failure.ts';

interface RemovedTilesProps {
  history: HistoryResponse;
  online: boolean;
  waking: boolean;
  /** A restore goes, of whatever: the workspace takes one at a time. */
  restoring: boolean;
  /** What a version says it did. */
  wordsOf: (version: HistoryCommit) => string;
  now: number;
}

/** "Removed tiles" with "Bring back": the newest removal first. */
export function RemovedTiles({ history, online, waking, restoring, wordsOf, now }: RemovedTilesProps) {
  /** The titles of what was brought back here, by the task: how each ended stands here until it is dismissed. */
  const [begun, setBegun] = useState<ReadonlyMap<string, string>>(new Map());
  const action = useAction(restoreFailure);
  const restores = useHeld(tasks).filter((task) => task.type === 'restore');
  const place = new Map(history.commits.map(({ sha }, i) => [sha, i]));
  const placeOf = (sha: string) => place.get(sha) ?? Infinity;
  const removed = Object.entries(history.removedWidgets).sort(([a, x], [b, y]) => placeOf(x.removed) - placeOf(y.removed) || (a < b ? -1 : 1));
  const ended = restores.filter(({ id, status }) => status !== 'pending' && begun.has(id));
  if (removed.length === 0 && ended.length === 0 && !action.error) return null;

  const bringBack = async (tile: string, version: string, title: string) => {
    const task = await restoreTile(tile, version);
    setBegun((all) => new Map(all).set(task, title));
  };
  return (
    <section className="removed-widgets" aria-labelledby="removed-widgets-title">
      {ended.map((task) => (
        <Ended key={task.id} task={task} title={begun.get(task.id) ?? ''} />
      ))}
      {action.error && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {action.error}
        </p>
      )}
      {removed.length > 0 && (
        <>
          <h3 id="removed-widgets-title" className="removed-widgets-title">
            {t('Removed tiles')}
          </h3>
          <ul className="removed-list">
            {removed.map(([tile, { title, removed: sha }]) => {
              const version = history.commits.find((one) => one.sha === sha);
              const sending = action.busy === tile;
              return (
                <li key={tile} className="removed-widget" data-widget={tile}>
                  <div className="removed-widget-body">
                    <p className="removed-widget-title">{title}</p>
                    {version && (
                      <p className="commit-meta">
                        <span>{t('Removed {when}', { when: relativeTime(version.at, now) })}</span>
                        <span>{wordsOf(version)}</span>
                      </p>
                    )}
                  </div>
                  {restores.some((task) => task.widget === tile && task.status === 'pending') ? (
                    <span className="commit-pending" role="status">
                      <SpinnerIcon size={13} />
                      {t('Bringing back…')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="button button-small"
                      disabled={!online || restoring || action.busy !== null}
                      title={online ? undefined : t('Your AI is offline')}
                      aria-label={t('Bring back “{title}”', { title })}
                      data-waiting={sending && waking ? '' : undefined}
                      onClick={() => void action.run(() => bringBack(tile, sha, title), tile)}
                    >
                      {sending && <SpinnerIcon size={13} />}
                      {sending && waking ? waitingWord() : t('Bring back')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** Whether a tile came back. Why it did not, or that it could not be placed, is the runner's sentence in the page's language, known by its code. */
function Ended({ task, title }: { task: Task; title: string }) {
  const ok = task.status === 'ok';
  const reason = task.message ? saidText(task.message, task.messageSaid) : t('something went wrong on the way.');
  const placed = task.messageSaid?.code !== 'restore.widget.unplaced';
  return (
    <div className="panel-notice" data-tone={ok ? 'success' : 'danger'} role={ok ? 'status' : 'alert'}>
      {ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
      <p>{!ok ? t('Could not bring back “{title}”: {reason}', { title, reason }) : placed ? t('“{title}” is back on your board.', { title }) : reason}</p>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => putAway(task.id)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
