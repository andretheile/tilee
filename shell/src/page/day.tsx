// Puts the day where the page shows it: Today over the board, its cards under the answers in the chat, and its entries in
// the settings. It also gives the day what other areas know.

import { useEffect, useMemo, type ReactNode } from 'react';
import { agents, chooseAgent, models } from '../agents/index.ts';
import { client } from '../board-client.ts';
import { underAnswer } from '../chat/index.ts';
import { givenOf } from '../components/OtherServers.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import { audienceSentence } from '../components/Tile.tsx';
import { ArrangeMorning, FitCards, fits, FitsPanel, RoutineCards, routines, RoutinesPanel, SurroundingsProvider, Today, type Surroundings } from '../day/index.ts';
import { useLanguage } from '../i18n/index.ts';
import { toChat } from '../parts/to-chat.ts';
import { useKept } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { shownTitle } from '../tile-names.ts';

type State = ReturnType<typeof client.getState>;

export const today = new Today({
  get: () => client.getState().board,
  show: (board) => client.showBoard(board),
  refresh: () => client.refreshBoard(),
});

underAnswer.add({ at: 'routines', load: () => void routines.load(), OfRun: RoutineCards });
underAnswer.add({ at: 'rules', load: () => void fits.load(), OfRun: FitCards });

settingsSections.add({ entry: 'arrange', Content: ({ onOpen }) => <ArrangeMorning onRoutines={() => onOpen('routines')} /> });
settingsSections.add({ entry: 'routines', Content: RoutinesPanel });
settingsSections.add({ entry: 'fits', Content: FitsPanel });

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'chooseAgent' | 'askAssistant' | 'loadAgents' | 'loadLevel' | 'loadChannels'> = {
  chooseAgent,
  askAssistant: (text) => toChat.askAssistant(text),
  // A board on the hub has no agents, and one without accounts no channels.
  loadAgents: () => void (client.getState().workspaceMode !== 'hub' && agents.load()),
  loadLevel: () => void models.load(),
  loadChannels: () => void (client.getState().board?.mode === 'server' && client.loadChannels()),
};

function useAround(state: State): Surroundings {
  const { board, workspaceMode, channels, shares, otherServers } = state;
  const { value: ais } = useKept(agents);
  const level = useKept(models).value?.internet.routine ?? null;
  // A tile's title is in the page's language.
  const language = useLanguage();
  return useMemo(
    () => ({
      ...DOES,
      appName: board?.appName ?? '',
      onHub: workspaceMode === 'hub',
      workspace: board?.workspace ?? null,
      agents: ais,
      level,
      channels,
      tiles: Object.entries(board?.widgets ?? {})
        .filter(([name]) => !parseWidgetRef(name))
        .map(([name, info]) => ({ name, title: shownTitle(info.manifest) }))
        .sort((a, b) => a.title.localeCompare(b.title)),
      audienceOf: (tile) => audienceSentence(shares?.widgets[tile], givenOf({ otherServers }, tile)),
    }),
    [board, workspaceMode, ais, level, channels, shares, otherServers, language],
  );
}

/** Everything of a signed-in person's page, with the day in it. */
export function WithDay({ state, children }: { state: State; children: ReactNode }) {
  useEffect(() => {
    today.start();
    return () => today.stop();
  }, []);
  return <SurroundingsProvider value={useAround(state)}>{children}</SurroundingsProvider>;
}
