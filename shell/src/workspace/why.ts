// An error that came because the workspace is not there says why, which is the page's to know: the hub answers only that it
// is offline. The sentences are in error-sentence.ts.

import { NOT_THERE, NOT_WOKEN } from '../error-sentence.ts';
import { HubError } from '../request.ts';
import { sleeps, wakeFailure } from '../rules/workspace.ts';
import { whyNotThere, workspace } from './state.ts';

const marked = ({ message, code, status, own, details, said }: HubError, more: Record<string, unknown>) => new HubError(message, code, status, own, { ...details, ...more }, said);

/**
 * Makes a request of the hub. One that waited for the workspace's wake (it slept when the request was sent, or its wake
 * failed meanwhile) fails as one whose wake failed, and one to a workspace that has never connected with why it is not there.
 */
export async function sayingWhy<T>(request: () => Promise<T>): Promise<T> {
  const slept = sleeps(workspace.get());
  try {
    return await request();
  } catch (error) {
    if (!(error instanceof HubError) || error.code !== 'workspace_offline') throw error;
    if (slept || wakeFailure(workspace.get()) !== null) throw marked(error, { [NOT_WOKEN]: true });
    const why = whyNotThere.get();
    throw why ? marked(error, { [NOT_THERE]: why }) : error;
  }
}
