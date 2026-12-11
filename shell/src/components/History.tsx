// The history of the board: the commits the runner reported, newest first,
// and "Restore", which asks the runner for a new commit that brings an earlier state back.
// History itself is never lost, and widget data is not touched. Each commit says which
// widgets it changed, and "Removed tiles" lists those a commit took away, with "Bring back".

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BoardResponse, HistoryCommit, HistoryResponse } from '@tilee/hub/shared';
import { canReach, errorSentence, HubError, isWaking, notWoken, type BoardClient, type ClientState, type TriggerState } from '../client.ts';
import { fullTime, relativeTime, useDismiss, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { joinAnd } from './Tile.tsx';
import { AlertIcon, CheckIcon, CloseIcon, HistoryIcon, SpinnerIcon } from './icons.tsx';
import { saidText } from '../i18n/said.ts';
import { waitingWord } from './Waking.tsx';

export function HistoryButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="button history-button"
      // On narrow screens only the icon shows: the name stays.
      aria-label={t('History')}
      title={t('History')}
      aria-expanded={open}
      aria-controls="history-panel"
      onClick={onToggle}
    >
      <HistoryIcon size={14} />
      <span>{t('History')}</span>
    </button>
  );
}

interface PanelProps {
  state: ClientState;
  client: BoardClient;
  onClose: () => void;
}

export function HistoryPanel({ state, client, onClose }: PanelProps) {
  const ref = useRef<HTMLElement>(null);
  const now = useNow();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  useDismiss(ref, onClose, '.history-button');

  useEffect(() => {
    ref.current?.focus();
    void client.loadHistory();
  }, [client]);

  const history = state.history;
  // A restore wakes a sleeping workspace and waits for it, and says so.
  const workspace = history?.workspace ?? state.board?.workspace;
  // A board that lives on the hub is restored by the hub, without a workspace.
  const online = canReach(workspace) || state.workspaceMode === 'hub';
  const waking = isWaking(workspace);
  // The board's own restores; a widget's carry its name.
  const restore = state.triggers.filter((t) => t.type === 'restore' && !t.widget).at(-1);
  const pending = restore?.status === 'pending' ? restore : null;
  // The workspace takes one restore at a time, of the board or of a widget.
  const restoring = state.triggers.some((t) => t.type === 'restore' && t.status === 'pending');

  const start = async (commit: HistoryCommit) => {
    setSending(commit.sha);
    setRequestError(null);
    try {
      await client.restore(commit.sha);
      setConfirming(null);
    } catch (error) {
      setRequestError(
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your workspace went offline. Start it, then try again.') : errorSentence(error),
      );
    } finally {
      setSending(null);
    }
  };

  return (
    <aside id="history-panel" className="panel history-panel" ref={ref} tabIndex={-1} aria-label={t('History')}>
      <header className="panel-head">
        <div>
          <h2>{t('History')}</h2>
          <p>{t('Every saved version of your board. Restoring adds a new version; tile data stays as it is.')}</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('Close')}>
          <CloseIcon size={14} />
        </button>
      </header>

      {!online && history && (
        <p className="panel-notice" data-tone="muted" role="status">
          {history.workspace.lastSeen
            ? t('Your workspace is offline (last seen {when}). Restoring needs it running.', { when: relativeTime(history.workspace.lastSeen, now) })
            : t('Your workspace is offline. Restoring needs it running.')}
        </p>
      )}
      <RestoreNotice trigger={restore} commits={history?.commits ?? []} onDismiss={(id) => client.dismissTrigger(id)} />
      {requestError && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {requestError}
        </p>
      )}
      {history && <RemovedWidgets history={history} client={client} online={online} pending={restoring} />}

      {!history ? (
        <p className="panel-empty">{state.historyError ?? t('Loading the history…')}</p>
      ) : history.commits.length === 0 ? (
        <p className="panel-empty">
          {state.workspaceMode === 'hub' ? t('No history yet. It starts with the next change of this board.') : t('No history yet. It appears once your workspace has sent it.')}
        </p>
      ) : (
        <ol className="commits">
          {history.commits.map((commit) => {
            const current = commit.sha === history.head;
            const isPending = pending?.sha === commit.sha;
            const [subject] = commit.message.split('\n');
            return (
              <li key={commit.sha} className="commit" data-current={current || undefined} data-sha={commit.sha}>
                <span className="commit-rail" aria-hidden="true" />
                <div className="commit-body">
                  <p className="commit-message">{subject || t('(no message)')}</p>
                  <p className="commit-meta">
                    <time dateTime={commit.at} title={fullTime(commit.at)}>
                      {relativeTime(commit.at, now)}
                    </time>
                    <span aria-hidden="true"> · </span>
                    <code>{commit.sha.slice(0, 7)}</code>
                    {commit.author && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>{commit.author}</span>
                      </>
                    )}
                  </p>
                  <ChangedWidgets names={commit.widgets} board={state.board} history={history} />
                  {confirming === commit.sha && !isPending && (
                    <div className="commit-confirm" role="group" aria-label={t('Confirm restore')}>
                      <p>{t('Restore the board to this version? The current version stays in the history.')}</p>
                      <div className="commit-confirm-actions">
                        <button
                          type="button"
                          className="button button-primary"
                          disabled={sending !== null || !online}
                          data-waiting={sending === commit.sha && waking ? '' : undefined}
                          onClick={() => void start(commit)}
                        >
                          {sending === commit.sha && <SpinnerIcon size={13} />}
                          {sending === commit.sha && waking ? waitingWord() : t('Restore this version')}
                        </button>
                        <button type="button" className="button" onClick={() => setConfirming(null)}>
                          {t('Cancel')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="commit-side">
                  {current ? (
                    <span className="badge">{t('Current#version')}</span>
                  ) : isPending ? (
                    <span className="commit-pending" role="status">
                      <SpinnerIcon size={13} />
                      {t('Restoring…')}
                    </span>
                  ) : (
                    confirming !== commit.sha && (
                      <button
                        type="button"
                        className="button button-small"
                        disabled={!online || restoring}
                        title={online ? undefined : t('Your workspace is offline')}
                        onClick={() => {
                          setRequestError(null);
                          setConfirming(commit.sha);
                        }}
                      >
                        {t('Restore')}
                      </button>
                    )
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}

function RestoreNotice({
  trigger,
  commits,
  onDismiss,
}: {
  trigger: TriggerState | undefined;
  commits: readonly HistoryCommit[];
  onDismiss: (id: string) => void;
}) {
  if (!trigger || trigger.status === 'pending') return null;
  const commit = commits.find((c) => c.sha === trigger.sha);
  const time = commit ? fullTime(commit.at) : '';
  const sha = trigger.sha?.slice(0, 7) ?? '';
  const ok = trigger.status === 'ok';
  // Why it failed: the runner's sentence in the page's language.
  const reason = trigger.message ? saidText(trigger.message, trigger.messageSaid) : t('the workspace reported a failure.');
  const text = ok
    ? commit
      ? t('Restored the version from {time}.', { time })
      : t('Restored version {sha}.', { sha })
    : commit
      ? t('Could not restore the version from {time}: {reason}', { time, reason })
      : t('Could not restore version {sha}: {reason}', { sha, reason });
  return (
    <div className="panel-notice" data-tone={ok ? 'success' : 'danger'} role={ok ? 'status' : 'alert'}>
      {ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
      <p>{text}</p>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => onDismiss(trigger.id)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

// --- which widgets a commit changed, and the widgets a commit removed -------------------------------

/** A widget's title as the person knows it: from the board, else the title it last had, else its name. */
function widgetTitle(name: string, board: BoardResponse | null, history: HistoryResponse): string {
  const info = board && Object.hasOwn(board.widgets, name) ? board.widgets[name] : undefined;
  const removed = Object.hasOwn(history.removedWidgets, name) ? history.removedWidgets[name] : undefined;
  return info?.manifest.title ?? removed?.title ?? name;
}

/** At most this many names in a commit's line; the rest are counted. */
const CHANGED_SHOWN = 4;

function ChangedWidgets({ names, board, history }: { names: readonly string[] | undefined; board: BoardResponse | null; history: HistoryResponse }) {
  if (!names || names.length === 0) return null;
  const titles = names.map((name) => widgetTitle(name, board, history));
  const shown = titles.slice(0, CHANGED_SHOWN).join(', ');
  const more = titles.length - CHANGED_SHOWN;
  return (
    <p className="commit-widgets" data-testid="commit-widgets" title={joinAnd(titles)}>
      {more > 0 ? t('Changed: {list} and {n} more|Changed: {list} and {n} more', { list: shown, n: more }) : t('Changed: {list}', { list: shown })}
    </p>
  );
}

/** "Removed tiles" with "Bring back": the newest removal first. */
function RemovedWidgets({ history, client, online, pending }: { history: HistoryResponse; client: BoardClient; online: boolean; pending: boolean }) {
  const now = useNow();
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [started, setStarted] = useState<ReadonlyMap<string, string>>(new Map());
  const [sending, setSending] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const waking = isWaking(history.workspace);
  const position = new Map(history.commits.map((c, i) => [c.sha, i]));
  const removed = Object.entries(history.removedWidgets).sort(
    ([a, x], [b, y]) => (position.get(x.removed) ?? Infinity) - (position.get(y.removed) ?? Infinity) || (a < b ? -1 : 1),
  );
  // What this panel brought back: how each ended, until dismissed.
  const outcomes = state.triggers.filter((tr) => tr.type === 'restore' && tr.status !== 'pending' && started.has(tr.id));
  if (removed.length === 0 && outcomes.length === 0 && !requestError) return null;

  const bringBack = async (name: string, sha: string, title: string) => {
    setSending(name);
    setRequestError(null);
    try {
      const id = await client.restoreWidget(name, sha);
      setStarted((map) => new Map(map).set(id, title));
    } catch (error) {
      setRequestError(
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your workspace went offline. Start it, then try again.') : errorSentence(error),
      );
    } finally {
      setSending(null);
    }
  };

  return (
    <section className="removed-widgets" aria-labelledby="removed-widgets-title">
      {outcomes.map((tr) => {
        const title = started.get(tr.id) ?? tr.widget ?? '';
        const ok = tr.status === 'ok';
        // Why it failed, or that its tile could not be placed, is the runner's sentence, in the page's
        // language; it is known by its code, not by its words.
        const reason = tr.message ? saidText(tr.message, tr.messageSaid) : t('the workspace reported a failure.');
        const text = !ok
          ? t('Could not bring back “{title}”: {reason}', { title, reason })
          : tr.messageSaid?.code === 'restore.widget.unplaced'
            ? reason
            : t('“{title}” is back on your board.', { title });
        return (
          <div key={tr.id} className="panel-notice" data-tone={ok ? 'success' : 'danger'} role={ok ? 'status' : 'alert'}>
            {ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
            <p>{text}</p>
            <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => client.dismissTrigger(tr.id)}>
              <CloseIcon size={12} />
            </button>
          </div>
        );
      })}
      {requestError && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {requestError}
        </p>
      )}
      {removed.length > 0 && (
        <>
          <h3 id="removed-widgets-title" className="removed-widgets-title">
            {t('Removed tiles')}
          </h3>
          <ul className="removed-list">
            {removed.map(([name, info]) => {
              const commit = history.commits.find((c) => c.sha === info.removed);
              const busy = state.triggers.some((tr) => tr.type === 'restore' && tr.widget === name && tr.status === 'pending');
              return (
                <li key={name} className="removed-widget" data-widget={name}>
                  <div className="removed-widget-body">
                    <p className="removed-widget-title">{info.title}</p>
                    {commit && (
                      <p className="commit-meta">
                        {t('Removed {when}', { when: relativeTime(commit.at, now) })}
                        <span aria-hidden="true"> · </span>
                        <span>{commit.message.split('\n')[0]}</span>
                      </p>
                    )}
                  </div>
                  {busy ? (
                    <span className="commit-pending" role="status">
                      <SpinnerIcon size={13} />
                      {t('Bringing back…')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="button button-small"
                      disabled={!online || pending || sending !== null}
                      title={online ? undefined : t('Your workspace is offline')}
                      aria-label={t('Bring back “{title}”', { title: info.title })}
                      data-waiting={sending === name && waking ? '' : undefined}
                      onClick={() => void bringBack(name, info.removed, info.title)}
                    >
                      {sending === name && <SpinnerIcon size={13} />}
                      {sending === name && waking ? waitingWord() : t('Bring back')}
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
