// Settings, Your account, "Delete your account": what goes and what does not, the page accounts that go with the person, the password and the
// handle typed again, and one last button. Once deleted, the page is signed out and the sign-in page says so once.

import { useState } from 'react';
import { WithHint } from '../../parts/Hint.tsx';
import { TrashIcon } from '../../parts/icons.tsx';
import { hasBoards } from '../../parts/has-boards.ts';
import { navigate } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { HubError, kept, useLoaded, type Me, type PageAccount } from '../../server/index.ts';
import { Confirm } from '../Confirm.tsx';
import { confirmationFor } from '../password-again.tsx';
import { deleteAccount } from '../session.ts';
import { administratorText, refusalText } from './deletion-words.ts';
import { DownloadFirst } from './Export.tsx';

const pageAccounts = kept('GET /api/page-accounts');

/** The page accounts whose only manager `person` is: they go with the person. */
function lastManaged(accounts: readonly PageAccount[], person: string): PageAccount[] {
  return accounts.filter((account) => account.managers.length === 1 && account.managers[0]!.handle === person);
}

/** The person's page accounts, and the deletion with the ones that go with it. */
function useDeletion(handle: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The hub's own list, when it named other page accounts than the page knew (409 last_manager).
  const [named, setNamed] = useState<string[] | null>(null);
  const accounts = useLoaded(pageAccounts).value?.accounts ?? [];
  const going = named ?? lastManaged(accounts, handle).map((account) => account.handle);

  const remove = async (password: string, typed: string) => {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(password, typed, going);
      navigate('/', { replace: true });
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'last_manager' && Array.isArray(failure.details.pageAccounts)) {
        setNamed(failure.details.pageAccounts as string[]);
        void pageAccounts.load();
      }
      setError(refusalText(failure, handle));
      setBusy(false);
      return { failure };
    }
  };
  return { accounts, going, busy, error, clear: () => setError(null), remove };
}

/** What goes with the account, and what stays where it is. */
function WhatGoes({ mode }: { mode: Me['workspaceMode'] }) {
  return (
    <div className="delete-what">
      <div>
        <p className="delete-what-title">{t('What goes')}</p>
        <ul className="delete-list">
          {hasBoards ? (
            <>
              <li>{t('Your board, its tiles and their data')}</li>
              <li>{t('Your chats and routines')}</li>
              <li>{t('What you share, and your lists')}</li>
              <li>{t('Your page and sites')}</li>
            </>
          ) : (
            <li>{t('Your conversations')}</li>
          )}
          <li>{t('Your e-mail address and passkeys')}</li>
          {mode === 'provisioned' && <li>{t('Your AI’s files and sign-ins on this server')}</li>}
          {mode === 'byo' && <li>{t('The connection to your computer. The files there stay.')}</li>}
        </ul>
        {hasBoards && <DownloadFirst />}
      </div>
      <div>
        <p className="delete-what-title">{t('What stays')}</p>
        <ul className="delete-list">
          {hasBoards && (
            <>
              <li>{t('Copies that others took from the gallery.')}</li>
              <li>{t('Tile ideas in a public gallery outside this server.')}</li>
            </>
          )}
          <li>{t('E-mails that were sent.')}</li>
          <li>{t('The server’s backups and logs, until they are replaced. The privacy notice says more.')}</li>
        </ul>
      </div>
    </div>
  );
}

/** The page accounts of the person: those that go with them, by handle, and that the others stay. */
function PageAccountsToo({ accounts, going }: { accounts: readonly PageAccount[]; going: readonly string[] }) {
  const shown = (id: string) => {
    const account = accounts.find((a) => a.handle === id);
    return account ? `${account.name} (@${id})` : `@${id}`;
  };
  return (
    <>
      {going.length > 0 && (
        <div className="dialog-notice delete-pages" role="note" data-testid="delete-page-accounts">
          <p>{t('Only you manage these page accounts. They will be deleted too:')}</p>
          <ul className="delete-list">
            {going.map((id) => (
              <li key={id}>{shown(id)}</li>
            ))}
          </ul>
        </div>
      )}
      {accounts.some((account) => !going.includes(account.handle)) && <p className="field-hint">{t('Page accounts that you manage with others stay.')}</p>}
    </>
  );
}

export function DeleteAccount({ me }: { me: Me }) {
  // Back from confirming through a sign-in: the form is open again.
  const [asking, setAsking] = useState(() => confirmationFor('account') !== null);
  const { handle } = me.user;
  const { accounts, going, busy, error, clear, remove } = useDeletion(handle);
  const ask = (open: boolean) => {
    clear();
    setAsking(open);
  };
  return (
    <div className="settings-section" data-testid="delete-account">
      {me.admin ? (
        <WithHint about={t('Delete your account')} hint={administratorText()}>
          <p className="field-hint" role="note" data-testid="delete-account-admin">
            {t('You’re an administrator of this server. You can’t delete your account here.')}
          </p>
        </WithHint>
      ) : !asking ? (
        <div className="secret-form">
          <button type="button" className="button button-danger" onClick={() => ask(true)}>
            <TrashIcon size={14} /> {t('Delete account')}
          </button>
        </div>
      ) : (
        <>
          <p className="field-hint">
            {t('This can’t be undone. Nobody can use the handle {handle} for 12 months, not even you.', { handle: `@${handle}` })}
          </p>
          <WhatGoes mode={me.workspaceMode} />
          <PageAccountsToo accounts={accounts} going={going} />
          <Confirm back="account" handle={handle} button={t('Delete my account for good')} busy={busy} error={error} onSubmit={remove} onCancel={() => ask(false)} />
        </>
      )}
    </div>
  );
}
