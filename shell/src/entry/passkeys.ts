// Passkeys: what the browser can do, and the sentences for what goes wrong. What goes to and comes from the browser's
// authenticator is the WebAuthn library's browser side (@simplewebauthn/browser, pinned in shell/package.json): it is
// handed the hub's options, and what it returns is sent back.

import { browserSupportsWebAuthn, WebAuthnError } from '@simplewebauthn/browser';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { UnreachableError } from '../reach.ts';
import { HubError } from '../request.ts';
import type { PasskeyInfo } from '../server/index.ts';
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
  not_verified: () => t("Your device didn't check that it's you (with a fingerprint, a face or a PIN). A passkey here needs that every time."),
  not_discoverable: () => t("Your device made a passkey it can't find by itself. A passkey here must sign you in without your name."),
  algorithm: () => t("Your device uses a kind of signature this server doesn't accept. Try another device."),
  key_size: () => t("Your device made a key of a size this server doesn't accept. Try another device."),
  attestation: () => t('Your device sent more about itself than this server asks for. Try another device.'),
  invalid: () => t("The passkey couldn't be added. Try again."),
};

/** What to tell the person when a passkey could not be used or added, in their language. */
export function passkeyErrorText(error: unknown): string {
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

/** Why a passkey no longer signs in here, as a sentence; null when it does. */
export function passkeyProblemText(passkey: PasskeyInfo, address: string): string | null {
  if (passkey.problem === 'address') return t('Made for {made}: it no longer signs in, since this board is at {address} now.', { made: passkey.madeFor, address });
  if (passkey.problem === 'algorithm') return t('It uses {algorithm}, which this server no longer accepts: it no longer signs in.', { algorithm: passkey.algorithm });
  return null;
}
