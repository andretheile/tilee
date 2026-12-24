// A tile's own history, opened with "History" in its menu, in two parts: what was in it
// (TileContents.tsx), which the hub keeps, so that it is there without a workspace too; and the
// versions of its widget, newest first, the current one marked, and "Restore this version", which
// asks first and says when that version expects its data in another form. Restoring puts back the
// widget's folder alone, as one new version; its data is not touched. At its foot, for a tile that can
// have one, the way to its push address: a developer's thing, kept out of the tile's menu.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { WidgetHistoryCommit } from '../shared/index.ts';
import { errorSentence, HubError, isWaking, notWoken, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { RestoreNotice } from './History.tsx';
import { TileContents } from './TileContents.tsx';
import { AlertIcon, CloseIcon, PushIcon, SpinnerIcon } from './icons.tsx';
import { versionLines } from '../restored.ts';
import { waitingWord } from './Waking.tsx';

interface Props {
  name: string;
  title: string;
  client: BoardClient;
  online: boolean;
  onClose: () => void;
  /** Opens the tile's push address, in place of this dialog; none for an embed or a site. */
  onPush?: () => void;
  /** The tile has contents of its own: not an embed or a site. */
  contents: boolean;
}

/** What the page says before a restore when the version's data version is not the current one. */
function dataVersionNote(chosen: number | null, current: number | null): string | null {
  if (chosen === null || current === null || chosen === current) return null;
  const values = { version: formatNumber(chosen), now: formatNumber(current) };
  return chosen < current
    ? t('This version expects its data in an older form (version {version}, now {now}). It may not show your current data correctly.', values)
    : t('This version expects its data in a newer form (version {version}, now {now}). It may not show your current data correctly.', values);
}

export function WidgetHistoryDialog({ name, title, client, online, onClose, onPush, contents }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const now = useNow();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  /** Where focus goes back to when a question is cancelled: that version's Restore button. */
  const [refocus, setRefocus] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    void client.openWidgetHistory(name);
    return () => client.closeWidgetHistory(name);
  }, [client, name]);

  useEffect(() => {
    if (!refocus) return;
    ref.current?.querySelector<HTMLElement>(`[data-sha="${refocus}"] .commit-restore`)?.focus();
    setRefocus(null);
  }, [refocus]);

  const view = state.widgetHistory?.name === name ? state.widgetHistory : null;
  const history = view?.data ?? null;
  const restores = state.triggers.filter((tr) => tr.type === 'restore' && tr.widget === name);
  const restore = restores.at(-1);
  const pending = restore?.status === 'pending' ? restore : null;
  // A restore of the whole board, or of another widget, waits for nothing here; the workspace takes one at a time.
  const busy = state.triggers.some((tr) => tr.type === 'restore' && tr.status === 'pending');
  const shown = history?.title ?? title;
  // A restore wakes a sleeping workspace and waits for it, and says so.
  const waking = isWaking(state.board?.workspace);

  const start = async (commit: WidgetHistoryCommit) => {
    setSending(commit.sha);
    setRequestError(null);
    try {
      await client.restoreWidget(name, commit.sha);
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
    <dialog
      ref={ref}
      className="dialog widget-history-dialog"
      aria-labelledby="widget-history-title"
      data-widget={name}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="widget-history-title">{t('History of “{title}”', { title: shown })}</h2>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>

        {contents && <TileContents name={name} title={shown} client={client} />}

        <section className="widget-history-part" aria-labelledby="widget-history-built" data-testid="history-built">
          <div>
            <h3 className="settings-heading" id="widget-history-built">
              {t('How it is built')}
            </h3>
            <p className="dialog-lead">{t('Every saved version of this tile. Restoring adds a new version with its files as they were; its data stays as it is.')}</p>
          </div>
          {!online && (
            <p className="panel-notice" data-tone="muted" role="status">
              {t('Your workspace is offline. Restoring needs it running.')}
            </p>
          )}
          <RestoreNotice trigger={restore} commits={history?.commits ?? []} onDismiss={(id) => client.dismissTrigger(id)} />
          {requestError && (
            <p className="panel-notice" data-tone="danger" role="alert">
              {requestError}
            </p>
          )}

          {!view || (!history && !view.missing && !view.error) ? (
            <p className="panel-empty">{t('Loading the history…')}</p>
          ) : view.missing ? (
            <p className="panel-empty">{t('No saved versions of this tile yet. They appear once a change to it has been saved.')}</p>
          ) : !history ? (
            <p className="panel-empty" role="alert">
              {view.error}
            </p>
          ) : (
            <ol className="commits widget-commits" aria-label={t('Versions of “{title}”', { title: shown })}>
              {history.commits.map((commit, index) => {
                const current = index === 0;
                const isPending = pending?.sha === commit.sha;
                const { subject, author } = versionLines(commit, history.commits, now, state.actor, { own: true });
                const note = dataVersionNote(commit.dataVersion, history.dataVersion);
                return (
                  <li key={commit.sha} className="commit" data-current={current || undefined} data-sha={commit.sha}>
                    <span className="commit-rail" aria-hidden="true" />
                    <div className="commit-body">
                      <p className="commit-message">{subject || t('(no message)')}</p>
                      <p className="commit-meta">
                        {/* The version's short hash, for whoever needs it, in the time's own details. */}
                        <time dateTime={commit.at} title={t('{time}, version {sha}', { time: fullTime(commit.at), sha: commit.sha.slice(0, 7) })}>
                          {relativeTime(commit.at, now)}
                        </time>
                        {author && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{author}</span>
                          </>
                        )}
                      </p>
                      {confirming === commit.sha && !isPending && (
                        <div className="commit-confirm" role="group" aria-label={t('Confirm restore')}>
                          <p>{t('Restore “{title}” to this version? The current version stays in the history.', { title: shown })}</p>
                          {note && (
                            <p className="commit-data-note" data-testid="data-version-note">
                              <AlertIcon size={13} />
                              <span>{note}</span>
                            </p>
                          )}
                          <div className="commit-confirm-actions">
                            <button
                              type="button"
                              className="button button-primary"
                              // The question takes the focus that its Restore button had.
                              autoFocus
                              disabled={sending !== null || !online || busy}
                              data-waiting={sending === commit.sha && waking ? '' : undefined}
                              onClick={() => void start(commit)}
                            >
                              {sending === commit.sha && <SpinnerIcon size={13} />}
                              {sending === commit.sha && waking ? waitingWord() : t('Restore this version')}
                            </button>
                            <button
                              type="button"
                              className="button"
                              onClick={() => {
                                setConfirming(null);
                                setRefocus(commit.sha);
                              }}
                            >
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
                            className="button button-small commit-restore"
                            disabled={!online || busy}
                            title={online ? undefined : t('Your workspace is offline')}
                            aria-label={t('Restore the version from {time}', { time: fullTime(commit.at) })}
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
          {view?.error && history && (
            <p className="form-error" role="alert">
              {view.error}
            </p>
          )}
        </section>
        <footer className="dialog-foot">
          {onPush ? (
            <button
              type="button"
              className="button"
              onClick={() => {
                ref.current?.close();
                onPush();
              }}
            >
              <PushIcon size={13} />
              {t('Push address')}
            </button>
          ) : (
            <span />
          )}
          <button type="button" className="button button-primary" onClick={() => ref.current?.close()}>
            {t('Done')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
