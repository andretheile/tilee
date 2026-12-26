// How the workspace stands, as the hub says it. What follows from that is in rules/workspace.ts.

import { madeOf, store } from '../parts/store.ts';
import { isWaking } from '../rules/workspace.ts';
import { hear, kept, whenSignedOut, type WorkspaceStatus } from '../server/index.ts';

/** It comes with the board, and the live news brings every change; null for a board without one, and until there is a board. */
export const workspace = store<WorkspaceStatus | null>(null);
hear<WorkspaceStatus>('workspace', workspace.set);
whenSignedOut(() => workspace.set(null));

/** The same in a component. */
export const useWorkspace = workspace.use;

/** Whether it is waking now, so that a request sent for it waits. */
export const useWaking = (): boolean => isWaking(useWorkspace());

export type NotThere = 'making' | 'failed' | 'waiting';

/**
 * Why it is not there although it is meant to be: the server is still making it, could not make it, or the board waits for
 * the one on the person's own computer. Null for one that has connected before, and for a board on the hub.
 */
export const whyNotThere = madeOf([workspace, kept('GET /api/me'), kept('GET /api/onboarding')], (now, { value: me }, { value: visit }): NotThere | null => {
  if (now?.online || now?.lastSeen) return null;
  if (me?.workspaceMode === 'byo') return 'waiting';
  const setup = visit?.workspace.state;
  if (me?.workspaceMode !== 'provisioned' || !setup || setup === 'ready') return null;
  return setup === 'failed' ? 'failed' : 'making';
});
