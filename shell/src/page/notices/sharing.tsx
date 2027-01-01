// Tiles and notes that others show the person, and questions and wishes between people.

import { t } from '../../i18n/index.ts';
import { answerShownNotes } from '../../notes/index.ts';
import { kept } from '../../server/index.ts';
import { joinAnd, sharedTitle, shownTitle } from '../../tile/index.ts';
import { answerAsk, AskAnswers, askedNote, AsksDialog, buildWish, canBuild, dropPrepared, outcomeText, PreparedAskWindow, settleWish, SharedFolderDialog, StopAsksDialog } from '../../sharing/index.ts';
import { NoNotesDialog, NotesOfDialog } from '../notes.tsx';
import { goTo, onTheTile, showTile, tileTitle, type WordsOf } from './words.ts';

type Kind = 'share' | 'shares' | 'ask' | 'ask-prepared' | 'ask-ended' | 'wish' | 'built' | 'wish-in' | 'shown-notes' | 'tile-offer';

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
      run: () => opens((close) => <SharedFolderDialog owner={owner.name} tiles={tiles} name={folder ?? t('From {name}', { name: owner.name })} onClose={close} />),
    },
  }),
  // Its answers stand right here, each one press.
  ask: ({ ask, tile }, { board, opens }) => ({
    title: t('{name} asks: {text}', { name: ask.asker, text: ask.text }),
    sentence: `${onTheTile(board, tile)} ${askedNote(ask)}`,
    action: { label: t('No more questions…'), run: () => opens((close) => <StopAsksDialog ask={ask} onClose={close} />) },
    answers: ({ busy, run }) => <AskAnswers ask={ask} disabled={busy !== null} busy={busy} onAnswer={(answer) => run(() => answerAsk(ask.id, answer), `answer:${answer}`)} />,
  }),
  'ask-prepared': ({ prepared }, { opens }) => {
    const names = prepared.people.filter((person) => !person.not).map((person) => person.name);
    return {
      title: t('“{routine}” prepared a question: {text}', { routine: prepared.routine ?? '', text: prepared.text }),
      sentence: names.length > 0 ? `${t('It goes to {names}.', { names: names.join(', ') })} ${t('Nobody has been asked yet.')}` : t('None of them can be asked now.'),
      action: { label: t('Look at it'), run: () => opens((close) => <PreparedAskWindow prepared={prepared} onClose={close} />) },
      also: { label: t('No'), stays: true, run: () => dropPrepared(prepared.id) },
    };
  },
  'ask-ended': ({ ask, tile }, { board, opens }) => ({
    title: outcomeText(ask),
    sentence: onTheTile(board, tile),
    action: { label: t('See the answers'), run: () => opens((close) => <AsksDialog dataKey={ask.ref} title={tileTitle(board, tile)} onClose={close} />) },
  }),
  wish: ({ wish, tile }, { board, session }) => ({
    title: t('{name} wishes: {text}', { name: wish.with.name, text: wish.text }),
    sentence: canBuild(session) ? `${onTheTile(board, tile)} ${t('You see the new version first. The others get it when you say so.')}` : onTheTile(board, tile),
    action: canBuild(session)
      ? { label: t('Have it built'), stays: true, run: () => buildWish(wish) }
      : { label: t('It is in the tile'), stays: true, run: () => settleWish(wish.id, 'in') },
    also: { label: t('Not now'), stays: true, run: () => settleWish(wish.id, 'declined') },
  }),
  built: ({ tile }, { board }) => ({
    title: t('Give the others the new version of {tile}?', { tile: tileTitle(board, tile) }),
    sentence: t('Only you have it. The others still have the previous one.'),
    action: { label: t('Look at it'), run: () => showTile(board, tile.widget) },
  }),
  'wish-in': ({ wish, tile }, { board }) => ({
    title: t('What you wished for is in {tile}: {text}', { tile: tileTitle(board, tile), text: wish.text }),
    sentence: null,
    action: {
      label: t('Show'),
      run: () => (board.widgets[wish.ref] ? showTile(board, wish.ref) : goTo('/shared', `article.tile[data-widget="${CSS.escape(wish.ref)}"]`)),
    },
  }),
  'shown-notes': ({ owner, pages }, { opens }) => ({
    title: t('{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes', { name: owner.name, n: pages }),
    sentence: t('From what their assistant knows. You can only read it, and you can stop any time.'),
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
      sentence: offer.server.standing === 'unproven' ? `${from} ${t('{server} can’t prove that it runs an unchanged Tilee.', { server: offer.server.name })}` : from,
      action: { label: t('Look at it'), run: () => goTo('/shared', `[data-offer="${CSS.escape(offer.ref)}"]`) },
    };
  },
};
