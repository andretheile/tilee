// Puts the gallery where the page shows it: its page beside the board, the first tiles of a new board, what stands under the
// builder's answers, the window that shares a look, a tile's update in its menu, and the proposals in the settings. It
// also gives the gallery what other areas know.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { board as ownBoard, SaidOverBoard, TopBar, ToTop } from '../board/index.ts';
import { ChangedOffer, FoundTiles, MergedTile, PreparedCopy } from '../chat/index.ts';
import { DownloadIcon } from '../components/icons.tsx';
import { settingsSections } from '../settings/index.ts';
import { ChangedHint, ChatCopy, GalleryPage, MergedHint, OfferCards, ProposalsSettings, ShareLook, SuggestTiles, type Surroundings, SurroundingsProvider, TileUpdateDialog } from '../gallery/index.ts';
import { ActingBanner, FirstTiles } from '../entry/index.ts';
import { useChosenTheme } from '../look/index.ts';
import { PageFoot } from '../parts/Foot.tsx';
import { LookForOthers } from '../parts/look-for-others.ts';
import { withFocus, type OwnTile, type TileAddition } from '../parts/tile-additions.ts';
import { toChat } from '../parts/to-chat.ts';
import { useSigninOptions, type BoardResponse } from '../server/index.ts';
import { askShare, ShareDialogs } from '../sharing/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { updateLabel } from '../words/taken-tiles.ts';
import { tileOffers } from '../tile/index.ts';
import { connection } from './session.ts';

FirstTiles.fill(SuggestTiles);
FoundTiles.fill(OfferCards);
PreparedCopy.fill(ChatCopy);
ChangedOffer.fill(ChangedHint);
MergedTile.fill(MergedHint);
LookForOthers.fill(ShareLook);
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

interface Props {
  /** The board as the page shows it. */
  board: BoardResponse;
  tokens: ThemeTokens;
}

/** Everything of a signed-in person's page, with the gallery in it. */
export function WithGallery({ board, tokens, children }: Props & { children: ReactNode }) {
  // As the hub has it: a look that the person only tries is not the board's.
  const theme = useChosenTheme(ownBoard.use()) ?? board.theme;
  const around = useMemo((): Surroundings => ({ board, tokens, theme, showCopies: (tile) => askShare(tile, true) }), [board, tokens, theme]);
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}

/** /gallery of a signed-in person: a page beside the board, with its bar and its chat. A tile's Share window opens over it. */
export function GalleryView({ board, tokens }: Props) {
  const bar = useRef<HTMLElement>(null);
  const chat = toChat.usePageDock({ tokens });
  return (
    <div className="page page-sub gallery-page" data-has-dock={chat.inBar ? undefined : ''} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} tokens={tokens} connection={connection.use()} place="gallery" chat={chat.bar} />
      <ActingBanner />
      <SaidOverBoard />
      <main className="sub-main">
        <GalleryPage />
      </main>
      <PageFoot options={useSigninOptions()} />
      <ToTop bar={bar} />
      {!chat.inBar && chat.dock}
      {chat.panel}
      <ShareDialogs />
    </div>
  );
}
