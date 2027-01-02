// "Try again" for a workspace that could not be made: in the account's row, and in the bell. Apart from the page that lists
// the accounts (Accounts.tsx), which only an open settings window needs.

import { askOnce, kept } from '../../server/index.ts';

const accounts = kept('GET /api/admin/accounts');

export async function retryWorkspace(handle: string): Promise<void> {
  await askOnce('POST /api/admin/workspaces/{handle}/retry', { handle });
  await accounts.again();
}
