// Whether what needs the person's workspace can be sent now: it is there, it sleeps and the hub wakes it, or it is gone.

/** Of `WorkspaceStatus` (server/api.ts), what tells it. */
interface Workspace {
  /** Its runner holds the stream of triggers open right now. */
  online: boolean;
  /** Only on a server where workspaces sleep. `failed`: why the last wake did not work, until the next one. */
  sleep?: { state: 'awake' | 'falling_asleep' | 'asleep' | 'waking'; failed: 'start' | 'full' | null };
}

/** It sleeps, falls asleep or wakes, also after a wake that failed. Never on a server without sleeping (no `sleep`). */
export function sleeps(workspace: Workspace | null | undefined): boolean {
  return Boolean(workspace?.sleep && !workspace.online && workspace.sleep.state !== 'awake');
}

/**
 * It sleeps and no wake has failed. The hub holds what is sent for it meanwhile and carries it out once the runner has
 * connected, so the page says "Waking your workspace…" and what waits says so beside itself.
 */
export const isWaking = (workspace: Workspace | null | undefined): boolean => sleeps(workspace) && workspace!.sleep!.failed === null;

/** The last wake failed, and why ("Try again"); null otherwise. */
export const wakeFailure = (workspace: Workspace | null | undefined): 'start' | 'full' | null => (sleeps(workspace) ? workspace!.sleep!.failed : null);

/**
 * Whether what needs the runner can be sent now: its runner is connected, or the workspace sleeps and
 * the hub wakes it for what is sent, also after a wake that failed, which a request tries again.
 * Without sleeping this is `online`.
 */
export const canReach = (workspace: Workspace | null | undefined): boolean => Boolean(workspace?.online) || sleeps(workspace);
