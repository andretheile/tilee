// The accounts of the server as an administrator sees them, and the one thing the bell can do with them. Apart from the page
// that lists them (Accounts.tsx), which only an open settings window needs.

import { askOnce, kept } from '../../server/index.ts';

export const accounts = kept('GET /api/admin/accounts');

/** "Try again" for a workspace that could not be made: in the account's row, and in the bell. */
export async function retryWorkspace(handle: string): Promise<void> {
  await askOnce('POST /api/admin/workspaces/{handle}/retry', { handle });
  await accounts.again();
}
