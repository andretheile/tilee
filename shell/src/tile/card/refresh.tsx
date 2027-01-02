// A tile's refresh script, as the tile shows it: how current it keeps the tile, what is wrong with it, and running it now.

import { useState } from 'react';
import { AlertIcon, KeyIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { waitingWord } from '../../parts/Waking.tsx';
import { fullTime, relativeTime } from '../../parts/hooks.ts';
import { formatDate, t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { canReach } from '../../rules/workspace.ts';
import { errorSentence, HubError, notWoken, type BoardResponse, type RefreshStatus, type RefreshWindow } from '../../server/index.ts';
import { openNotices } from '../../parts/show-place.ts';
import { wall } from '../../parts/wall.ts';
import { lacksInternet } from '../../shared/index.ts';
import { joinAnd } from '../names.ts';
import { refreshRefused, refreshTile, type Task } from '../tasks.ts';

export type TileInfo = BoardResponse['widgets'][string];

// --- what is wrong with it ------------------------------------------------------------------

/**
 * The one strip of a tile's refresh, if any: the secrets its last run missed (that first, whatever else
 * went wrong: setting them is what helps), that there was no internet, a refresh the person asked for that did not run, or a
 * last run that failed (not while another runs). The script's own words are not on the tile: the notices
 * and the tile's menu have them.
 */
export type RefreshStrip = { kind: 'secrets'; names: readonly string[] } | { kind: 'retrying' } | { kind: 'offline' } | { kind: 'not-run'; trigger: Task } | { kind: 'failed' };

/** The last refresh the person started for a tile, as the page knows it. */
export const lastRefresh = (tasks: readonly Task[], name: string): Task | undefined => tasks.find((task) => task.type === 'refresh' && task.widget === name);

/** Whether the tile's script can run now: its connector is connected, else the workspace is there. */
const runsNow = (info: TileInfo, board: BoardResponse): boolean => (info.runsAt ? info.runsAt.online === true : canReach(board.workspace));

/** A secret the person entered starts a run at once, and until that ends the strip says so, in the place of what the last run missed. */
export function refreshStrip(info: TileInfo, board: BoardResponse, trigger: Task | undefined): RefreshStrip | null {
  if (info.routine || !info.refresh) return null;
  const missing = info.refresh.missingSecrets ?? [];
  if (info.refresh.retrying && runsNow(info, board) && (missing.length > 0 || info.refresh.ok === false)) return { kind: 'retrying' };
  if (missing.length > 0) return { kind: 'secrets', names: missing };
  if (trigger?.status !== 'pending' && (lacksInternet(trigger) || (info.refresh.ok === false && lacksInternet(info.refresh)))) return { kind: 'offline' };
  if (trigger?.status === 'failed') return { kind: 'not-run', trigger };
  if (info.refresh.ok === false && trigger?.status !== 'pending') return { kind: 'failed' };
  return null;
}

/** Whether the strip of a tile's refresh is about something wrong: not while it is being tried again, or nothing out there is reached. */
export function refreshTrouble(info: TileInfo, board: BoardResponse, trigger: Task | undefined): boolean {
  const strip = refreshStrip(info, board, trigger);
  return strip !== null && strip.kind !== 'retrying' && strip.kind !== 'offline';
}

/**
 * Under "Refresh failed", the words its strip leaves out: the script's own output as it wrote it (the runner's own sentence
 * in the page's language), or why the refresh the person asked for did not run.
 */
export function refreshWords(strip: RefreshStrip | null, status: RefreshStatus | undefined): string | null {
  if ((strip?.kind === 'failed' || strip?.kind === 'offline') && status?.ok === false) return saidText(status.message.trim(), status.messageSaid) || t('The refresh script failed without saying why.');
  if (strip?.kind === 'not-run' && strip.trigger.message) return saidText(strip.trigger.message, strip.trigger.messageSaid);
  return null;
}

/**
 * The one strip of a tile's refresh, in the page's words, with one button: that it needs a key its last
 * run missed (its name in the tooltip) and Enter it, else that it failed or did not run and Details,
 * which opens the notices, where the script's or the runner's own words are (the tile's menu has the
 * script's too). While a run goes on because the person entered a key, only "Trying again…". In a narrow
 * tile the sentence wraps; in the narrowest the strip is its mark and its button (board/board.css). On a wall
 * (wall.ts) it says so without the button: neither the settings nor the notices are there.
 */
export function RefreshProblem({ title, strip, onSecrets }: { title: string; strip: RefreshStrip; onSecrets?: () => void }) {
  if (strip.kind === 'retrying') {
    const sentence = t('Trying again…');
    return (
      <div className="tile-refresh-error tile-retrying" role="status" title={sentence}>
        <SpinnerIcon size={12} />
        <p>{sentence}</p>
      </div>
    );
  }
  if (strip.kind === 'secrets') {
    const n = strip.names.length;
    const sentence = t('{title} needs a key to load its data.|{title} needs {n} keys to load its data.', { title, n });
    return (
      <div className="tile-refresh-error tile-missing-secrets" role="note" title={t('Not entered yet: {list}', { list: joinAnd(strip.names) })}>
        <KeyIcon size={12} />
        <p>{sentence}</p>
        {onSecrets && !wall && (
          <button type="button" className="button button-small" onClick={onSecrets}>
            {t('Enter key')}
          </button>
        )}
      </div>
    );
  }
  // Nothing is wrong with the tile, and nobody here can change it.
  if (strip.kind === 'offline') {
    const sentence = t('No internet connection');
    return (
      <div className="tile-refresh-error tile-offline" role="note" title={sentence}>
        <AlertIcon size={12} />
        <p>{sentence}</p>
      </div>
    );
  }
  const sentence = strip.kind === 'failed' ? t('The last refresh failed.') : t('The refresh didn’t run.');
  return (
    <div className="tile-refresh-error" role="note" title={sentence}>
      <AlertIcon size={12} />
      <p>{sentence}</p>
      {!wall && (
        <button type="button" className="button button-small" onClick={openNotices}>
          {t('Details')}
        </button>
      )}
    </div>
  );
}

// --- how current it is ----------------------------------------------------------------------

export type RefreshState = 'pending' | 'failing' | 'ok' | 'never';

export function refreshState(status: RefreshStatus, trigger: Task | undefined): RefreshState {
  if (trigger?.status === 'pending') return 'pending';
  if (status.ok === false) return 'failing';
  return status.ok === true ? 'ok' : 'never';
}

export interface RefreshView {
  state: RefreshState;
  busy: boolean;
  /** A refresh sent while the workspace wakes waits for it. */
  waiting: boolean;
  /** "Updated 5 minutes ago", "Refresh failed"; "Not refreshed yet" where only a key is missing, which the tile's strip asks for. */
  label: string;
  details: string[];
}

export function refreshView(status: RefreshStatus, trigger: Task | undefined, sending: boolean, waking: boolean, now: number): RefreshView {
  const state = refreshState(status, trigger);
  const busy = state === 'pending' || sending;
  const last = status.lastSuccess ?? status.lastRun;
  let label: string;
  if (sending && waking) label = waitingWord();
  else if (busy) label = t('Refreshing…');
  else if (state === 'failing' && !status.missingSecrets?.length && !lacksInternet(status)) label = t('Refresh failed');
  else if (last && (state === 'ok' || status.lastSuccess)) label = t('Updated {when}', { when: relativeTime(last, now) });
  else label = t('Not refreshed yet');
  const details = [
    status.lastRun &&
      (status.ok === false ? t('Last run {time} (failed)', { time: fullTime(status.lastRun) }) : t('Last run {time}', { time: fullTime(status.lastRun) })),
    status.lastSuccess && status.lastSuccess !== status.lastRun && t('Last success {time}', { time: fullTime(status.lastSuccess) }),
    status.nextRun && t('Next run {when}', { when: relativeTime(status.nextRun, now) }),
  ].filter((line): line is string => Boolean(line));
  return { state, busy, waiting: sending && waking, label, details };
}

/**
 * A refresh window, in the tile's menu and its status's tooltip: its hours, that the workspace stays
 * awake through them (not at a connector, which never sleeps), and that its script ended it today.
 */
export function windowLine(window: RefreshWindow, ended: string | undefined, atConnector: boolean, now: number): string {
  const n = Number(/^(\d+)m$/.exec(window.every)?.[1] ?? 0);
  const hours = atConnector
    ? t('Every {n} minutes from {from} to {until}', { n, from: window.from, until: window.until })
    : t('Every {n} minutes from {from} to {until}. Your AI stays awake during that time', { n, from: window.from, until: window.until });
  const endedAt = ended ? Date.parse(ended) : NaN;
  if (!Number.isFinite(endedAt) || new Date(endedAt).toDateString() !== new Date(now).toDateString()) return hours;
  return `${hours}. ${t('Done for today. The script found what it was waiting for at {time}.', { time: formatDate(endedAt, { timeStyle: 'short' }) })}`;
}

/**
 * "Updated 5 minutes ago" or "Refresh failed": the words show on hover and on focus within the tile;
 * at rest only a refresh that runs shows, as its spinner (board/board.css). A failure is the tile's one mark;
 * running it now is in the tile's menu.
 */
export function RefreshLine({ view }: { view: RefreshView }) {
  return (
    <span className="tile-refresh" data-state={view.busy ? 'pending' : view.state} data-waiting={view.waiting ? '' : undefined} title={view.details.join('\n') || undefined}>
      {view.busy && <SpinnerIcon size={12} />}
      <span className="tile-refresh-label">{view.label}</span>
    </span>
  );
}

// --- running it now -------------------------------------------------------------------------

/** A refresh the person starts, from the tile's menu. */
export function useRefreshRun(name: string) {
  const [sending, setSending] = useState(false);
  const run = async () => {
    setSending(true);
    try {
      await refreshTile(name);
    } catch (error) {
      refreshRefused(
        name,
        error instanceof HubError && error.code === 'workspace_offline' && !notWoken(error) ? t('Your AI is offline, so the script can’t run now.') : errorSentence(error),
      );
    } finally {
      setSending(false);
    }
  };
  return { sending, run };
}
