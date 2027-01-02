// The page of somebody whose board is here: the board with its tiles, what is shared, the lists, the
// gallery, the first visit, and the windows that open over any of them. It is the larger half of the
// board's code and a file of its own (chunks.ts): BoardApp.tsx, which decides that a board shows at all,
// asks for it once somebody is signed in or about to be, so that the sign-in page does without it.

import { useEffect } from 'react';
import { folderByKey, folderName, lookOf, type ThemeTokens } from '../shared/index.ts';
import { SignInDialog, useSignIn } from '../agents/index.ts';
import { boardTitle, FileReadingWindow, shownTitle } from '../tile/index.ts';
import { BoardBackdrop, LookInUse, OwnCss, TryingLook } from '../look/index.ts';
import { firstVisit, welcome, WelcomePage } from '../entry/index.ts';
import { GALLERY_ROUTE } from '../gallery/index.ts';
import { useAgentsLoaded } from './agents.ts';
import { BoardPage } from './board.tsx';
import './chat.tsx';
import { WithDay } from './day.tsx';
import { WithEntry } from './entry.tsx';
import { GalleryView, WithGallery } from './gallery.tsx';
import { WithNotes } from './notes.tsx';
import { useProposals } from './tile.ts';
import { WithSharing } from './sharing.tsx';
import { ListsView, SharedView } from './SharingPages.tsx';
import { Workbench } from './workbench.tsx';
import { useHeld } from '../parts/held.ts';
import { isWaking } from '../rules/workspace.ts';
import { useKept, type BoardResponse } from '../server/index.ts';
import { boardSheetOf, folderOfPath, SHARED_WIDGET_ROUTE } from '../parts/sheet.ts';
import { wall } from '../parts/wall.ts';

/** What is left of it on a server without boards. */
export { ChatSettings } from './ChatSettings.tsx';

const SHARED_ROUTE = /^\/shared\/?$/;
const LISTS_ROUTE = /^\/lists\/?$/;

interface Props {
  path: string;
  /** The board as the page shows it. */
  board: BoardResponse;
  tokens: ThemeTokens;
}

export function SignedIn({ path, board, tokens }: Props) {
  useProposals(board.mode === 'server' ? board.user : null);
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
  const backdrop = <BoardBackdrop theme={board.theme} tokens={tokens} />;
  // /welcome shows the guided sign-in as a page of its own.
  if (board.mode === 'server' && visiting && visit) {
    return (
      <WithEntry board={board}>
        {backdrop}
        <WelcomePage visit={visit} />
      </WithEntry>
    );
  }

  // The guided sign-in shows over whatever page is open, also after a reload, but not on a wall (wall.ts).
  const signIn = !wall && board.mode === 'server' && login ? <SignInDialog key={login.agent} login={login} waking={isWaking(board.workspace)} /> : null;
  return (
    <WithEntry board={board}>
      <WithSharing board={board}>
        <WithDay board={board}>
          <WithNotes board={board}>
            <WithGallery board={board} tokens={tokens}>
              {backdrop}
              {!wall && <TryingLook board={board} />}
              {/* On the board itself: what others gave, and what is given to them, is on pages of its own. */}
              {!sharingPage && <OwnCss css={(board.theme.css ?? board.theme.wears?.css)?.page} />}
              <LookInUse value={lookOf(board.theme)}>
                <Page path={path} sharedWidget={sharedWidget} board={board} tokens={tokens} />
              </LookInUse>
              {signIn}
              <Workbench board={board} />
              <FileReadingWindow />
            </WithGallery>
          </WithNotes>
        </WithDay>
      </WithSharing>
    </WithEntry>
  );
}

function Page({ path, sharedWidget, board, tokens }: Props & { sharedWidget: RegExpExecArray | null }) {
  // Sharing exists in server mode only. Shared with me stays as it is under the sheet of a tile opened from it.
  if (board.mode === 'server') {
    if (SHARED_ROUTE.test(path) || sharedWidget) {
      const [, owner = '', name = ''] = sharedWidget ?? [];
      return <SharedView board={board} tokens={tokens} sheet={sharedWidget ? { owner, name } : null} />;
    }
    if (LISTS_ROUTE.test(path)) return <ListsView board={board} tokens={tokens} />;
    if (GALLERY_ROUTE.test(path)) return <GalleryView key="gallery" board={board} tokens={tokens} />;
  }
  // The board, also under the sheet of a tile opened from it.
  return <BoardPage board={board} tokens={tokens} />;
}
