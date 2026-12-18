// Page accounts: accounts that stand for a thing, such as a project. The
// person who manages one switches into it in the settings' Page accounts; the board then is that account's,
// and a banner says so on every page until they switch back. Its only manager deletes one here
// (DeleteAccount.tsx). Its owner, the longest-standing manager, is marked, and only
// the owner removes other managers or deletes it; any manager leaves.

import { useEffect, useState } from 'react';
import type { AccountUser, PageAccount } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { t, tx } from '../i18n/index.ts';
import { FlagIcon, PlusIcon, SpinnerIcon, SwitchIcon, TrashIcon } from './icons.tsx';
import { DeletePageAccount } from './DeleteAccount.tsx';
import { initials } from './people.ts';

const HANDLE = /^[a-z0-9][a-z0-9_-]{2,39}$/;

/** Shown while the session acts for a page account: whose board this is, and the way back. */
export function ActingBanner({ state, client }: { state: ClientState; client: BoardClient }) {
  const [busy, setBusy] = useState(false);
  if (!state.actor || !state.me) return null;
  return (
    <div className="view-banner acting-banner" role="status">
      <FlagIcon size={15} />
      <p>
        {tx('You are working on {name} {handle}, a page account, as {actor}.', {
          name: <strong>{state.me.name}</strong>,
          handle: <span className="acting-handle">@{state.me.id}</span>,
          actor: state.actor.name,
        })}
      </p>
      <button
        type="button"
        className="button button-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void client.actAs(null).catch(() => setBusy(false));
        }}
      >
        {busy ? <SpinnerIcon size={12} /> : <SwitchIcon size={12} />}
        {t('Back to your own board')}
      </button>
    </div>
  );
}

/** The settings' Page accounts: those the person manages, and making a new one. */
export function PageAccountsPanel({ state, client }: { state: ClientState; client: BoardClient }) {
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = state.pageAccounts;
  const me = state.actor ?? state.me;

  useEffect(() => {
    void client.loadPageAccounts();
  }, [client]);

  const run = async (key: string, action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(key);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(errorSentence(failure));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const full = data !== null && data.accounts.length >= data.max;
  const canCreate = HANDLE.test(handle) && name.trim().length > 0 && !full;

  return (
      <div className="settings-body page-accounts-panel">
        {data === null ? (
          <p className="share-hint">{t('Loading…')}</p>
        ) : data.accounts.length === 0 ? (
          <p className="share-hint">{t('You manage no page account yet.')}</p>
        ) : (
          <ul className="page-account-list">
            {data.accounts.map((account) => (
              <PageAccountCard
                key={account.id}
                account={account}
                me={me}
                acting={state.me?.id === account.id}
                // Its only manager, its owner, deletes it alone, from their own session.
                deletable={state.actor === null && account.owner === me?.id && account.managers.length === 1}
                busy={busy}
                run={run}
                client={client}
              />
            ))}
          </ul>
        )}

        <form
          className="page-account-new"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canCreate) return;
            void run('create', () => client.createPageAccount(handle, name.trim())).then((ok) => {
              if (ok) {
                setHandle('');
                setName('');
              }
            });
          }}
        >
          <h3 className="share-heading">{t('New page account')}</h3>
          <div className="page-account-fields">
            <label className="field">
              <span className="field-label">{t('Handle')}</span>
              <input
                className="input"
                value={handle}
                maxLength={40}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t('project-x')}
                aria-label={t('Handle of the new page account')}
                onChange={(event) => setHandle(event.target.value.toLowerCase())}
              />
            </label>
            <label className="field">
              <span className="field-label">{t('Name')}</span>
              <input className="input" value={name} maxLength={40} placeholder={t('Project X')} aria-label={t('Name of the new page account')} onChange={(event) => setName(event.target.value)} />
            </label>
          </div>
          <p className="field-hint">
            {full
              ? t('You manage {max} page accounts, the most this server allows.', { max: data?.max ?? 0 })
              : // Its workspace is made on the server by hand: the command is an administrator's to run.
                `${t('Its page is at the handle, as yours is. At least 3 characters: lowercase letters, digits, "-" and "_".')} ${
                  state.admin ? t('Give it a workspace on the server, as any account: scripts/add-workspace with its handle.') : t('The server’s administrator gives it a workspace.')
                }`}
          </p>
          <button type="submit" className="button button-primary" disabled={!canCreate || busy !== null}>
            {busy === 'create' ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
            {t('Create page account')}
          </button>
        </form>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
  );
}

interface CardProps {
  account: PageAccount;
  me: AccountUser | null;
  acting: boolean;
  deletable: boolean;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => Promise<boolean>;
  client: BoardClient;
}

function PageAccountCard({ account, me, acting, deletable, busy, run, client }: CardProps) {
  const [manager, setManager] = useState('');
  const owner = account.owner === me?.id;
  // What removing a manager also ended, and what still works.
  const [removed, setRemoved] = useState<{ name: string; sources: string[]; pushAddresses: string[] } | null>(null);
  return (
    <li className="page-account" data-account={account.id}>
      <div className="page-account-head">
        <span className="avatar avatar-square" aria-hidden="true">
          {initials(account.name)}
        </span>
        <div className="page-account-names">
          <p className="page-account-name">{account.name}</p>
          <p className="page-account-handle">@{account.id}</p>
        </div>
        {acting ? (
          <span className="page-account-open">{t('Open now')}</span>
        ) : (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(`switch:${account.id}`, () => client.actAs(account.id))}>
            {busy === `switch:${account.id}` ? <SpinnerIcon size={12} /> : <SwitchIcon size={12} />}
            {t('Switch to {name}', { name: account.name })}
          </button>
        )}
      </div>
      <p className="page-account-label">{t('Managed by')}</p>
      <ul className="page-account-managers">
        {account.managers.map((m) => (
          <li key={m.id} className="chip">
            <span className="chip-name">{m.id === me?.id ? t('{name} (you)', { name: m.name }) : m.name}</span>
            <span className="chip-handle">@{m.id}</span>
            {m.id === account.owner && <span className="chip-owner">{t('Owner')}</span>}
            {/* Any manager leaves; only the owner removes another. */}
            {account.managers.length > 1 && (owner || m.id === me?.id) && (
              <button
                type="button"
                className="chip-remove"
                aria-label={t('Remove {name} from managing {account}', { name: m.name, account: account.name })}
                disabled={busy !== null}
                onClick={() =>
                  void run(`remove:${account.id}:${m.id}`, async () => {
                    const what = await client.removePageManager(account.id, m.id);
                    setRemoved({ name: m.name, ...what });
                  })
                }
              >
                <TrashIcon size={11} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!owner && (
        <p className="field-hint" data-testid="page-account-owner-only">
          {t('Only the owner can remove managers or delete this page account.')}
        </p>
      )}
      {removed && (removed.sources.length > 0 || removed.pushAddresses.length > 0) && (
        <div className="page-account-removed" role="status" data-testid="manager-removed">
          {removed.sources.length > 0 && <p>{t('The sources {name} made for this account were ended too: {sources}.', { name: removed.name, sources: removed.sources.join(', ') })}</p>}
          {removed.pushAddresses.length > 0 && (
            <p>{t('The push addresses of {widgets} still work, and {name} may have seen them: make them anew in each tile’s menu.', { name: removed.name, widgets: removed.pushAddresses.join(', ') })}</p>
          )}
        </div>
      )}
      <form
        className="page-account-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!manager.trim()) return;
          void run(`add:${account.id}`, () => client.addPageManager(account.id, manager)).then((ok) => ok && setManager(''));
        }}
      >
        <input
          className="input"
          value={manager}
          placeholder={t('handle#placeholder')}
          autoCapitalize="none"
          spellCheck={false}
          aria-label={t('Add a manager to {account} by handle', { account: account.name })}
          onChange={(event) => setManager(event.target.value)}
        />
        <button type="submit" className="button button-small" disabled={busy !== null || !manager.trim()}>
          {t('Add manager')}
        </button>
      </form>
      {deletable && <DeletePageAccount account={account} client={client} busy={busy !== null} />}
    </li>
  );
}
