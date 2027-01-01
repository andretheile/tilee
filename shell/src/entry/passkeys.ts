// Passkeys: what the browser can do, and the sentences for what goes wrong. What goes to and comes from the browser's
// authenticator is the WebAuthn library's browser side (@simplewebauthn/browser, pinned in shell/package.json): it is
// handed the hub's options, and what it returns is sent back.

import { browserSupportsWebAuthn, WebAuthnError } from '@simplewebauthn/browser';
import { t } from '../i18n/index.ts';
import { errorSentence, HubError, UnreachableError, type PasskeyInfo } from '../server/index.ts';
import { PASSKEY_NAME_MAX } from '../shared/index.ts';

/**
 * Why a new passkey was refused, `400 passkey_refused` with `reason`:
 * the device did no check of its own (`not_verified`), made a passkey it cannot find by itself
 * (`not_discoverable`), uses an algorithm the server does not take (`algorithm`) or an RSA key of
 * another size (`key_size`), sent an attestation the server did not ask for (`attestation`), or
 * anything else that is not right, a passkey stored already included (`invalid`).
 */
type PasskeyRefusal = 'not_verified' | 'not_discoverable' | 'algorithm' | 'key_size' | 'attestation' | 'invalid';

/** Whether this browser can use passkeys at all. */
export function passkeysSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** The person cancelled, or the browser's prompt ran out of time: nothing to tell beyond that. */
export function cancelled(error: unknown): boolean {
  if (error instanceof WebAuthnError) {
    if (error.code === 'ERROR_CEREMONY_ABORTED') return true;
    const cause = error.cause as { name?: string } | undefined;
    if (cause?.name === 'NotAllowedError' || cause?.name === 'AbortError') return true;
  }
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

const REFUSED: Record<PasskeyRefusal, () => string> = {
  not_verified: () => t('Your device didn’t check that it’s you. Use a fingerprint, your face or a PIN.'),
  not_discoverable: () => t('This passkey needs your name to sign you in. That doesn’t work here. Try another device.'),
  algorithm: () => t('This device’s passkey doesn’t work here. Try another device.'),
  key_size: () => t('This device’s key has the wrong size. Try another device.'),
  attestation: () => t('Your device sent too much information. Try another device.'),
  invalid: () => t('The passkey couldn’t be added. Try again.'),
};

/** What to tell the person when a passkey could not be used or added, in their language. */
export function passkeyErrorText(error: unknown): string {
  if (cancelled(error)) return t('Cancelled, or it took too long. Try again.');
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED':
        return t('This device already has a passkey for your account.');
      case 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT':
        return t('This device can’t check a fingerprint, a face or a PIN. A passkey needs that.');
      case 'ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT':
        return t('This device can’t store a passkey that works here.');
      case 'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG':
        return t('Passkeys from this device don’t work here.');
      case 'ERROR_INVALID_DOMAIN':
      case 'ERROR_INVALID_RP_ID':
        return t('Passkeys don’t work in this browser at this address. Sign in with your password.');
    }
  }
  // A browser that refuses for the address answers SecurityError: never "Can't reach the hub".
  if (error instanceof DOMException && error.name === 'SecurityError') return t('Passkeys don’t work in this browser at this address. Sign in with your password.');
  if (error instanceof UnreachableError) return error.message;
  if (error instanceof HubError) {
    switch (error.code) {
      case 'bad_passkey':
        return t('That passkey didn’t work. Try again or use your password.');
      case 'passkey_refused': {
        const reason = error.details.reason as PasskeyRefusal | undefined;
        return (reason && REFUSED[reason]?.()) ?? REFUSED.invalid();
      }
      case 'too_many_passkeys':
        return t('You can have up to 10 passkeys. Remove one to add another.');
      case 'bad_credentials':
        return t('That password isn’t right.');
      case 'no_challenge':
        return t('That took too long. Start again.');
      case 'too_many_attempts':
        return t('Too many attempts. Wait 15 minutes.');
      case 'busy':
        return t('The server is busy. Try again in a moment.');
      case 'passkeys_off':
        return t('This server isn’t offering passkeys right now. Use your password.');
      case 'not_found':
        return t('This passkey no longer exists.');
      case 'invalid_name':
        return t('A name has 1 to {max} characters and no invisible ones.', { max: PASSKEY_NAME_MAX });
    }
    return errorSentence(error);
  }
  if (error instanceof Error && error.name === 'TypeError') return t('The passkey didn’t work. Try again or use your password.');
  return errorSentence(error);
}

/** Why a passkey no longer signs in here, as a sentence; null when it does. */
export function passkeyProblemText(passkey: PasskeyInfo, address: string): string | null {
  if (passkey.problem === 'address') return t('Made for {made}. It no longer works because this server is now at {address}.', { made: passkey.madeFor, address });
  if (passkey.problem === 'algorithm') return t('It no longer works because this server stopped accepting {algorithm}.', { algorithm: passkey.algorithm });
  return null;
}
