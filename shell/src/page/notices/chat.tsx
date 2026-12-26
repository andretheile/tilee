// What a run of the assistant or the builder proposes, and the sign-in of the person's AI.

import { signIn, startLogin } from '../../agents/index.ts';
import { client } from '../../board-client.ts';
import { proposedLine, ProposedAnswers, ProposedLook, ProposedThings } from '../../components/Proposed.tsx';
import { askedLabel } from '../../parts/asked-settings.ts';
import { toChat } from '../../parts/to-chat.ts';
import { navigate } from '../../hooks.ts';
import { formatDate, t } from '../../i18n/index.ts';
import { AGENT_SERVICES } from '../../shared/index.ts';
import { joinAnd } from '../../tile-names.ts';
import { tileTitle, type WordsOf } from './words.ts';

export const chatNotices: WordsOf<'settings-proposal' | 'proposed-data' | 'signin'> = {
  'settings-proposal': (notice) => ({
    title: t('A change of your settings waits for your yes'),
    sentence: joinAnd(notice.settings.map(askedLabel)),
    action: {
      label: t('Look at it'),
      run: () => {
        navigate('/');
        void toChat.showAnswerOf(notice.conversation, notice.run);
      },
    },
  }),
  // What it does and its answers stand right here.
  'proposed-data': (notice, { board, state, opens }) => {
    // As it stands by now, where the page has heard since.
    const made = state.proposed?.proposed.find((one) => one.id === notice.proposed.id) ?? notice.proposed;
    const title = tileTitle(board, notice.tile);
    return {
      title: t('A change of {tile} waits for your yes', { tile: title }),
      sentence: proposedLine(made),
      isWhole: true,
      action: null,
      answers: ({ leave }) => (
        <div className="notice-proposed" data-proposed={made.id} data-stands={made.state}>
          <ProposedThings made={made} />
          <ProposedAnswers
            made={made}
            title={title}
            client={client}
            onLook={() => opens((close) => <ProposedLook id={made.id} client={client} onClose={close} />)}
            // The chat opens on the request to read it again: on the board, where the chat is.
            onDone={(what) => what === 'again' && (leave(), navigate('/'))}
          />
        </div>
      ),
    };
  },
  signin: (notice) => {
    const agent = AGENT_SERVICES[notice.agent];
    return {
      title: notice.ended ? t('Your sign-in to {agent} has ended', { agent }) : t('Your sign-in to {agent} ends soon', { agent }),
      sentence: notice.ended
        ? t('Sign in again to use the chat.')
        : t('Sign in again before {date}, so that the chat keeps working.', { date: formatDate(notice.expiresAt, { day: 'numeric', month: 'long' }) }),
      action: { label: t('Sign in again'), disabled: signIn.get().login !== null, run: () => startLogin(notice.agent) },
    };
  },
};
