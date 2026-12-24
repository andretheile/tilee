// How the refresh script of each tile did, as the workspace's runner or a connector reported it last: among
// the account's records, so that the board shows it while the workspace is stopped.

import type { Kind, Records } from './account-records.ts';
import type { RefreshStatus } from './shared/types.ts';

const REFRESHED: Kind<{ widget: string; status: RefreshStatus }> = { name: 'refreshed', id: ({ widget }) => widget };

/** By widget. */
export function refreshStatus(own: Records): Record<string, RefreshStatus> {
  const all = own.all(REFRESHED).map(({ widget, status }) => [widget, status] as const);
  return Object.fromEntries(all.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Keeps the reported statuses, widget by widget, and returns those that changed. A widget the report leaves
 * out keeps its last one: the board only shows a status for widgets whose manifest has a refresh script.
 */
export function mergeRefreshStatus(own: Records, statuses: Record<string, RefreshStatus>): Record<string, RefreshStatus> {
  const changed = Object.entries(statuses).filter(([widget, status]) => JSON.stringify(own.get(REFRESHED, widget)?.status) !== JSON.stringify(status));
  for (const [widget, status] of changed) own.put(REFRESHED, { widget, status });
  return Object.fromEntries(changed);
}

/** The statuses of widgets that are not among `widgets` (the draft's) go. */
export function keepRefreshStatus(own: Records, widgets: readonly string[]): void {
  const keep = new Set(widgets);
  for (const { widget } of own.all(REFRESHED)) if (!keep.has(widget)) own.delete(REFRESHED, widget);
}
