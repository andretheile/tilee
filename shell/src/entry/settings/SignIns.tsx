// Settings, "Sign-ins": the services that sign the person in; adding one with the password, removing one after asking.

import { useState } from 'react';
import { PlusIcon, SpinnerIcon, TrashIcon, WarningIcon } from '../../components/icons.tsx';
import { LoadingRows } from '../../components/Skeleton.tsx';
import { errorSentence } from '../../error-sentence.ts';
import { formatDate, t, tx } from '../../i18n/index.ts';
import { useServerOptions } from '../../parts/Foot.tsx';
import { HubError } from '../../request.ts';
import { ask, askOnce, useLoaded, type IdentityInfo, type IdentityProvider } from '../../server/index.ts';
import { settingsPlace } from '../../settings-place.ts';
import { identities, useAccount } from '../account.ts';
import { leaveFor } from '../leaving-for.ts';
import { confirmationFor, usePasswordAgain } from '../password-again.tsx';
import { useSurroundings } from '../surroundings.ts';

/** Where the page keeps, across the trip, which sign-in it went to add: said once it is in the list. */
const ADDING_KEY = 'board-sign-in-adding';

/** The sign-in the page went to add before this visit; read once. */
function takeAdding(): string | null {
  try {
    const provider = window.sessionStorage.getItem(ADDING_KEY);
    window.sessionStorage.removeItem(ADDING_KEY);
    return provider;
  } catch {
    return null;
  }
}

async function remove(id: string): Promise<void> {
  await ask('DELETE /api/me/identities/{id}', { id });
  identities.change((mine) => ({ ...mine, identities: mine.identities.filter((identity) => identity.id !== id) }));
  void identities.load();
}

/** Where an account without a password can set one, and what that removes. */
function SetPassword() {
  const { appName: app } = useSurroundings();
  const address = useAccount()?.address;
  const codes = useServerOptions()?.codes;
  const text = address
    ? t('Your board has no password. To set one, use “Forgot your password?” on the sign-in page with your e-mail address. A password set that way removes your sign-ins with other services and your passkeys.')
    : codes
      ? t('Your board has no password. To set one, add an e-mail address in {place}, then use “Forgot your password?” on the sign-in page. A password set that way removes your sign-ins with other services and your passkeys.', { place: settingsPlace('address') })
      : t('Your board has no password. To set one, ask the person who runs {app} for a link. A password set that way removes your sign-ins with other services and your passkeys.', { app });
  return (
    <p className="field-hint" data-testid="set-a-password">
      {text}
    </p>
  );
}

/** Settings, "Sign-ins". */
export function SignInsSettings() {
  const { value, error } = useLoaded(identities);
  const noPassword = useAccount()?.noPassword === true;
  const providers = useServerOptions()?.providers ?? [];
  const [adding] = useState(takeAdding);
  if (!value) return error ? <p className="share-hint settings-body">{errorSentence(error)}</p> : <LoadingRows />;
  const list = value.identities;
  const added = adding ? list.find((identity) => identity.provider === adding) : undefined;
  const missing = providers.filter((provider) => !list.some((identity) => identity.provider === provider.id));
  return (
    <div className="settings-body sign-ins-settings" data-testid="sign-ins-settings">
      {added && (
        <p className="field-hint" role="status">
          {t('Added: {name}. You can sign in with it on this board from now on.', { name: added.name })}
        </p>
      )}
      {list.length > 0 && (
        <ul className="passkey-list" aria-label={t('Your sign-ins')}>
          {list.map((identity) => (
            <IdentityRow key={identity.id} identity={identity} noPassword={noPassword} />
          ))}
        </ul>
      )}
      {missing.length > 0 && <AddSignIn providers={missing} />}
      {noPassword && <SetPassword />}
    </div>
  );
}

function IdentityRow({ identity, noPassword }: { identity: IdentityInfo; noPassword: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removeIt = async () => {
    setBusy(true);
    setError(null);
    try {
      await remove(identity.id);
    } catch (failure) {
      setError(errorSentence(failure));
      setConfirming(false);
      setBusy(false);
    }
  };
  return (
    <li className="passkey-item" data-testid="sign-in" data-available={identity.available ? '' : undefined}>
      <div className="passkey-head">
        <span className="passkey-name">{identity.name}</span>
        <span className="passkey-actions">
          <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: identity.name })} onClick={() => setConfirming(true)}>
            <TrashIcon size={14} />
          </button>
        </span>
      </div>
      <p className="passkey-meta">
        <span title={t('Added {date}', { date: formatDate(identity.createdAt, { dateStyle: 'medium' }) })}>
          {identity.lastUsedAt ? t('Last used {date}', { date: formatDate(identity.lastUsedAt, { dateStyle: 'medium' }) }) : t('Not used yet')}
        </span>
      </p>
      {!identity.available && (
        <p className="passkey-problem">
          <WarningIcon size={14} />
          {t('This server no longer offers it: it does not sign you in.')}
        </p>
      )}
      {confirming && (
        <div className="passkey-confirm" role="group" aria-label={t('Remove {name}', { name: identity.name })}>
          <p>
            {noPassword
              ? tx('Remove the sign-in with {name}? It no longer signs you in.', { name: <strong>{identity.name}</strong> })
              : tx('Remove the sign-in with {name}? It no longer signs you in. Your password stays.', { name: <strong>{identity.name}</strong> })}
          </p>
          <div className="passkey-confirm-buttons">
            <button type="button" className="button" onClick={() => setConfirming(false)} disabled={busy}>
              {t('Keep it')}
            </button>
            <button type="button" className="button button-danger" onClick={() => void removeIt()} disabled={busy} aria-busy={busy}>
              {busy && <SpinnerIcon size={14} />}
              {t('Remove')}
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

/** One button per service the account has no sign-in with; then the password again, and the service. */
function AddSignIn({ providers }: { providers: readonly IdentityProvider[] }) {
  const [open, setOpen] = useState<IdentityProvider | null>(() => {
    const back = confirmationFor<{ provider: string }>('sign-ins')?.remember.provider;
    return providers.find((provider) => provider.id === back) ?? null;
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const again = usePasswordAgain('sign-ins', () => ({ provider: open?.id }));
  if (!open) {
    return (
      <div className="passkey-add">
        {providers.map((provider) => (
          <button key={provider.id} type="button" className="button" onClick={() => setOpen(provider)}>
            <PlusIcon size={14} />
            {t('Add a sign-in with {name}', { name: provider.name })}
          </button>
        ))}
      </div>
    );
  }
  return (
    <form
      className="passkey-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!again.ready(password)) return setError(again.without ? errorSentence(new HubError('confirmation_required', 'confirmation_required', 401)) : t('Enter your password: adding a sign-in asks for it every time.'));
        setBusy(true);
        setError(null);
        void (async () => {
          try {
            const { url } = await askOnce('POST /api/me/identities/{id}', { id: open.id, body: { password } });
            again.done();
            try {
              window.sessionStorage.setItem(ADDING_KEY, open.id);
            } catch {
              // Storage may be blocked: the list then shows it without the line that says so.
            }
            leaveFor(url);
          } catch (failure) {
            again.refused(failure);
            setError(failure instanceof HubError && failure.code === 'bad_credentials' ? t("That password isn't right.") : errorSentence(failure));
            setBusy(false);
          }
        })();
      }}
    >
      <h3 className="settings-heading">{t('Add a sign-in with {name}', { name: open.name })}</h3>
      {again.without ? (
        again.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Your password')}</span>
          <input className="input" name="password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="field-hint">{t('Then {name} asks you to sign in there, and sends you back here.', { name: open.name })}</span>
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="passkey-confirm-buttons">
        <button
          type="button"
          className="button"
          onClick={() => {
            setOpen(null);
            setError(null);
            setPassword('');
          }}
          disabled={busy}
        >
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy || (again.without && !again.ready(''))} aria-busy={busy}>
          {busy && <SpinnerIcon size={14} />}
          {t('Continue with {name}', { name: open.name })}
        </button>
      </div>
    </form>
  );
}
