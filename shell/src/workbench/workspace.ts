// Where the person's AI runs: on this server, on a computer of their own, or nowhere yet. A token lets their own computer
// be it.

import { askOnce, kept, type WorkspaceToken } from '../server/index.ts';

export const pairing = kept('GET /api/me/workspace');

/** A new token for a computer of the person's; every one, the first too, asks for the password. */
export async function createWorkspaceToken(password: string): Promise<WorkspaceToken> {
  const made = await askOnce('POST /api/me/workspace/token', { body: { password } });
  void pairing.load();
  return made;
}

/** Ends the token: the computer is no longer it. */
export async function revokeWorkspaceToken(password: string): Promise<void> {
  await askOnce('DELETE /api/me/workspace/token', { body: { password } });
  void pairing.load();
}
