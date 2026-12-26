// What the page asks of a runner, the program in the person's workspace or at their home that keeps the keys: what is typed
// here goes to it sealed for its key, so that the hub passes on what it cannot read, and it says how it ended.

import { SECRET_VALUE_MAX_BYTES } from '../shared/index.ts';
import { secretNameText } from '../i18n/errors.ts';
import { t } from '../i18n/index.ts';
import { HubError, RefusedError } from '../request.ts';
import { outcomeOf, type PublicKey, type Trigger } from '../server/index.ts';
import { untilThere } from '../workspace/index.ts';

/** What the hub knows of the workspace's runner, with what it keeps. */
interface RunnerSays {
  available: boolean;
  reason: string | null;
  publicKey: PublicKey | null;
  workspace: { online: boolean };
}

/** A runner that has just woken reports its key a moment after it connected: so often, and so long apart, it is looked for. */
const KEY_TRIES = 20;
const KEY_PAUSE_MS = 500;

/**
 * The key of the workspace's runner that is connected now. While the workspace wakes, the page waits here for that runner and
 * its key, and not at the hub. The messages of its errors are never shown: whoever asks has a sentence for each code.
 */
export async function runnerKey(read: () => Promise<RunnerSays>): Promise<PublicKey> {
  const woke = await untilThere();
  let now = await read();
  for (let tries = 0; woke && now.available && now.workspace.online && !now.publicKey && tries < KEY_TRIES; tries++) {
    await new Promise((resolve) => window.setTimeout(resolve, KEY_PAUSE_MS));
    now = await read();
  }
  // i18n-ignore
  if (!now.available) throw new HubError('not available', now.reason === 'not_reported' && !now.workspace.online ? 'workspace_offline' : 'workspace_not_protected', 409);
  if (!now.workspace.online) throw new HubError('offline', 'workspace_offline', 409); // i18n-ignore
  if (!now.publicKey) throw new HubError('starting', 'workspace_starting', 409); // i18n-ignore
  return now.publicKey;
}

/** Resolves once the runner did what `trigger` asked of it; throws a RefusedError with its reason, or `refused` where it gave none. */
export async function done({ trigger }: Trigger, refused: () => string, noAnswer: () => string): Promise<void> {
  const outcome = await outcomeOf(trigger);
  if (outcome?.ok) return;
  const message = outcome ? outcome.message : noAnswer();
  throw new RefusedError(message || refused(), message ? (outcome?.messageSaid ?? null) : null);
}

/** A key's value as it is stored; throws where the name or the value is none. */
export function valueToStore(name: string, value: string): string {
  const problem = secretNameText(name);
  if (problem) throw new Error(problem);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(t('Enter the value first.'));
  if (new TextEncoder().encode(trimmed).length > SECRET_VALUE_MAX_BYTES) throw new HubError('too large', 'secret_too_large', 413); // i18n-ignore
  return trimmed;
}
