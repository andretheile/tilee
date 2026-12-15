// Server mode, administrators only, from their own board: the settings' entry "Accounts". Every
// account on the hub, newest first, loaded once: its name and handle, its e-mail address, person or
// page account with its managers, how it came, when, its workspace, when it was last seen, and
// whether it is suspended or being deleted. A filter by text above a long list, and the list shown 50
// at a time. "Delete" on a row asks the hub what goes with the account (its page accounts, its
// workspace, its shared tiles), then the administrator's password and the handle typed again; the
// hub deletes it as the admin command `delete-account` does, and refuses what that refuses. An
// account named in ADMINS, one's own among them, has no "Delete": the hub refuses it.

import { useCallback, useEffect, useId, useState } from 'react';
import type { AdminAccount, AdminAccountsResponse, AdminDeletionPreview } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { Confirm, type DeletionKept } from './DeleteAccount.tsx';
import { confirmationFor } from './SignIns.tsx';
import { SpinnerIcon, TrashIcon } from './icons.tsx';
import { initials } from './people.ts';

/** How many rows are shown at a time. */
const PAGE = 50;
/** From how many accounts on the filter is offered. */
const FILTER_FROM = 10;

function dayText(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Letters without their marks, in lower case. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function matches(account: AdminAccount, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = plain([account.handle, account.name, account.address?.display ?? '', ...account.managers].join(' '));
  return words.every((word) => text.includes(word));
}

function cameText(account: AdminAccount): string {
  const came = account.came;
  if (came.how === 'registration') return t('Registered by themselves');
  if (came.how === 'page') return t('Made as a page account');
  if (!came.recorded) return t('Came by an invitation (its record is gone after 90 days)');
  return came.by ? t('Invited by {handle}', { handle: `@${came.by}` }) : t('Invited with the admin command');
}

function sleepText(state: NonNullable<AdminAccount['workspace']['sleep']>): string {
  switch (state) {
    case 'awake':
      return t('awake');
    case 'falling_asleep':
      return t('falling asleep');
    case 'asleep':
      return t('asleep');
    case 'waking':
      return t('waking');
  }
}

function workspaceText(account: AdminAccount, now: number): string {
  const { mode, sleep, runnerSeen } = account.workspace;
  const where = mode === 'provisioned' ? t('Workspace on the server') : mode === 'byo' ? t('Workspace on their own computer') : t('Board on the hub');
  const parts = [sleep ? `${where} (${sleepText(sleep)})` : where];
  if (mode !== 'hub') parts.push(runnerSeen ? t('last heard from {when}', { when: relativeTime(runnerSeen, now) }) : t('never heard from'));
  return parts.join(' · ');
}

/** The page's sentence for what the hub refused; the hub's message is the admin command's, in English. */
function refusalText(error: unknown, handle: string): string {
  if (error instanceof HubError) {
    const pages = Array.isArray(error.details.pageAccounts) ? (error.details.pageAccounts as string[]).join(', ') : '';
    switch (error.code) {
      case 'bad_credentials':
        return t('The password is wrong.');
      case 'handle_mismatch':
        return t('The handle did not match: nothing was deleted.');
      case 'unknown_account':
        return t('There is no account {handle} any more.', { handle: `@${handle}` });
      case 'deleting':
        return t('{handle} is being deleted already.', { handle: `@${handle}` });
      case 'administrator':
        return administratorText(handle);
      case 'last_manager':
        return t('Refused: {handle} is the last manager of the page accounts {pages}, which would be deleted with it. Choose to delete them too, or give them another manager first.', { handle: `@${handle}`, pages });
      case 'page_accounts_changed':
        return t('Refused: its page accounts changed meanwhile ({pages}); try again.', { pages });
    }
  }
  return errorSentence(error);
}

function administratorText(handle: string): string {
  return t('Refused: {handle} is named in ADMINS. Take it out of ADMINS and restart the hub first.', { handle: `@${handle}` });
}

export function AccountsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const [data, setData] = useState<AdminAccountsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  // Back from confirming through a sign-in: the deletion that was open.
  const [open, setOpen] = useState<string | null>(() => confirmationFor<DeletionKept>('accounts')?.remember.account ?? null);
  const [done, setDone] = useState<string | null>(null);
  const filterId = useId();
  const now = useNow(60_000);

  const load = useCallback(async () => {
    try {
      setData(await client.adminAccounts());
      setError(null);
    } catch (failure) {
      setError(errorSentence(failure));
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return <p className="share-hint settings-body">{error ?? t('Loading…')}</p>;

  const words = plain(query).split(/\s+/).filter(Boolean);
  const found = data.accounts.filter((account) => matches(account, words));
  const visible = found.slice(0, shown);
  const me = state.me?.id ?? '';

  return (
    <div className="settings-body accounts">
      <section className="settings-section" data-testid="accounts">
        <h3 className="settings-heading">
          {t('Accounts')} <span className="settings-value">{t('{n} of {max}', { n: data.accounts.length, max: data.maxAccounts })}</span>
        </h3>
        <p className="field-hint">{t('Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.', { place: settingsPlace('new-accounts', state) })}</p>
        {data.accounts.length > FILTER_FROM && (
          <div className="field">
            <label className="field-label" htmlFor={filterId}>
              {t('Find an account')}
            </label>
            <input
              id={filterId}
              className="input"
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('Handle, name or e-mail address')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(PAGE);
              }}
            />
          </div>
        )}
        {done && (
          <p className="dialog-notice" role="status" data-testid="account-deleted">
            {t('{handle} is being deleted. The server carries it out now.', { handle: `@${done}` })}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {found.length === 0 ? (
          <p className="field-hint">{t('No account matches.')}</p>
        ) : (
          <ul className="inv-list" aria-label={t('Accounts')}>
            {visible.map((account) => (
              <AccountRow
                key={account.handle}
                account={account}
                own={account.handle === me}
                now={now}
                open={open === account.handle}
                client={client}
                onOpen={() => {
                  setDone(null);
                  setOpen(account.handle);
                }}
                onClose={() => setOpen(null)}
                onDeleted={() => {
                  setOpen(null);
                  setDone(account.handle);
                  void load();
                }}
              />
            ))}
          </ul>
        )}
        {found.length > visible.length && (
          <button type="button" className="button" onClick={() => setShown((n) => n + PAGE)}>
            {t('Show {n} more', { n: Math.min(PAGE, found.length - visible.length) })}
          </button>
        )}
      </section>
    </div>
  );
}

function AccountRow({
  account,
  own,
  now,
  open,
  client,
  onOpen,
  onClose,
  onDeleted,
}: {
  account: AdminAccount;
  own: boolean;
  now: number;
  open: boolean;
  client: BoardClient;
  onOpen: () => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const page = account.kind === 'page';
  const deletable = !own && !account.admin && account.state !== 'deleting';
  return (
    <li className="inv account-row" data-handle={account.handle} data-state={account.state}>
      <span className="avatar" aria-hidden="true">
        {initials(account.name)}
      </span>
      <div className="inv-text">
        <span className="inv-name">
          <span className="inv-person">{account.name}</span>
          <span className="inv-handle">@{account.handle}</span>
        </span>
        <span className="inv-sub" data-testid="account-address">
          {account.address
            ? `${account.address.display} · ${t('confirmed {date}', { date: dayText(account.address.confirmedAt) })}`
            : page
              ? t('A page account has no e-mail address')
              : t('No e-mail address')}
        </span>
        <span className="inv-sub">
          {page ? `${t('Page account')} · ${account.managers.length > 0 ? t('managed by {handles}', { handles: account.managers.map((m) => `@${m}`).join(', ') }) : t('no manager left')}` : t('Person')}
          {' · '}
          {cameText(account)}
          {' · '}
          <span title={fullTime(account.createdAt)}>{t('made {date}', { date: dayText(account.createdAt) })}</span>
        </span>
        <span className="inv-sub">
          {workspaceText(account, now)}
          {' · '}
          {account.lastSeen ? (
            <span title={fullTime(account.lastSeen)}>{t('last seen {when}', { when: relativeTime(account.lastSeen, now) })}</span>
          ) : (
            t('no session now')
          )}
        </span>
        <span className="account-chips">
          {own && <span className="inv-chip">{t('You')}</span>}
          {account.admin && <span className="inv-chip" data-tone="busy">{t('Administrator')}</span>}
          {account.state === 'suspended' && <span className="inv-chip" data-tone="bad">{t('Suspended')}</span>}
          {account.state === 'deleting' && <span className="inv-chip" data-tone="bad">{t('Being deleted')}</span>}
        </span>
        {open && <DeletePanel account={account} client={client} onCancel={onClose} onDeleted={onDeleted} />}
      </div>
      {deletable && !open && (
        <button type="button" className="button button-small" aria-label={t('Delete the account {handle}', { handle: `@${account.handle}` })} onClick={onOpen}>
          <TrashIcon size={11} /> {t('Delete')}
        </button>
      )}
    </li>
  );
}

/** What goes with the account, then the password and the handle typed again. */
function DeletePanel({ account, client, onCancel, onDeleted }: { account: AdminAccount; client: BoardClient; onCancel: () => void; onDeleted: () => void }) {
  const [preview, setPreview] = useState<AdminDeletionPreview | null>(null);
  const [withPages, setWithPages] = useState(() => confirmationFor<DeletionKept>('accounts')?.remember.withPages === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = account.handle;

  useEffect(() => {
    let live = true;
    client.adminDeletionPreview(handle).then(
      (answer) => live && setPreview(answer),
      (failure: unknown) => live && setError(refusalText(failure, handle)),
    );
    return () => {
      live = false;
    };
  }, [client, handle]);

  const remove = async (password: string, typed: string) => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await client.adminDeleteAccount(handle, password, typed, withPages ? preview.pageAccounts : []);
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
          <span className="field-hint">{t('Loading…')}</span>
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
        client={client}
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
