// Settings, "Page accounts": accounts that stand for a thing, such as a project. The person who manages one switches into
// it here; the board then is that account's, and a banner says so on every page until they switch back
// (ActingBanner.tsx). Its owner, the longest-standing manager, is marked, and only the owner removes other managers or
// deletes it; any manager leaves.

import { useState } from 'react';
import { useAction, type Action } from '../../action.ts';
import { Field, WithHint } from '../../components/Hint.tsx';
import { PlusIcon, SpinnerIcon, SwitchIcon, TrashIcon } from '../../components/icons.tsx';
import { initials } from '../../components/people.ts';
import { useUnsaved } from '../../components/settings-foot.tsx';
import { LoadingRows } from '../../components/Skeleton.tsx';
import { t } from '../../i18n/index.ts';
import { ask, kept, useLoaded, type AccountUser, type PageAccount } from '../../server/index.ts';
import { useAccount } from '../account.ts';
import { actAs } from '../session.ts';
import { DeletePageAccount } from './DeletePageAccount.tsx';

const pageAccounts = kept('GET /api/page-accounts');

/** Something of them changed: the list is asked for again before the page goes on. */
async function change<T>(asked: Promise<T>): Promise<T> {
  const answer = await asked;
  await pageAccounts.load();
  return answer;
}

const HANDLE = /^[a-z0-9][a-z0-9_-]{2,39}$/;

/** The settings' Page accounts: those the person manages, and making a new one. */
export function PageAccountsPanel() {
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const { value: data } = useLoaded(pageAccounts);
  const who = useAccount();
  const me = who?.actor ?? who?.user ?? null;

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
                acting={who?.user.handle === account.handle}
                // Its only manager, its owner, deletes it alone, from their own session.
                deletable={!who?.actor && account.owner === me?.handle && account.managers.length === 1}
                busy={busy}
                run={run}
              />
            ))}
          </ul>
        )}

        <form
          className="page-account-new"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canCreate) return;
            void run(() => change(ask('POST /api/page-accounts', { body: { handle: handle.trim().toLowerCase(), name: name.trim() } })), 'create').then((ok) => {
              if (ok) {
                setHandle('');
                setName('');
              }
            });
          }}
        >
          <WithHint
            about={t('New page account')}
            hint={t('Its board has no AI of its own yet. Ask your administrator to set it up.')}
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
}

function PageAccountCard({ account, me, acting, deletable, busy, run }: CardProps) {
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
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => actAs(account.handle), `switch:${account.handle}`)}>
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
                    const what = (await change(ask('DELETE /api/page-accounts/{handle}/managers/{person}', { handle: account.handle, person: m.handle }))).removed;
                    setRemoved({ name: m.name, sources: what?.sources ?? [], pushAddresses: what?.pushAddresses ?? [] });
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
          void run(() => change(ask('PUT /api/page-accounts/{handle}/managers/{person}', { handle: account.handle, person: manager.trim().toLowerCase() })), `add:${account.handle}`).then((ok) => ok && setManager(''));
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
      {deletable && <DeletePageAccount account={account} busy={busy !== null} />}
    </li>
  );
}
