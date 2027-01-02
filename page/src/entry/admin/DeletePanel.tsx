// "Delete" on an account of the administrators' list: what goes with it (its page accounts, its workspace, its shared
// tiles), then the administrator's password and the handle typed again. An account named in ADMINS, one's own among them,
// has no "Delete": the hub refuses it.

import { useEffect, useState } from 'react';
import { hasBoards } from '../../parts/has-boards.ts';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { t } from '../../i18n/index.ts';
import { ask, askOnce, HubError, type AccountDeletion, type AdminAccount } from '../../server/index.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import { Confirm, type DeletionKept } from '../Confirm.tsx';
import { confirmationFor } from '../password-again.tsx';
import { refusalText } from './words.ts';

/** It cannot be deleted, or cannot be asked about: why, and the way back. */
function Refused({ why, onCancel }: { why: string; onCancel: () => void }) {
  return (
    <>
      <span className="form-error" role="alert">
        {why}
      </span>
      <button type="button" className="button button-small" onClick={onCancel}>
        {t('Cancel')}
      </button>
    </>
  );
}

const atHandles = (workspaces: AccountDeletion['workspaces']) => workspaces.map((w) => `@${w.handle}`).join(', ');

/** What goes beside the account itself. */
function WhatGoes({ account, preview }: { account: AdminAccount; preview: AccountDeletion }) {
  const managed = preview.workspaces.filter((w) => w.mode === 'provisioned');
  const ownComputer = preview.workspaces.filter((w) => w.mode === 'byo');
  return (
    <ul className="delete-list">
      {managed.length > 0 && (
        <li>{t('The provisioner removes the workspace of {handles}. If it can’t, it waits in {place} under “Workspaces to remove”.', { handles: atHandles(managed), place: settingsPlace('new-accounts') })}</li>
      )}
      {ownComputer.length > 0 && <li>{t('The own computer of {handles} is disconnected. The files there stay.', { handles: atHandles(ownComputer) })}</li>}
      {preview.sharedTiles > 0 && <li>{t('{n} shared tile disappears for others too.|{n} shared tiles disappear for others too.', { n: preview.sharedTiles })}</li>}
      {account.address && account.kind === 'person' && <li>{t('{address} gets an e-mail about it.', { address: account.address.display })}</li>}
    </ul>
  );
}

/** The page accounts that would be left without a manager, and the choice to delete them too. */
function PageAccountsToo({ handle, pages, chosen, onChoose }: { handle: string; pages: readonly string[]; chosen: boolean; onChoose: (chosen: boolean) => void }) {
  return (
    <div className="dialog-notice delete-pages" role="note" data-testid="account-delete-pages">
      <p>{t('{handle} is the only manager of these page accounts:', { handle: `@${handle}` })}</p>
      <ul className="delete-list">
        {pages.map((id) => (
          <li key={id}>@{id}</li>
        ))}
      </ul>
      <label className="account-delete-pages-choice">
        <input type="checkbox" checked={chosen} onChange={(event) => onChoose(event.target.checked)} />
        <span>{t('Delete these page accounts too')}</span>
      </label>
    </div>
  );
}

/** What goes with the account, then the password and the handle typed again. */
export function DeletePanel({ account, onCancel, onDeleted }: { account: AdminAccount; onCancel: () => void; onDeleted: () => void }) {
  const [preview, setPreview] = useState<AccountDeletion | null>(null);
  const [withPages, setWithPages] = useState(() => confirmationFor<DeletionKept>('accounts')?.remember.withPages === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = account.handle;

  useEffect(() => {
    let live = true;
    ask('GET /api/admin/accounts/{handle}/deletion', { handle }).then(
      (answer) => live && setPreview(answer),
      (failure: unknown) => live && setError(refusalText(failure, handle)),
    );
    return () => {
      live = false;
    };
  }, [handle]);

  const remove = async (password: string, typed: string) => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await askOnce('DELETE /api/admin/accounts/{handle}', { handle, body: { handle: typed, password, pageAccounts: withPages ? preview.pageAccounts : [] } });
      onDeleted();
    } catch (failure) {
      setError(refusalText(failure, handle));
      setBusy(false);
      return { failure };
    }
  };

  if (!preview || preview.refusal) {
    const why = preview?.refusal ? refusalText(new HubError(preview.refusal.message, preview.refusal.code, 409), handle) : error;
    return (
      <div className="account-delete" data-testid="account-delete">
        {why ? <Refused why={why} onCancel={onCancel} /> : <LoadingRows n={1} />}
      </div>
    );
  }
  return (
    <div className="account-delete" role="group" aria-label={t('Delete the account {handle}', { handle: `@${handle}` })} data-testid="account-delete">
      <p className="field-hint">
        {account.kind === 'page'
          ? t('Delete {handle}? The board, tiles, data, page and sites will be gone for good. The managers stay. Nobody can use the username for 12 months.', { handle: `@${handle}` })
          : !hasBoards
            ? t('Delete {handle}? All conversations will be gone for good. Nobody can use the username for 12 months.', { handle: `@${handle}` })
            : t('Delete {handle}? Everything in the account will be gone for good: board, tiles, data, chats and page. Nobody can use the username for 12 months.', { handle: `@${handle}` })}
      </p>
      <WhatGoes account={account} preview={preview} />
      {preview.pageAccounts.length > 0 && <PageAccountsToo handle={handle} pages={preview.pageAccounts} chosen={withPages} onChoose={setWithPages} />}
      <Confirm
        back="accounts"
        keep={{ account: handle, withPages }}
        handle={handle}
        button={t('Delete {handle} for good', { handle: `@${handle}` })}
        busy={busy}
        error={error}
        onSubmit={remove}
        onCancel={onCancel}
      />
    </div>
  );
}
