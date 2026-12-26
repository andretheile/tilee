// A page account whose only manager the person is, deleted alone, in its card where page accounts are made; only its owner,
// which its only manager always is. Not while the session acts for a page account.

import { useState } from 'react';
import { TrashIcon } from '../../components/icons.tsx';
import { t } from '../../i18n/index.ts';
import { askOnce, kept, type PageAccount } from '../../server/index.ts';
import { Confirm, type DeletionKept } from '../Confirm.tsx';
import { confirmationFor } from '../password-again.tsx';
import { refusalText } from './deletion-words.ts';

export function DeletePageAccount({ account, busy: other }: { account: PageAccount; busy: boolean }) {
  // Back from confirming through a sign-in for this page account: the form is open again.
  const [asking, setAsking] = useState(() => confirmationFor<DeletionKept>('page-accounts')?.remember.account === account.handle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!asking) {
    return (
      <div className="secret-form page-account-delete">
        <button type="button" className="button button-small button-danger" disabled={other} onClick={() => setAsking(true)}>
          <TrashIcon size={11} /> {t('Delete {name}', { name: account.name })}
        </button>
      </div>
    );
  }
  return (
    <div className="page-account-delete" data-testid="delete-page-account">
      <p className="field-hint">
        {t('Deleting {name} cannot be undone: its board, its tiles and their data, its page, sites and shares go. Nobody can take the handle {handle} for 12 months.', {
          name: account.name,
          handle: `@${account.handle}`,
        })}
      </p>
      <Confirm
        back="page-accounts"
        keep={{ account: account.handle }}
        handle={account.handle}
        button={t('Delete {name} for good', { name: account.name })}
        busy={busy}
        error={error}
        onSubmit={async (password, typed) => {
          setBusy(true);
          setError(null);
          try {
            await askOnce('DELETE /api/page-accounts/{handle}', { handle: account.handle, body: { password, handle: typed } });
            await kept('GET /api/page-accounts').load();
          } catch (failure) {
            setError(refusalText(failure, account.handle));
            setBusy(false);
            return { failure };
          }
        }}
        onCancel={() => {
          setAsking(false);
          setError(null);
        }}
      />
    </div>
  );
}
