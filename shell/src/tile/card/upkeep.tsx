// What keeps a tile of the person's own current, its refresh script or a routine of theirs, as every part of the tile shows it.

import type { ReactNode } from 'react';
import { CloseIcon } from '../../parts/icons.tsx';
import { useNow } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { useHeld } from '../../parts/held.ts';
import type { TileRefresh } from '../../parts/TileMenuPopover.tsx';
import { canReach, isWaking } from '../../rules/workspace.ts';
import type { BoardResponse } from '../../server/index.ts';
import { tasks } from '../tasks.ts';
import { lastRefresh, RefreshLine, refreshState, refreshStrip, refreshView, refreshWords, useRefreshRun, windowLine, type RefreshState, type RefreshStrip, type TileInfo } from './refresh.tsx';
import { RoutineLine, routineView, useRoutineRun } from './routine.tsx';

export interface Upkeep {
  /** How its script stands; none for a tile without one. */
  state: RefreshState | undefined;
  /** What its strip says. */
  strip: RefreshStrip | null;
  /** For the title's tooltip and the menu: how current it is, why it is not, and its refresh window. */
  notes: string[];
  /** In its bar. */
  status: ReactNode;
  /** In its menu: running it now. */
  command: TileRefresh | undefined;
  /** Why its routine could not be run now, until the person puts that away. */
  alert: ReactNode;
}

export function useUpkeep(name: string, board: BoardResponse, info: TileInfo): Upkeep {
  const now = useNow();
  const trigger = lastRefresh(useHeld(tasks), name);
  const script = useRefreshRun(name);
  const routine = useRoutineRun();
  // Where its script runs at the person's connector: the owner's draft board.
  const runsAt = board.mode === 'server' && (board.view ?? 'draft') === 'draft' ? info.runsAt : undefined;
  // A sleeping workspace is woken for what is sent for it (a job's start, a
  // refresh, a routine run now, a connection, a restore), which waits for it meanwhile and says so.
  // Without sleeping this is whether its runner is connected.
  const reachable = canReach(board.workspace);
  const waking = isWaking(board.workspace);
  const strip = refreshStrip(info, board, trigger);
  const kept = info.routine ? routineView(info.routine, routine.sending, waking, now) : null;
  const refreshed = !info.routine && info.refresh ? refreshView(info.refresh, trigger, script.sending, runsAt ? false : waking, now) : null;
  // Its refresh window, and that the workspace stays awake through it.
  const hours = info.manifest.refresh?.window ? windowLine(info.manifest.refresh.window, info.refresh?.windowEnded, runsAt !== undefined, now) : null;
  if (refreshed && hours) refreshed.details.push(hours);

  const command = (): TileRefresh | undefined => {
    if (kept && info.routine) {
      const { id, title } = info.routine;
      return {
        label: t('Run the routine “{name}” now', { name: title }),
        disabled: kept.running || kept.waiting || !reachable,
        title: kept.waiting ? t('Allow the routine in the routines panel first') : reachable ? undefined : t('Your AI is offline'),
        run: () => void routine.run(id),
      };
    }
    if (!refreshed) return undefined;
    // A script that runs at the connector runs when the connector is there and has the yes.
    const runs = runsAt ? runsAt.state === 'approved' && runsAt.online : reachable;
    return {
      label: t('Run the refresh script now'),
      disabled: refreshed.busy || !runs,
      title: runs ? undefined : runsAt ? t('It runs at your connector “{name}”, which does not run it now', { name: runsAt.connector }) : t('Your AI is offline'),
      run: () => void script.run(),
    };
  };

  return {
    state: info.refresh ? refreshState(info.refresh, trigger) : undefined,
    strip,
    notes: [kept?.label ?? refreshed?.label, refreshWords(strip, info.refresh), hours].filter((note): note is string => Boolean(note)),
    status: kept && !kept.waiting ? <RoutineLine view={kept} /> : refreshed && <RefreshLine view={refreshed} />,
    command: command(),
    alert: routine.error !== null && (
      <div className="tile-refresh-error" role="alert">
        <p>{routine.error}</p>
        <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={routine.putAway}>
          <CloseIcon size={11} />
        </button>
      </div>
    ),
  };
}
