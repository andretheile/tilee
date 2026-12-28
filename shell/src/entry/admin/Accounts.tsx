// Settings, "Accounts", for administrators: who may use the server's own AI, where it has one; every account of the server
// with when it came and was last seen; the workspaces of deleted accounts that wait to be removed on the server; and, where
// the server has terms of use, who has not accepted the current text. A filter by text stands above a long list, which is shown 50 at a time. It follows the `invitations`
// event, which the hub sends to administrators when any of this changes.

import { useId, useState } from 'react';
import { useAction } from '../../parts/action.ts';
import { littleLeft } from '../../parts/Hint.tsx';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { SwitchRow } from '../../parts/SwitchRow.tsx';
import { useNow } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { ask, errorSentence, kept, useLoaded, type AdminAccount, type AdminAccounts, type ServerModel } from '../../server/index.ts';
import { AGENT_SERVICES } from '../../shared/index.ts';
import { useAccount } from '../account.ts';
import type { DeletionKept } from '../Confirm.tsx';
import { confirmationFor } from '../password-again.tsx';
import { AccountRow } from './AccountRow.tsx';
import { Removals } from './Removals.tsx';
import { retryWorkspace } from './retry-workspace.ts';

const accounts = kept('GET /api/admin/accounts');

/** How many rows are shown at a time. */
const PAGE = 50;

/** From how many accounts on the filter is offered. */
const FILTER_FROM = 10;

/** Letters without their marks, in lower case. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function matches(account: AdminAccount, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = plain([account.handle, account.name, account.address?.display ?? '', ...account.managers].join(' '));
  return words.every((word) => text.includes(word));
}

export function AccountsSettings() {
  const { value: data, error } = useLoaded(accounts);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  // Back from confirming through a sign-in: the deletion that was open.
  const [open, setOpen] = useState<string | null>(() => confirmationFor<DeletionKept>('accounts')?.remember.account ?? null);
  const [done, setDone] = useState<string | null>(null);
  const filterId = useId();
  const now = useNow(60_000);
  const me = useAccount()?.user.handle ?? '';

  if (!data) return error ? <p className="share-hint settings-body">{errorSentence(error)}</p> : <LoadingRows />;

  const words = plain(query).split(/\s+/).filter(Boolean);
  const found = data.accounts.filter((account) => matches(account, words));
  const visible = found.slice(0, shown);

  return (
    <div className="settings-body accounts">
      {data.model && <WhoUsesModel model={data.model} />}
      <section className="settings-section" data-testid="accounts">
        {littleLeft(data.accounts.length, data.maxAccounts) && <p className="dialog-notice">{t('{n} of {max} accounts', { n: data.accounts.length, max: data.maxAccounts })}</p>}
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
        {error !== null && (
          <p className="form-error" role="alert">
            {errorSentence(error)}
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
                choosesModel={data.model?.forChosen === true}
                now={now}
                open={open === account.handle}
               
                onRetry={() => retryWorkspace(account.handle)}
                onOpen={() => {
                  setDone(null);
                  setOpen(account.handle);
                }}
                onClose={() => setOpen(null)}
                onDeleted={() => {
                  setOpen(null);
                  setDone(account.handle);
                  void accounts.load();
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

      {data.removals.length > 0 && <Removals removals={data.removals} />}

      {/* Who has not accepted the current terms of use; only where the server has them. */}
      {data.terms && <TermsMissing terms={data.terms} />}
    </div>
  );
}

/** Whether every account may use the server's own AI, or those alone that it is given to. */
function WhoUsesModel({ model: { name, forChosen } }: { model: ServerModel }) {
  const { busy, error, run } = useAction();
  return (
    <section className="settings-section" data-testid="server-model-for">
      <h3 className="settings-heading">{AGENT_SERVICES.server}</h3>
      <SwitchRow
        label={t('Everyone here may use {model}', { model: name })}
        hint={t('It is the open model of this server. An account that may use it needs no subscription and no sign-in for the chat. All of them share it: when many ask at once, they wait for each other.')}
        note={forChosen ? t('Only the accounts you choose may use it: open an account below and switch it on there.') : undefined}
        checked={!forChosen}
        busy={busy !== null}
        onChange={(all) => void run(async () => accounts.put(await ask('PUT /api/admin/model', { body: { forChosen: !all } })))}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Who has not accepted the current terms of use: the first ones by handle, and how many in all. */
function TermsMissing({ terms }: { terms: NonNullable<AdminAccounts['terms']> }) {
  const more = terms.count - terms.people.length;
  return (
    <section className="settings-section" data-testid="terms-missing">
      <h3 className="settings-heading">{t('Terms of use')}</h3>
      <p className="field-hint" data-testid="terms-missing-text">
        {terms.count === 0
          ? t('Everyone has accepted the current terms of use.')
          : t('{n} person has not accepted the current terms of use.|{n} people have not accepted the current terms of use.', { n: terms.count })}
      </p>
      {terms.people.length > 0 && (
        <ul className="terms-missing-list">
          {terms.people.map((person) => (
            <li key={person.handle}>
              <span className="terms-missing-name">{person.name}</span> <span className="terms-missing-handle">@{person.handle}</span>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="field-hint">{t('and {n} other person|and {n} other people', { n: more })}</p>}
    </section>
  );
}
