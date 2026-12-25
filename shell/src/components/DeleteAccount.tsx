// Server mode: deleting an account. "Account" in the settings, the person's own
// only (never while acting for a page account): what goes and what does not, the page
// accounts that go with the person, the password and the handle typed again, and one
// last button. As Settings, "Workspace" makes a token: a section, a button that opens a form in place,
// and Cancel. Once deleted, the page is signed out and the sign-in page says so once.
//
// A page account whose only manager the person is (and so its owner) can be deleted alone where page
// accounts are made (PageAccounts.tsx): the same form, for that account only. Nothing holds a
// person's own deletion and nothing goes back to anyone.

import { useEffect, useId, useState } from 'react';
import type { ConfirmReturn, PageAccount } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { navigate } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { offersAccountSettings } from '../settings-place.ts';
import { DownloadFirst } from './Export.tsx';
import { WithHint } from './Hint.tsx';
import { SpinnerIcon, TrashIcon } from './icons.tsx';
import { confirmationFor, usePasswordAgain } from './SignIns.tsx';

/** The page accounts whose only manager `person` is: they go with the person. */
function lastManaged(accounts: readonly PageAccount[], person: string): PageAccount[] {
  return accounts.filter((account) => account.managers.length === 1 && account.managers[0]!.handle === person);
}

/** The form's sentence for what the hub refused. */
function refusalText(error: unknown, handle: string): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t('The password is wrong.');
      case 'handle_mismatch':
        return t('Type the handle exactly as it is shown: {handle}', { handle });
      case 'last_manager':
        return t('The page accounts that go with your account changed meanwhile. Look at the list again, then delete.');
      case 'acting_as_page':
        return t('Go back to your own board first, then delete.');
      case 'other_managers':
        return t('This page account has other managers now: it stays. Remove yourself from its managers instead.');
      case 'administrator':
        return administratorText();
    }
  }
  return errorSentence(error);
}

function administratorText(): string {
  return t('Whoever runs the server takes your handle out of ADMINS first, or deletes it with the admin command delete-account.');
}

/** What a deletion's form keeps across a confirmation through a sign-in: which deletion, and the handle typed. */
export interface DeletionKept {
  typed: string;
  /** The account the form is for, where a place has several. */
  account: string;
  withPages: boolean;
}

/**
 * The password and the handle typed again, and the last button: what every deletion asks (an
 * administrator's too, Accounts.tsx). An account without a password confirms through a sign-in
 * instead, at `back`'s place; the handle typed and `keep` stay across the trip. `onSubmit` answers
 * the failure, if any, so that a refused confirmation comes up again.
 */
export function Confirm({
  client,
  back,
  keep = {},
  handle,
  button,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  client: BoardClient;
  back: ConfirmReturn;
  keep?: Partial<DeletionKept>;
  handle: string;
  button: string;
  busy: boolean;
  error: string | null;
  onSubmit: (password: string, typed: string) => Promise<{ failure: unknown } | void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [typed, setTyped] = useState(() => (confirmationFor<DeletionKept>(back)?.remember.typed === handle ? handle : ''));
  const hint = useId();
  const matches = typed.trim().toLowerCase() === handle;
  const asked = usePasswordAgain(client, back, () => ({ ...keep, typed: typed.trim().toLowerCase() }));
  return (
    <form
      className="auth-form delete-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!matches || !asked.ready(password) || busy) return;
        void onSubmit(password, typed.trim().toLowerCase()).then((answer) => (answer ? asked.refused(answer.failure) : asked.done()));
      }}
    >
      {asked.without ? (
        asked.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Current password')}</span>
          <input className="input" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
      )}
      <label className="field">
        <span className="field-label">{t('Type the handle again')}</span>
        <input
          className="input"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          required
          autoFocus={asked.without}
          aria-describedby={hint}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <span className="field-hint" id={hint}>
          {t('Type {handle} to confirm.', { handle })}
        </span>
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="secret-form">
        <button type="submit" className="button button-danger" disabled={busy || !asked.ready(password) || !matches}>
          {busy ? <SpinnerIcon size={14} /> : <TrashIcon size={14} />}
          {button}
        </button>
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

export function AccountSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const me = state.me;
  const headingId = useId();
  // Back from confirming through a sign-in: the form is open again.
  const [asking, setAsking] = useState(() => confirmationFor('account') !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The hub's own lists, when it named other page accounts than the page knew (409 last_manager).
  const [named, setNamed] = useState<string[] | null>(null);

  useEffect(() => {
    void client.loadPageAccounts();
  }, [client]);

  if (!me || !offersAccountSettings(state)) return null;
  const handle = me.handle;
  const accounts = state.pageAccounts?.accounts ?? [];
  const last = lastManaged(accounts, handle);
  const goingHandles = named ?? last.map((account) => account.handle);
  const shared = accounts.filter((account) => !goingHandles.includes(account.handle));
  const shown = (id: string) => {
    const account = accounts.find((a) => a.handle === id);
    return account ? `${account.name} (@${id})` : `@${id}`;
  };
  const mode = state.workspaceMode;

  const remove = async (password: string, typed: string) => {
    setBusy(true);
    setError(null);
    try {
      await client.deleteAccount(password, typed, goingHandles);
      navigate('/', { replace: true });
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'last_manager' && Array.isArray(failure.details.pageAccounts)) {
        setNamed(failure.details.pageAccounts as string[]);
        void client.loadPageAccounts();
      }
      setError(refusalText(failure, handle));
      setBusy(false);
      return { failure };
    }
  };

  return (
    <div className="settings-body account-settings">
      <section className="settings-section" aria-labelledby={headingId} data-testid="delete-account">
        <h3 className="settings-heading" id={headingId}>
          {t('Delete your account')}
        </h3>
        {state.admin ? (
          <WithHint about={t('Delete your account')} hint={administratorText()}>
            <p className="field-hint" role="note" data-testid="delete-account-admin">
              {t('You are an administrator of this server, so your account is not deleted from here.')}
            </p>
          </WithHint>
        ) : !asking ? (
          <div className="secret-form">
            <button
              type="button"
              className="button button-danger"
              onClick={() => {
                setError(null);
                setAsking(true);
              }}
            >
              <TrashIcon size={14} /> {t('Delete account')}
            </button>
          </div>
        ) : (
          <>
            <p className="field-hint">
              {t('Deleting your account cannot be undone. Nobody, you included, can take the handle {handle} for 12 months. You may come back with the same e-mail address.', { handle: `@${handle}` })}
            </p>
            <div className="delete-what">
              <div>
                <p className="delete-what-title">{t('What goes')}</p>
                <ul className="delete-list">
                  <li>{t('Your board, its tiles and their data')}</li>
                  <li>{t('Your chats and routines')}</li>
                  <li>{t('What you share, and your lists')}</li>
                  <li>{t('Your page and your sites')}</li>
                  <li>{t('Your e-mail address and your passkeys')}</li>
                  {mode === 'provisioned' && <li>{t('Your workspace on this server: its files and the AI sign-ins in it')}</li>}
                  {mode === 'byo' && <li>{t('The connection to your own workspace. Its files stay on your computer until you delete them.')}</li>}
                </ul>
                <DownloadFirst />
              </div>
              <div>
                <p className="delete-what-title">{t('What does not go')}</p>
                <ul className="delete-list">
                  <li>{t('Copies other people took of what you offered in the gallery or shared as an idea: they are theirs.')}</li>
                  <li>{t('A tile idea you proposed to a public gallery outside this server: it stays there.')}</li>
                  <li>{t('Mails that were sent: they stay sent.')}</li>
                  <li>{t("The server's backups and its log keep what they hold until they are replaced, as the server's privacy notice says.")}</li>
                </ul>
              </div>
            </div>
            {goingHandles.length > 0 && (
              <div className="dialog-notice delete-pages" role="note" data-testid="delete-page-accounts">
                <p>{t('You are the only manager of these page accounts. They are deleted with your account:')}</p>
                <ul className="delete-list">
                  {goingHandles.map((id) => (
                    <li key={id}>{shown(id)}</li>
                  ))}
                </ul>
              </div>
            )}
            {shared.length > 0 && <p className="field-hint">{t('The page accounts you manage with others stay, without you.')}</p>}
            <Confirm
              client={client}
              back="account"
              handle={handle}
              button={t('Delete my account for good')}
              busy={busy}
              error={error}
              onSubmit={remove}
              onCancel={() => {
                setAsking(false);
                setError(null);
              }}
            />
          </>
        )}
      </section>
    </div>
  );
}

/**
 * A page account whose only manager the person is, deleted alone, in its card where page
 * accounts are made; only its owner, which its only manager always is.
 * Not while the session acts for a page account.
 */
export function DeletePageAccount({ account, client, busy: other }: { account: PageAccount; client: BoardClient; busy: boolean }) {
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
        {t('Deleting {name} cannot be undone: its board, its tiles and their data, its page, sites and shares go, and its workspace with them. Nobody can take the handle {handle} for 12 months.', {
          name: account.name,
          handle: `@${account.handle}`,
        })}
      </p>
      <Confirm
        client={client}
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
            await client.deletePageAccount(account.handle, password, typed);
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
