// "Shared with me": what others offer from other servers, and the tiles that others share, by whose they are.

import { useEffect, type ComponentType, type ReactNode } from 'react';
import { LoadingCards } from '../components/Skeleton.tsx';
import { initials } from '../components/people.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { offers } from '../parts/offers.ts';
import { useKept, type SharedWidget } from '../server/index.ts';
import { isFarOwner } from '../shared/index.ts';
import { GiveBack, Offers } from './FarTaken.tsx';
import { otherServers } from './other-servers.ts';
import { shared } from './shares.ts';

/** What else others share with the person, below the tiles: the page puts it here (page/). */
export const sharedSections = offers<ComponentType>();

function byOwner(tiles: readonly SharedWidget[]): { owner: SharedWidget['owner']; tiles: SharedWidget[] }[] {
  const groups = new Map<string, { owner: SharedWidget['owner']; tiles: SharedWidget[] }>();
  for (const tile of tiles) {
    const group = groups.get(tile.owner.handle);
    if (group) group.tiles.push(tile);
    else groups.set(tile.owner.handle, { owner: tile.owner, tiles: [tile] });
  }
  return [...groups.values()];
}

/** `tileAs` draws a tile, which only the page can. */
export function SharedTiles({ tileAs }: { tileAs: (tile: SharedWidget) => ReactNode }) {
  useEffect(() => void shared.load(), []);
  const { value, error } = useKept(shared);
  return (
    <>
      <Offers />
      {value === null ? (
        error ? <p className="sub-empty">{errorSentence(error)}</p> : <LoadingCards />
      ) : value.widgets.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{t('Nothing is shared with you yet')}</p>
          <p className="empty-text">{t('When someone shares a tile with you, or with everyone on this server, it shows up here.')}</p>
        </div>
      ) : (
        byOwner(value.widgets).map(({ owner, tiles }) => (
          <section key={owner.handle} className="owner-group" aria-label={t('Shared by {name}', { name: owner.name })} data-owner={owner.handle}>
            <header className="owner-head">
              <span className="avatar" aria-hidden="true">
                {initials(owner.name)}
              </span>
              <div className="owner-names">
                <h2 className="owner-name">{owner.name}</h2>
                <p className={isFarOwner(owner.handle) ? 'owner-handle far-address' : 'owner-handle'}>@{owner.handle}</p>
              </div>
            </header>
            <div className="shared-grid">
              {tiles.map((tile) => (
                <div key={tile.ref} className="shared-item" style={{ '--w': Math.min(tile.manifest.size.w, 12), '--h': tile.manifest.size.h } as React.CSSProperties}>
                  {tileAs(tile)}
                  <GiveBackTile tile={tile.ref} />
                </div>
              ))}
            </div>
          </section>
        ))
      )}
      {sharedSections.all().map((Section, i) => (
        <Section key={i} />
      ))}
    </>
  );
}

/** For a tile from another server, which its owner alone can offer again. */
function GiveBackTile({ tile }: { tile: string }) {
  const taken = useKept(otherServers).value?.received.find((share) => share.state === 'accepted' && share.ref === tile);
  return taken ? <GiveBack share={taken} /> : null;
}
