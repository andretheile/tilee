// The page of somebody whose board is here: the board with its tiles, what is shared, the lists, the
// gallery, the first visit, and the windows that open over any of them. It is the larger half of the
// board's code and a file of its own (chunks.ts): BoardApp.tsx, which decides that a board shows at all,
// asks for it once somebody is signed in or about to be, so that the sign-in page does without it.

import { useEffect } from 'react';
import { folderByKey, folderName, lookOf, type ThemeTokens } from './shared/index.ts';
import { SignInDialog, useSignIn } from './agents/index.ts';
import { client } from './board-client.ts';
import type { ClientState } from './client.ts';
import { Backdrop } from './components/Backdrop.tsx';
import { Board } from './components/Board.tsx';
import { ConnectDialog } from './components/Connect.tsx';
import { FileReadingWindow } from './components/FileReading.tsx';
import { ListsView, SharedView } from './components/Sharing.tsx';
import { TryingLook } from './components/TryLook.tsx';
import { TodayPart, useLinesAway } from './day/index.ts';
import { firstVisit, welcome, WelcomePage } from './entry/index.ts';
import { GALLERY_ROUTE } from './gallery/index.ts';
import { LookInUse } from './look.ts';
import { useAgentsLoaded } from './page/agents.tsx';
import { today, WithDay } from './page/day.tsx';
import { WithEntry } from './page/entry.tsx';
import { GalleryView, WithGallery } from './page/gallery.tsx';
import { WithNotes } from './page/notes.tsx';
import './page/workbench.tsx';
import { useHeld } from './parts/held.ts';
import { isWaking } from './rules/workspace.ts';
import { useKept } from './server/index.ts';
import { boardSheetOf, folderOfPath, SHARED_WIDGET_ROUTE } from './sheet.ts';
import { boardTitle, shownTitle } from './tile-names.ts';
import { wall } from './wall.ts';

const SHARED_ROUTE = /^\/shared\/?$/;
const LISTS_ROUTE = /^\/lists\/?$/;

interface Props {
  path: string;
  /** The board as the page shows it, the same as `state.board`. */
  board: NonNullable<ClientState['board']>;
  tokens: ThemeTokens;
  state: ClientState;
}

export function SignedIn({ path, board, tokens, state }: Props) {
  // A tile opened over the board: its sheet, at its own address.
  const sheet = boardSheetOf(path);
  // Someone else's tile opened over Shared with me.
  const sharedWidget = sheet ? null : SHARED_WIDGET_ROUTE.exec(path);
  const sharingPage = board.mode === 'server' && (SHARED_ROUTE.test(path) || LISTS_ROUTE.test(path) || GALLERY_ROUTE.test(path) || sharedWidget);
  useEffect(() => {
    if (sharingPage) return;
    const widgetTitle = sheet ? shownTitle(board.widgets[sheet]?.manifest) ?? sheet : null;
    // A folder's page, and a tile opened over it: the folder's name after the tile's.
    const key = folderOfPath(path)?.key;
    const folder = key ? folderByKey(board.board.pinned, key) : null;
    const folderTitle = folder ? folderName(folder, (name) => shownTitle(board.widgets[name]?.manifest)) : null;
    document.title = [widgetTitle, folderTitle, boardTitle(board.board.title), board.appName].filter(Boolean).join(' · ');
  }, [board, sheet, sharingPage, path]);

  const { login } = useSignIn();
  const visiting = useHeld(welcome) !== null;
  const visit = useKept(firstVisit).value;
  useAgentsLoaded(board);

  // Every page of the board stands on the board's own background: the board, a tile's full view, the
  // welcome, the gallery, the lists and what is shared.
  const backdrop = <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} ownLook={board.theme.wears !== undefined} />;
  // /welcome shows the guided sign-in as a page of its own.
  if (board.mode === 'server' && visiting && visit) {
    return (
      <WithEntry state={state}>
        {backdrop}
        <WelcomePage visit={visit} />
      </WithEntry>
    );
  }

  // The guided sign-in shows over whatever page is open, also after a reload, but not on a wall (wall.ts).
  const signIn = !wall && board.mode === 'server' && login ? <SignInDialog key={login.agent} login={login} waking={isWaking(board.workspace)} /> : null;
  // So does a widget's connect script.
  const connect = !wall && board.mode === 'server' && state.connect ? <ConnectDialog key={state.connect.widget} connect={state.connect} client={client} /> : null;
  // And a file that a tile's own reader reads.
  const reading = !wall && board.mode === 'server' && state.fileReading ? <FileReadingWindow key={state.fileReading.n} asked={state.fileReading} client={client} state={state} /> : null;
  return (
    <WithEntry state={state}>
      <WithDay state={state}>
        <WithNotes state={state}>
          <WithGallery board={board} tokens={tokens} state={state}>
            {backdrop}
            {!wall && <TryingLook state={state} client={client} />}
            <LookInUse value={lookOf(board.theme)}>
              <Page path={path} sharedWidget={sharedWidget} board={board} tokens={tokens} state={state} />
            </LookInUse>
            {signIn}
            {connect}
            {reading}
          </WithGallery>
        </WithNotes>
      </WithDay>
    </WithEntry>
  );
}

function Page({ path, sharedWidget, board, tokens, state }: Props & { sharedWidget: RegExpExecArray | null }) {
  // Sharing exists in server mode only. Shared with me stays as it is under the sheet of a tile opened from it.
  if (board.mode === 'server') {
    if (SHARED_ROUTE.test(path) || sharedWidget) {
      const [, owner = '', name = ''] = sharedWidget ?? [];
      return <SharedView board={board} tokens={tokens} state={state} client={client} sheet={sharedWidget ? { owner, name } : null} />;
    }
    if (LISTS_ROUTE.test(path)) return <ListsView board={board} tokens={tokens} state={state} client={client} />;
    if (GALLERY_ROUTE.test(path)) return <GalleryView key="gallery" board={board} tokens={tokens} state={state} />;
  }
  // The board, also under the sheet of a tile opened from it.
  return <BoardWithToday board={board} tokens={tokens} state={state} />;
}

/** The board and Today over it, each of which knows the other only from here. */
function BoardWithToday({ board, tokens, state }: Omit<Props, 'path'>) {
  return <Board board={board} tokens={tokens} client={client} state={state} today={(at) => <TodayPart today={today} place={at} />} linesAway={useLinesAway(today)} />;
}
