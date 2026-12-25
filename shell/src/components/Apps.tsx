// Server mode, MCP: "Apps with access" in the settings. An AI app of the person's own, such as Claude
// or ChatGPT, reaches the board through the hub's MCP address once the person let it in on the consent
// page (Authorize.tsx). Here the person finds that address to copy into the app, sees each app that
// has access (its name, where it returns to, its rights, since when and when it was last used), and
// removes an app's access, which ends it at once; removing asks no password.
//
// Only for a person's own account, on a server that lets apps in (settings-entries.ts).

import { useEffect, useId, useState } from 'react';
import { APP_SCOPES, type AppGrant, type AppScope } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { WithHint } from './Hint.tsx';
import { CheckIcon, CopyIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';

/** Each right in a word or two, for the list. */
const SCOPE_WORDS: Record<AppScope, () => string> = {
  'board:read': () => t('Read'),
  'board:write': () => t('Change'),
  'board:assistant': () => t('Message your assistant'),
};

export function AppsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const loaded = state.apps;
  const [error, setError] = useState<string | null>(null);
  const ids = { address: useId(), list: useId() };
  useEffect(() => {
    client.loadAppGrants().catch((failure: unknown) => setError(errorSentence(failure)));
  }, [client]);

  if (!loaded) {
    return error ? (
      <p className="form-error settings-body" role="alert">
        {error}
      </p>
    ) : (
      <LoadingRows />
    );
  }
  return (
    <div className="settings-body app-settings" data-testid="app-settings">
      <section className="settings-section" aria-labelledby={ids.address}>
        <WithHint
          about={t('Your board’s address for apps')}
          hint={
            <>
              <p>{t('In your AI app, add this address as a remote MCP server. The app then opens a page of this board, where you sign in and choose what it may do.')}</p>
              <p>{t('An app reaches your board as your assistant would, never further: it never shares a tile, approves a routine, sees a key or changes how a tile works. What it reads goes to the company behind it.')}</p>
            </>
          }
        >
          <h3 className="settings-heading" id={ids.address}>
            {t('Your board’s address for apps')}
          </h3>
        </WithHint>
        <CopyAddress value={loaded.address} />
      </section>

      {loaded.grants.length > 0 && (
        <section className="settings-section" aria-labelledby={ids.list}>
          <h3 className="settings-heading" id={ids.list}>
            {t('Apps that have access')}
          </h3>
          <ul className="secret-rows" aria-labelledby={ids.list}>
            {loaded.grants.map((grant) => (
              <GrantRow key={grant.id} grant={grant} client={client} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The address, read-only, with a button that copies it. */
function CopyAddress({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const label = t('Your board’s address for apps');
  return (
    <div className="secret-form">
      <input className="input" readOnly value={value} aria-label={label} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" data-testid="app-address" />
      <button
        type="button"
        className="button"
        aria-label={t('Copy {what}', { what: label })}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copied ? t('Copied') : t('Copy')}
      </button>
    </div>
  );
}

/** One app: its name, where it returns to, its rights, since when, last used; and removing its access. */
function GrantRow({ grant, client }: { grant: AppGrant; client: BoardClient }) {
  const now = useNow(30_000);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rights = APP_SCOPES.filter((scope) => grant.scopes.includes(scope))
    .map((scope) => SCOPE_WORDS[scope]())
    .join(', ');
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.removeAppGrant(grant.id);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <li className="secret-row app-grant" data-testid="app-grant" data-grant={grant.id}>
      <div className="secret-head">
        <span className="secret-name">{grant.app}</span>
        <span className="secret-meta">{t('Returns to {host}', { host: grant.returnsTo })}</span>
        {!asking && (
          <span className="secret-actions">
            <button type="button" className="button button-small button-danger" onClick={() => setAsking(true)}>
              <TrashIcon size={13} /> {t('Remove access')}
            </button>
          </span>
        )}
      </div>
      <p className="field-hint app-grant-facts">
        <span>{t('May: {rights}', { rights })}</span>
        <span title={fullTime(grant.createdAt)}>{t('Since {date}', { date: formatDate(grant.createdAt, { dateStyle: 'medium' }) })}</span>
        <span title={grant.lastUsedAt ? fullTime(grant.lastUsedAt) : undefined}>{grant.lastUsedAt ? t('Last used {when}', { when: relativeTime(grant.lastUsedAt, now) }) : t('Not used yet')}</span>
      </p>
      {asking && (
        <div className="app-grant-confirm" role="group" aria-label={t('Remove the access of {app}?', { app: grant.app })}>
          <p className="field-hint">{t('{app} can then do nothing more on your board, at once. To use it again, let it in again from the app.', { app: grant.app })}</p>
          <div className="secret-form">
            <button type="button" className="button button-danger" disabled={busy} aria-busy={busy} autoFocus onClick={() => void remove()}>
              {busy ? <SpinnerIcon size={14} /> : <TrashIcon size={14} />} {t('Remove access')}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setAsking(false);
                setError(null);
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
