// The originals that scripts and jobs keep, a page at a time. Several can be removed at once, and their checksums are computed
// again only when asked.

import { useEffect, useState } from 'react';
import { useAction } from '../action.ts';
import { sizeText } from '../components/AccountMenu.tsx';
import { WithHint } from '../components/Hint.tsx';
import { ReloadIcon, SpinnerIcon, WarningIcon } from '../components/icons.tsx';
import { formatDate, t } from '../i18n/index.ts';
import { RefusedError } from '../request.ts';
import type { KeptFileInfo, NoKeptFiles } from '../server/index.ts';
import { databaseError, KEPT_PAGE, loadKept, removeKept, useLookedUp, useTablesAndKeptStamp, verifyKept, type KeptPage } from './database.ts';
import { useSurroundings } from './surroundings.ts';

const KEPT_REASONS: Record<NoKeptFiles, () => string> = {
  workspace_offline: () => t('Your AI is offline. The kept originals show once it is back.'),
  not_protected: () => t('This server does not keep originals yet: it needs an update first.'),
  no_file_space: () => t('There is no space for files here, so no originals are kept.'),
  unavailable: () => t('There was no answer just now. Try again in a moment.'),
};

function statusText(file: KeptFileInfo): string {
  if (file.status === 'changed') return t('Changed since it was kept');
  if (file.status === 'missing') return t('Missing from /files/kept/');
  if (file.status === 'ok') return t('Unchanged when checked on {date}', { date: formatDate(file.checkedAt ?? file.keptAt, { dateStyle: 'medium' }) });
  return t('Not checked since it was kept');
}

/** How the hub names one. */
const refOf = ({ widget, name }: KeptFileInfo): string => `${widget}/${name}`;

function Original({ file, chosen, disabled, onToggle }: { file: KeptFileInfo; chosen: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <li className="database-table database-kept-file" data-kept={refOf(file)} data-status={file.status}>
      <label className="database-table-head">
        <input type="checkbox" checked={chosen} onChange={onToggle} disabled={disabled} />
        <code className="database-table-name">{refOf(file)}</code>
        <span className="database-table-size">{sizeText(file.bytes)}</span>
      </label>
      <p className={file.status === 'changed' || file.status === 'missing' ? 'database-kept-warning' : 'field-hint'}>{statusText(file)}</p>
    </li>
  );
}

export function KeptOriginals() {
  const [offset, setOffset] = useState(0);
  const stamp = useTablesAndKeptStamp();
  const { workspace } = useSurroundings();
  const { value: page, error, busy, again } = useLookedUp(() => loadKept(offset), `${offset} ${stamp} ${workspace?.online}`);
  // While a check of the checksums goes on, the list is asked again now and then.
  useEffect(() => {
    if (!page?.verifying) return;
    const timer = window.setTimeout(again, 4000);
    return () => window.clearTimeout(timer);
  }, [page, again]);
  if (!page) {
    return error ? (
      <p className="form-error" role="alert">
        {error}
      </p>
    ) : null;
  }
  if (!page.available) return page.reason === 'not_protected' || page.reason === 'no_file_space' ? null : <NotThere reason={page.reason ?? 'unavailable'} busy={busy} onAgain={again} />;
  if (page.total === 0 && page.unrecorded === 0) return null;
  return <Originals page={page} offset={offset} onOffset={setOffset} busy={busy} error={error} onAgain={again} />;
}

function NotThere({ reason, busy, onAgain }: { reason: NoKeptFiles; busy: boolean; onAgain: () => void }) {
  return (
    <section className="database-section" data-testid="kept" aria-label={t('Kept originals')}>
      <p className="database-summary">
        <strong>{t('Kept originals')}</strong>
      </p>
      <div className="dialog-notice database-reason" role="status" data-reason={reason}>
        <span>{KEPT_REASONS[reason]()}</span>
        <button type="button" className="button button-small" disabled={busy} onClick={onAgain}>
          {busy ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {t('Try again')}
        </button>
      </div>
    </section>
  );
}

interface OriginalsProps {
  page: KeptPage;
  offset: number;
  onOffset: (offset: number) => void;
  busy: boolean;
  error: string | null;
  onAgain: () => void;
}

function Originals({ page, offset, onOffset, busy: loading, error, onAgain }: OriginalsProps) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const act = useAction(databaseError);
  const busy = loading || act.busy === 'remove';
  const toggle = (ref: string) => {
    const next = new Set(chosen);
    if (!next.delete(ref)) next.add(ref);
    setChosen(next);
    setConfirming(false);
  };
  const remove = async () => {
    const stayed = await removeKept([...chosen]);
    setChosen(new Set());
    setConfirming(false);
    if (stayed > 0) throw new RefusedError(t('{n} could not be removed.|{n} could not be removed.', { n: stayed }));
  };
  const said = act.error ?? error;
  return (
    <section className="database-section" data-testid="kept" aria-label={t('Kept originals')}>
      <div className="database-summary">
        <WithHint about={t('Kept originals')} hint={t('Scripts and jobs keep originals here with bin/board file keep; neither they nor your AI can change or remove them. Only you remove them, here.')}>
          <strong>{t('Kept originals')}</strong>
        </WithHint>
        <button type="button" className="button button-small" disabled={busy || page.verifying} onClick={() => void act.run(verifyKept, 'verify').then(onAgain)}>
          {page.verifying ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {page.verifying ? t('Checking the checksums…') : t('Check the checksums')}
        </button>
      </div>
      {page.lastCheck && (page.lastCheck.changed > 0 || page.lastCheck.missing > 0) && (
        <p className="database-kept-warning" role="alert">
          <WarningIcon size={13} />
          <span>{t('The last check found {n} original changed or missing.|The last check found {n} originals changed or missing.', { n: page.lastCheck.changed + page.lastCheck.missing })}</span>
        </p>
      )}
      {page.unrecorded > 0 && <p className="field-hint">{t('{n} file in the folder is not in its ledger (put there by hand, as by a restore).|{n} files in the folder are not in its ledger (put there by hand, as by a restore).', { n: page.unrecorded })}</p>}
      {said && (
        <p className="form-error" role="alert">
          {said}
        </p>
      )}
      <ul className="database-tables" aria-label={t('Kept originals')}>
        {page.files.map((file) => (
          <Original key={refOf(file)} file={file} chosen={chosen.has(refOf(file))} disabled={busy} onToggle={() => toggle(refOf(file))} />
        ))}
      </ul>
      <div className="database-grant-actions">
        {page.total > KEPT_PAGE && (
          <>
            <button type="button" className="button button-small" disabled={busy || offset === 0} onClick={() => onOffset(Math.max(0, offset - KEPT_PAGE))}>
              {t('Back')}
            </button>
            <span className="field-hint">{t('{from} to {to} of {total}', { from: offset + 1, to: Math.min(offset + KEPT_PAGE, page.total), total: page.total })}</span>
            <button type="button" className="button button-small" disabled={busy || offset + KEPT_PAGE >= page.total} onClick={() => onOffset(offset + KEPT_PAGE)}>
              {t('Continue')}
            </button>
          </>
        )}
        {chosen.size > 0 &&
          (confirming ? (
            <>
              <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void act.run(remove, 'remove').then(onAgain)}>
                {t('Remove {n} for good|Remove {n} for good', { n: chosen.size })}
              </button>
              <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirming(false)}>
                {t('Cancel')}
              </button>
            </>
          ) : (
            <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirming(true)}>
              {t('Remove {n} selected|Remove {n} selected', { n: chosen.size })}
            </button>
          ))}
      </div>
    </section>
  );
}
