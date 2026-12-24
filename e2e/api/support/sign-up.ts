// The way to an account: an invitation, a code that proves a mail address, and what the page sends in the end.

import { codeIn, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import type { MeResponse } from './types.ts';
import type { Answer, World } from './world.ts';

/** The code of a new invitation, made by the operator. With a handle it is for that one only. */
export async function invite(world: World, handle?: string): Promise<string> {
  const link = await world.admin('invite', ...(handle ? ['--handle', handle] : []));
  return codeOf(link.trim());
}

/** The code at the end of an invitation's link. */
export const codeOf = (link: string): string => link.split('/').at(-1)!;

/** Accepts an invitation as a stranger does where the server sends no mail. */
export function accept<T = any>(world: World, code: string, body: Record<string, unknown> = {}): Promise<Answer<T>> {
  return world.api('POST', `/api/invites/${code}/accept`, { body: { handle: 'anna', name: 'Anna Berg', password: PASSWORD, ...body } });
}

/** A browser in which somebody asked for a code to `address` and typed it. Without an invitation, for a server open to all. */
export async function proven(world: MailWorld, address: string, { code, language = 'en' }: { code?: string; language?: string } = {}): Promise<Browser> {
  const browser = world.browser();
  const asked = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language, ...(code ? { invite: code } : {}) });
  if (asked.status !== 202) throw new Error(`no code for ${address}: ${asked.status} ${asked.text}`);
  const typed = await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(address)).at(-1)) });
  if (typed.status !== 200) throw new Error(`the code for ${address} was refused: ${typed.status} ${typed.text}`);
  return browser;
}

/** Sets a new password with a code to `address`, of which the person is told by another mail. */
export async function resetPassword(world: MailWorld, address: string, language = 'en', beforeIt: () => void = () => {}): Promise<Browser> {
  // Whatever is on its way there comes before the code.
  await world.settled();
  const browser = world.browser();
  const asked = await browser.api('POST', '/api/codes', { purpose: 'reset', address, language });
  if (asked.status !== 202) throw new Error(`no code for ${address}: ${asked.status} ${asked.text}`);
  const typed = await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(address)).at(-1)) });
  if (typed.status !== 200) throw new Error(`the code for ${address} was refused: ${typed.status} ${typed.text}`);
  beforeIt();
  const set = await browser.api('POST', '/api/password-reset', { password: 'a brand new password' });
  if (set.status !== 200) throw new Error(`no new password for ${address}: ${set.status} ${set.text}`);
  return browser;
}

/** Makes the account in a browser that proved an address. */
export function signUp(browser: Browser, body: Record<string, unknown> = {}): Promise<Answer<MeResponse & { error?: { code: string } }>> {
  return browser.api('POST', '/api/signup', { handle: 'anna', name: 'Anna Berg', password: PASSWORD, ...body });
}

/** Whether there is an account with this handle. */
export function hasAccount(world: World, handle: string): boolean {
  return world.db.prepare('SELECT 1 FROM users WHERE handle = ?').get(handle) !== undefined;
}
