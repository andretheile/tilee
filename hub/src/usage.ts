// The allowance of a workspace: one limit for its file space and its database
// together. The runner measures both and reports them (`PUT /api/workspace/usage`); the hub keeps
// the last report among the account's records and shows it. The limit is kept by the runner, not by the
// hub; the hub only refuses to start a job while the report says the workspace is over.
//
// A report is also how the hub knows that a workspace's runner has a database at all: a runner that
// never sends one has none, and its widgets' queries answer `no_database`.

import type { Kind, Records } from './account-records.ts';
import type { WorkspaceUsage } from './shared/types.ts';

const USAGE: Kind<WorkspaceUsage> = { name: 'usage', id: () => '' };

/** The last report, or null before the first one. */
export const usageOf = (own: Records): WorkspaceUsage | null => own.get(USAGE, '') ?? null;

/** Keeps a report. Returns whether anything the page shows changed. */
export function keepUsage(own: Records, report: WorkspaceUsage): boolean {
  const before = usageOf(own);
  own.put(USAGE, report);
  return (
    !before ||
    before.files !== report.files ||
    before.database !== report.database ||
    before.databasePresent !== report.databasePresent ||
    before.limit !== report.limit ||
    before.over !== report.over
  );
}
