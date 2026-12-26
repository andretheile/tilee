// What every form of the area has: its button, its error, its password field, and the page's sentences for what the hub
// refuses.

import { useCallback, useEffect, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { SpinnerIcon } from '../components/icons.tsx';
import { UnreachableError } from '../reach.ts';
import { HubError } from '../request.ts';
import { askSigninOptions, type SigninOptions } from '../server/index.ts';

/** The fewest characters of a password. */
export const PASSWORD_MIN = 10;

/** A password shorter than the hub takes, found before anything is sent. */
export const PASSWORD_TOO_SHORT = 'password_too_short';

export function messageFor(error: unknown): string {
  if (error instanceof UnreachableError) return t('The server is restarting. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_credentials':
        return t("That handle and password don't match.");
      case 'too_many_attempts':
        // Two limits: per address, and per handle and address.
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'busy':
        // At most two passwords are checked at once; a moment later there is room again.
        return t('The server is busy checking other sign-ins. Try again in a moment.');
      case 'handle_taken':
        return t('That handle is taken. Pick another one.');
      case 'handle_mismatch':
        return t('This invite is for a different handle.');
      // The server takes no new accounts, or has no room for one.
      case 'registration_closed':
        return t("New boards can't be made on this server right now. Ask the person who sent you the link.");
      case 'no_places_left':
        return t("There's no room for a new board on this server right now. Ask the person who sent you the link.");
      case PASSWORD_TOO_SHORT:
        return t('The password must have at least {n} characters.', { n: PASSWORD_MIN });
    }
  }
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

export function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" className="button button-primary button-block" disabled={busy} aria-busy={busy}>
      {busy && <SpinnerIcon size={14} />}
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

/**
 * Runs a form submission with a busy state and an error message, in the page's language as it is
 * now. An action that answers `false` went nowhere: the form is there again, without an error.
 */
export function useSubmit(action: () => Promise<void | false>, message: (error: unknown) => string = messageFor) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const clear = useCallback(() => setFailed(null), []);
  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      if ((await action()) === false) setBusy(false);
    } catch (failure) {
      setFailed({ error: failure });
      setBusy(false);
    }
  };
  return { busy, error: failed ? message(failed.error) : null, failure: failed?.error ?? null, onSubmit, clear };
}

export function PasswordField({ value, onChange, label = t('Password'), hint = t('At least {n} characters.', { n: PASSWORD_MIN }), autoFocus = false }: { value: string; onChange: (v: string) => void; label?: string; hint?: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="input"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN}
        required
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="field-hint">{hint}</span>
    </label>
  );
}

/** The sign-in page's offers, once loaded; null while they load or when the hub does not answer. */
export function useSigninOptions(): SigninOptions | null {
  const answer = useSigninAnswer();
  return answer === 'failed' ? null : answer;
}

/** The same for a page that shows something else until it knows, and must not wait for ever: `failed` when the hub does not answer. */
export function useSigninAnswer(): SigninOptions | 'failed' | null {
  const [options, setOptions] = useState<SigninOptions | 'failed' | null>(null);
  useEffect(() => {
    let active = true;
    askSigninOptions().then(
      (answer) => {
        if (active) setOptions(answer);
      },
      () => {
        if (active) setOptions('failed');
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return options;
}
