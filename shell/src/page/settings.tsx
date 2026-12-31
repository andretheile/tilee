// The settings window with what each area shows there. All of it loads later than the board (page/board.tsx): what a page
// needs before anybody opens the settings does not belong here.

import { AgentSettings, AgentsPanel } from '../agents/index.ts';
import { board as ownBoard, BoardHistory, shownBoard, WallChoice } from '../board/index.ts';
import { ArrangeMorning, ChannelsPanel, FitsPanel, PlaybooksPanel, RoutinesPanel } from '../day/index.ts';
import {
  AccountEntry,
  AccountsSettings,
  AddressPanel,
  AppsSettings,
  LanguageChoice,
  NewAccountsSettings,
  PageAccountsPanel,
  PasskeysSettings,
  ServerAiSettings,
  session,
  SignInsSettings,
  SignOutPanel,
  TimezonePanel,
  useAccount,
} from '../entry/index.ts';
import { ProposalsSettings, ShareLook } from '../gallery/index.ts';
import { navigate } from '../parts/hooks.ts';
import { DrawingChoice, LookSettings } from '../look/index.ts';
import { LookForOthers } from '../parts/look-for-others.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { SettingsWindow, type SettingsContents, type SettingsWindowProps } from '../settings/index.ts';
import { PageSettingsPanel, PeopleSettings } from '../sharing/index.ts';
import { boardTitle } from '../tile/index.ts';
import { ConnectorsSettings, DatabaseSettings, KeysSettings, MailboxSettings, ProjectsSettings, SourcesSettings, WorkspaceSettings } from '../workbench/index.ts';
import { setSleep, useWorkspace } from '../workspace/index.ts';

LookForOthers.fill(ShareLook);

/** The builder's chat on the board, with the beginning of the request in its field. */
function askBuilder(text: string): void {
  toChat.tellBuilder(text);
  navigate('/');
}

/** The board's own look, and below it what belongs to this browser and works while the board cannot be changed: how much it draws, and the wall mode. */
function Look() {
  // As the hub has it: a look that the person only tries is no choice of theirs yet.
  const board = ownBoard.use();
  const { onHub, noBuilder } = session.use();
  const online = canReach(useWorkspace()) || onHub;
  return (
    <div className="settings-body">
      {board && <LookSettings board={board} boardName={boardTitle(board.board.title)} shares={board.mode === 'server'} online={online} onBuilder={noBuilder ? undefined : askBuilder} />}
      <DrawingChoice />
      <WallChoice />
    </div>
  );
}

function History() {
  const me = useAccount();
  return (
    <div className="settings-body">
      <BoardHistory board={shownBoard.use()} onHub={me?.workspaceMode === 'hub'} actor={me?.actor ?? null} />
    </div>
  );
}

const CONTENTS: SettingsContents = {
  look: Look,
  arrange: ({ onOpen }) => <ArrangeMorning onRoutines={() => onOpen('routines')} />,
  history: History,
  agents: ({ onOpen, onFirstSteps }) => (
    <AgentsPanel workspace={useWorkspace()} noWorkspace={session.use().onHub} onSleep={setSleep} onModels={() => onOpen('agent')} onFirstSteps={onFirstSteps} />
  ),
  agent: ({ focus }) => <AgentSettings noBuilder={session.use().noBuilder} atInternet={focus === 'internet'} />,
  routines: RoutinesPanel,
  fits: FitsPanel,
  channels: ChannelsPanel,
  playbooks: PlaybooksPanel,
  secrets: KeysSettings,
  mailbox: MailboxSettings,
  database: DatabaseSettings,
  projects: ({ focus }) => <ProjectsSettings project={focus !== null && typeof focus === 'object' ? focus.project : null} />,
  sources: SourcesSettings,
  workspace: ({ focus }) => <WorkspaceSettings leaving={focus === 'leave-workspace'} />,
  connectors: ConnectorsSettings,
  page: () => <PageSettingsPanel picture={shownBoard.use()?.theme.background.kind === 'image'} />,
  people: PeopleSettings,
  language: LanguageChoice,
  address: AddressPanel,
  timezone: TimezonePanel,
  passkeys: PasskeysSettings,
  'sign-ins': SignInsSettings,
  account: AccountEntry,
  'sign-out': SignOutPanel,
  apps: AppsSettings,
  'page-accounts': PageAccountsPanel,
  'server-ai': ServerAiSettings,
  accounts: AccountsSettings,
  'new-accounts': NewAccountsSettings,
  proposals: ProposalsSettings,
};

export const Settings = (props: Omit<SettingsWindowProps, 'contents'>) => <SettingsWindow {...props} contents={CONTENTS} />;
