// Tiles from the gallery and proposals to it, and a copy that is ready for others.

import { client } from '../../board-client.ts';
import { TileUpdateDialog } from '../../components/TileUpdate.tsx';
import { formatNumber, t } from '../../i18n/index.ts';
import { goTo, showCopies, showTile, tileTitle, type Notice, type WordsOf } from './words.ts';

const showProposal = (proposal: string): void => goTo('/gallery', `[data-proposal="${CSS.escape(proposal)}"]`);

function outcomeOf({ state, title }: Notice<'proposal'>): string {
  switch (state) {
    case 'merged':
      return t('“{title}” is in the gallery for everyone now', { title });
    case 'declined':
      return t('Your proposal of “{title}” was declined', { title });
    case 'closed':
      return t('Your proposal of “{title}” was closed', { title });
    case 'refused':
      return t('Your proposal of “{title}” could not be sent', { title });
  }
}

export const galleryNotices: WordsOf<'proposal' | 'proposal-failed' | 'update' | 'given' | 'copy-ready'> = {
  proposal: (notice) => ({
    title: outcomeOf(notice),
    sentence: notice.reason ? t('The administrator wrote: “{reason}”', { reason: notice.reason }) : null,
    action: { label: t('Show'), run: () => showProposal(notice.proposal) },
  }),
  'proposal-failed': ({ proposal, title, has, tile }) => ({
    title: t('“{title}” could not go to the gallery for everyone', { title }),
    sentence: t('The gallery has version {version} of it already. Propose it again as the next version.', { version: formatNumber(has) }),
    // It is proposed again where its tile is shared.
    action: { label: t('Look at it'), run: () => (tile ? showCopies(tile.widget) : showProposal(proposal)) },
  }),
  update: (notice, { board, opens }) => {
    const title = tileTitle(board, notice.tile);
    return {
      title: t('A newer version of “{title}”', { title }),
      sentence:
        notice.to !== null
          ? t('Version {version}. Your copy on the board stays as it is until you say yes.', { version: formatNumber(notice.to) })
          : t('Your copy on the board stays as it is until you say yes.'),
      action: { label: t('Look at the update'), run: () => opens((close) => <TileUpdateDialog client={client} widget={notice.tile.widget} title={title} onClose={close} />) },
    };
  },
  given: (notice, { board }) => ({
    title: t('New on your board: {title}', { title: tileTitle(board, notice.tile) }),
    sentence: t('For your own notes, which you can link with each other. It is the last one on the board. If you do not need it, take it off, and it stays off.'),
    action: { label: t('Show'), run: () => showTile(board, notice.tile.widget) },
  }),
  'copy-ready': (notice, { board }) => ({
    title: t('Your copy of “{title}” is ready', { title: tileTitle(board, notice.tile) }),
    sentence: t('With made-up data in place of yours. Look at it, then say who may take it.'),
    action: { label: t('Look at it'), run: () => showCopies(notice.tile.widget) },
  }),
};
