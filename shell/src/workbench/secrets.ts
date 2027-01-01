// The keys that the person's workspace keeps: their names, when each was set and which tiles use it. A value is typed on the
// page, sealed there for the runner that is connected now, and never comes back.

import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { ask, askOnce, encryptSecretValue, errorSentence, HubError, kept, notWoken, notWokenSentence, RefusedError, UnreachableError, type Secrets } from '../server/index.ts';
import { done, runnerKey, valueToStore } from './runner.ts';

export const secrets = kept('GET /api/secrets');

const noAnswer = () => t('There was no answer. The list shows what is saved.');

const read = async (): Promise<Secrets> => {
  const now = await ask('GET /api/secrets');
  secrets.change(() => now);
  return now;
};

/** Resolves once the workspace stored it. Never sent again by itself: after a restart the runner has a new key. */
export async function setSecret(name: string, value: string): Promise<void> {
  const stored = valueToStore(name, value);
  const body = await encryptSecretValue(stored, name, await runnerKey(read));
  await done(await askOnce('PUT /api/secrets/{name}', { name, body }), () => t('It couldn’t be stored.'), noAnswer);
  void secrets.again();
}

/** Resolves once it is gone. */
export async function deleteSecret(name: string): Promise<void> {
  await done(await askOnce('DELETE /api/secrets/{name}', { name }), () => t('It couldn’t be deleted.'), noAnswer);
  void secrets.again();
}

/**
 * What to tell the person when a key was not set, or with `deleting` not deleted. The runner's reason for refusing is its
 * own sentence, shown in the page's language.
 */
export function secretErrorText(error: unknown, deleting = false): string {
  if (error instanceof RefusedError) {
    const reason = saidText(error.message, error.said);
    return deleting ? t('Not deleted: {reason}', { reason }) : t('Not saved: {reason}', { reason });
  }
  if (error instanceof UnreachableError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (error instanceof HubError) {
    switch (error.code) {
      case 'workspace_offline':
        return t('Your AI is offline. Enter the value again when it’s back.');
      case 'workspace_starting':
        return t('Your AI is starting. Try again in a moment.');
      case 'workspace_not_protected':
        return t('This server needs an update before it can store keys. Nothing was sent.');
      case 'too_many_secrets':
        return t('You can’t have more than 50 keys. Delete one first.');
      case 'secret_too_large':
        return t('The value is too large. The limit is 8 KB.');
      default:
        return errorSentence(error);
    }
  }
  if (error instanceof Error) return error.message;
  return t('Can’t reach the server. Check your connection.');
}

/** The one sentence every value field carries. */
export const valueNote = (): string => t('This is encrypted in your browser. Even the server can’t read it, and nobody can look at it here again.');

/**
 * What is the case with the workspace, and what to do; null when keys can be set now. `wakes`: it
 * sleeps or wakes, and what is set or deleted now waits for it. `noWorkspace`: the board is on the hub.
 */
export function secretsNotice({ available, reason, publicKey, workspace: { online, ownMachine } }: Secrets, wakes: boolean, noWorkspace: boolean): string | null {
  if (noWorkspace && !online) return t('Keys are for your tiles’ scripts. You need an AI of your own first.');
  if (!available) {
    // A workspace on its person's own computer has no administrator.
    const own = ownMachine === true;
    if (reason === 'not_protected') {
      return own
        ? t('Your computer hasn’t reported that it keeps keys away from your AI. That only works in the container of compose.workspace.yaml. Until then you can’t save anything here.')
        : t('This server needs an update. It can’t keep keys away from your AI yet. Ask your administrator.');
    }
    if (own) return online ? t('Your computer hasn’t reported yet whether it can store keys. It does so when it connects.') : t('Your AI is offline. You’ll see your keys when it’s back.');
    return online
      ? t('This server needs an update before it can store keys. Ask your administrator.')
      : t('Your AI is offline. You’ll see your keys when it’s back.');
  }
  if (!online && wakes) return t('Your AI is waking up. Changes apply once it’s awake.');
  if (!online) return t('Your AI is offline. You can change keys when it’s back.');
  if (!publicKey) return t('Your AI is starting. You can enter keys in a moment.');
  return null;
}
