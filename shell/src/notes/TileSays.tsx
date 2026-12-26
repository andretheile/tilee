// A note from a thing in a tile is compared with that tile when the page is shown, here in the browser and with the tiles
// the person has on their board: where the tile says something else by now, the note says so, and the person decides which of
// the two is right.

import { useEffect, useState } from 'react';
import type { DataEntry } from '../data-source.ts';
import { t } from '../i18n/index.ts';
import { stampOf, thingIn, tileIn, type Thing, type TileAddress } from '../rules/note-tiles.ts';
import type { NoteFactShown } from '../server/index.ts';
import { useSurroundings } from './surroundings.ts';
import { thingText } from './words.ts';

/**
 * What the tile says now of the one thing a note is from: null as long as it is what the note was written
 * by, and where nobody can tell (the tile is not on the board, holds nothing yet, or has several such).
 */
function useTileSays(from: TileAddress | null): { thing: Thing; stamp: string } | 'gone' | null {
  const { tileData } = useSurroundings();
  const [entry, setEntry] = useState<DataEntry | null>(null);
  const tile = from?.thing && from.stamp ? from.tile : null;
  useEffect(() => {
    setEntry(null);
    if (tile === null) return;
    let here = true;
    const off = tileData.hear(tile, setEntry);
    tileData.load(tile).then(
      (now) => here && setEntry(now),
      // Without its contents there is nothing to compare with.
      () => {},
    );
    return () => {
      here = false;
      off();
    };
  }, [tileData, tile]);
  if (tile === null || !entry || entry.updatedAt === null) return null;
  const thing = thingIn(entry.data, from!.thing!);
  if (typeof thing === 'string') return thing === 'gone' ? 'gone' : null;
  const stamp = stampOf(thing);
  return stamp === from!.stamp ? null : { thing, stamp };
}

/** "The tile says something else now", with what it says and the two answers to it. */
export function TileSays({ fact, tiles, busy, onTakeOver, onRight }: { fact: NoteFactShown; tiles: ReadonlyMap<string, string>; busy: boolean; onTakeOver: ((tile: string) => void) | undefined; onRight: (stamp: string | null) => void }) {
  const from = tileIn(fact.source);
  const says = useTileSays(from && tiles.has(from.tile) ? from : null);
  if (!from || says === null) return null;
  const text = says === 'gone' ? '' : thingText(says.thing);
  return (
    <div className="knows-now knows-tile-says" data-testid="tile-says">
      <p className="field-hint">{says === 'gone' ? t('This is no longer in the tile.') : text ? t('The tile says something else now:') : t('The tile says something else now.')}</p>
      {text && (
        <p className="knows-text" dir="auto">
          {/* What somebody else's tile says is quoted, as their notes are. */}
          {from.tile.startsWith('@') ? t('“{text}”', { text }) : text}
        </p>
      )}
      <span className="knows-done-actions">
        {says !== 'gone' && onTakeOver && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => onTakeOver(from.tile)}>
            {t('Take it over')}
          </button>
        )}
        <button type="button" className="button button-small" disabled={busy} onClick={() => onRight(says === 'gone' ? null : says.stamp)}>
          {t('The note is right')}
        </button>
      </span>
    </div>
  );
}
