// Where the page asks for the password again: the password, or, for an account without one, a confirmation through one of
// its sign-ins.

import { useEffect, useState } from 'react';
import { CheckIcon, SpinnerIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { askOnce, useKept, type ConfirmPlace, type IdentityInfo } from '../server/index.ts';
import { identities, useAccount } from './account.ts';
import { leaveFor, useLeaving } from './leaving-for.ts';

/** Where the page keeps, across the round trip to the other service, what the person was about to do. */
const CONFIRMING_KEY = 'board-confirming';

/** A flow lasts at most 10 minutes, and its confirmation 5 more: after that, nothing waits. */
const CONFIRMING_MS = 15 * 60_000;

interface Confirming {
  back: ConfirmPlace;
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

export function forgetConfirmation(): void {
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
export function confirmationFor<R extends object>(back: ConfirmPlace): { name: string; remember: Partial<R> } | null {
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
export function usePasswordAgain(back: ConfirmPlace, remember: () => object = () => ({})): PasswordAgain {
  const without = useAccount()?.noPassword === true;
  const known = useKept(identities).value?.identities ?? null;
  const [confirmed, setConfirmed] = useState(() => confirmationFor(back)?.name ?? null);
  const [leaving, setLeaving] = useLeaving();
  const [error, setError] = useState<string | null>(null);
  const loaded = known !== null;
  useEffect(() => {
    if (without && !loaded) void identities.load();
  }, [without, loaded]);

  const go = async (identity: IdentityInfo) => {
    setLeaving(identity.provider);
    setError(null);
    try {
      const { url } = await askOnce('POST /api/me/confirm/{provider}', { provider: identity.provider, body: { return: back } });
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
    const usable = (known ?? []).filter((identity) => identity.available);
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
