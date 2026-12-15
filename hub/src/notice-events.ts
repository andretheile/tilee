// The `notices` event, and what decides it where a record changes. A module of its own below every
// place that sends it, so that none of them imports the panel's list (notices.ts) and what that reads.
// The event carries nothing: the page asks GET /api/notices again.

import type { EventBus } from './events.ts';
import { ADMIN_STREAM } from './invitations.ts';
import type { RefreshStatus } from './shared/types.ts';

/** The account's open pages ask for their notices again. */
export function noticesChanged(bus: EventBus, user: string): void {
  bus.publish(user, { event: 'notices', data: {} });
}

/** The administrators' open pages ask for their notices again (their group changed). */
export function adminNoticesChanged(adminBus: EventBus): void {
  adminBus.publish(ADMIN_STREAM, { event: 'notices', data: {} });
}

/** Whether a tile's refresh status is a problem of the panel: its last run failed, or lacked a secret it declares. */
export function refreshProblem(status: RefreshStatus | undefined): boolean {
  return status !== undefined && (status.ok === false || (status.missingSecrets?.length ?? 0) > 0);
}

/** Whether a report of refresh statuses turns a tile's problem on or off, against the statuses before it. */
export function refreshProblemsChanged(before: Readonly<Record<string, RefreshStatus>>, changed: Readonly<Record<string, RefreshStatus>>): boolean {
  return Object.entries(changed).some(([widget, status]) => refreshProblem(before[widget]) !== refreshProblem(status));
}
