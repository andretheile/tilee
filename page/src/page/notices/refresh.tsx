// A tile whose data does not come: what is probably the matter (shared/refresh-trouble.ts), and what helps first.

import { joinAnd, useBoard, WidgetHistoryDialog } from '../../tile/index.ts';
import { clockOrDay } from '../../day/index.ts';
import { TileUpdateDialog } from '../../gallery/index.ts';
import { fullTime, relativeTime } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import type { NoticeAction, NoticeWords } from '../../parts/notice.ts';
import { canReach } from '../../rules/workspace.ts';
import type { RefreshStatus } from '../../server/index.ts';
import { failureWords, hasOwnPage, refreshCause, repairOffered } from '../../shared/index.ts';
import { useWorkspace } from '../../workspace/index.ts';
import { askBuilder, openSettings, showTile, tileTitle, type Around, type Notice, type WordsOf } from './words.ts';

type Failed = Notice<'refresh-failed'>;

/** The tile's history, as the board stands while it is open. */
function History({ widget, title, onClose }: { widget: string; title: string; onClose: () => void }) {
  const manifest = useBoard()?.widgets[widget]?.manifest;
  return (
    <WidgetHistoryDialog
      name={widget}
      title={title}
      online={canReach(useWorkspace())}
      onClose={onClose}
      contents={hasOwnPage(manifest)}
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
  if (around.session.onHub) return null;
  const n = status.failing.times;
  const request = status.lastSuccess
    ? t('The tile {name} last refreshed on {when}. Since then, its script has failed {n} times in a row. Repair it, and change only this tile.', { name, when: fullTime(status.lastSuccess), n })
    : t('The tile {name} has never refreshed. Its script has failed {n} times in a row. Repair it, and change only this tile.', { name, n });
  return askBuilder(around, allTheSame ? t('Repair it anyway') : t('Have it repaired'), request);
}

/** The runner's own sentence comes in the page's language; the script's words are quoted. */
function saidBy(status: RefreshStatus): string | null {
  if (status.messageSaid) {
    const own = saidText(status.message.trim(), status.messageSaid);
    if (own) return own;
  }
  const words = failureWords(status.message);
  return words ? t('The script says: “{words}”', { words }) : null;
}

/** What is probably the matter, and what helps: a change just before it began comes before every cause, since taking it back is the surest way. */
function helps(notice: Failed, { board, now, opens }: Around, show: NoticeAction): { sentence: string; action: NoticeAction } | null {
  const { widget } = notice.tile;
  const title = tileTitle(board, notice.tile);
  const { refresh, manifest, update } = board.widgets[widget]!;
  if (notice.changed) {
    return {
      sentence: t('It started soon after a change. You can undo that change in the tile’s history.'),
      action: { label: t('Check its history'), run: () => opens((close) => <History widget={widget} title={title} onClose={close} />) },
    };
  }
  const hasKey = (manifest.refresh?.secrets?.length ?? 0) > 0 || manifest.connect !== undefined;
  switch (refreshCause(refresh!.message, { hasKey, newer: update !== undefined })) {
    case 'key':
      return {
        sentence: t('The key or sign-in is probably wrong or missing.'),
        // A tile that signs in with its connect script is connected again from its own menu.
        action: manifest.connect ? show : { label: t('Check the key'), run: () => openSettings('secrets') },
      };
    case 'service': {
      const { nextRun } = refresh!;
      const next = nextRun && Date.parse(nextRun) > now ? ` ${t('The next try is {when}.', { when: relativeTime(nextRun, now) })}` : '';
      return { sentence: `${t('The service is probably down or overloaded right now.')}${next}`, action: show };
    }
    case 'update':
      return {
        sentence: t('There’s a newer version of this tile. It might help.'),
        action: { label: t('See the update'), run: () => opens((close) => <TileUpdateDialog widget={widget} title={title} onClose={close} />) },
      };
    case 'script':
      return null;
  }
}

/** One whose script failed, from a runner that counts: since when, too. */
function failing(notice: Failed, around: Around, status: RefreshStatus, show: NoticeAction): Omit<NoticeWords, 'title'> {
  const since = status.lastSuccess ? t('Not refreshed since {when}.', { when: clockOrDay(status.lastSuccess, around.now) }) : t('Never refreshed.');
  const quote = saidBy(status);
  const help = helps(notice, around, show);
  if (help) return { quote, sentence: `${since} ${help.sentence}`, action: help.action, also: repairAction(notice, around, true) };
  const repair = repairAction(notice, around, false);
  return { quote, sentence: repair ? `${since} ${t('The script probably no longer fits what the service sends.')}` : since, action: repair ?? show };
}

export const refreshNotices: WordsOf<'refresh-failed' | 'no-internet'> = {
  'no-internet': ({ tiles }, { board }) => ({
    title: t('No internet connection'),
    sentence: t('{tiles} will get new data once the connection is back.', { tiles: joinAnd(tiles.map((tile) => tileTitle(board, tile))) }),
    action: null,
    isQuiet: true,
  }),
  'refresh-failed': (notice, around) => {
    const { board } = around;
    const tile = tileTitle(board, notice.tile);
    const status = board.widgets[notice.tile.widget]?.refresh;
    const missing = notice.missingSecrets;
    const show: NoticeAction = { label: t('Show'), run: () => showTile(board, notice.tile.widget) };
    if (missing.length > 0) {
      return {
        title: t('{tile} can’t load: a key is missing|{tile} can’t load: {n} keys are missing', { tile, n: missing.length }),
        sentence: t('Not entered yet: {list}', { list: joinAnd(missing) }),
        action: { label: t('Enter key'), run: () => openSettings('secrets') },
        also: repairAction(notice, around, true),
      };
    }
    const title = t('{tile} couldn’t refresh', { tile });
    if (status?.ok !== false) return { title, sentence: null, action: show };
    if (status.failing) return { title, ...failing(notice, around, status, show) };
    // The script's own output, as the tile shows it.
    return { title, sentence: saidText(status.message.trim(), status.messageSaid) || null, action: show };
  },
};
