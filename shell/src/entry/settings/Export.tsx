// Settings, Your account, "Download your tiles": a button that makes it and hands it to the browser as a download, a state while it is made,
// and a failure that says why. Where the workspace cannot give its files, the page says so and offers what the hub holds,
// saying what is missing from that.

import { useState, type MouseEvent } from 'react';
import { DownloadIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { errorSentence, HubError, notWoken } from '../../server/index.ts';
import { t, tx } from '../../i18n/index.ts';
import { settingsPath } from '../../words/settings-place.ts';
import { session } from '../account.ts';
import { downloadTiles } from './download.ts';

type Reason = 'offline' | 'timeout' | 'failed';

/** Why the workspace's files cannot be had (the hub's 409 `workspace_unreachable` and its `reason`). */
const REASONS: Record<Reason, () => string> = {
  offline: () => t('Your AI is offline, so some files are missing.'),
  timeout: () => t('The files didn’t arrive in time.'),
  failed: () => t('The files couldn’t be read.'),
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
    if (error.code === 'busy') return { text: t('Other downloads are running right now. Try again in a moment.'), offerHub: false };
  }
  return { text: errorSentence(error), offerHub: false };
}

/** What is in it, and what is not: behind the "?", and nothing the search of the settings should find it by. */
export const ExportHint = () => t('A ZIP file with your tiles, their data and your board’s look. It leaves out keys, sign-ins, history and tiles others share with you.');

export function ExportSettings() {
  const [busy, setBusy] = useState<'own' | 'hub' | null>(null);
  const [done, setDone] = useState<{ instead: boolean; left: number } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // A board in a workspace is read by its runner, which takes a moment; one the hub keeps does not.
  const fromWorkspace = !session.use().onHub;

  const download = async (from?: 'hub') => {
    setBusy(from === 'hub' ? 'hub' : 'own');
    setDone(null);
    // While what the hub holds is made, why it was offered stays in sight.
    if (from !== 'hub') setFailure(null);
    try {
      const answer = await downloadTiles(from);
      setFailure(null);
      setDone({ instead: from === 'hub' && fromWorkspace, left: answer.left });
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-section export-settings" data-testid="export-settings">
      <div className="export-actions">
        <button type="button" className="button" data-export-button disabled={busy !== null} aria-busy={busy === 'own' || undefined} onClick={() => void download()}>
          {busy === 'own' ? <SpinnerIcon size={13} /> : <DownloadIcon size={13} />}
          {busy === 'own' ? t('Making the file…') : t('Download my tiles')}
        </button>
      </div>
      {busy !== null && (
        <p className="field-hint" role="status">
          {busy === 'own' && fromWorkspace ? t('Collecting the files. This can take a minute.') : t('Creating the file.')}
        </p>
      )}
      {done && (
        <p className="export-done" role="status">
          {done.instead ? t('Downloaded, but without your tiles’ scripts.') : t('Downloaded.')}
          {done.left > 0 && ` ${t('{n} file is missing. README.txt says why.|{n} files are missing. README.txt says why.', { n: done.left })}`}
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
                {t('It has the pages, data, layout and look, but not the scripts.')}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The deletion's pointer to the download: one sentence whose link moves to the part above it. */
export function DownloadFirst() {
  const go = (event: MouseEvent<HTMLAnchorElement>) => {
    const part = document.querySelector<HTMLElement>('[data-testid="export-settings"]');
    if (!part) return;
    event.preventDefault();
    part.scrollIntoView({ block: 'center', behavior: 'smooth' });
    part.querySelector<HTMLButtonElement>('[data-export-button]')?.focus({ preventScroll: true });
  };
  return (
    <p className="field-hint download-first" data-testid="download-first">
      {tx('You can {download} first.', {
        download: (
          <a href={settingsPath('download')} onClick={go}>
            {t('download your tiles')}
          </a>
        ),
      })}
    </p>
  );
}
