// Puts the person's AIs where the page shows them: their entries in the settings, and /welcome, which says that one is
// connected.

import { useEffect, useSyncExternalStore } from 'react';
import { agents, AgentSettings, AgentsPanel, whenConnected } from '../agents/index.ts';
import { client } from '../board-client.ts';
import { settingsSections } from '../components/settings-entries.ts';
import type { BoardResponse } from '../shared/index.ts';

whenConnected((agent) => client.aiConnected(agent));

settingsSections.add({
  entry: 'agents',
  Content: ({ onOpen, onFirstSteps }) => {
    const { board, workspaceMode } = useSyncExternalStore(client.subscribe, client.getState);
    return (
      <AgentsPanel
        workspace={board?.workspace ?? null}
        noWorkspace={workspaceMode === 'hub'}
        onSleep={(on) => client.setSleep(on)}
        onModels={() => onOpen('agent')}
        onFirstSteps={onFirstSteps}
      />
    );
  },
});

settingsSections.add({
  entry: 'agent',
  Content: ({ focus }) => <AgentSettings noBuilder={useSyncExternalStore(client.subscribe, client.getState).noBuilder} atInternet={focus === 'internet'} />,
});

/** The page has the AIs from its first board on. Where the hub did not give them, the next board tries again. */
export function useAgentsLoaded(board: BoardResponse): void {
  useEffect(() => {
    if (board.mode === 'server' && !agents.get().value) void agents.load();
  }, [board]);
}
