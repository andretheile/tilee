// Passkeys on the page: signing in with one on the sign-in page (a button, and
// the name field's autofill where the browser offers it), Settings, "Passkeys" (add with the password,
// name, remove after asking), and the notice of passkeys that no longer sign in here, after a sign-in
// with the password.
// Only where the server has passkeys switched on (`passkeys` of the sign-in page's options).
//
// What goes to and comes from the browser's authenticator is the WebAuthn library's browser side
// (@simplewebauthn/browser, pinned in shell/package.json): this file hands it the hub's options and
// sends back what it returns. Every error is said in the person's language.

import { useEffect, useId, useRef, useState } from 'react';
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { checkPasskeyName, PASSKEY_NAME_MAX, type PasskeyInfo, type PasskeyRefusal } from '../shared/index.ts';
import { errorSentence, HubError, UnreachableError, type BoardClient, type ClientState } from '../client.ts';
import { formatDate, t, tx } from '../i18n/index.ts';
import { useWindow } from '../windows.ts';
import { CheckIcon, CloseIcon, LockIcon, PencilIcon, PlusIcon, SpinnerIcon, TrashIcon, WarningIcon } from './icons.tsx';
import { settingsPlace } from '../settings-place.ts';
import { confirmationFor, usePasswordAgain } from './SignIns.tsx';
import { useUnsaved } from './settings-foot.tsx';

/** Whether this browser can use passkeys at all. */
function passkeysSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** The person cancelled, or the browser's prompt ran out of time: nothing to tell beyond that. */
function cancelled(error: unknown): boolean {
  if (error instanceof WebAuthnError) {
    if (error.code === 'ERROR_CEREMONY_ABORTED') return true;
    const cause = error.cause as { name?: string } | undefined;
    if (cause?.name === 'NotAllowedError' || cause?.name === 'AbortError') return true;
  }
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

const REFUSED: Record<PasskeyRefusal, () => string> = {
  not_verified: () => t("Your device didn't check that it's you (with a fingerprint, a face or a PIN). A passkey here needs that every time."),
  not_discoverable: () => t("Your device made a passkey it can't find by itself. A passkey here must sign you in without your name."),
  algorithm: () => t("Your device uses a kind of signature this server doesn't accept. Try another device."),
  key_size: () => t("Your device made a key of a size this server doesn't accept. Try another device."),
  attestation: () => t('Your device sent more about itself than this server asks for. Try another device.'),
  invalid: () => t("The passkey couldn't be added. Try again."),
};

/** What to tell the person when a passkey could not be used or added, in their language. */
function passkeyErrorText(error: unknown): string {
  if (cancelled(error)) return t('The passkey was not used: it was cancelled, or the device took too long.');
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED':
        return t('This device holds a passkey for your board already.');
      case 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT':
        return t("This device can't check that it's you (with a fingerprint, a face or a PIN), which a passkey here needs.");
      case 'ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT':
        return t("This device can't keep a passkey that signs you in without your name, which a passkey here needs.");
      case 'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG':
        return t("This device doesn't offer a kind of signature this server accepts.");
      case 'ERROR_INVALID_DOMAIN':
      case 'ERROR_INVALID_RP_ID':
        return t("This browser doesn't allow passkeys at this address. Sign in with your password.");
    }
  }
  // A browser that refuses for the address answers SecurityError: never "Can't reach the hub".
  if (error instanceof DOMException && error.name === 'SecurityError') return t("This browser doesn't allow passkeys at this address. Sign in with your password.");
  if (error instanceof UnreachableError) return error.message;
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_passkey':
        return t("That passkey didn't sign you in. Try again, or sign in with your password.");
      case 'passkey_refused': {
        const reason = error.details.reason as PasskeyRefusal | undefined;
        return (reason && REFUSED[reason]?.()) ?? REFUSED.invalid();
      }
      case 'too_many_passkeys':
        return t('A board has at most 10 passkeys. Remove one to add another.');
      case 'bad_credentials':
        return t("That password isn't right.");
      case 'no_challenge':
        return t('That took longer than 5 minutes. Start again.');
      case 'too_many_attempts':
        return t('Too many attempts from here. Wait 15 minutes, then try again.');
      case 'busy':
        return t('The server is busy. Try again in a moment.');
      case 'passkeys_off':
        return t('This server offers no passkeys now. Sign in with your password.');
      case 'not_found':
        return t('This passkey is gone already.');
      case 'invalid_name':
        return t('A name has 1 to {max} characters, and no invisible ones.', { max: PASSKEY_NAME_MAX });
    }
    return errorSentence(error);
  }
  if (error instanceof Error && error.name === 'TypeError') return t("The passkey didn't work. Try again, or sign in with your password.");
  return errorSentence(error);
}

// --- signing in ------------------------------------------------------------------------------------

/** The name field's autofill asks again this long before its challenge ends (the hub gives a new one when less than a minute is left). */
const AUTOFILL_RENEW_BEFORE_MS = 30_000;

/**
 * The sign-in page's part (where the server has passkeys on, always offered): a button, and
 * where the browser can, the passkeys in the name field's autofill. The field must say
 * `autocomplete="username webauthn"` (SignInPage does, only then).
 */
export function PasskeySignIn({ client, disabled }: { client: BoardClient; disabled: boolean }) {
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
        asked = await client.passkeySignInOptions();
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
        await client.passkeySignIn(response);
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
  }, [client]);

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
      const { options } = await client.passkeySignInOptions();
      const response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON });
      await client.passkeySignIn(response);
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

// --- the settings ----------------------------------------------------------------------------------

/** A name to start from for a new passkey: the kind of device, as the browser says it. */
function suggestedName(): string {
  const agent = navigator.userAgent;
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac OS X|Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : ''; // i18n-ignore
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : ''; // i18n-ignore
  if (system && browser) return t('{browser} on {system}', { browser, system });
  return system || browser || t('My passkey');
}

/** Why a passkey no longer signs in here, as a sentence; null when it does. */
function passkeyProblemText(passkey: PasskeyInfo, address: string): string | null {
  if (passkey.problem === 'address') return t('Made for {made}: it no longer signs in, since this board is at {address} now.', { made: passkey.madeFor, address });
  if (passkey.problem === 'algorithm') return t('It uses {algorithm}, which this server no longer accepts: it no longer signs in.', { algorithm: passkey.algorithm });
  return null;
}

/** Settings, "Passkeys". */
export function PasskeysSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const list = state.passkeys;
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    client.loadPasskeys().catch((error: unknown) => setFailed(passkeyErrorText(error)));
  }, [client]);
  if (!list) return <p className="share-hint settings-body">{failed ?? t('Loading…')}</p>;
  const supported = passkeysSupported();
  const full = list.passkeys.length >= list.max;
  return (
    <div className="settings-body passkeys-settings" data-testid="passkeys-settings">
      <p className="secret-note">
        {t('A passkey signs you in with your device: your fingerprint, your face or its PIN, and no password to type. Your password stays and works as before; a new password removes every passkey and every sign-in with another service.')}
      </p>
      {!supported && <p className="field-hint">{t("This browser can't make passkeys. You can still remove the ones you have.")}</p>}
      <section className="settings-section" aria-label={t('Your passkeys')}>
        <h3 className="settings-heading">
          {t('Your passkeys')}
          <span className="settings-value">{t('{n} of {max}', { n: list.passkeys.length, max: list.max })}</span>
        </h3>
        {list.passkeys.length === 0 ? (
          <p className="field-hint">{t('None yet.')}</p>
        ) : (
          <ul className="passkey-list">
            {list.passkeys.map((passkey) => (
              <PasskeyRow key={passkey.id} passkey={passkey} address={list.address} client={client} />
            ))}
          </ul>
        )}
      </section>
      {supported && (full ? <p className="field-hint">{t('A board has at most 10 passkeys. Remove one to add another.')}</p> : <AddPasskey client={client} />)}
    </div>
  );
}

function PasskeyRow({ passkey, address, client }: { passkey: PasskeyInfo; address: string; client: BoardClient }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(passkey.name);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = passkeyProblemText(passkey, address);
  const act = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
      setRenaming(false);
      setConfirming(false);
    } catch (failure) {
      setError(passkeyErrorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="passkey-item" data-testid="passkey" data-fits={passkey.fits ? '' : undefined}>
      {renaming ? (
        <form
          className="passkey-rename"
          onSubmit={(event) => {
            event.preventDefault();
            const checked = checkPasskeyName(name);
            if (!checked.ok) return setError(t('A name has 1 to {max} characters, and no invisible ones.', { max: PASSKEY_NAME_MAX }));
            void act(() => client.renamePasskey(passkey.id, checked.name));
          }}
        >
          <input className="input" aria-label={t('Name of the passkey')} maxLength={PASSKEY_NAME_MAX * 2} value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="icon-button" aria-label={t('Save the name')} disabled={busy}>
            {busy ? <SpinnerIcon size={14} /> : <CheckIcon size={14} />}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Cancel')}
            onClick={() => {
              setRenaming(false);
              setName(passkey.name);
              setError(null);
            }}
          >
            <CloseIcon size={14} />
          </button>
        </form>
      ) : (
        <div className="passkey-head">
          <span className="passkey-name">{passkey.name}</span>
          <span className="passkey-actions">
            <button type="button" className="icon-button" aria-label={t('Rename {name}', { name: passkey.name })} onClick={() => setRenaming(true)}>
              <PencilIcon size={14} />
            </button>
            <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: passkey.name })} onClick={() => setConfirming(true)}>
              <TrashIcon size={14} />
            </button>
          </span>
        </div>
      )}
      <p className="passkey-meta">
        {t('Added {date}', { date: formatDate(passkey.createdAt, { dateStyle: 'medium' }) })}
        {' · '}
        {passkey.lastUsedAt ? t('Last used {date}', { date: formatDate(passkey.lastUsedAt, { dateStyle: 'medium' }) }) : t('Not used yet')}
        {passkey.synced && (
          <>
            {' · '}
            {t('Synced to your other devices')}
          </>
        )}
      </p>
      {problem && (
        <p className="passkey-problem">
          <WarningIcon size={14} />
          {problem}
        </p>
      )}
      {confirming && (
        <div className="passkey-confirm" role="group" aria-label={t('Remove {name}', { name: passkey.name })}>
          <p>{tx('Remove the passkey {name}? It no longer signs you in. Your password stays.', { name: <strong>{passkey.name}</strong> })}</p>
          <div className="passkey-confirm-buttons">
            <button type="button" className="button" onClick={() => setConfirming(false)} disabled={busy}>
              {t('Keep it')}
            </button>
            <button type="button" className="button button-danger" onClick={() => void act(() => client.removePasskey(passkey.id))} disabled={busy} aria-busy={busy}>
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

/** A name, the password again (or, without one, a confirmation through a sign-in), then the device. */
function AddPasskey({ client }: { client: BoardClient }) {
  // Back from confirming: the form again, with the name typed before.
  const [back] = useState(() => confirmationFor<{ name: string }>('passkeys')?.remember ?? null);
  const [open, setOpen] = useState(back !== null);
  const [name, setName] = useState(() => back?.name ?? suggestedName());
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const hint = useId();
  const asked = usePasswordAgain(client, 'passkeys', () => ({ name }));
  useUnsaved(!busy && open && (password !== '' || name !== suggestedName()));
  if (!open) {
    return (
      <div className="passkey-add">
        {added && (
          <p className="field-hint" role="status">
            {t('Added: {name}. It signs you in on this board from now on.', { name: added })}
          </p>
        )}
        <button type="button" className="button" onClick={() => setOpen(true)}>
          <PlusIcon size={14} />
          {t('Add a passkey')}
        </button>
      </div>
    );
  }
  return (
    <form
      className="passkey-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const checked = checkPasskeyName(name);
        if (!checked.ok) return setError(t('A name has 1 to {max} characters, and no invisible ones.', { max: PASSKEY_NAME_MAX }));
        if (!asked.ready(password)) return setError(asked.without ? errorSentence(new HubError('confirmation_required', 'confirmation_required', 401)) : t('Enter your password: adding a passkey asks for it every time.'));
        setBusy(true);
        setError(null);
        void (async () => {
          try {
            let options;
            try {
              options = await client.passkeyRegistrationOptions(password);
            } catch (failure) {
              asked.refused(failure);
              throw failure;
            }
            asked.done();
            const response = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
            const passkey = await client.addPasskey(checked.name, response);
            setAdded(passkey.name);
            setOpen(false);
            setPassword('');
            setName(suggestedName());
          } catch (failure) {
            setError(passkeyErrorText(failure));
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <h3 className="settings-heading">{t('Add a passkey')}</h3>
      <label className="field">
        <span className="field-label">{t('Name of the passkey')}</span>
        <input className="input" name="passkey-name" maxLength={PASSKEY_NAME_MAX * 2} value={name} onChange={(e) => setName(e.target.value)} aria-describedby={hint} />
        <span className="field-hint" id={hint}>
          {t('So that you know it again, such as the device it is on.')}
        </span>
      </label>
      {asked.without ? (
        asked.field
      ) : (
        <label className="field">
          <span className="field-label">{t('Your password')}</span>
          <input className="input" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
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
            setOpen(false);
            setError(null);
            setPassword('');
          }}
          disabled={busy}
        >
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy} aria-busy={busy}>
          {busy && <SpinnerIcon size={14} />}
          {t('Add')}
        </button>
      </div>
    </form>
  );
}

// --- the notice of passkeys that no longer sign in here --------------------------------------------

/** After a sign-in with the password: the passkeys that no longer sign in here, and why. */
export function PasskeyNotice({ passkeys, address, onSettings, onClose }: { passkeys: PasskeyInfo[]; address: string; onSettings: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useWindow(ref);
  return (
    <dialog ref={ref} className="dialog passkey-notice" aria-labelledby="passkey-notice-title" onClose={onClose} data-testid="passkey-notice">
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id="passkey-notice-title">{passkeys.length === 1 ? t('A passkey of yours no longer works here') : t('Passkeys of yours no longer work here')}</h2>
        </header>
        <ul className="passkey-list">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="passkey-item">
              <span className="passkey-name">{passkey.name}</span>
              <p className="passkey-problem">
                <WarningIcon size={14} />
                {passkeyProblemText(passkey, address)}
              </p>
            </li>
          ))}
        </ul>
        <p>{t('You signed in with your password, which works as before. In {place}, you can add a new passkey and remove the old one.', { place: settingsPlace('passkeys') })}</p>
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Not now')}
          </button>
          <button type="button" className="button button-primary" onClick={onSettings}>
            {t('Open Passkeys')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
