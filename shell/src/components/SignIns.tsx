// Sign-in through another service on the page: "Continue with <name>" on the sign-in page, the
// sign-up and an invitation's page; the sentence of a sign-in that failed there (`/?signin=<code>`);
// the sign-up's line of the sign-in an account is made with (`?with=<provider>`); Settings,
// "Sign-ins" (the list, adding one with the password, removing one after asking); and, for an
// account without a password, the confirmation through one of its sign-ins where the password is
// asked again (usePasswordAgain).
// Only where the server offers such sign-ins (`providers` of the sign-in page's options).
//
// The page never talks to the other service: it asks the hub for the service's address and goes
// there (the page's CSP allows no request and no form to another site); the service sends the
// browser back to the hub, which sends it on to one of the page's fixed places.

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ConfirmReturn, IdentityInfo, OidcCallbackFailure, OidcProviderOption, Registration, SignupIdentityResponse } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { CheckIcon, PlusIcon, SpinnerIcon, TrashIcon, WarningIcon } from './icons.tsx';

/** Goes to the other service's address; the page is left. */
function leaveFor(url: string): void {
  window.location.assign(url);
}

/**
 * A button's busy state that ends when the browser shows the page again from its cache (the person
 * came back from the other service with the browser's Back).
 */
function useLeaving(): [string | null, (value: string | null) => void] {
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(null);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
  return [leaving, setLeaving];
}

// --- the buttons -------------------------------------------------------------------------------------

/**
 * "Continue with <name>", one per service the server offers, after a quiet divider unless
 * `divider` is false (the passkey's button above has one). From an invitation's page, `invite`
 * carries the invitation, so that a person new here comes back to it. Nothing without services.
 */
export function ProviderButtons({ client, providers, invite, divider = true, disabled = false }: { client: BoardClient; providers: readonly OidcProviderOption[] | undefined; invite?: string; divider?: boolean; disabled?: boolean }) {
  const [leaving, setLeaving] = useLeaving();
  const [error, setError] = useState<string | null>(null);
  if (!providers || providers.length === 0) return null;
  const go = async (provider: OidcProviderOption) => {
    setLeaving(provider.id);
    setError(null);
    try {
      leaveFor(await client.startProviderSignIn(provider.id, invite));
    } catch (failure) {
      setError(errorSentence(failure));
      setLeaving(null);
    }
  };
  return (
    <div className="provider-sign-in" data-testid="provider-sign-in">
      {divider && (
        <div className="auth-divider" aria-hidden="true">
          <span>{t('or')}</span>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {providers.map((provider) => (
        <button key={provider.id} type="button" className="button button-block" disabled={disabled || leaving !== null} aria-busy={leaving === provider.id} onClick={() => void go(provider)}>
          {leaving === provider.id && <SpinnerIcon size={14} />}
          {t('Continue with {name}', { name: provider.name })}
        </button>
      ))}
    </div>
  );
}

// --- a sign-in that failed at the other service --------------------------------------------------------

const FAILURES: Record<OidcCallbackFailure, (registration: Registration | null) => string> = {
  oidc_cancelled: () => t('The sign-in with the other service was cancelled there. Nothing changed.'),
  oidc_failed: () => t("The sign-in with the other service didn't work. Try again."),
  oidc_expired: () => t('The sign-in with the other service took more than 10 minutes. Start again.'),
  oidc_unreachable: () => t("The other service doesn't answer right now. Try again in a while."),
  oidc_busy: () => t('Too many sign-ins right now. Try again in a few minutes.'),
  // Where boards start with an invitation, a new one needs one; elsewhere a board adds the sign-in.
  oidc_unknown: (registration) =>
    registration === 'invite'
      ? t('No board uses this sign-in yet. A new board starts with an invitation: open its link and continue with the service there. If you have a board here, sign in with your password and add the sign-in in {place}.', { place: settingsPlace('sign-ins') })
      : t('No board uses this sign-in yet. Sign in with your password and add it in {place}.', { place: settingsPlace('sign-ins') }),
  oidc_suspended: () => t('This account is suspended by the person who runs this server.'),
  oidc_taken: () => t('Another board uses this sign-in already, so it was not added.'),
  oidc_exists: () => t('Your board has a sign-in with this service already.'),
  oidc_closed: () => t("No board uses this sign-in yet, and new boards can't be made on this server right now."),
  oidc_full: () => t("No board uses this sign-in yet, and there's no room for a new board on this server right now."),
  oidc_stale: () => t('The other service did not ask you to sign in again. Sign out there, then confirm again.'),
};

let failureRead = false;
let failure: OidcCallbackFailure | null = null;

/**
 * The failure the hub sent the person back with (`/?signin=<code>`), a code of its fixed list, or
 * null. The parameter leaves the address when it is first read, so that a reload does not show it
 * again; a confirmation that was on its way is over then.
 */
export function signinFailure(): OidcCallbackFailure | null {
  if (!failureRead) {
    failureRead = true;
    const url = new URL(window.location.href);
    const code = url.searchParams.get('signin');
    if (code !== null) {
      url.searchParams.delete('signin');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      forgetConfirmation();
      if (Object.hasOwn(FAILURES, code)) failure = code as OidcCallbackFailure;
    }
  }
  return failure;
}

/** The failure was shown: no other page of this visit shows it again. */
export function forgetSigninFailure(): void {
  failure = null;
}

/** The failure's sentence, in the page's language. */
export function signinFailureText(code: OidcCallbackFailure, registration: Registration | null): string {
  return FAILURES[code](registration);
}

/** The failure of this visit, once: read where the component first shows, and forgotten for every other. */
export function useSigninFailure(): [OidcCallbackFailure | null, () => void] {
  const [shown, setShown] = useState(signinFailure);
  useEffect(() => forgetSigninFailure(), []);
  return [shown, () => setShown(null)];
}

// --- an account made with a sign-in ---------------------------------------------------------------------

export type SignupIdentity =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; identity: SignupIdentityResponse }
  /** It ended, or never was: the page says to start again and shows its ordinary steps. */
  | { kind: 'gone'; message: string };

/** The answers that end a waiting sign-in: the person starts again. */
const IDENTITY_OVER = new Set(['no_identity', 'identity_expired', 'identity_mismatch']);

/**
 * The sign-in that waits for its account in this browser, where the hub sent the person to the
 * sign-up or an invitation's page with `?with=<provider>`. `over` takes an answer of the step that
 * makes the account: one that ends the waiting sign-in shows the ordinary page with its sentence,
 * and is true.
 */
export function useSignupIdentity(client: BoardClient): { identity: SignupIdentity; over: (error: unknown) => boolean } {
  const [identity, setIdentity] = useState<SignupIdentity>(() => (new URLSearchParams(window.location.search).has('with') ? { kind: 'loading' } : { kind: 'none' }));
  const gone = (error: unknown) => {
    // The ordinary page, at its own address.
    const url = new URL(window.location.href);
    url.searchParams.delete('with');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    setIdentity({ kind: 'gone', message: errorSentence(error) });
  };
  const waiting = identity.kind === 'loading';
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    client.signupIdentity().then(
      (found) => {
        if (!active) return;
        if (found) setIdentity({ kind: 'ready', identity: found });
        else gone(new HubError('no_identity', 'no_identity', 404));
      },
      (error: unknown) => active && gone(error),
    );
    return () => {
      active = false;
    };
  }, [client, waiting]);
  return {
    identity,
    over: (error) => {
      if (!(error instanceof HubError) || !IDENTITY_OVER.has(error.code)) return false;
      gone(error);
      return true;
    },
  };
}

/** The one line of the sign-in the account is made with, and the address the service proved. */
export function IdentityLine({ identity }: { identity: SignupIdentityResponse }) {
  const provider = <strong>{identity.provider.name}</strong>;
  return (
    <p className="form-note identity-line" data-testid="signup-identity">
      {identity.address
        ? tx("You'll sign in with {provider}, as {address}. No password needed.", { provider, address: <strong>{identity.address}</strong> })
        : tx("You'll sign in with {provider}. No password needed.", { provider })}
    </p>
  );
}

/** Why the waiting sign-in is gone: start again; above the ordinary page. */
export function IdentityGone({ message }: { message: string }) {
  return (
    <p className="dialog-notice" role="status" data-testid="signup-identity-gone">
      {message}
    </p>
  );
}

// --- the password again, or a confirmation ----------------------------------------------------------------

/** Where the page keeps, across the round trip to the other service, what the person was about to do. */
const CONFIRMING_KEY = 'board-confirming';
/** A flow lasts at most 10 minutes, and its confirmation 5 more: after that, nothing waits. */
const CONFIRMING_MS = 15 * 60_000;

interface Confirming {
  back: ConfirmReturn;
  /** The service's name, for the line that says it was confirmed. */
  name: string;
  at: number;
  /** What the place keeps of its form: never a secret. */
  remember: unknown;
}

function readConfirming(): Confirming | null {
  try {
    const raw = window.sessionStorage.getItem(CONFIRMING_KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as Confirming;
    if (typeof kept.at !== 'number' || Date.now() - kept.at > CONFIRMING_MS || typeof kept.name !== 'string') return null;
    return kept;
  } catch {
    return null;
  }
}

function forgetConfirmation(): void {
  try {
    window.sessionStorage.removeItem(CONFIRMING_KEY);
  } catch {
    // Storage may be blocked: nothing was kept then.
  }
}

/**
 * The confirmation the person came back from at `back`'s place, with what that place kept of its
 * form; null when none waits there. A place opens its form again with it.
 */
export function confirmationFor<R extends object>(back: ConfirmReturn): { name: string; remember: Partial<R> } | null {
  const kept = readConfirming();
  if (!kept || kept.back !== back) return null;
  return { name: kept.name, remember: (kept.remember ?? {}) as Partial<R> };
}

export interface PasswordAgain {
  /** The account has no password: the place shows `field` instead of its password field, and sends none. */
  without: boolean;
  /** Whether the step may be sent: a password typed, or, without one, a confirmation done. */
  ready(password: string): boolean;
  /** The confirmation that stands where the password field would; null for an account with a password. */
  field: React.ReactNode;
  /** After a refusal: `confirmation_required` brings the confirmation up again. */
  refused(error: unknown): void;
  /** The step went through: its confirmation is used up. */
  done(): void;
}

/**
 * Every place that asks for the password again (the keys of CONFIRM_RETURNS) asks through this. An
 * account with a password types it as before. One without confirms instead: "Confirm with <name>"
 * for each of its sign-ins that work, the other service has the person sign in again, and the hub
 * sends them back to `back`'s place, where the step then goes through once without a password.
 * `remember` is what the place keeps of its form across the trip (never a secret), handed back by
 * confirmationFor.
 */
export function usePasswordAgain(client: BoardClient, back: ConfirmReturn, remember: () => object = () => ({})): PasswordAgain {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const without = state.noPassword;
  const [confirmed, setConfirmed] = useState(() => confirmationFor(back)?.name ?? null);
  const [leaving, setLeaving] = useLeaving();
  const [error, setError] = useState<string | null>(null);
  const loaded = state.identities !== null;
  useEffect(() => {
    if (without && !loaded) void client.loadIdentities().catch(() => {});
  }, [client, without, loaded]);

  const go = async (identity: IdentityInfo) => {
    setLeaving(identity.provider);
    setError(null);
    try {
      const url = await client.confirmWith(identity.provider, back);
      try {
        window.sessionStorage.setItem(CONFIRMING_KEY, JSON.stringify({ back, name: identity.name, at: Date.now(), remember: remember() } satisfies Confirming));
      } catch {
        // Storage may be blocked: the form is then empty when the person is back.
      }
      leaveFor(url);
    } catch (failure) {
      setError(errorSentence(failure));
      setLeaving(null);
    }
  };

  let field: React.ReactNode = null;
  if (without && confirmed !== null) {
    field = (
      <p className="password-again-done" role="status" data-testid="confirmed">
        <CheckIcon size={13} />
        {t('Confirmed with {name}. Go on within five minutes.', { name: confirmed })}
      </p>
    );
  } else if (without) {
    const usable = (state.identities ?? []).filter((identity) => identity.available);
    field = (
      <div className="password-again" data-testid="confirm-with">
        <p className="field-hint">{t("Your board has no password. Confirm that it's you by signing in again with the service you use for it.")}</p>
        <div className="password-again-buttons">
          {usable.map((identity) => (
            <button key={identity.id} type="button" className="button" disabled={leaving !== null} aria-busy={leaving === identity.provider} onClick={() => void go(identity)}>
              {leaving === identity.provider && <SpinnerIcon size={14} />}
              {t('Confirm with {name}', { name: identity.name })}
            </button>
          ))}
        </div>
        {loaded && usable.length === 0 && <p className="form-error">{t('Your board has no sign-in that works here now. Ask the person who runs this server.')}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return {
    without,
    ready: (password) => (without ? confirmed !== null : password.length > 0),
    field,
    refused: (failure) => {
      if (!(failure instanceof HubError) || failure.code !== 'confirmation_required') return;
      forgetConfirmation();
      setConfirmed(null);
    },
    done: () => {
      if (confirmed === null) return;
      forgetConfirmation();
      setConfirmed(null);
    },
  };
}

// --- the settings --------------------------------------------------------------------------------------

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

/** Where an account without a password can set one, and what that removes. */
function setPasswordText(state: ClientState): string {
  const app = state.board?.appName ?? '';
  if (state.address) return t('Your board has no password. To set one, use “Forgot your password?” on the sign-in page with your e-mail address. A password set that way removes your sign-ins with other services and your passkeys.');
  if (state.mailOptions?.codes) return t('Your board has no password. To set one, add an e-mail address in {place}, then use “Forgot your password?” on the sign-in page. A password set that way removes your sign-ins with other services and your passkeys.', { place: settingsPlace('address') });
  return t('Your board has no password. To set one, ask the person who runs {app} for a link. A password set that way removes your sign-ins with other services and your passkeys.', { app });
}

/** Settings, "Sign-ins". */
export function SignInsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const list = state.identities;
  const providers = state.mailOptions?.providers ?? [];
  const [failed, setFailed] = useState<string | null>(null);
  const [adding] = useState(takeAdding);
  useEffect(() => {
    client.loadIdentities().catch((error: unknown) => setFailed(errorSentence(error)));
  }, [client]);
  if (!list) return <p className="share-hint settings-body">{failed ?? t('Loading…')}</p>;
  const added = adding ? list.find((identity) => identity.provider === adding) : undefined;
  const missing = providers.filter((provider) => !list.some((identity) => identity.provider === provider.id));
  return (
    <div className="settings-body sign-ins-settings" data-testid="sign-ins-settings">
      <p className="secret-note">
        {state.noPassword
          ? t('You sign in to your board with an account you have at another service. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you.')
          : t('Sign in with an account you have at another service instead of typing your password. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you. Your password stays and works as before; a new password removes every sign-in with another service and every passkey.')}
      </p>
      <section className="settings-section" aria-label={t('Your sign-ins')}>
        <h3 className="settings-heading">{t('Your sign-ins')}</h3>
        {added && (
          <p className="field-hint" role="status">
            {t('Added: {name}. You can sign in with it on this board from now on.', { name: added.name })}
          </p>
        )}
        {list.length === 0 ? (
          <p className="field-hint">{t('None yet.')}</p>
        ) : (
          <ul className="passkey-list">
            {list.map((identity) => (
              <IdentityRow key={identity.id} identity={identity} noPassword={state.noPassword} client={client} />
            ))}
          </ul>
        )}
      </section>
      {missing.length > 0 && <AddSignIn providers={missing} client={client} />}
      {state.noPassword && (
        <p className="field-hint" data-testid="set-a-password">
          {setPasswordText(state)}
        </p>
      )}
    </div>
  );
}

function IdentityRow({ identity, noPassword, client }: { identity: IdentityInfo; noPassword: boolean; client: BoardClient }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.removeIdentity(identity.id);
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
        {t('Added {date}', { date: formatDate(identity.createdAt, { dateStyle: 'medium' }) })}
        {' · '}
        {identity.lastUsedAt ? t('Last used {date}', { date: formatDate(identity.lastUsedAt, { dateStyle: 'medium' }) }) : t('Not used yet')}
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
            <button type="button" className="button button-danger" onClick={() => void remove()} disabled={busy} aria-busy={busy}>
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
function AddSignIn({ providers, client }: { providers: readonly OidcProviderOption[]; client: BoardClient }) {
  const [open, setOpen] = useState<OidcProviderOption | null>(() => {
    const back = confirmationFor<{ provider: string }>('sign-ins')?.remember.provider;
    return providers.find((provider) => provider.id === back) ?? null;
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const again = usePasswordAgain(client, 'sign-ins', () => ({ provider: open?.id }));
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
            const url = await client.addIdentity(open.id, password);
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
