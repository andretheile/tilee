// Where the account's board runs: on the hub, in a workspace on the server, or on the person's own computer.

import { askOnce, kept, type WorkspaceMode } from '../server/index.ts';
import { account } from './account.ts';

/** What the hub says of the account's workspace and of the ways to one. */
export const ownWorkspace = kept('GET /api/me/workspace');

const runs = (workspaceMode: WorkspaceMode) => account.change((me) => (me.workspaceMode === workspaceMode ? me : { ...me, workspaceMode }));

ownWorkspace.subscribe(() => {
  const { value } = ownWorkspace.get();
  if (value) runs(value.mode);
});

/** The server is asked to make one. */
export async function requestWorkspace(): Promise<void> {
  await askOnce('POST /api/me/workspace/request-managed');
  runs('provisioned');
  void ownWorkspace.load();
  void kept('GET /api/onboarding').load();
}
