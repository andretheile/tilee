// The workspaces of deleted accounts that no provisioner removed: each waits for the administrator with its command.

import { useEffect, useRef, useState } from 'react';
import { useAction } from '../../parts/action.ts';
import { CheckIcon, CopyIcon, SpinnerIcon, TrashIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { ask, kept, type WorkspaceRemoval } from '../../server/index.ts';
import { actionText, shortDay } from './words.ts';

const accounts = kept('GET /api/admin/accounts');

export function Removals({ removals }: { removals: readonly WorkspaceRemoval[] }) {
  const { busy, error, run } = useAction(actionText);
  return (
    <section className="settings-section" data-testid="workspace-removals">
      <h3 className="settings-heading">{t('Workspaces to remove')}</h3>
      <p className="field-hint">
        {t('These accounts were deleted, but no provisioner removed their workspaces. Remove each on the server with its command, then choose Removed.')}{' '}
        {t('Choose Removed only once its volumes are gone too: an account made later with the same handle would get them.')}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="inv-list" aria-label={t('Workspaces to remove')}>
        {removals.map((removal) => (
          <RemovalRow key={removal.handle} removal={removal} busy={busy === removal.handle} onRemoved={() => void run(async () => accounts.put(await ask('DELETE /api/admin/workspace-removals/{handle}', { handle: removal.handle })), removal.handle)} />
        ))}
      </ul>
    </section>
  );
}

/** Why no provisioner removed the workspace of a deleted account. */
function removalReason(reason: string): string {
  if (reason === 'invalid_job') return t("The provisioner's removals are off (PROVISION_REMOVE).");
  if (reason === 'no_provisioner') return t('No provisioner removed it.');
  return t('The provisioner could not remove it ({code}).', { code: reason });
}

/** A workspace of a deleted account that waits for the administrator: its command, and "Removed". */
function RemovalRow({ removal, busy, onRemoved }: { removal: WorkspaceRemoval; busy: boolean; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) confirmRef.current?.focus();
  }, [asking]);
  return (
    <li className="inv inv-removal" data-handle={removal.handle}>
      <span className="inv-mark" aria-hidden="true">
        <TrashIcon size={14} />
      </span>
      <span className="inv-text">
        <span className="inv-name">
          <span className="inv-handle">@{removal.handle}</span>
        </span>
        <span className="inv-sub">
          {t('Deleted on {date}. {reason} Its person was told it is removed by {until}.', { date: shortDay(removal.deletedAt), reason: removalReason(removal.reason), until: shortDay(removal.until) })}
        </span>
        <span className="newlink-row">
          <input className="input newlink-link" readOnly value={removal.command} aria-label={t('The command that removes the workspace of {handle}', { handle: `@${removal.handle}` })} onFocus={(event) => event.target.select()} />
          <button
            type="button"
            className="button button-small"
            onClick={() => {
              void navigator.clipboard?.writeText(removal.command).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            {copied ? t('Copied') : t('Copy')}
          </button>
        </span>
        {asking && (
          <span className="inv-confirm" role="alertdialog" aria-label={t('The workspace of {handle} is removed', { handle: `@${removal.handle}` })}>
            <span className="inv-confirm-text">{t('Is the workspace of {handle} removed on the server? The entry goes for good.', { handle: `@${removal.handle}` })}</span>
            <span className="inv-confirm-actions">
              <button type="button" className="button button-small" onClick={() => setAsking(false)}>
                {t('Not yet')}
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="button button-small button-primary"
                disabled={busy}
                onClick={() => {
                  onRemoved();
                  setAsking(false);
                }}
              >
                {busy && <SpinnerIcon size={11} />}
                {t('Removed')}
              </button>
            </span>
          </span>
        )}
      </span>
      {!asking && (
        <button type="button" className="button button-small" disabled={busy} aria-label={t('The workspace of {handle} is removed', { handle: `@${removal.handle}` })} onClick={() => setAsking(true)}>
          {t('Removed')}
        </button>
      )}
    </li>
  );
}
