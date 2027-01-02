// The board with everything of the other areas that stands on it or opens over it: Today, what sharing gives the tiles and
// the folders, and the settings window.

import { aboutSharing, Board, putOnBoard, ShareFolder, ShareLikeFolder, showTile } from '../board/index.ts';
import { chunk } from '../chunks.ts';
import { TodayPart, useLinesAway } from '../day/index.ts';
import { opensChat, PasskeyNotice, showFirstSteps } from '../entry/index.ts';
import { useChunk, usePath, useSoon } from '../parts/hooks.ts';
import { closeSettings, openSettings, settingsFocus } from '../parts/settings-window.ts';
import { toBoard } from '../parts/to-board.ts';
import { settingsOfPath } from '../words/settings-place.ts';
import type { BoardResponse } from '../server/index.ts';
import { SettingsFrame, SettingsWaits, type SettingsWindowProps } from '../settings/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { FolderShareDialog, ShareDialogs, sharedUnlikeFolder, ShareLikeFolderDialog } from '../sharing/index.ts';
import { loadHistory } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import { today } from './day.tsx';
import { connection } from './session.ts';

ShareFolder.fill(FolderShareDialog);
ShareLikeFolder.fill(({ tile, name, ...asked }) => <ShareLikeFolderDialog widget={tile} folderName={name} {...asked} />);
aboutSharing.fill({ unlikeFolder: sharedUnlikeFolder });

toBoard.fill({ showTile, putOnBoard });

const loadSettings = chunk(() => import('./settings.tsx'));

/** The settings window; its frame alone until the rest is there. */
export function Settings(props: Omit<SettingsWindowProps, 'contents' | 'frame' | 'onAsk'>) {
  const { part, failed, retry } = useChunk(loadSettings);
  return (
    <SettingsFrame onClose={props.onClose}>
      {(frame) => (part ? <part.Settings {...props} frame={frame} /> : <SettingsWaits frame={frame} failed={failed} onRetry={retry} onClose={props.onClose} />)}
    </SettingsFrame>
  );
}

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
  // There for the first press. A wall has no menu that leads to the settings.
  useSoon(loadSettings, server && !wall);
  useSoon(loadHistory, server && !wall);
  return (
    <Board board={board} tokens={tokens} connection={connection} today={(at) => <TodayPart today={today} place={at} />} linesAway={linesAway} opensChat={opensChat} covered={settings !== null}>
      <ShareDialogs onPageSettings={server && board.pages === true ? () => openSettings('page') : undefined} />
      {settings && (
        <Settings
          board={board}
          asked={settings.at}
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
