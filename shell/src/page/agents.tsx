// Puts the person's AIs where the page shows them: their entries in the settings.

import { useEffect } from 'react';
import { agents, AgentSettings, AgentsPanel } from '../agents/index.ts';
import { settingsSections } from '../settings/index.ts';
import { session } from '../entry/index.ts';
import type { BoardResponse } from '../server/index.ts';
import { setSleep, useWorkspace } from '../workspace/index.ts';

settingsSections.add({
  entry: 'agents',
  Content: ({ onOpen, onFirstSteps }) => {
    const workspace = useWorkspace();
    const { onHub } = session.use();
    return (
      <AgentsPanel
        workspace={workspace}
        noWorkspace={onHub}
        onSleep={setSleep}
        onModels={() => onOpen('agent')}
        onFirstSteps={onFirstSteps}
      />
    );
  },
});

settingsSections.add({
  entry: 'agent',
  Content: ({ focus }) => <AgentSettings noBuilder={session.use().noBuilder} atInternet={focus === 'internet'} />,
});

/** The page has the AIs from its first board on. Where the hub did not give them, the next board tries again. */
export function useAgentsLoaded(board: BoardResponse): void {
  useEffect(() => {
    if (board.mode === 'server' && !agents.get().value) void agents.load();
  }, [board]);
}
