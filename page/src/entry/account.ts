// The account that is open: who it is, what the hub says about it (`GET /api/me`), and what every page does once it
// knows that.

import { chooseLanguage as showLanguage, languageMeant, setLanguage, type Language } from '../i18n/index.ts';
import { madeOf } from '../parts/store.ts';
import { ask, askOnce, askSigninOptions, kept, useKept, type AddressStarted, type CodeResent, type Me } from '../server/index.ts';

/** What the hub says of whoever is signed in. */
export const account = kept('GET /api/me');

/** The services that sign this person in. They are asked for where the server offers any, or the account has nothing else to confirm with. */
export const identities = kept('GET /api/me/identities');

export const useAccount = (): Me | null => useKept(account).value;

/** What most areas ask of it: whatever is not known yet is not the case. */
export interface Session {
  /** The person acts for a page account of theirs. */
  acting: boolean;
  /** The board is kept on the hub: there is no workspace, and so nobody to answer or to build. */
  onHub: boolean;
  /** An administrator switched the builder off: no Builder tab, and nothing that only leads to the builder. */
  noBuilder: boolean;
}

export const session = madeOf([account], ({ value: me }): Session => ({ acting: Boolean(me?.actor), onHub: me?.workspaceMode === 'hub', noBuilder: me?.noBuilder === true }));

/** The time zone of this browser, or null when it does not say. */
export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * The account's language; while it has none, the page's (this browser's choice, else its languages) is saved to it the
 * first time a page learns it: the one it should be in, also when the German texts did not come and it is in English
 * for now. The hub saves it only while the account still has none, and answers the one it has: one set meanwhile stays,
 * and is shown.
 */
async function takeLanguage({ language }: Me): Promise<void> {
  const chosen = language ?? (await ask('PUT /api/me', { body: { language: languageMeant(), ifNone: true } })).language;
  if (chosen) void setLanguage(chosen);
}

function begin(me: Me): void {
  void askSigninOptions().then(
    ({ providers = [] }) => {
      if (providers.length > 0 || me.noPassword) void identities.load();
    },
    () => {},
  );
  void takeLanguage(me).catch(() => {});
  // On first sign-in the time zone is unset: this browser's is the best guess.
  const guess = browserTimeZone();
  if (me.timezone === null && guess) void setTimezone(guess).catch(() => {});
}

/** On every page that may have a person: what follows once it knows them, for each person who signs in. */
export function followAccount(): void {
  let known = false;
  account.subscribe(() => {
    const me = account.get().value;
    const arrived = me !== null && !known;
    known = me !== null;
    if (arrived) begin(me);
  });
}

/** The account's time zone, which the schedules of routines use. */
export async function setTimezone(timezone: string): Promise<void> {
  const now = await ask('PUT /api/me', { body: { timezone } });
  account.change((me) => ({ ...me, user: now.user, timezone: now.timezone }));
  void kept('GET /api/routines').again();
}

/** What the person is called: theirs, also while the session acts for a page account. */
export async function rename(name: string): Promise<void> {
  const now = await ask('PUT /api/me', { body: { name } });
  account.change((me) => ({ ...me, user: now.user, ...(now.actor && { actor: now.actor }) }));
}

/** A new password, with the one there is, or after a confirmation through a sign-in. Every other session ends, and the notifications on every device but this one (`device`). */
export async function changePassword(password: string, next: string, device: string | null): Promise<void> {
  await askOnce('POST /api/me/password', { body: { password, new: next, ...(device && { device }) } });
  account.change(({ noPassword: _, ...me }) => me);
}

/** The switch of the settings: the page changes at once, the choice is kept in this browser, and with an account (`saved`) in that too. */
export async function chooseLanguage(next: Language, saved: boolean): Promise<void> {
  void showLanguage(next);
  if (saved) await ask('PUT /api/me', { body: { language: next } });
}

/** The password, then a code to the new address, in the page's language. */
export const startAddress = (address: string, password: string): Promise<AddressStarted> => ask('POST /api/me/address', { body: { address, password, language: languageMeant() } });

export const resendAddress = (): Promise<CodeResent> => ask('POST /api/me/address/resend');

export async function verifyAddress(code: string): Promise<string> {
  const { address } = await ask('POST /api/me/address/verify', { body: { code } });
  account.change((me) => ({ ...me, address }));
  return address;
}

/**
 * The person accepts the terms of use whose hash the page has: theirs, also while the session acts for a page account.
 * 409 `terms_changed` where the server has another text now.
 */
export async function acceptTerms(hash: string): Promise<void> {
  const { terms } = await ask('POST /api/me/terms', { body: { terms: hash } });
  account.change(({ terms: _, ...me }) => (terms ? { ...me, terms } : me));
}
