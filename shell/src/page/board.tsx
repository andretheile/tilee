// The board with everything of the other areas that stands on it or opens over it: Today, what sharing gives the tiles and
// the folders, and the settings window.

import { aboutSharing, Board, BoardHistory, putOnBoard, ShareFolder, ShareLikeFolder, shownBoard, showTile } from '../board/index.ts';
import { settingsSections, SettingsWindow } from '../settings/index.ts';
import { TodayPart, useLinesAway } from '../day/index.ts';
import { opensChat, PasskeyNotice, showFirstSteps, useAccount } from '../entry/index.ts';
import { usePath } from '../hooks.ts';
import { closeSettings, openSettings, settingsFocus } from '../parts/settings-window.ts';
import { toBoard } from '../parts/to-board.ts';
import { settingsOfPath } from '../settings-place.ts';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { FolderShareDialog, ShareDialogs, sharedUnlikeFolder, ShareLikeFolderDialog } from '../sharing/index.ts';
import { wall } from '../wall.ts';
import { today } from './day.tsx';
import { connection } from './session.ts';

ShareFolder.fill(FolderShareDialog);
ShareLikeFolder.fill(({ tile, name, ...asked }) => <ShareLikeFolderDialog widget={tile} folderName={name} {...asked} />);
aboutSharing.fill({ unlikeFolder: sharedUnlikeFolder });

settingsSections.add({
  entry: 'history',
  Content: () => {
    const board = shownBoard.use();
    const me = useAccount();
    return (
      <div className="settings-body">
        <BoardHistory board={board} onHub={me?.workspaceMode === 'hub'} actor={me?.actor ?? null} />
      </div>
    );
  },
});

toBoard.fill({ showTile, putOnBoard });

interface Props {
  board: BoardResponse;
  tokens: ThemeTokens;
}

export function BoardPage({ board, tokens }: Props) {
  const server = board.mode === 'server';
  // The settings window is open while the address is `/settings` or one of its entries'.
  const path = usePath();
  const settings = server ? settingsOfPath(path) : null;
  const focus = settingsFocus.use();
  const linesAway = useLinesAway(today);
  return (
    <Board board={board} tokens={tokens} connection={connection.use()} today={(at) => <TodayPart today={today} place={at} />} linesAway={linesAway} opensChat={opensChat} covered={settings !== null}>
      <ShareDialogs onPageSettings={server && board.pages === true ? () => openSettings('page') : undefined} />
      {settings && (
        <SettingsWindow
          board={board}
          asked={settings.entry}
          focus={focus}
          onChoose={openSettings}
          onClose={closeSettings}
          onFirstSteps={() => showFirstSteps('ai')}
        />
      )}
      {/* After a sign-in with the password, the passkeys that no longer sign in here. */}
      {!wall && server && !settings && <PasskeyNotice onSettings={() => openSettings('passkeys')} />}
    </Board>
  );
}
