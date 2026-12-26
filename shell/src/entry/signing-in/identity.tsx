// An account made with a sign-in through another service: the one that waits in this browser for its account
// (`?with=<provider>`), and what the pages say of it.

import { useEffect, useState } from 'react';
import { errorSentence } from '../../error-sentence.ts';
import { tx } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import { ask, type IdentityWaiting } from '../../server/index.ts';

export type SignupIdentity =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; identity: IdentityWaiting }
  /** It ended, or never was: the page says to start again and shows its ordinary steps. */
  | { kind: 'gone'; message: string };

/** The answers that end a waiting sign-in: the person starts again. */
const IDENTITY_OVER = new Set(['no_identity', 'identity_expired', 'identity_mismatch']);

/** The sign-in that waits in this browser for its account; null when none waits. */
async function waitingIdentity(): Promise<IdentityWaiting | null> {
  try {
    return await ask('GET /api/signup/identity');
  } catch (error) {
    if (error instanceof HubError && (error.code === 'no_identity' || error.code === 'oidc_off')) return null;
    throw error;
  }
}

/**
 * The sign-in that waits for its account in this browser, where the hub sent the person to the
 * sign-up or an invitation's page with `?with=<provider>`. `over` takes an answer of the step that
 * makes the account: one that ends the waiting sign-in shows the ordinary page with its sentence,
 * and is true.
 */
export function useSignupIdentity(): { identity: SignupIdentity; over: (error: unknown) => boolean } {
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
    waitingIdentity().then(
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
  }, [waiting]);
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
export function IdentityLine({ identity }: { identity: IdentityWaiting }) {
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

/** Both above a step of signing up. */
export const IdentityAbove = ({ waiting }: { waiting: SignupIdentity }) => (
  <>
    {waiting.kind === 'gone' && <IdentityGone message={waiting.message} />}
    {waiting.kind === 'ready' && <IdentityLine identity={waiting.identity} />}
  </>
);
