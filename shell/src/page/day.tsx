// Puts the day where the page shows it: Today over the board, the bell in the bar, its cards under the answers in the
// chat, and its entries in the settings. It also gives the day what other areas know.

import { useEffect, useMemo, type ReactNode } from 'react';
import { agents, chooseAgent, models } from '../agents/index.ts';
import { client } from '../board-client.ts';
import { underAnswer, underMessage } from '../components/Chat.tsx';
import { inBar } from '../components/Chrome.tsx';
import { givenOf } from '../components/OtherServers.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import { audienceSentence } from '../components/Tile.tsx';
import {
  ArrangeMorning,
  ChannelsPanel,
  FitCards,
  fits,
  FitsPanel,
  forgetThisDevice,
  keepNotices,
  PlaybooksChanged,
  PlaybooksPanel,
  RoutineCards,
  routines,
  RoutinesPanel,
  SurroundingsProvider,
  Today,
  type Surroundings,
} from '../day/index.ts';
import { useLanguage } from '../i18n/index.ts';
import { useKept, whenLeaving } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { shownTitle } from '../tile-names.ts';
import { Bell } from './notices/Bell.tsx';

type State = ReturnType<typeof client.getState>;

export const today = new Today({
  get: () => client.getState().board,
  show: (board) => client.showBoard(board),
  refresh: () => client.refreshBoard(),
});

underAnswer.add({ load: () => void routines.load(), Card: RoutineCards });
underAnswer.add({ load: () => void fits.load(), Card: FitCards });
underMessage.add(({ message: { playbooks }, titleOf }) => playbooks && playbooks.length > 0 && <PlaybooksChanged names={playbooks} titleOf={titleOf} />);

inBar.add(Bell);

settingsSections.add({ entry: 'arrange', Content: ({ onOpen }) => <ArrangeMorning onRoutines={() => onOpen('routines')} /> });
settingsSections.add({ entry: 'channels', Content: ChannelsPanel });
settingsSections.add({ entry: 'playbooks', Content: PlaybooksPanel });
settingsSections.add({ entry: 'routines', Content: RoutinesPanel });
settingsSections.add({ entry: 'fits', Content: FitsPanel });

// While the session still may say so: a browser that is no longer signed in gets nothing more on its lock screen.
whenLeaving(() => {
  const { board, me } = client.getState();
  return forgetThisDevice([board?.user, me?.handle].filter((account) => account !== undefined));
});

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'chooseAgent' | 'askAssistant' | 'loadAgents' | 'loadLevel'> = {
  chooseAgent,
  askAssistant: (text) => client.askAssistant(text),
  // A board on the hub has no agents.
  loadAgents: () => void (client.getState().workspaceMode !== 'hub' && agents.load()),
  loadLevel: () => void models.load(),
};

const accountOf = (board: State['board']): string | null => (board?.mode === 'server' ? board.user : null);

function useAround(state: State): Surroundings {
  const { board, workspaceMode, shares, otherServers } = state;
  const { value: ais } = useKept(agents);
  const level = useKept(models).value?.internet.routine ?? null;
  // A tile's title is in the page's language.
  const language = useLanguage();
  return useMemo(
    () => ({
      ...DOES,
      appName: board?.appName ?? '',
      account: accountOf(board),
      onHub: workspaceMode === 'hub',
      workspace: board?.workspace ?? null,
      agents: ais,
      level,
      tiles: Object.entries(board?.widgets ?? {})
        .filter(([name]) => !parseWidgetRef(name))
        .map(([name, info]) => ({ name, title: shownTitle(info.manifest) }))
        .sort((a, b) => a.title.localeCompare(b.title)),
      audienceOf: (tile) => audienceSentence(shares?.widgets[tile], givenOf({ otherServers }, tile)),
    }),
    [board, workspaceMode, ais, level, shares, otherServers, language],
  );
}

/** Everything of a signed-in person's page, with the day in it. */
export function WithDay({ state, children }: { state: State; children: ReactNode }) {
  useEffect(() => {
    today.start();
    return () => today.stop();
  }, []);
  const account = accountOf(state.board);
  useEffect(() => (account === null ? undefined : keepNotices()), [account]);
  return <SurroundingsProvider value={useAround(state)}>{children}</SurroundingsProvider>;
}
