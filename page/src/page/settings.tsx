// The settings window with what each area shows there. All of it loads later than the board (page/board.tsx): what a page
// needs before anybody opens the settings does not belong here.

import { AgentsPanel, InternetHint, InternetSettings, ModelSettings, ModelsHint } from '../agents/index.ts';
import { board as ownBoard, BoardHistory, shownBoard, useTitleOf, WallChoice } from '../board/index.ts';
import { ArrangeMorning, ChannelsPanel, FitsPanel, PlaybooksPanel, RoutinesPanel, thisDevice } from '../day/index.ts';
import {
  AccountsSettings,
  AddressPanel,
  AppsSettings,
  DeleteAccount,
  ExportHint,
  ExportSettings,
  LanguageChoice,
  NameSettings,
  NewAccountsSettings,
  PageAccountsPanel,
  PasskeysSettings,
  PasswordSettings,
  ServerAiSettings,
  session,
  SignInsSettings,
  SignOutPanel,
  TimezonePanel,
  useAccount,
} from '../entry/index.ts';
import { ProposalsSettings, ShareLook } from '../gallery/index.ts';
import { navigate, usePath } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { BoardResponse } from '../server/index.ts';
import { entryKey, folderName, isFolder, phoneOrder } from '../shared/index.ts';
import { settingsOfPath } from '../words/settings-place.ts';
import { DrawingChoice, LookSettings, type PaintedPlace } from '../look/index.ts';
import { LookForOthers } from '../parts/look-for-others.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { Part, SettingsWindow, type SettingsContents, type SettingsWindowProps } from '../settings/index.ts';
import { PageSettingsPanel } from '../sharing/index.ts';
import { boardTitle } from '../tile/index.ts';
import { ConnectorsSettings, DatabaseSettings, KeysSettings, MailboxSettings, ProjectsSettings, SourcesSettings, WorkspaceSettings } from '../workbench/index.ts';
import { setSleep, useWorkspace } from '../workspace/index.ts';

LookForOthers.fill(ShareLook);

/** The builder's chat on the board, with the beginning of the request in its field. */
function askBuilder(text: string): void {
  toChat.tellBuilder(text);
  navigate('/');
}

function BoardLook({ board, online, onBuilder }: { board: BoardResponse; online: boolean; onBuilder?: (text: string) => void }) {
  const titleOf = useTitleOf(board);
  const places = phoneOrder(board.board.pinned).flatMap((entry): PaintedPlace[] => {
    if (!isFolder(entry)) return [{ ...entry, ref: entry.widget, title: titleOf(entry.widget) }];
    const within = entryKey(entry);
    return [{ ...entry, ref: within, title: folderName(entry, titleOf) }, ...phoneOrder(entry.subTiles).map((tile) => ({ ...tile, ref: tile.widget, title: titleOf(tile.widget), within }))];
  });
  return <LookSettings board={board} boardName={boardTitle(board.board.title)} places={places} shares={board.mode === 'server'} online={online} onBuilder={onBuilder} />;
}

/** The board's own look, and below it what belongs to this browser and works while the board cannot be changed: how much it draws, and the wall mode. */
function Look() {
  // As the hub has it: a look that the person only tries is no choice of theirs yet.
  const board = ownBoard.use();
  const { onHub, noBuilder } = session.use();
  const online = canReach(useWorkspace()) || onHub;
  return (
    <div className="settings-body">
      {board && <BoardLook board={board} online={online} onBuilder={noBuilder ? undefined : askBuilder} />}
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

/** The person's AIs, what they run with, and where. */
function YourAi({ leaving, onFirstSteps }: { leaving: boolean; onFirstSteps: () => void }) {
  const { onHub, noBuilder } = session.use();
  return (
    <div className="settings-parts">
      <AgentsPanel workspace={useWorkspace()} noWorkspace={onHub} onSleep={setSleep} onFirstSteps={onFirstSteps} />
      <Part of="models" hint={<ModelsHint />}>
        <ModelSettings noBuilder={noBuilder} />
      </Part>
      <Part of="internet" hint={<InternetHint noBuilder={noBuilder} />}>
        <InternetSettings />
      </Part>
      <Part of="workspace">
        <WorkspaceSettings leaving={leaving} />
      </Part>
    </div>
  );
}

/** What the assistant keeps to: the rules that the person told it, and the instructions that came with their tiles. */
function Rules() {
  return (
    <div className="settings-parts">
      <Part of="fits">
        <FitsPanel />
      </Part>
      <Part of="playbooks">
        <PlaybooksPanel />
      </Part>
    </div>
  );
}

function YourAccount() {
  const me = useAccount();
  return (
    <div className="settings-parts">
      <Part of="name">
        <NameSettings />
      </Part>
      <Part of="language">
        <LanguageChoice />
      </Part>
      <Part of="timezone">
        <TimezonePanel />
      </Part>
      <Part of="download" hint={<ExportHint />}>
        <ExportSettings />
      </Part>
      <Part of="sign-out">
        <SignOutPanel />
      </Part>
      <Part of="delete-account">{me && <DeleteAccount me={me} />}</Part>
    </div>
  );
}

function SigningIn() {
  const asked = settingsOfPath(usePath())?.at;
  return (
    <div className="settings-parts">
      <Part of="address">
        <AddressPanel adding={asked === 'address'} />
      </Part>
      <Part of="password">
        <PasswordSettings deviceOf={thisDevice} />
      </Part>
      <Part of="passkeys">
        <PasskeysSettings />
      </Part>
      <Part of="sign-ins">
        <SignInsSettings />
      </Part>
    </div>
  );
}

const CONTENTS: SettingsContents = {
  look: Look,
  history: History,
  agents: ({ focus, onFirstSteps }) => <YourAi leaving={focus === 'leave-workspace'} onFirstSteps={onFirstSteps} />,
  routines: ({ onTitle }) => (
    <RoutinesPanel onTitle={onTitle}>
      <Part of="arrange">
        <ArrangeMorning />
      </Part>
    </RoutinesPanel>
  ),
  rules: Rules,
  channels: ChannelsPanel,
  secrets: KeysSettings,
  mailbox: MailboxSettings,
  database: DatabaseSettings,
  page: () => <PageSettingsPanel picture={shownBoard.use()?.theme.background.kind === 'image'} />,
  account: YourAccount,
  'signing-in': SigningIn,
  projects: ({ focus }) => <ProjectsSettings project={focus !== null && typeof focus === 'object' ? focus.project : null} />,
  sources: SourcesSettings,
  connectors: ConnectorsSettings,
  apps: AppsSettings,
  'page-accounts': PageAccountsPanel,
  'server-ai': ServerAiSettings,
  accounts: AccountsSettings,
  'new-accounts': NewAccountsSettings,
  proposals: ProposalsSettings,
};

/** What no setting was found for, for the assistant: in its input, for the person to send. */
function askAssistant(text: string): void {
  toChat.askAssistant(t('Where do I change this on my board: {text}', { text }));
  navigate('/');
}

export function Settings(props: Omit<SettingsWindowProps, 'contents' | 'onAsk'>) {
  return <SettingsWindow {...props} contents={CONTENTS} onAsk={session.use().onHub ? null : askAssistant} />;
}
