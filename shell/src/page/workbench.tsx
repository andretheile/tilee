// Puts the workbench where the page shows it: on the person's own tiles, under the answers in the chat, in the settings, in
// the gallery, and over any page while a tile connects a service.

import { useEffect } from 'react';
import { board } from '../board/index.ts';
import { underAnswer } from '../chat/index.ts';
import type { BoardResponse } from '../server/index.ts';
import { settingsSections } from '../settings/index.ts';
import { ownCards } from '../gallery/index.ts';
import { tileOffers } from '../tile/index.ts';
import { wall } from '../wall.ts';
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
  useOnTile,
  WorkspaceSettings,
} from '../workbench/index.ts';

tileOffers.add(useOnTile);
ownCards.add({ key: 'script', ...scriptCard });

// What the builder asks to start stands there while it still works, too.
underAnswer.add({ at: 'jobs', OfRun: JobRequestCards, atOnce: true });
underAnswer.add({ at: 'project-settings', load: () => void (board.get()?.mode === 'server' && loadProjects()), OfRun: SettingProposalsOf });
underAnswer.add({ at: 'keys', OfAnswer: AskedKeys });

settingsSections.add({ entry: 'secrets', Content: KeysSettings });
settingsSections.add({ entry: 'mailbox', Content: MailboxSettings });
settingsSections.add({ entry: 'database', Content: DatabaseSettings });
settingsSections.add({ entry: 'projects', Content: ({ focus }) => <ProjectsSettings project={focus !== null && typeof focus === 'object' ? focus.project : null} /> });
settingsSections.add({ entry: 'sources', Content: SourcesSettings });
settingsSections.add({ entry: 'workspace', Content: ({ focus }) => <WorkspaceSettings leaving={focus === 'leave-workspace'} /> });
settingsSections.add({ entry: 'connectors', Content: ConnectorsSettings });

/** What a signed-in person's page has of it from the start, and the window of a script that connects a tile's service, which shows over any page. */
export function Workbench({ board }: { board: BoardResponse }) {
  const server = board.mode === 'server';
  // A script that is under way shows its dialog again after a reload.
  useEffect(() => {
    if (server) void lookForConnect();
  }, [server]);
  // Every page has the jobs: a tile shows its own, and the notices name them. Tried again with each board until they are there.
  useEffect(() => {
    if (server && jobs.get().value === null) void jobs.load();
  }, [server, board]);
  return !wall && server && <ConnectScript />;
}
