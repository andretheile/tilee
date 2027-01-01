// "Continue with <name>" on the sign-in page, the sign-up and an invitation's page, and the sentence of a sign-in that
// failed there (`/?signin=<code>`). Only where the server offers such sign-ins.

import { useEffect, useState } from 'react';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { askOnce, errorSentence, type IdentityProvider, type Registration } from '../../server/index.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import { leaveFor, useLeaving } from '../leaving-for.ts';
import { forgetConfirmation } from '../password-again.tsx';
import { keepWayBack } from './way-back.ts';

/**
 * Why a provider's callback did not sign in or add the sign-in: the `signin` of `/?signin=<code>`,
 * the one place the callback sends a failure to.
 */
type OidcCallbackFailure =
  /** The person said no at the provider. */
  | 'oidc_cancelled'
  /** The flow is not this browser's, its answer was not right, or the provider's was refused. */
  | 'oidc_failed'
  /** The flow took more than 10 minutes, or its cookie is gone. */
  | 'oidc_expired'
  /** The provider did not answer. */
  | 'oidc_unreachable'
  /** Too many sign-ins from this address, or too many at once in the whole server. */
  | 'oidc_busy'
  /** No account uses this sign-in yet. */
  | 'oidc_unknown'
  | 'oidc_suspended'
  /** Adding: another account uses this sign-in. */
  | 'oidc_taken'
  /** Adding: the account has a sign-in with this provider already. */
  | 'oidc_exists'
  /** No account uses this sign-in, and the server takes no new accounts (REGISTRATION=closed). */
  | 'oidc_closed'
  /** No account uses this sign-in, and the server has no place for a new one (MAX_ACCOUNTS, MAX_PEOPLE). */
  | 'oidc_full'
  /** Confirming: the provider let an earlier sign-in stand instead of having the person sign in again (its `auth_time`). */
  | 'oidc_stale';

/**
 * "Continue with <name>", one per service the server offers, after a quiet divider unless
 * `divider` is false (the passkey's button above has one). From an invitation's page, `invite`
 * carries the invitation, so that a person new here comes back to it. Nothing without services.
 */
export function ProviderButtons({ providers, invite, divider = true, disabled = false }: { providers: readonly IdentityProvider[] | undefined; invite?: string; divider?: boolean; disabled?: boolean }) {
  const [leaving, setLeaving] = useLeaving();
  const [error, setError] = useState<string | null>(null);
  if (!providers || providers.length === 0) return null;
  const go = async (provider: IdentityProvider) => {
    setLeaving(provider.id);
    setError(null);
    try {
      const { url } = await askOnce('POST /api/signin/oidc/{provider}', { provider: provider.id, body: { purpose: 'signin', ...(invite === undefined ? {} : { invite }) } });
      keepWayBack();
      leaveFor(url);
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

const FAILURES: Record<OidcCallbackFailure, (registration: Registration | null) => string> = {
  oidc_cancelled: () => t('The sign-in with the other service was cancelled there. Nothing changed.'),
  oidc_failed: () => t("The sign-in with the other service didn't work. Try again."),
  oidc_expired: () => t('The sign-in with the other service took more than 10 minutes. Start again.'),
  oidc_unreachable: () => t("The other service doesn't answer right now. Try again in a while."),
  oidc_busy: () => t('Too many sign-ins right now. Try again in a few minutes.'),
  // Where boards start with an invitation, a new one needs one; elsewhere a board adds the sign-in.
  oidc_unknown: (registration) =>
    registration === 'invite'
      ? t('No account uses this sign-in yet. A new account starts with an invitation: open its link and continue with the service there. If you have an account here, sign in with your password and add the sign-in in {place}.', { place: settingsPlace('sign-ins') })
      : t('No account uses this sign-in yet. Sign in with your password and add it in {place}.', { place: settingsPlace('sign-ins') }),
  oidc_suspended: () => t('This account is suspended by the person who runs this server.'),
  oidc_taken: () => t('Another account uses this sign-in already, so it was not added.'),
  oidc_exists: () => t('Your account has a sign-in with this service already.'),
  oidc_closed: () => t("No account uses this sign-in yet, and new accounts can't be made on this server right now."),
  oidc_full: () => t("No account uses this sign-in yet, and there's no room for a new account on this server right now."),
  oidc_stale: () => t('The other service did not ask you to sign in again. Sign out there, then confirm again.'),
};

let failureRead = false;

let failure: OidcCallbackFailure | null = null;

/**
 * The failure the hub sent the person back with (`/?signin=<code>`), a code of its fixed list, or
 * null. The parameter leaves the address when it is first read, so that a reload does not show it
 * again; a confirmation that was on its way is over then.
 */
function signinFailure(): OidcCallbackFailure | null {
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
function forgetSigninFailure(): void {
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
