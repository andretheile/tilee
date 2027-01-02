// What sharing puts at a tile: who else sees one of the person's own and the way to its Share dialog, the questions to the
// people who have it, the window in which they wish for a change of it, and the step that asks for the person's name.

import { useState } from 'react';
import { session } from '../entry/index.ts';
import type { OwnTile, TileAddition } from '../parts/tile-additions.ts';
import { useOf, type ShareAccess } from '../server/index.ts';
import type { TileAskRequest } from '../shared/index.ts';
import { wall } from '../parts/wall.ts';
import { useAsks, useFrameAsks, usePreparedAsks, waitsForMe, type AskStart } from './asks.ts';
import { WishWindow } from './windows.ts';
import { AudienceBadge, audienceTitle, isShared } from './who-sees.tsx';
import { givenIn, otherServers } from './other-servers.ts';
import { useAudience } from './shares.ts';
import { useSurroundings } from './surroundings.ts';
import { TileAsks } from './TileAsks.tsx';
import { askShare } from './ShareDialogs.tsx';

/** For one of the person's own tiles. A script of theirs is never shared, and a board without accounts has no sharing. */
export function useWhoSees({ name, board, info }: OwnTile): TileAddition {
  const audience = useAudience(name);
  const away = useOf(otherServers, ({ value }) => givenIn(value, name));
  if (board.mode !== 'server' || !info) return {};
  const seers = { audience, away };
  const title = isShared(seers) ? audienceTitle(seers) : null;
  return {
    seenBy: title === null ? undefined : { note: title, mark: <AudienceBadge audience={audience} title={title} /> },
    onShare: info.manifest.kind === 'script' ? undefined : () => askShare(name),
  };
}

/**
 * The questions about a tile, and the wish for a change of somebody else's (`theirs`). The owner asks the people it is shared
 * with by name; somebody who may change it asks its owner, and those the tile names to them. Whoever has it wishes from its
 * owner, also when they may only look. Never for a page account the person acts for,
 * and not on a wall (wall.ts), where whoever stands in front of it would ask or answer for its account.
 */
export function useQuestions(tile: string, title: string, theirs?: { access: ShareAccess; owner: string }) {
  const { board } = useSurroundings();
  const { acting } = session.use();
  const audience = useAudience(tile);
  const named = theirs === undefined ? Boolean(audience.persons?.length || audience.lists.length > 0) : theirs.access === 'edit';
  const mayAsk = !wall && board.mode === 'server' && named && !acting;
  const [asking, setAsking] = useState<AskStart | null>(null);
  const [wishing, setWishing] = useState(false);
  const asks = useAsks(tile);
  const prepared = usePreparedAsks(tile).length > 0;
  const forPage = useFrameAsks(asks, mayAsk);
  const shown = board.mode === 'server' && !wall;
  return {
    strip: shown && (
      <>
        <TileAsks dataKey={tile} title={title} asking={asking} onAsking={setAsking} />
        {wishing && theirs && <WishWindow dataKey={tile} title={title} owner={theirs.owner} onClose={() => setWishing(false)} />}
      </>
    ),
    waits: shown && (prepared || asks.some(waitsForMe)),
    forPage: board.mode === 'server' ? forPage : undefined,
    onWish: shown && theirs && !acting ? () => setWishing(true) : undefined,
    onAsk: mayAsk ? (from?: { request: TileAskRequest; offered: boolean }) => setAsking(from ? { from: 'tile', ...from } : { from: 'menu' }) : undefined,
  };
}
