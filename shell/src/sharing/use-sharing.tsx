// The share action and the badge of the person's own tiles, and the dialog they open. A board without accounts has no
// sharing, so its tiles get neither.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useKept, whenSignedOut } from '../server/index.ts';
import { hasOwnPage, type ThemeTokens } from '../shared/index.ts';
import { shownTitle } from '../tile-names.ts';
import { givenIn, otherServers } from './other-servers.ts';
import { ShareDialog, type AwakeHint } from './ShareDialog.tsx';
import { shares } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

/** The tile whose dialog something else of the page asked for, until a page that has the dialog opens it. */
let asked: { readonly tile: string } | null = null;
const hearers = new Set<() => void>();

function setAsked(next: typeof asked): void {
  asked = next;
  for (const hearer of [...hearers]) hearer();
}

whenSignedOut(() => setAsked(null));

/** Has the board, or the gallery, open a tile's Share dialog at its copies for others: a notice asks for it, and the person's own card in the gallery. */
export const askShare = (tile: string): void => setAsked({ tile });

function subscribe(hearer: () => void): () => void {
  hearers.add(hearer);
  return () => hearers.delete(hearer);
}

/**
 * What a tile's queries let others tell, by its manifest as the board has it: a query
 * with parameters (`params` not empty) lets them ask what nobody asked before, which the workspace
 * answers at once while it is awake.
 */
function awakeHint(queries: Record<string, { params?: unknown[] }> | undefined): AwakeHint | null {
  const all = Object.values(queries ?? {});
  if (all.length === 0) return null;
  return all.some((query) => (query.params?.length ?? 0) > 0) ? 'plainly' : 'roughly';
}

export function useSharing(tokens: ThemeTokens, onPageSettings?: () => void) {
  const { board, hasBuilder } = useSurroundings();
  const [open, setOpen] = useState<{ name: string; copies: boolean } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const onShare = useCallback((name: string) => setOpen({ name, copies: false }), []);
  const server = board.mode === 'server';
  const audiences = useKept(shares).value?.widgets;
  const away = useKept(otherServers).value;
  const wanted = useSyncExternalStore(subscribe, () => asked);
  useEffect(() => {
    if (!wanted) return;
    setAsked(null);
    if (board.widgets[wanted.tile]) setOpen({ name: wanted.tile, copies: true });
  }, [wanted, board.widgets]);
  const tileProps = (name: string) => (server && !name.startsWith('@') ? { audience: audiences?.[name], away: givenIn(away, name), onShare } : {});
  const widget = open ? board.widgets[open.name] : undefined;
  const dialog =
    server && open !== null ? (
      <ShareDialog
        // Not the tile's name alone: the opened tile's sheet beside it is keyed by that name too.
        key={`share:${open.name}`}
        name={open.name}
        title={shownTitle(widget?.manifest) ?? open.name}
        tokens={tokens}
        // Copies for others are the builder's work: only of a tile with a page of its own.
        copies={hasOwnPage(widget?.manifest) && hasBuilder ? { at: open.copies } : null}
        onClose={close}
        onPageSettings={onPageSettings}
        pages={board.pages === true}
        site={widget?.manifest.kind === 'site' ? (widget?.site ?? { name: '', public: null }) : undefined}
        peopleOffer={widget?.peopleOffer}
        tellsAwake={board.workspace?.sleep?.possible === true ? awakeHint(widget?.manifest.queries) : null}
      />
    ) : null;
  return { tileProps, dialog };
}
