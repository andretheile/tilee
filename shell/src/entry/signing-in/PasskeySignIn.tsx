// Signing in with a passkey, where the server has them switched on.

import { useEffect, useRef, useState } from 'react';
import { browserSupportsWebAuthnAutofill, startAuthentication, WebAuthnAbortService, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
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

/**
 * The sign-in page's part (where the server has passkeys on, always offered): a button, and
 * where the browser can, the passkeys in the name field's autofill. The field must say
 * `autocomplete="username webauthn"` (SignInPage does, only then).
 */
export function PasskeySignIn({ disabled }: { disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  // Each start of the autofill has its number; one that is not the newest does nothing more.
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const listenRef = useRef<() => Promise<void>>(async () => {});

  // The autofill: asks once the page is there, again before its challenge ends, and stops when the page goes.
  useEffect(() => {
    alive.current = true;
    const listen = async () => {
      const mine = ++generation.current;
      window.clearTimeout(timer.current);
      const current = () => alive.current && mine === generation.current;
      if (!(await browserSupportsWebAuthnAutofill().catch(() => false)) || !current()) return;
      let asked: { options: Record<string, unknown>; expiresAt: number };
      try {
        asked = await challenge();
      } catch {
        // The button still works, and says what is wrong.
        return;
      }
      if (!current()) return;
      const options = asked.options;
      timer.current = window.setTimeout(
        () => {
          if (!current()) return;
          WebAuthnAbortService.cancelCeremony();
          void listen();
        },
        Math.max(10_000, asked.expiresAt - Date.now() - AUTOFILL_RENEW_BEFORE_MS),
      );
      let response;
      try {
        response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON, useBrowserAutofill: true });
      } catch (failure) {
        // Ended for the button, for a new challenge, or by the page: nothing to say.
        if (current() && !cancelled(failure)) setError(passkeyErrorText(failure));
        return;
      }
      if (!current()) return;
      window.clearTimeout(timer.current);
      setError(null);
      setBusy(true);
      try {
        await signInWithPasskey(response);
      } catch (failure) {
        if (!alive.current) return;
        setBusy(false);
        setError(passkeyErrorText(failure));
        // The field offers its passkeys again.
        void listen();
      }
    };
    listenRef.current = listen;
    void listen();
    return () => {
      alive.current = false;
      generation.current += 1;
      window.clearTimeout(timer.current);
      WebAuthnAbortService.cancelCeremony();
    };
  }, []);

  const onClick = async () => {
    if (busy) return;
    setError(null);
    if (!passkeysSupported()) {
      setError(t("This browser can't use passkeys. Sign in with your password."));
      return;
    }
    // The button's own ceremony ends the autofill's, which waits until this one is over.
    generation.current += 1;
    window.clearTimeout(timer.current);
    setBusy(true);
    try {
      const { options } = await challenge();
      const response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON });
      await signInWithPasskey(response);
    } catch (failure) {
      if (!alive.current) return;
      setError(passkeyErrorText(failure));
      setBusy(false);
      void listenRef.current();
    }
  };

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
      <button type="button" className="button button-block" disabled={disabled || busy} aria-busy={busy} onClick={() => void onClick()}>
        {busy ? <SpinnerIcon size={14} /> : <LockIcon size={14} />}
        {t('Sign in with a passkey')}
      </button>
    </div>
  );
}
