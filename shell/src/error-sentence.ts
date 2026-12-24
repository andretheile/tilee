// What an error of the hub (request.ts) says to a person, as one sentence in the page's language.

import { errorText } from './i18n/errors.ts';
import { t } from './i18n/index.ts';
import { saidText } from './i18n/said.ts';
import { UnreachableError } from './reach.ts';
import { HubError, RefusedError } from './request.ts';
import { settingsPlace } from './settings-place.ts';

/** The mark of a request whose wake failed, among a HubError's details (#call). */
export const NOT_WOKEN = 'pageNotWoken';

/**
 * The request waited for the workspace's wake, and the wake failed (the hub answered
 * `workspace_offline` on a server with sleeping). The page says that, not "offline".
 */
export function notWoken(error: unknown): boolean {
  return error instanceof HubError && error.code === 'workspace_offline' && error.details[NOT_WOKEN] === true;
}

/** The mark of a request to a workspace that has never connected, among a HubError's details (#call): why it is not there. */
export const NOT_THERE = 'pageNotThere';

/** The sentence for a reason why there is no workspace (`whyNotThere` in client.ts); null for none. */
export function notThereSentence(why: unknown): string | null {
  switch (why) {
    case 'making':
      return t('Your workspace is still being set up. Try again in a moment.');
    case 'failed':
      return t("Your workspace couldn't be set up yet, so this has to wait. The person who runs this server has been told.");
    case 'waiting':
      return t('Your board waits for the workspace on your own computer, and nothing on it can change until then. Start it there, or keep your board here in {place}.', { place: settingsPlace('workspace') });
    default:
      return null;
  }
}

/** What a control says when the workspace is not connected (`workspace_offline`): start it, unless it was never there. */
export const offlineSentence = (error: HubError): string => notThereSentence(error.details[NOT_THERE]) ?? t('Your workspace is offline. Start it, then try again.');

/** What a control says after notWoken. */
export const notWokenSentence = () => t('Your workspace could not be woken. Try again in a moment.');

/**
 * An error as one sentence for the page: the page's own sentence for its code (i18n/errors.ts); for a
 * code the page does not know, the sentence the hub or the workspace said with it, and without one the
 * hub's message, which is English.
 */
export function errorSentence(error: unknown): string {
  // Never a status code of a proxy: the server is restarting (reach.ts).
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof RefusedError) return saidText(error.message, error.said);
  if (error instanceof HubError) {
    if (error.own) return error.message;
    if (error.code === 'workspace_offline' && error.details[NOT_THERE]) return offlineSentence(error);
    const own = errorText(error.code, error.message);
    if (own) return own;
    if (error.said) return saidText(error.message, error.said);
    const text = error.message.replace(/^[a-z_]+: /, '');
    return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');
  }
  return t("Can't reach the hub. Check your connection and try again.");
}
