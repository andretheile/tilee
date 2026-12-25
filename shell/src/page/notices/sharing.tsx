// Tiles and notes that others show the person, and questions between people.

import { outcomeText } from '../../ask-words.ts';
import { client, useShownState } from '../../board-client.ts';
import { AskAnswers, askedNote, AsksDialog, StopAsksDialog } from '../../components/AskOthers.tsx';
import { PreparedAskWindow } from '../../components/AskPrepared.tsx';
import { SharedFolderDialog } from '../../components/FolderShare.tsx';
import { t } from '../../i18n/index.ts';
import { answerShownNotes, NoNotesDialog, NotesOfDialog } from '../../notes/index.ts';
import { kept } from '../../server/index.ts';
import { joinAnd, sharedTitle, shownTitle } from '../../tile-names.ts';
import { goTo, onTheTile, tileTitle, type WordsOf } from './words.ts';

/** Shared tiles go into a folder of the board as it is while the window is open. */
function IntoFolder(props: { owner: string; tiles: { ref: string; title: string }[]; name: string; onClose: () => void }) {
  // With what the person moved a moment ago: the folder is saved as part of the whole arrangement.
  const state = useShownState();
  return state.board && <SharedFolderDialog {...props} board={state.board} state={state} client={client} />;
}

type Kind = 'share' | 'shares' | 'ask' | 'ask-prepared' | 'ask-ended' | 'shown-notes' | 'tile-offer';

export const sharingNotices: WordsOf<Kind> = {
  share: (notice, { board }) => ({
    // The shared tile's own title: the viewer's folders say nothing of someone else's tile.
    title: t('{name} shares “{title}” with you', { name: notice.owner.name, title: notice.tile.title ?? shownTitle(board.widgets[notice.ref]?.manifest) ?? notice.tile.widget }),
    sentence: null,
    action: { label: t('Show'), run: () => goTo('/shared', `article.tile[data-widget="${CSS.escape(notice.ref)}"]`) },
  }),
  shares: ({ owner, tiles, folder }, { opens }) => ({
    title: t('{name} shared {n} tiles with you', { name: owner.name, n: tiles.length }),
    sentence: joinAnd(tiles.map((tile) => `“${tile.title}”`)),
    action: {
      label: t('Put them into a folder'),
      run: () => opens((close) => <IntoFolder owner={owner.name} tiles={tiles} name={folder ?? t('From {name}', { name: owner.name })} onClose={close} />),
    },
  }),
  // Its answers stand right here, each one press.
  ask: ({ ask, tile }, { board, opens }) => ({
    title: t('{name} asks: {text}', { name: ask.asker, text: ask.text }),
    sentence: `${onTheTile(board, tile)} ${askedNote(ask)}`,
    action: { label: t('No more questions…'), run: () => opens((close) => <StopAsksDialog client={client} ask={ask} onClose={close} />) },
    answers: ({ busy, run }) => <AskAnswers ask={ask} disabled={busy !== null} busy={busy} onAnswer={(answer) => run(() => client.answerAsk(ask.id, answer), `answer:${answer}`)} />,
  }),
  'ask-prepared': ({ prepared }, { opens }) => {
    const names = prepared.people.filter((person) => !person.not).map((person) => person.name);
    return {
      title: t('“{routine}” prepared a question: {text}', { routine: prepared.routine ?? '', text: prepared.text }),
      sentence: names.length > 0 ? `${t('It goes to {names}.', { names: names.join(', ') })} ${t('Nobody has been asked yet.')}` : t('None of them can be asked now.'),
      action: { label: t('Look at it'), run: () => opens((close) => <PreparedAskWindow client={client} prepared={prepared} onClose={close} />) },
      also: { label: t('No'), stays: true, run: () => client.dropPrepared(prepared.id) },
    };
  },
  'ask-ended': ({ ask, tile }, { board, opens }) => ({
    title: outcomeText(ask),
    sentence: onTheTile(board, tile),
    action: { label: t('See the answers'), run: () => opens((close) => <AsksDialog client={client} dataKey={ask.ref} title={tileTitle(board, tile)} onClose={close} />) },
  }),
  'shown-notes': ({ owner, pages }, { opens }) => ({
    title: t('{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes', { name: owner.name, n: pages }),
    sentence: t('From what their assistant knows. You can only look, and stop any time.'),
    action: {
      label: t('Look#notes'),
      stays: true,
      run: async () => {
        await answerShownNotes(owner.handle, 'look');
        void kept('GET /api/notices').load();
        opens((close) => <NotesOfDialog owner={owner.handle} onClose={close} />);
      },
    },
    also: { label: t('No…'), run: () => opens((close) => <NoNotesDialog owner={owner} onClose={close} />) },
  }),
  'tile-offer': ({ offer }) => {
    const from = t('From @{address}.', { address: offer.owner.handle });
    return {
      title: t('{name} offers you “{title}”', { name: offer.owner.name, title: sharedTitle(offer.title) }),
      sentence: offer.server.standing === 'unproven' ? `${from} ${t('{server} cannot prove that it runs an unchanged Tilee.', { server: offer.server.name })}` : from,
      action: { label: t('Look at it'), run: () => goTo('/shared', `[data-offer="${CSS.escape(offer.ref)}"]`) },
    };
  },
};
