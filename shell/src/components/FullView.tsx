import { useEffect, useRef } from 'react';
import type { BoardResponse, ThemeTokens } from '@tilee/hub/shared';
import type { BoardClient, ClientState } from '../client.ts';
import { Backdrop } from './Backdrop.tsx';
import { usePageChat } from './Chat.tsx';
import { BackToBoard, firstSteps, PublishedBanner, TopBar, WakeNotice } from './Chrome.tsx';
import { PageFoot } from './Foot.tsx';
import { useSharing } from './ShareDialog.tsx';
import { Tile } from './Tile.tsx';

interface FullViewProps {
  name: string;
  board: BoardResponse;
  tokens: ThemeTokens;
  client: BoardClient;
  state: ClientState;
}

/**
 * One widget on its own page, at /widget/<name>, under the board's bar. The dock's chat opens on the
 * tile's own chat when it has one, else on the assistant's chat of the board.
 */
export function FullView({ name, board, tokens, client, state }: FullViewProps) {
  const server = board.mode === 'server';
  const sharing = useSharing(board, state, client);
  const bar = useRef<HTMLElement>(null);
  // Which tiles have a chat of their own, for the dock's chat.
  const known = state.tileChats !== null;
  useEffect(() => {
    if (server && !known) void client.loadTileChats();
  }, [server, known, client]);
  const chat = usePageChat({
    board,
    state,
    client,
    tokens,
    onShow: () => client.setChatTab(state.tileChats?.find((c) => c.widget === name)?.conversation ?? 'assistant'),
  });
  return (
    <div className="page page-full" data-has-dock={server ? '' : undefined} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} state={state} client={client} place="tile" heading={<BackToBoard board={board} />} onFirstSteps={firstSteps(state, client)} />
      {server && board.view === 'published' && <PublishedBanner onBack={() => client.setView('draft')} />}
      {server && <WakeNotice workspace={board.workspace} client={client} />}
      <main className="full-main">
        <Tile name={name} board={board} tokens={tokens} client={client} triggers={state.triggers} zone="full" {...sharing.tileProps(name)} onHub={state.workspaceMode === 'hub'} />
      </main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
      {sharing.dialog}
      {chat.dock}
      {chat.panel}
      <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} />
    </div>
  );
}
