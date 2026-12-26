// The board with everything of the other areas that stands on it or opens over it: Today, what sharing gives the tiles and
// the folders, and the settings window.

import { client, useShownState } from '../board-client.ts';
import { aboutSharing, Board, BoardHistory, ShareFolder, ShareLikeFolder } from '../board/index.ts';
import { PasskeyNotice } from '../components/Passkeys.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import { SettingsWindow } from '../components/SettingsWindow.tsx';
import { TodayPart, useLinesAway } from '../day/index.ts';
import { usePath } from '../hooks.ts';
import { closeSettings, openSettings, settingsFocus } from '../parts/settings-window.ts';
import { settingsOfPath } from '../settings-place.ts';
import type { BoardResponse, ThemeTokens } from '../shared/index.ts';
import { FolderShareDialog, sharedUnlikeFolder, ShareLikeFolderDialog, useSharing } from '../sharing/index.ts';
import { wall } from '../wall.ts';
import { today } from './day.tsx';

ShareFolder.fill(FolderShareDialog);
ShareLikeFolder.fill(({ tile, name, ...asked }) => <ShareLikeFolderDialog widget={tile} folderName={name} {...asked} />);
aboutSharing.fill({ unlikeFolder: sharedUnlikeFolder });

settingsSections.add({
  entry: 'history',
  Content: () => {
    const { board, workspaceMode, actor } = useShownState();
    return (
      <div className="settings-body">
        <BoardHistory board={board} onHub={workspaceMode === 'hub'} actor={actor} />
      </div>
    );
  },
});

interface Props {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ReturnType<typeof client.getState>;
}

export function BoardPage({ board, tokens, state }: Props) {
  const server = board.mode === 'server';
  // The settings window is open while the address is `/settings` or one of its entries'.
  const path = usePath();
  const settings = server ? settingsOfPath(path) : null;
  const focus = settingsFocus.use();
  const sharing = useSharing(tokens, server && board.pages === true ? () => openSettings('page') : undefined);
  const linesAway = useLinesAway(today);
  return (
    <Board board={board} tokens={tokens} client={client} state={state} today={(at) => <TodayPart today={today} place={at} />} linesAway={linesAway} sharingOf={sharing.tileProps} covered={settings !== null}>
      {sharing.dialog}
      {settings && (
        <SettingsWindow
          state={state}
          client={client}
          user={board.user ?? ''}
          asked={settings.entry}
          focus={focus}
          onChoose={openSettings}
          onClose={closeSettings}
          onFirstSteps={() => client.showFirstSteps('ai')}
        />
      )}
      {/* After a sign-in with the password, the passkeys that no longer sign in here. */}
      {!wall && server && state.passkeyNotice && !settings && (
        <PasskeyNotice
          passkeys={state.passkeyNotice}
          address={state.passkeys?.address ?? ''}
          onClose={() => client.closePasskeyNotice()}
          onSettings={() => {
            client.closePasskeyNotice();
            openSettings('passkeys');
          }}
        />
      )}
    </Board>
  );
}
