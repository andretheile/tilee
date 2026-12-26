// "Delete" on an account of the administrators' list: what goes with it (its page accounts, its workspace, its shared
// tiles), then the administrator's password and the handle typed again. An account named in ADMINS, one's own among them,
// has no "Delete": the hub refuses it.

import { useEffect, useState } from 'react';
import { LoadingRows } from '../../components/Skeleton.tsx';
import { t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { ask, askOnce, type AccountDeletion, type AdminAccount } from '../../server/index.ts';
import { settingsPlace } from '../../settings-place.ts';
import { Confirm, type DeletionKept } from '../Confirm.tsx';
import { confirmationFor } from '../password-again.tsx';
import { refusalText } from './words.ts';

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

  if (!preview) {
    return (
      <div className="account-delete" data-testid="account-delete">
        {error ? (
          <>
            <span className="form-error" role="alert">
              {error}
            </span>
            <button type="button" className="button button-small" onClick={onCancel}>
              {t('Cancel')}
            </button>
          </>
        ) : (
          <LoadingRows n={1} />
        )}
      </div>
    );
  }
  if (preview.refusal) {
    return (
      <div className="account-delete" data-testid="account-delete">
        <span className="form-error" role="alert">
          {refusalText(new HubError(preview.refusal.message, preview.refusal.code, 409), handle)}
        </span>
        <button type="button" className="button button-small" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    );
  }
  const managed = preview.workspaces.filter((w) => w.mode === 'provisioned');
  const ownComputer = preview.workspaces.filter((w) => w.mode === 'byo');
  return (
    <div className="account-delete" role="group" aria-label={t('Delete the account {handle}', { handle: `@${handle}` })} data-testid="account-delete">
      <p className="field-hint">
        {account.kind === 'page'
          ? t('Deleting the page account {handle} cannot be undone: its board, its tiles and their data, its page, sites and shares go. Its managers stay. Nobody can take the handle for 12 months.', { handle: `@${handle}` })
          : t('Deleting {handle} cannot be undone: the board, its tiles and their data, the chats, routines, shares and lists, the page and sites, the e-mail address and passkeys go. Nobody can take the handle for 12 months.', { handle: `@${handle}` })}
      </p>
      <ul className="delete-list">
        {managed.length > 0 && (
          <li>{t('The workspace on the server of {handles} is removed by the provisioner, or waits under “Workspaces to remove” in {place}.', { handles: managed.map((w) => `@${w.handle}`).join(', '), place: settingsPlace('new-accounts') })}</li>
        )}
        {ownComputer.length > 0 && <li>{t('The workspace on their own computer of {handles} is disconnected; its files stay on that computer.', { handles: ownComputer.map((w) => `@${w.handle}`).join(', ') })}</li>}
        {preview.sharedTiles > 0 && <li>{t('{n} tile shared with others goes for them too.|{n} tiles shared with others go for them too.', { n: preview.sharedTiles })}</li>}
        {account.address && account.kind === 'person' && <li>{t('{address} gets one mail that says the person who runs this server deleted the account.', { address: account.address.display })}</li>}
      </ul>
      {preview.pageAccounts.length > 0 && (
        <div className="dialog-notice delete-pages" role="note" data-testid="account-delete-pages">
          <p>{t('{handle} is the only manager of these page accounts:', { handle: `@${handle}` })}</p>
          <ul className="delete-list">
            {preview.pageAccounts.map((id) => (
              <li key={id}>@{id}</li>
            ))}
          </ul>
          <label className="account-delete-pages-choice">
            <input type="checkbox" checked={withPages} onChange={(event) => setWithPages(event.target.checked)} />
            <span>{t('Delete these page accounts too')}</span>
          </label>
        </div>
      )}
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
