// Where the account's board runs: on the hub, in a workspace on the server, or on the person's own computer.

import { askOnce, kept, type WorkspaceMode, type WorkspaceToken } from '../server/index.ts';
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

/** The key with which a workspace on the person's own computer comes in. Every one, the first too, asks for the password. */
export async function createToken(password: string): Promise<WorkspaceToken> {
  const made = await askOnce('POST /api/me/workspace/token', { body: { password } });
  runs(made.mode);
  void ownWorkspace.load();
  return made;
}

export async function revokeToken(password: string): Promise<void> {
  const { mode } = await askOnce('DELETE /api/me/workspace/token', { body: { password } });
  runs(mode);
  void ownWorkspace.load();
}
