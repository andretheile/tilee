// Coming in and going: signing in, whichever way, signing out, going on with a page account, and deleting an account.

import { loadPage, navigate } from '../parts/hooks.ts';
import { languageMeant } from '../i18n/index.ts';
import { held } from '../parts/held.ts';
import { ask, askOnce, kept, leaving, signedIn, signedOut, whenSignedOut, type Me, type PasskeyInfo } from '../server/index.ts';
import { account } from './account.ts';

/** The account this page deleted; the sign-in page then says so. Forgotten once anybody signs in. */
let deleted: string | null = null;

export const justDeleted = (): string | null => deleted;

/** The person's passkeys that no longer sign in here, once they signed in with their password; null when there is nothing to say. */
export const passkeyNotice = held<PasskeyInfo[] | null>(null);
whenSignedOut(() => passkeyNotice.set(null));

/** Whoever signed in is there: `me` is what the hub answered. */
async function arrive(me: Me): Promise<void> {
  deleted = null;
  const there = signedIn();
  account.put(me);
  await there;
}

async function sayUnfitPasskeys(): Promise<void> {
  const passkeys = kept('GET /api/passkeys');
  // An error is nothing to say here: the settings show it when they open.
  await passkeys.load();
  const unfit = (passkeys.get().value?.passkeys ?? []).filter((passkey) => !passkey.fits);
  if (unfit.length > 0) passkeyNotice.set(unfit);
}

/**
 * `login` is a handle or an e-mail address. Where the server has passkeys (`passkeys`), the person's that no longer
 * sign in here are looked up afterwards, for the notice that says why.
 */
export async function signIn(login: string, password: string, passkeys: boolean): Promise<void> {
  await arrive(await ask('POST /api/session', { body: { login, password } }));
  if (passkeys) void sayUnfitPasskeys();
}

/** Signs in with what the browser's passkey answered. */
export const signInWithPasskey = async (response: unknown): Promise<void> => arrive(await askOnce('POST /api/signin/passkey', { body: { response } }));

/** What a new account is made of. `terms` is the hash of the terms of use whose box is ticked, only where the page showed them. */
export interface Joining {
  handle: string;
  name: string;
  /** None with a sign-in through another service. */
  password?: string;
  terms?: string;
}

/** The new account gets the language that its page was in. */
const joining = (who: Joining) => ({ ...who, language: languageMeant() });

/** After the right code. */
export const signUp = async (who: Joining): Promise<void> => arrive(await ask('POST /api/signup', { body: joining(who) }));

export const acceptInvite = async (code: string, who: Joining): Promise<void> => arrive(await ask('POST /api/invites/{code}/accept', { code, body: joining(who) }));

/** A new password after the right code. */
export const setNewPassword = async (password: string): Promise<void> => arrive(await ask('POST /api/password-reset', { body: { password } }));

/** A new password from a link that an administrator made. */
export const resetPassword = async (code: string, password: string): Promise<void> => arrive(await ask('POST /api/password-resets/{code}', { code, body: { password } }));

/** Ends the session in this browser and leaves for the sign-in page, at `to`. */
export async function signOut(to = '/'): Promise<void> {
  try {
    await leaving();
    await ask('DELETE /api/session');
  } finally {
    signedOut();
    navigate(to, { replace: true });
  }
}

/**
 * Goes on as a page account, or as oneself again with null. The whole page loads again: every stream, cache and policy
 * belongs to the account that was open.
 */
export async function actAs(handle: string | null): Promise<void> {
  await leaving({ switching: true });
  if (handle === null) await ask('DELETE /api/session/act-as');
  else await ask('POST /api/session/act-as', { body: { handle } });
  loadPage('/');
}

/**
 * The person's own account; `pageAccounts` names the page accounts whose last manager the person is, which go with it.
 * The page is signed out then, and the sign-in page says so once.
 */
export async function deleteAccount(password: string, handle: string, pageAccounts: string[]): Promise<void> {
  await askOnce('DELETE /api/me', { body: { password, handle, pageAccounts } });
  deleted = handle;
  signedOut();
}
