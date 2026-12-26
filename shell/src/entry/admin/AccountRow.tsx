// One account in the administrators' list: who, where their board runs, the builder's switch, "Try again" for a workspace
// that could not be made, and "Delete".

import { useState } from 'react';
import { initials } from '../../components/people.ts';
import { SpinnerIcon, TrashIcon } from '../../components/icons.tsx';
import { SwitchRow } from '../../components/SwitchRow.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { fullTime, relativeTime } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { ask, kept, type AdminAccount } from '../../server/index.ts';
import { DeletePanel } from './DeletePanel.tsx';
import { actionText, cameText, dayText, setupChip, workspaceText } from './words.ts';

const accounts = kept('GET /api/admin/accounts');

export function AccountRow({
  account,
  own,
  now,
  open,
  onRetry,
  onOpen,
  onClose,
  onDeleted,
}: {
  account: AdminAccount;
  own: boolean;
  now: number;
  open: boolean;
  onRetry: () => Promise<void>;
  onOpen: () => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const page = account.kind === 'page';
  const deletable = !own && !account.admin && account.state !== 'deleting';
  const chip = setupChip(account);
  const failed = account.workspace.setup?.state === 'failed' && account.state !== 'deleting';
  const [retrying, setRetrying] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const switchBuilder = async (on: boolean) => {
    setSwitching(true);
    setRowError(null);
    try {
      accounts.put(await ask('PUT /api/admin/accounts/{handle}/builder', { handle: account.handle, body: { on } }));
    } catch (failure) {
      setRowError(errorSentence(failure));
    } finally {
      setSwitching(false);
    }
  };
  const retry = async () => {
    setRetrying(true);
    setRowError(null);
    try {
      await onRetry();
    } catch (failure) {
      setRowError(actionText(failure));
    } finally {
      setRetrying(false);
    }
  };
  return (
    <li className="inv account-row" data-handle={account.handle} data-state={account.state}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <div className="inv-text">
        <details className="fold fold-plain account-details" open={open || undefined}>
          <summary>
            <span className="inv-name">
              <span className="inv-person">{account.name}</span>
              <span className="inv-handle">@{account.handle}</span>
            </span>
            <span className="inv-sub">
              {own && <span>{t('You')}</span>}
              {account.admin && <span>{t('Administrator')}</span>}
              {account.workspace.setup?.state === 'ready' && <span>{account.workspace.agentConnected ? t('AI connected') : t('no AI connected yet')}</span>}
              {account.lastSeen && <span title={fullTime(account.lastSeen)}>{t('last seen {when}', { when: relativeTime(account.lastSeen, now) })}</span>}
            </span>
          </summary>
          <div className="fold-body">
            <ul className="account-facts">
              {!page && <li data-testid="account-address">{account.address ? account.address.display : t('No e-mail address')}</li>}
              {page && <li>{account.managers.length > 0 ? t('Page account, managed by {handles}', { handles: account.managers.map((m) => `@${m}`).join(', ') }) : t('Page account, no manager left')}</li>}
              <li title={fullTime(account.createdAt)}>{t('{came}, {date}', { came: cameText(account), date: dayText(account.createdAt) })}</li>
              <li>{workspaceText(account, now)}</li>
            </ul>
            {account.builder !== undefined && (
              <SwitchRow
                label={t('Builder for {handle}', { handle: `@${account.handle}` })}
                hint={t('With the builder off, a person works with the assistant only: nobody makes or changes tiles for them. Their tiles, data and the builder’s conversation stay.')}
                checked={account.builder}
                busy={switching}
                onChange={(on) => {
                  if (!switching) void switchBuilder(on);
                }}
              />
            )}
            {deletable && !open && (
              <button type="button" className="button button-small" aria-label={t('Delete the account {handle}', { handle: `@${account.handle}` })} onClick={onOpen}>
                <TrashIcon size={11} /> {t('Delete')}
              </button>
            )}
          </div>
        </details>
        <span className="account-chips">
          {account.state === 'suspended' && <span className="inv-chip" data-tone="bad">{t('Suspended')}</span>}
          {account.state === 'deleting' && <span className="inv-chip" data-tone="bad">{t('Being deleted')}</span>}
        </span>
        {chip && (
          <span className="account-setup">
            <span className="inv-chip" data-tone={chip.tone} data-testid="workspace-chip">
              {chip.text}
            </span>
            {failed && (
              <button type="button" className="button button-small" disabled={retrying} aria-label={t('Try again to make the workspace of {handle}', { handle: `@${account.handle}` })} onClick={() => void retry()}>
                {retrying && <SpinnerIcon size={11} />}
                {t('Try again')}
              </button>
            )}
          </span>
        )}
        {rowError && (
          <span className="form-error" role="alert">
            {rowError}
          </span>
        )}
        {open && <DeletePanel account={account} onCancel={onClose} onDeleted={onDeleted} />}
      </div>
    </li>
  );
}
