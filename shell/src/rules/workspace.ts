// Whether what needs the person's workspace can be sent now: it is there, it sleeps and the hub wakes it, or it is gone.

import type { WorkspaceStatus } from '../shared/types.ts';

/**
 * The workspace sleeps, falls asleep or is waking, and no wake has failed. The
 * hub holds what is sent for it meanwhile and carries it out once the runner has connected, so the
 * page says "Waking your workspace…" and what waits says so beside itself. Never on a server without
 * sleeping (no `sleep`).
 */
export function isWaking(workspace: WorkspaceStatus | null | undefined): boolean {
  if (!workspace?.sleep || workspace.online) return false;
  return workspace.sleep.state !== 'awake' && workspace.sleep.failed === null;
}

/** The last wake failed, and why ("Try again"); null otherwise. */
export function wakeFailure(workspace: WorkspaceStatus | null | undefined): 'start' | 'full' | null {
  if (!workspace?.sleep || workspace.online || workspace.sleep.state === 'awake') return null;
  return workspace.sleep.failed;
}

/**
 * Whether what needs the runner can be sent now: its runner is connected, or the workspace sleeps and
 * the hub wakes it for what is sent, also after a wake that failed, which a request tries again.
 * Without sleeping this is `online`.
 */
export function canReach(workspace: WorkspaceStatus | null | undefined): boolean {
  if (!workspace) return false;
  return workspace.online || Boolean(workspace.sleep && workspace.sleep.state !== 'awake');
}
