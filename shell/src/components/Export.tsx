// Taking one's tiles along, the first part of the settings' "Account", above
// the deletion: one sentence on what the zip file holds and does not, a button that
// makes it and hands it to the browser as a download, a state while it is made, and a failure that
// says why. Where the workspace cannot give its files, the page says so and offers what the hub
// holds, saying what is missing from that. `DownloadFirst` is the deletion's one sentence that
// points here.

import { useId, useState, type MouseEvent } from 'react';
import { errorSentence, HubError, notWoken, type BoardClient, type ClientState } from '../client.ts';
import { t, tx } from '../i18n/index.ts';
import { WithHint } from './Hint.tsx';
import { DownloadIcon, SpinnerIcon } from './icons.tsx';
import { settingsPath } from '../settings-place.ts';

type Reason = 'offline' | 'timeout' | 'failed';

/** Why the workspace's files cannot be had (the hub's 409 `workspace_unreachable` and its `reason`). */
const REASONS: Record<Reason, () => string> = {
  offline: () => t('Your workspace is not connected, so it cannot gather its files now.'),
  timeout: () => t('Your workspace did not send its files in time.'),
  failed: () => t('Your workspace could not give its files.'),
};

interface Failure {
  text: string;
  /** The workspace was not reached: what the hub holds may be taken instead. */
  offerHub: boolean;
}

function failureOf(error: unknown): Failure {
  if (notWoken(error)) return { text: errorSentence(error), offerHub: true };
  if (error instanceof HubError) {
    if (error.code === 'workspace_unreachable') {
      const reason = error.details.reason;
      return { text: (REASONS[reason as Reason] ?? REASONS.failed)(), offerHub: true };
    }
    if (error.code === 'busy') return { text: t('The server is making other downloads right now. Try again in a moment.'), offerHub: false };
  }
  return { text: errorSentence(error), offerHub: false };
}

export function ExportSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const [busy, setBusy] = useState<'own' | 'hub' | null>(null);
  const [done, setDone] = useState<{ instead: boolean; left: number } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const headingId = useId();
  // A board in a workspace is read by its runner, which takes a moment; one the hub keeps does not.
  const fromWorkspace = state.workspaceMode !== 'hub';

  const download = async (from?: 'hub') => {
    setBusy(from === 'hub' ? 'hub' : 'own');
    setDone(null);
    // While what the hub holds is made, why it was offered stays in sight.
    if (from !== 'hub') setFailure(null);
    try {
      const answer = await client.downloadTiles(from);
      setFailure(null);
      setDone({ instead: from === 'hub' && fromWorkspace, left: answer.left });
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-body export-settings" data-testid="export-settings">
      <section className="settings-section" aria-labelledby={headingId}>
        <WithHint
          about={t('Download your tiles')}
          hint={t('One zip file with each of your tiles, all its files and its data, and your board’s layout and look; no secret, no sign-in, no history, and nothing that others share with you.')}
        >
          <h3 className="settings-heading" id={headingId}>
            {t('Download your tiles')}
          </h3>
        </WithHint>
        <div className="export-actions">
          <button type="button" className="button" data-export-button disabled={busy !== null} aria-busy={busy === 'own' || undefined} onClick={() => void download()}>
            {busy === 'own' ? <SpinnerIcon size={13} /> : <DownloadIcon size={13} />}
            {busy === 'own' ? t('Making the file…') : t('Download my tiles')}
          </button>
        </div>
        {busy !== null && (
          <p className="field-hint" role="status">
            {busy === 'own' && fromWorkspace ? t('Your workspace gathers the files. This can take up to a minute.') : t('The file is being made.')}
          </p>
        )}
        {done && (
          <p className="export-done" role="status">
            {done.instead ? t('Downloaded what the server holds, without the scripts and other files that only your workspace has.') : t('Downloaded.')}
            {done.left > 0 && ` ${t('{n} file was left out; README.txt in the file says which and why.|{n} files were left out; README.txt in the file says which and why.', { n: done.left })}`}
          </p>
        )}
        {failure && (
          <div className="export-failure" role="alert">
            <p className="form-error">{failure.text}</p>
            {failure.offerHub && (
              <div className="export-instead">
                <button type="button" className="button" disabled={busy !== null} aria-busy={busy === 'hub' || undefined} onClick={() => void download('hub')}>
                  {busy === 'hub' ? <SpinnerIcon size={13} /> : <DownloadIcon size={13} />}
                  {t('Download what the server holds')}
                </button>
                <p className="field-hint">
                  {t('That has each tile’s page and widget.json, your layout and look, and the data, but not the scripts and other files that only your workspace has.')}
                </p>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** The deletion's pointer to the download: one sentence whose link moves to the part above it. */
export function DownloadFirst() {
  const go = (event: MouseEvent<HTMLAnchorElement>) => {
    const part = document.querySelector<HTMLElement>('[data-testid="export-settings"]');
    if (!part) return;
    event.preventDefault();
    part.scrollIntoView({ block: 'start', behavior: 'smooth' });
    part.querySelector<HTMLButtonElement>('[data-export-button]')?.focus({ preventScroll: true });
  };
  return (
    <p className="field-hint download-first" data-testid="download-first">
      {tx('You can {download} first.', {
        download: (
          <a href={settingsPath('account')} onClick={go}>
            {t('download your tiles')}
          </a>
        ),
      })}
    </p>
  );
}
