// Waking the workspace, and waiting until it is there. The hub wakes it by itself for whatever is sent to it; this is for
// what the page does before it sends something.

import { NOT_WOKEN } from '../error-sentence.ts';
import { HubError } from '../request.ts';
import { sleeps, wakeFailure } from '../rules/workspace.ts';
import { ask } from '../server/index.ts';
import { workspace } from './state.ts';

/** A wake that does not end within this time has failed. */
const WAKE_MS = 65_000;

/**
 * "Try again" after a wake that failed. The hub answers at once; what follows comes as live news, which may also come
 * before this answer, so the answer's state is not put over it.
 */
export const wake = async (): Promise<void> => void (await ask('POST /api/wake'));

/**
 * The account lets its workspace sleep, or switches that off; switched off, a sleeping one wakes. Only the choice is taken
 * from the answer: where the workspace is comes as live news.
 */
export async function setSleep(on: boolean): Promise<void> {
  const answer = await ask('PATCH /api/account', { body: { sleep: on } });
  const now = workspace.get();
  const sleep = now?.sleep ?? answer.workspace.sleep;
  if (now && sleep) workspace.set({ ...now, sleep: { ...sleep, on: answer.sleep } });
}

/**
 * Waits for the workspace where it sleeps or its last wake failed; says whether it had to. What is encrypted on this page is
 * encrypted for the runner that is there, so it waits here and not at the hub. Rejects as a request whose wake failed, when
 * this one fails too or does not end within its time.
 */
export async function untilThere(): Promise<boolean> {
  if (!sleeps(workspace.get())) return false;
  const failed = wakeFailure(workspace.get()) !== null;
  if (failed) void wake().catch(() => {});
  await new Promise<void>((resolve, reject) => {
    let retried = !failed;
    const end = (settle: () => void) => {
      window.clearTimeout(timer);
      leave();
      settle();
    };
    const fail = () => end(() => reject(new HubError('the workspace could not be woken', 'workspace_offline', 409, false, { [NOT_WOKEN]: true }))); // i18n-ignore
    const timer = window.setTimeout(fail, WAKE_MS);
    const leave = workspace.subscribe(() => {
      const now = workspace.get();
      if (now?.online) return end(resolve);
      // The new wake has begun once the failure is gone; a failure after that is this wake's.
      if (wakeFailure(now) === null) retried = true;
      else if (retried) fail();
    });
  });
  return true;
}
