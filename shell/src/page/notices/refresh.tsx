// A tile whose data does not come: what is probably the matter (shared/refresh-trouble.ts), and what helps first.

import { useSyncExternalStore } from 'react';
import { client } from '../../board-client.ts';
import { TileUpdateDialog } from '../../components/TileUpdate.tsx';
import { WidgetHistoryDialog } from '../../components/WidgetHistory.tsx';
import { clockOrDay } from '../../day/index.ts';
import { fullTime, relativeTime } from '../../hooks.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import type { NoticeAction, NoticeWords } from '../../parts/notice.ts';
import { canReach } from '../../rules/workspace.ts';
import { failureWords, hasOwnPage, refreshCause, repairOffered, type RefreshStatus } from '../../shared/index.ts';
import { joinAnd } from '../../tile-names.ts';
import { askBuilder, openSettings, showTile, tileTitle, type Around, type Notice, type WordsOf } from './words.ts';

type Failed = Notice<'refresh-failed'>;

/** The tile's history, as the board stands while it is open. */
function History({ widget, title, onClose }: { widget: string; title: string; onClose: () => void }) {
  const { board } = useSyncExternalStore(client.subscribe, client.getState);
  return (
    <WidgetHistoryDialog
      name={widget}
      title={title}
      client={client}
      online={canReach(board?.workspace ?? null)}
      onClose={onClose}
      contents={hasOwnPage(board?.widgets[widget]?.manifest)}
    />
  );
}

/**
 * The repair of a tile whose script fails run after run: the request names the tile, when it last worked and how often it
 * failed. The error's text is not in it, since it can be a stranger's and would stand there as the person's own words: the
 * builder finds it with bin/board check. Null before enough failures, from a runner that does not count them, and where no
 * builder can do it.
 */
function repairAction({ tile: { widget: name } }: Failed, around: Around, allTheSame: boolean): NoticeAction | null {
  const info = around.board.widgets[name];
  const status = info?.refresh;
  if (!status?.failing || status.ok !== false || !info?.manifest.refresh || !repairOffered(status.failing, info.manifest.refresh.every)) return null;
  // Without a workspace there is no builder's run and no script.
  if (around.state.workspaceMode === 'hub') return null;
  const n = status.failing.times;
  const request = status.lastSuccess
    ? t('The tile {name} last refreshed on {when}; since then its script has failed {n} times in a row. Repair it and change only this tile.', { name, when: fullTime(status.lastSuccess), n })
    : t('The tile {name} has not refreshed once yet; its script has failed {n} times in a row. Repair it and change only this tile.', { name, n });
  return askBuilder(around, allTheSame ? t('Have it repaired all the same') : t('Have it repaired'), request);
}

/** The runner's own sentence comes in the page's language; the script's words are quoted. */
function saidBy(status: RefreshStatus): string | null {
  if (status.messageSaid) {
    const own = saidText(status.message.trim(), status.messageSaid);
    if (own) return own;
  }
  const words = failureWords(status.message);
  return words ? t('The script said: “{words}”', { words }) : null;
}

/** What is probably the matter, and what helps: a change just before it began comes before every cause, since taking it back is the surest way. */
function helps(notice: Failed, { board, now, opens }: Around, show: NoticeAction): { sentence: string; action: NoticeAction } | null {
  const { widget } = notice.tile;
  const title = tileTitle(board, notice.tile);
  const { refresh, manifest, update } = board.widgets[widget]!;
  if (notice.changed) {
    return {
      sentence: t('That began shortly after a change, which its history can take back.'),
      action: { label: t('Look at its history'), run: () => opens((close) => <History widget={widget} title={title} onClose={close} />) },
    };
  }
  const hasKey = (manifest.refresh?.secrets?.length ?? 0) > 0 || manifest.connect !== undefined;
  switch (refreshCause(refresh!.message, { hasKey, newer: update !== undefined })) {
    case 'key':
      return {
        sentence: t('The service probably refuses its key or its sign-in, or it is missing.'),
        // A tile that signs in with its connect script is connected again from its own menu.
        action: manifest.connect ? show : { label: t('Look at the key'), run: () => openSettings('secrets') },
      };
    case 'service': {
      const { nextRun } = refresh!;
      const next = nextRun && Date.parse(nextRun) > now ? ` ${t('The next try is {when}.', { when: relativeTime(nextRun, now) })}` : '';
      return { sentence: `${t('The service probably cannot be reached now or has too much to do.')}${next}`, action: show };
    }
    case 'update':
      return {
        sentence: t('There is a newer version of this tile, which may help.'),
        action: { label: t('Look at the update'), run: () => opens((close) => <TileUpdateDialog client={client} widget={widget} title={title} onClose={close} />) },
      };
    case 'script':
      return null;
  }
}

/** One whose script failed, from a runner that counts: since when, too. */
function failing(notice: Failed, around: Around, status: RefreshStatus, show: NoticeAction): Omit<NoticeWords, 'title'> {
  const since = status.lastSuccess ? t('Not refreshed since {when}.', { when: clockOrDay(status.lastSuccess, around.now) }) : t('Not refreshed once yet.');
  const quote = saidBy(status);
  const help = helps(notice, around, show);
  if (help) return { quote, sentence: `${since} ${help.sentence}`, action: help.action, also: repairAction(notice, around, true) };
  const repair = repairAction(notice, around, false);
  return { quote, sentence: repair ? `${since} ${t('Its script probably no longer fits what the service answers.')}` : since, action: repair ?? show };
}

export const refreshNotices: WordsOf<'refresh-failed'> = {
  'refresh-failed': (notice, around) => {
    const { board } = around;
    const tile = tileTitle(board, notice.tile);
    const status = board.widgets[notice.tile.widget]?.refresh;
    const missing = notice.missingSecrets;
    const show: NoticeAction = { label: t('Show'), run: () => showTile(board, notice.tile.widget) };
    if (missing.length > 0) {
      return {
        title: t('{tile} cannot load: a key is missing|{tile} cannot load: {n} keys are missing', { tile, n: missing.length }),
        sentence: t('Not entered yet: {list}', { list: joinAnd(missing) }),
        action: { label: t('Enter key'), run: () => openSettings('secrets') },
        also: repairAction(notice, around, true),
      };
    }
    const title = t('{tile} could not refresh', { tile });
    if (status?.ok !== false) return { title, sentence: null, action: show };
    if (status.failing) return { title, ...failing(notice, around, status, show) };
    // The script's own output, as the tile shows it.
    return { title, sentence: saidText(status.message.trim(), status.messageSaid) || null, action: show };
  },
};
