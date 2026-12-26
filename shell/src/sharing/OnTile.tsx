// What sharing puts at a tile: who else sees one of the person's own and the way to its Share dialog, the questions to the
// people who have it, and the step that asks for the person's name.

import { useState } from 'react';
import { session } from '../entry/index.ts';
import type { OwnTile, TileAddition } from '../parts/tile-additions.ts';
import { useKept, type ShareAccess } from '../server/index.ts';
import type { TileAskRequest } from '../shared/index.ts';
import { wall } from '../wall.ts';
import { useAsks, useFrameAsks, usePreparedAsks, waitsForMe, type AskStart } from './asks.ts';
import { AudienceBadge, audienceTitle, isShared } from './who-sees.tsx';
import { givenIn, otherServers } from './other-servers.ts';
import { audienceIn, shares } from './shares.ts';
import { useSurroundings } from './surroundings.ts';
import { TileAsks } from './TileAsks.tsx';
import { askShare } from './ShareDialogs.tsx';

/** For one of the person's own tiles. A script of theirs is never shared, and a board without accounts has no sharing. */
export function useWhoSees({ name, board, info }: OwnTile): TileAddition {
  const audience = audienceIn(useKept(shares).value, name);
  const away = givenIn(useKept(otherServers).value, name);
  if (board.mode !== 'server' || !info) return {};
  const seers = { audience, away };
  const title = isShared(seers) ? audienceTitle(seers) : null;
  return {
    seenBy: title === null ? undefined : { note: title, mark: <AudienceBadge audience={audience} title={title} /> },
    onShare: info.manifest.kind === 'script' ? undefined : () => askShare(name),
  };
}

/**
 * The questions about a tile. The owner asks the people it is shared with by name; somebody who may change it (`access`)
 * asks its owner, and those the tile names to them. Never for a page account the person acts for,
 * and not on a wall (wall.ts), where whoever stands in front of it would ask or answer for its account.
 */
export function useQuestions(tile: string, title: string, access?: ShareAccess) {
  const { board } = useSurroundings();
  const { acting } = session.use();
  const audience = audienceIn(useKept(shares).value, tile);
  const named = access === undefined ? Boolean(audience.persons?.length || audience.lists.length > 0) : access === 'edit';
  const mayAsk = !wall && board.mode === 'server' && named && !acting;
  const [asking, setAsking] = useState<AskStart | null>(null);
  const asks = useAsks(tile);
  const prepared = usePreparedAsks(tile).length > 0;
  const forPage = useFrameAsks(asks, mayAsk);
  const shown = board.mode === 'server' && !wall;
  return {
    strip: shown && <TileAsks dataKey={tile} title={title} asking={asking} onAsking={setAsking} />,
    waits: shown && (prepared || asks.some(waitsForMe)),
    forPage: board.mode === 'server' ? forPage : undefined,
    onAsk: mayAsk ? (from?: { request: TileAskRequest; offered: boolean }) => setAsking(from ? { from: 'tile', ...from } : { from: 'menu' }) : undefined,
  };
}
