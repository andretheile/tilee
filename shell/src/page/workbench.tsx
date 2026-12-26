// Puts the workbench where the page shows it: on the person's own tiles, under the answers in the chat, in the settings, in
// the gallery, and over any page while a tile connects a service. It also gives the workbench what other areas know.

import { useEffect, useMemo, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { underAnswer } from '../chat/index.ts';
import { settingsSections } from '../components/settings-entries.ts';
import { usePasswordAgain } from '../components/SignIns.tsx';
import { tileOffers } from '../components/Tile.tsx';
import { ownCards } from '../gallery/index.ts';
import { offersOwnWorkspace } from '../settings-place.ts';
import {
  AskedKeys,
  ConnectorsSettings,
  ConnectScript,
  DatabaseSettings,
  JobRequestCards,
  jobs,
  KeysSettings,
  loadProjects,
  lookForConnect,
  MailboxSettings,
  ProjectsSettings,
  scriptCard,
  SettingProposalsOf,
  SourcesSettings,
  SurroundingsProvider,
  useOnTile,
  WorkspaceSettings,
  type Surroundings,
} from '../workbench/index.ts';

type State = ReturnType<typeof client.getState>;

const onServer = () => client.getState().board?.mode === 'server';

tileOffers.add(useOnTile);
ownCards.add({ key: 'script', ...scriptCard });

// What the builder asks to start stands there while it still works, too.
underAnswer.add({ at: 'jobs', OfRun: JobRequestCards, atOnce: true });
underAnswer.add({ at: 'project-settings', load: () => void (onServer() && loadProjects()), OfRun: SettingProposalsOf });
underAnswer.add({ at: 'keys', OfAnswer: AskedKeys });

settingsSections.add({ entry: 'secrets', Content: KeysSettings });
settingsSections.add({ entry: 'mailbox', Content: MailboxSettings });
settingsSections.add({ entry: 'database', Content: DatabaseSettings });
settingsSections.add({ entry: 'projects', Content: ({ focus }) => <ProjectsSettings project={focus !== null && typeof focus === 'object' ? focus.project : null} /> });
settingsSections.add({ entry: 'sources', Content: SourcesSettings });
settingsSections.add({ entry: 'workspace', Content: ({ focus }) => <WorkspaceSettings leaving={focus === 'leave-workspace'} /> });
settingsSections.add({ entry: 'connectors', Content: ConnectorsSettings });

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'untilThere' | 'runOnServer' | 'refreshBoard' | 'showTile' | 'usePasswordAgain'> = {
  untilThere: () => client.untilThere(),
  runOnServer: () => client.requestManagedWorkspace(),
  refreshBoard: () => client.refreshBoard(),
  showTile: (tile) => client.showTile(tile),
  usePasswordAgain: (back, remember) => usePasswordAgain(client, back, remember),
};

function useAround(state: State): Surroundings {
  const { board, workspaceMode, actor, noBuilder } = state;
  const offersOwn = offersOwnWorkspace(state);
  return useMemo(
    () => ({
      ...DOES,
      handle: board?.user ?? '',
      onHub: workspaceMode === 'hub',
      acting: actor !== null,
      noBuilder,
      offersOwn,
      workspace: board?.workspace ?? null,
      widgets: board?.widgets ?? {},
    }),
    [board, workspaceMode, actor, noBuilder, offersOwn],
  );
}

/** Everything of a signed-in person's page, with the workbench in it. */
export function WithWorkbench({ state, children }: { state: State; children: ReactNode }) {
  const { board } = state;
  const server = board?.mode === 'server';
  // A script that is under way shows its dialog again after a reload.
  useEffect(() => {
    if (server) void lookForConnect();
  }, [server]);
  // Every page has the jobs: a tile shows its own, and the notices name them. Tried again with each board until they are there.
  useEffect(() => {
    if (server && jobs.get().value === null) void jobs.load();
  }, [server, board]);
  return <SurroundingsProvider value={useAround(state)}>{children}</SurroundingsProvider>;
}

export { ConnectScript };
