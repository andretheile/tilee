import type { BoardResponse, ThemeTokens } from '@tilee/hub/shared';
import type { BoardClient, ClientState } from '../client.ts';
import { linkTo, navigate } from '../hooks.ts';
import { Backdrop } from './Backdrop.tsx';
import { ConnectionIndicator, PublishedBanner, WakeNotice, WorkspaceIndicator } from './Chrome.tsx';
import { workspaceBeingMade } from './FirstSteps.tsx';
import { PageFoot } from './Foot.tsx';
import { BackIcon } from './icons.tsx';
import { useSharing } from './ShareDialog.tsx';
import { Tile } from './Tile.tsx';

interface FullViewProps {
  name: string;
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  state: ClientState;
}

/** One widget on its own page, at /widget/<name>. */
export function FullView({ name, board, tokens, client, state }: FullViewProps) {
  const server = board.mode === 'server';
  const sharing = useSharing(board, state, client);
  return (
    <div className="page page-full">
      <header className="topbar topbar-compact">
        <a className="back-link" href="/" onClick={linkTo('/')}>
          <BackIcon size={16} />
          <span>{board.board.title}</span>
        </a>
        <div className="topbar-actions">
          {server && (
            <WorkspaceIndicator
              workspace={board.workspace}
              missing={state.workspaceMode === 'hub'}
              making={workspaceBeingMade(board, state)}
              onFirstSteps={() => {
                // The First steps card is on the board.
                client.showFirstSteps('workspace');
                navigate('/');
              }}
            />
          )}
          <ConnectionIndicator connection={state.connection} />
        </div>
      </header>
      {server && board.view === 'published' && <PublishedBanner onBack={() => client.setView('draft')} />}
      {server && <WakeNotice workspace={board.workspace} client={client} />}
      <main className="full-main">
        <Tile name={name} board={board} tokens={tokens} client={client} triggers={state.triggers} zone="full" {...sharing.tileProps(name)} onHub={state.workspaceMode === 'hub'} />
      </main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
      {sharing.dialog}
      <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} />
    </div>
  );
}
