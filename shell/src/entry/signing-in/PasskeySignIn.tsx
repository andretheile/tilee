// Signing in with a passkey, where the server has them switched on.

import { useEffect, useRef, useState } from 'react';
import { browserSupportsWebAuthnAutofill, startAuthentication, WebAuthnAbortService, type AuthenticationResponseJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { LockIcon, SpinnerIcon } from '../../components/icons.tsx';
import { t } from '../../i18n/index.ts';
import { askOnce } from '../../server/index.ts';
import { cancelled, passkeyErrorText, passkeysSupported } from '../passkeys.ts';
import { signInWithPasskey } from '../session.ts';

/**
 * A challenge for the sign-in, carried by this browser's cookie (the same one again while it has time left); the options
 * for the browser, and when the challenge ends.
 */
async function challenge(): Promise<{ options: Record<string, unknown>; expiresAt: number }> {
  const { options, expiresAt } = await askOnce('POST /api/signin/passkey/options');
  const ends = Date.parse(expiresAt ?? '');
  return { options, expiresAt: Number.isFinite(ends) ? ends : Date.now() + 4 * 60_000 };
}

/** The name field's autofill asks again this long before its challenge ends (the hub gives a new one when less than a minute is left). */
const AUTOFILL_RENEW_BEFORE_MS = 30_000;

/** The person shows a passkey; `useBrowserAutofill`: they choose it in the name field, whenever they like. */
const show = (options: Record<string, unknown>, useBrowserAutofill = false) => startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON, useBrowserAutofill });

/**
 * Offers the passkeys in the name field's autofill, where the browser can: at once, and anew before the challenge ends.
 * Calling what it returns ends that. The browser goes on asking until its next question, or cancelCeremony.
 */
function offerInField(onChosen: (passkey: AuthenticationResponseJSON) => void, onFailed: (failure: unknown) => void): () => void {
  let over = false;
  let renewal: number | undefined;
  let endNext = () => {};
  const end = () => {
    over = true;
    window.clearTimeout(renewal);
    endNext();
  };
  const offer = async () => {
    if (!(await browserSupportsWebAuthnAutofill().catch(() => false)) || over) return;
    // Without a challenge the button still works, and says what is wrong.
    const asked = await challenge().catch(() => null);
    if (!asked || over) return;
    renewal = window.setTimeout(
      () => {
        over = true;
        WebAuthnAbortService.cancelCeremony();
        endNext = offerInField(onChosen, onFailed);
      },
      Math.max(10_000, asked.expiresAt - Date.now() - AUTOFILL_RENEW_BEFORE_MS),
    );
    let passkey: AuthenticationResponseJSON;
    try {
      passkey = await show(asked.options, true);
    } catch (failure) {
      // Ended for the button, for a new challenge, or by the page: nothing to say.
      if (!over && !cancelled(failure)) onFailed(failure);
      return;
    }
    if (over) return;
    end();
    onChosen(passkey);
  };
  void offer();
  return end;
}

/** Signing in with a passkey from the name field or with the button: one of them at a time. */
function usePasskey(): { busy: boolean; error: string | null; press: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const endOffer = useRef(() => {});

  const offer = () => {
    endOffer.current = offerInField(
      (passkey) => void signIn(async () => passkey),
      (failure) => setError(passkeyErrorText(failure)),
    );
  };
  const signIn = async (passkey: () => Promise<AuthenticationResponseJSON>) => {
    setError(null);
    setBusy(true);
    try {
      await signInWithPasskey(await passkey());
    } catch (failure) {
      if (!alive.current) return;
      setError(passkeyErrorText(failure));
      setBusy(false);
      // The field offers its passkeys again.
      offer();
    }
  };
  useEffect(() => {
    alive.current = true;
    offer();
    return () => {
      alive.current = false;
      endOffer.current();
      WebAuthnAbortService.cancelCeremony();
    };
  }, []);

  const press = () => {
    if (busy) return;
    if (!passkeysSupported()) return setError(t("This browser can't use passkeys. Sign in with your password."));
    // The button's own question ends the field's, which is not asked again until this one is over.
    endOffer.current();
    void signIn(async () => show((await challenge()).options));
  };
  return { busy, error, press };
}

/**
 * The sign-in page's part (where the server has passkeys on, always offered): a button, and
 * where the browser can, the passkeys in the name field's autofill. The field must say
 * `autocomplete="username webauthn"` (SignInPage does, only then).
 */
export function PasskeySignIn({ disabled }: { disabled: boolean }) {
  const { busy, error, press } = usePasskey();
  return (
    <div className="passkey-sign-in" data-testid="passkey-sign-in">
      <div className="auth-divider" aria-hidden="true">
        <span>{t('or')}</span>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="button button-block" disabled={disabled || busy} aria-busy={busy} onClick={press}>
        {busy ? <SpinnerIcon size={14} /> : <LockIcon size={14} />}
        {t('Sign in with a passkey')}
      </button>
    </div>
  );
}
