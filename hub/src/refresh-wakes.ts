// When an account's refresh scripts need its workspace while it sleeps: a refresh with `whileAsleep`, and
// a refresh window (rules/refresh-window.ts). sleep.ts asks it for every sleeping workspace every 15
// seconds, so asking must cost next to nothing for an account that has neither, which is most.
//
// Which tiles wake their workspace is kept from the account's draft until another draft is stored (`forget`):
// reading the drafts of all who sleep each time would push the boards that are open out of the snapshots'
// cache. What changes without a draft is never kept: when the runner says a script runs next, when a script
// ended its window, and the account's time zone.

import type { LoadedSnapshot } from './snapshots.ts';
import type { RefreshStatus } from './shared/types.ts';
import type { WorkspaceSnapshot } from './workspace.ts';
import { nextWindowStart, windowOn, windowOpen, type RefreshWindow } from '@tilee/rules/refresh-window';

/** A tile of a draft that wakes its workspace. */
interface WakingTile {
  widget: string;
  whileAsleep: boolean;
  window: RefreshWindow | null;
}

interface RefreshWakesOptions {
  draft(user: string): Promise<Pick<LoadedSnapshot, 'snapshot' | 'damaged'> | null>;
  /** What the runner last reported of the refresh scripts, by tile. */
  status(user: string): Promise<Record<string, RefreshStatus>>;
  /** The account's time zone, in which its windows are. */
  timeZone(user: string): string;
  now: () => number;
}

const time = (iso: string | null | undefined): number | null => (typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? Date.parse(iso) : null);

/** A tile that runs at a connector never wakes the workspace. */
function wakingTiles(draft: WorkspaceSnapshot): WakingTile[] {
  return Object.entries(draft.widgets).flatMap(([widget, { manifest }]) => {
    const whileAsleep = manifest.refresh?.whileAsleep === true;
    const window = manifest.refresh?.window ?? null;
    return manifest.runsAt || (!whileAsleep && !window) ? [] : [{ widget, whileAsleep, window }];
  });
}

export class RefreshWakes {
  readonly #options: RefreshWakesOptions;
  readonly #tiles = new Map<string, Promise<readonly WakingTile[]>>();

  constructor(options: RefreshWakesOptions) {
    this.#options = options;
  }

  /**
   * When the workspace, were it asleep since `asleepSince`, is woken for a refresh: a refresh with
   * `whileAsleep` at its time, but not before it has slept `everyMs`; a window at its opening, and at once
   * while it is open (it stays awake through it). Null when nothing wakes it. Refused when the draft must
   * be read and cannot be now; the next call reads it again.
   */
  async next(user: string, asleepSince: number, everyMs: number): Promise<number | null> {
    const tiles = await this.#waking(user);
    if (tiles.length === 0) return null;
    const at = this.#options.now();
    const status = await this.#options.status(user);
    const wakes: number[] = [];
    const asleep = tiles.filter((t) => t.whileAsleep);
    if (asleep.length > 0) {
      const next = asleep.map((t) => time(status[t.widget]?.nextRun)).filter((t): t is number => t !== null);
      wakes.push(Math.max(next.length > 0 ? Math.min(...next) : 0, asleepSince + everyMs));
    }
    for (const { widget, window } of tiles) {
      if (!window) continue;
      const timeZone = this.#options.timeZone(user);
      wakes.push(windowOpen(at, window, timeZone, time(status[widget]?.windowEnded)) ? at : nextWindowStart(at, window, timeZone));
    }
    return Math.min(...wakes);
  }

  /** The tile whose refresh window is open now and keeps the workspace awake, with when it closes; null when none. */
  async openWindow(user: string): Promise<{ widget: string; until: number } | null> {
    const tiles = await this.#waking(user);
    const status = await this.#options.status(user);
    const at = this.#options.now();
    for (const { widget, window } of tiles) {
      if (!window) continue;
      const timeZone = this.#options.timeZone(user);
      if (windowOpen(at, window, timeZone, time(status[widget]?.windowEnded))) return { widget, until: windowOn(at, window, timeZone).end };
    }
    return null;
  }

  /** What is kept of the account goes: another draft of it was stored (SnapshotStore.whenStored), or it is deleted. */
  forget(user: string): void {
    this.#tiles.delete(user);
  }

  /** The draft's tiles, as kept or read now. A draft stored while the one before it is read is not hidden by it: `forget` took that reading away. */
  #waking(user: string): Promise<readonly WakingTile[]> {
    const known = this.#tiles.get(user);
    if (known) return known;
    const unkept = (): void => {
      if (this.#tiles.get(user) === read) this.#tiles.delete(user);
    };
    const read = this.#options.draft(user).then(
      (draft) => {
        // None yet, or files of it that could not be read, which the disk may give the next time: asked again.
        if (!draft || draft.damaged?.length) unkept();
        return draft ? wakingTiles(draft.snapshot) : [];
      },
      (error: unknown) => {
        unkept();
        throw error;
      },
    );
    this.#tiles.set(user, read);
    return read;
  }
}
