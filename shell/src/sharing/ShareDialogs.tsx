// The Share dialog of the person's own tiles, on the pages where they stand, and the way there from everywhere else. A
// board without accounts has no sharing.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { session } from '../entry/index.ts';
import { whenSignedOut } from '../server/index.ts';
import { hasOwnPage } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import type { AwakeHint } from './ShareDialog.tsx';
import { useSurroundings } from './surroundings.ts';
import { ShareDialog } from './windows.ts';

/** The tile whose dialog something else of the page asked for, until a page that has the dialog opens it. */
let asked: { readonly tile: string; readonly copies: boolean } | null = null;
const hearers = new Set<() => void>();

function setAsked(next: typeof asked): void {
  asked = next;
  for (const hearer of [...hearers]) hearer();
}

whenSignedOut(() => setAsked(null));

/**
 * Has the board, or the gallery, open a tile's Share dialog: the tile's menu asks for it. `copies`: at the tile's copies for
 * others, which a notice asks for and the person's own card in the gallery.
 */
export const askShare = (tile: string, copies = false): void => setAsked({ tile, copies });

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

/** The dialog, once something asks for it. `onPageSettings` opens the settings of the person's page, where they have one. */
export function ShareDialogs({ onPageSettings }: { onPageSettings?: () => void }) {
  const { board } = useSurroundings();
  const { onHub, noBuilder } = session.use();
  const [open, setOpen] = useState<{ name: string; copies: boolean } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const wanted = useSyncExternalStore(subscribe, () => asked);
  useEffect(() => {
    if (!wanted) return;
    setAsked(null);
    if (board.widgets[wanted.tile]) setOpen({ name: wanted.tile, copies: wanted.copies });
  }, [wanted, board.widgets]);
  const widget = open ? board.widgets[open.name] : undefined;
  if (board.mode !== 'server' || open === null) return null;
  return (
    <ShareDialog
      key={open.name}
      name={open.name}
      title={shownTitle(widget?.manifest) ?? open.name}
      // Copies for others are the builder's work: only of a tile with a page of its own.
      copies={hasOwnPage(widget?.manifest) && !onHub && !noBuilder ? { at: open.copies } : null}
      onClose={close}
      onPageSettings={onPageSettings}
      pages={board.pages === true}
      site={widget?.manifest.kind === 'site' ? (widget?.site ?? { name: '', public: null }) : undefined}
      peopleOffer={widget?.peopleOffer}
      tellsAwake={board.workspace?.sleep?.possible === true ? awakeHint(widget?.manifest.queries) : null}
    />
  );
}
