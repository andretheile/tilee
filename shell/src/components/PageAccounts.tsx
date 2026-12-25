// Page accounts: accounts that stand for a thing, such as a project. The
// person who manages one switches into it in the settings' Page accounts; the board then is that account's,
// and a banner says so on every page until they switch back. Its only manager deletes one here
// (DeleteAccount.tsx). Its owner, the longest-standing manager, is marked, and only
// the owner removes other managers or deletes it; any manager leaves.

import { useEffect, useState } from 'react';
import type { AccountUser, PageAccount } from '../shared/index.ts';
import { useAction, type Action } from '../action.ts';
import type { BoardClient, ClientState } from '../client.ts';
import { t, tx } from '../i18n/index.ts';
import { Field, WithHint } from './Hint.tsx';
import { FlagIcon, PlusIcon, SpinnerIcon, SwitchIcon, TrashIcon } from './icons.tsx';
import { DeletePageAccount } from './DeleteAccount.tsx';
import { initials } from './people.ts';
import { useUnsaved } from './settings-foot.tsx';
import { LoadingRows } from './Skeleton.tsx';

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
          handle: <span className="acting-handle">@{state.me.handle}</span>,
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
  const { busy, error, run } = useAction();
  const data = state.pageAccounts;
  const me = state.actor ?? state.me;

  useEffect(() => {
    void client.loadPageAccounts();
  }, [client]);

  const full = data !== null && data.accounts.length >= data.max;
  useUnsaved(!busy && (handle !== '' || name !== ''));
  const canCreate = HANDLE.test(handle) && name.trim().length > 0 && !full;

  return (
      <div className="settings-body page-accounts-panel">
        {data === null ? (
          <LoadingRows />
        ) : data.accounts.length === 0 ? null : (
          <ul className="page-account-list">
            {data.accounts.map((account) => (
              <PageAccountCard
                key={account.handle}
                account={account}
                me={me}
                acting={state.me?.handle === account.handle}
                // Its only manager, its owner, deletes it alone, from their own session.
                deletable={state.actor === null && account.owner === me?.handle && account.managers.length === 1}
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
            void run(() => client.createPageAccount(handle, name.trim()), 'create').then((ok) => {
              if (ok) {
                setHandle('');
                setName('');
              }
            });
          }}
        >
          <WithHint
            about={t('New page account')}
            // Its workspace is made on the server by hand: the command is an administrator's to run.
            hint={state.admin ? t('Its board has no AI of its own yet. Ask your administrator to set it up.') : t('Its board has no AI of its own yet. Ask your administrator to set it up.')}
          >
            <h3 className="share-heading">{t('New page account')}</h3>
          </WithHint>
          <div className="page-account-fields">
            <Field label={t('Handle')} hint={t('Its page is at the handle, as yours is. At least 3 characters: lowercase letters, digits, "-" and "_".')}>
              {(id) => (
                <input
                  id={id}
                  className="input"
                  value={handle}
                  maxLength={40}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={t('project-x')}
                  aria-label={t('Handle of the new page account')}
                  onChange={(event) => setHandle(event.target.value.toLowerCase())}
                />
              )}
            </Field>
            <label className="field">
              <span className="field-label">{t('Name')}</span>
              <input className="input" value={name} maxLength={40} placeholder={t('Project X')} aria-label={t('Name of the new page account')} onChange={(event) => setName(event.target.value)} />
            </label>
          </div>
          {full && <p className="field-hint">{t('You manage {max} page accounts, the most this server allows.', { max: data?.max ?? 0 })}</p>}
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
  run: Action['run'];
  client: BoardClient;
}

function PageAccountCard({ account, me, acting, deletable, busy, run, client }: CardProps) {
  const [manager, setManager] = useState('');
  const owner = account.owner === me?.handle;
  // What removing a manager also ended, and what still works.
  const [removed, setRemoved] = useState<{ name: string; sources: string[]; pushAddresses: string[] } | null>(null);
  return (
    <li className="page-account" data-account={account.handle}>
      <div className="page-account-head">
        <span className="avatar avatar-square" aria-hidden="true">
          {initials(account.name)}
        </span>
        <div className="page-account-names">
          <p className="page-account-name">{account.name}</p>
          <p className="page-account-handle">@{account.handle}</p>
        </div>
        {acting ? (
          <span className="page-account-open">{t('Open now')}</span>
        ) : (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => client.actAs(account.handle), `switch:${account.handle}`)}>
            {busy === `switch:${account.handle}` ? <SpinnerIcon size={12} /> : <SwitchIcon size={12} />}
            {t('Switch to {name}', { name: account.name })}
          </button>
        )}
      </div>
      <WithHint about={t('Managed by')} hint={!owner && t('Only the owner can remove managers or delete this page account.')}>
        <p className="page-account-label">{t('Managed by')}</p>
      </WithHint>
      <ul className="page-account-managers">
        {account.managers.map((m) => (
          <li key={m.handle} className="chip">
            <span className="chip-name">{m.handle === me?.handle ? t('{name} (you)', { name: m.name }) : m.name}</span>
            <span className="chip-handle">@{m.handle}</span>
            {m.handle === account.owner && <span className="chip-owner">{t('Owner')}</span>}
            {/* Any manager leaves; only the owner removes another. */}
            {account.managers.length > 1 && (owner || m.handle === me?.handle) && (
              <button
                type="button"
                className="chip-remove"
                aria-label={t('Remove {name} from managing {account}', { name: m.name, account: account.name })}
                disabled={busy !== null}
                onClick={() =>
                  void run(async () => {
                    const what = await client.removePageManager(account.handle, m.handle);
                    setRemoved({ name: m.name, ...what });
                  }, `remove:${account.handle}:${m.handle}`)
                }
              >
                <TrashIcon size={11} />
              </button>
            )}
          </li>
        ))}
      </ul>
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
          void run(() => client.addPageManager(account.handle, manager), `add:${account.handle}`).then((ok) => ok && setManager(''));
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
