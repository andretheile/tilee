// Puts the gallery where the page shows it: its page beside the board, the first tiles of a new board, what stands under the
// builder's answers, a tile's copies for others in its Share window, the window that shares a look, a tile's update in its menu and in the notices, and
// the proposals in the settings. It also gives the gallery what other areas know.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { ChangedOffer, FoundTiles, PreparedCopy, usePageChat } from '../components/Chat.tsx';
import { BackToBoard, EditNotice, firstSteps, openSettingsFrom, TopBar, ToTop } from '../components/Chrome.tsx';
import { FirstTiles } from '../components/FirstSteps.tsx';
import { PageFoot } from '../components/Foot.tsx';
import { DownloadIcon } from '../components/icons.tsx';
import { BarOrnament } from '../components/Ornament.tsx';
import { ActingBanner } from '../components/PageAccounts.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import { CopiesForOthers, useSharing } from '../components/ShareDialog.tsx';
import { tileOffers } from '../components/Tile.tsx';
import { ChangedHint, ChatCopy, GalleryPage, OfferCards, ProposalsSettings, ShareCopies, ShareLook, SuggestTiles, SurroundingsProvider, TileUpdateDialog, type Surroundings } from '../gallery/index.ts';
import { navigate } from '../hooks.ts';
import { LookForOthers } from '../parts/look-for-others.ts';
import { withFocus, type OwnTile, type TileAddition } from '../parts/tile-additions.ts';
import { TileUpdateWindow } from '../parts/tile-update-window.ts';
import { ask } from '../server/index.ts';
import { offersOwnWorkspace } from '../settings-place.ts';
import type { BoardResponse, ThemeTokens } from '../shared/index.ts';
import { updateLabel } from '../words/taken-tiles.ts';

type State = ReturnType<typeof client.getState>;

FirstTiles.fill(SuggestTiles);
FoundTiles.fill(OfferCards);
PreparedCopy.fill(ChatCopy);
ChangedOffer.fill(ChangedHint);
CopiesForOthers.fill(ShareCopies);
LookForOthers.fill(ShareLook);
TileUpdateWindow.fill(TileUpdateDialog);
settingsSections.add({ entry: 'proposals', Content: ProposalsSettings });

/** The update of a tile whose source has a newer version, in its menu. */
function useTileUpdate({ name, title, info }: OwnTile): TileAddition {
  const [open, setOpen] = useState(false);
  return {
    commands: info?.update ? [{ key: 'update', label: updateLabel(info.update.to), icon: <DownloadIcon size={14} />, dialog: true, run: withFocus(() => setOpen(true)) }] : [],
    windows: open && <TileUpdateDialog widget={name} title={title} onClose={() => setOpen(false)} />,
  };
}
tileOffers.add(useTileUpdate);

/** Leads to a part of the First steps card, which is on the board. */
function toFirstSteps(part: 'tiles' | 'ai'): void {
  client.showFirstSteps(part);
  navigate('/');
}

/** What does not change with the state. */
const DOES: Omit<Surroundings, 'board' | 'tokens' | 'theme' | 'triedLook' | 'onHub' | 'noBuilder' | 'admin' | 'myName' | 'askWhatFits'> = {
  refreshBoard: () => client.refreshBoard(),
  tryLook: (look) => client.tryLook(look),
  showTile: (tile) => client.showTile(tile),
  showCopies: (tile) => client.askShare(tile),
  // The settings have every way to one; a server that offers none has no such entry, and the card says so.
  connectAi: () => (offersOwnWorkspace(client.getState()) ? openSettingsFrom('workspace') : toFirstSteps('ai')),
  askBuilder: (text) => client.askBuilder(text),
  tellBuilder: async (text) => {
    await client.sendMessage(text, 'builder');
  },
  startBuilder: (text) => client.startBuilder(text),
  secretNames: async () => {
    const { available, secrets } = await ask('GET /api/secrets');
    return available ? secrets.map((secret) => secret.name) : null;
  },
};

interface Props {
  /** The board as the page shows it. */
  board: BoardResponse;
  tokens: ThemeTokens;
  state: State;
}

/** Everything of a signed-in person's page, with the gallery in it. */
export function WithGallery({ board, tokens, state, children }: Props & { children: ReactNode }) {
  const { workspaceMode, noBuilder, admin, me, actor } = state;
  const { theme = board.theme, tried: triedLook } = client.lookNow();
  const around = useMemo(
    (): Surroundings => ({
      ...DOES,
      board,
      tokens,
      theme,
      triedLook,
      onHub: workspaceMode === 'hub',
      noBuilder,
      admin,
      myName: me?.name ?? '',
      askWhatFits: actor === null ? () => toFirstSteps('tiles') : null,
    }),
    [board, tokens, theme, triedLook, workspaceMode, noBuilder, admin, me, actor],
  );
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}

/** /gallery of a signed-in person: a page beside the board, with its bar and its chat. A tile's Share window opens over it. */
export function GalleryView({ board, tokens, state }: Props) {
  const bar = useRef<HTMLElement>(null);
  const chat = usePageChat({ board, state, client, tokens });
  const sharing = useSharing(board, state, client);
  return (
    <div className="page page-sub gallery-page" data-has-dock={chat.inBar ? undefined : ''} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} state={state} client={client} place="gallery" heading={<BackToBoard board={board} />} ornament={<BarOrnament board={board} tokens={tokens} />} chat={chat.bar} onFirstSteps={firstSteps(state, client)} />
      <ActingBanner state={state} client={client} />
      {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
      <main className="sub-main">
        <GalleryPage />
      </main>
      <PageFoot options={state.mailOptions} />
      <ToTop bar={bar} />
      {!chat.inBar && chat.dock}
      {chat.panel}
      {sharing.dialog}
    </div>
  );
}
