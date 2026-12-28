// One account in the administrators' list: who, where their board runs, the switches of the builder and of the server's own
// AI, "Try again" for a workspace that could not be made, and "Delete".

import { useState } from 'react';
import { initials } from '../../parts/people.ts';
import { SpinnerIcon, TrashIcon } from '../../parts/icons.tsx';
import { SwitchRow } from '../../parts/SwitchRow.tsx';
import { fullTime, relativeTime } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { ask, errorSentence, kept, type AdminAccount, type AdminAccounts } from '../../server/index.ts';
import { AGENT_SERVICES } from '../../shared/index.ts';
import { DeletePanel } from './DeletePanel.tsx';
import { actionText, cameText, dayText, setupChip, workspaceText } from './words.ts';

const accounts = kept('GET /api/admin/accounts');

interface RowProps {
  account: AdminAccount;
  own: boolean;
  /** Only the accounts that it is given to may use the server's own AI. */
  choosesModel: boolean;
  now: number;
  /** Its deletion is asked about. */
  open: boolean;
  onRetry: () => Promise<void>;
  onOpen: () => void;
  onClose: () => void;
  onDeleted: () => void;
}

/** What the list says of the account while it is closed. */
function Summary({ account, own, now }: Pick<RowProps, 'account' | 'own' | 'now'>) {
  return (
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
  );
}

function Facts({ account, now }: Pick<RowProps, 'account' | 'now'>) {
  return (
    <ul className="account-facts">
      {account.kind === 'page' ? (
        <li>{account.managers.length > 0 ? t('Page account, managed by {handles}', { handles: account.managers.map((m) => `@${m}`).join(', ') }) : t('Page account, no manager left')}</li>
      ) : (
        <li data-testid="account-address">{account.address ? account.address.display : t('No e-mail address')}</li>
      )}
      <li title={fullTime(account.createdAt)}>{t('{came}, {date}', { came: cameText(account), date: dayText(account.createdAt) })}</li>
      <li>{workspaceText(account, now)}</li>
    </ul>
  );
}

type OnError = (error: string | null) => void;

/** Something that the account may use or not, as an administrator says. */
function MayUse({ label, hint, on, onTurn, onError }: { label: string; hint: string; on: boolean; onTurn: (on: boolean) => Promise<AdminAccounts>; onError: OnError }) {
  const [switching, setSwitching] = useState(false);
  const turn = async (next: boolean) => {
    if (switching) return;
    setSwitching(true);
    onError(null);
    try {
      accounts.put(await onTurn(next));
    } catch (failure) {
      onError(errorSentence(failure));
    } finally {
      setSwitching(false);
    }
  };
  return <SwitchRow label={label} hint={hint} checked={on} busy={switching} onChange={(next) => void turn(next)} />;
}

/** How far the account's workspace is, and "Try again" where it could not be made. */
function Setup({ account, onRetry, onError }: Pick<RowProps, 'account' | 'onRetry'> & { onError: OnError }) {
  const [retrying, setRetrying] = useState(false);
  const chip = setupChip(account);
  if (!chip) return null;
  const retry = async () => {
    setRetrying(true);
    onError(null);
    try {
      await onRetry();
    } catch (failure) {
      onError(actionText(failure));
    } finally {
      setRetrying(false);
    }
  };
  return (
    <span className="account-setup">
      <span className="inv-chip" data-tone={chip.tone} data-testid="workspace-chip">
        {chip.text}
      </span>
      {account.workspace.setup?.state === 'failed' && account.state !== 'deleting' && (
        <button type="button" className="button button-small" disabled={retrying} aria-label={t('Try again to make the workspace of {handle}', { handle: `@${account.handle}` })} onClick={() => void retry()}>
          {retrying && <SpinnerIcon size={11} />}
          {t('Try again')}
        </button>
      )}
    </span>
  );
}

export function AccountRow({ account, own, choosesModel, now, open, onRetry, onOpen, onClose, onDeleted }: RowProps) {
  const [error, setError] = useState<string | null>(null);
  const { handle, builder, model } = account;
  const at = `@${handle}`;
  const deletable = !own && !account.admin && account.state !== 'deleting';
  return (
    <li className="inv account-row" data-handle={account.handle} data-state={account.state}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <div className="inv-text">
        <details className="fold fold-plain account-details" open={open || undefined}>
          <Summary account={account} own={own} now={now} />
          <div className="fold-body">
            <Facts account={account} now={now} />
            {builder !== undefined && (
              <MayUse
                label={t('Builder for {handle}', { handle: at })}
                hint={t('With the builder off, a person works with the assistant only: nobody makes or changes tiles for them. Their tiles, data and the builder’s conversation stay.')}
                on={builder}
                onTurn={(on) => ask('PUT /api/admin/accounts/{handle}/builder', { handle, body: { on } })}
                onError={setError}
              />
            )}
            {choosesModel && model !== undefined && (
              <MayUse
                label={t('{agent} for {handle}', { agent: AGENT_SERVICES.server, handle: at })}
                hint={t('Whether this account may use the open model of this server. Switched off, a run that is going ends, and their other AI answers the chat if they have one.')}
                on={model}
                onTurn={(on) => ask('PUT /api/admin/accounts/{handle}/model', { handle, body: { on } })}
                onError={setError}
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
        <Setup account={account} onRetry={onRetry} onError={setError} />
        {error && (
          <span className="form-error" role="alert">
            {error}
          </span>
        )}
        {open && <DeletePanel account={account} onCancel={onClose} onDeleted={onDeleted} />}
      </div>
    </li>
  );
}
