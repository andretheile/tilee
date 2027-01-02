// The tiles that the First steps card suggests (SuggestTiles.tsx), where the board will have them: with a dashed edge, as
// they are not the person's yet, and with made-up data, which the card says. A press takes one out, and another puts it
// back. Nothing else in them can be pressed.

import { useEffect, useId, useState } from 'react';
import { CheckIcon } from '../parts/icons.tsx';
import { usePaint } from '../parts/paint.ts';
import { PreviewFrame } from '../tile/index.ts';
import type { LibraryEntry, LibraryEntryFull } from '../server/index.ts';
import { loadFull } from './library.ts';
import { useLivePreviews, useStale } from './previews.ts';
import { useSurroundings } from './surroundings.ts';
import { firstSentence } from './words.ts';

interface Props {
  /** Best first. */
  entries: readonly LibraryEntry[];
  /** The ones that stay. */
  kept: (entry: LibraryEntry) => boolean;
  /** They are on their way to the board. */
  busy: boolean;
  onKeep: (entry: LibraryEntry, keep: boolean) => void;
  /** An address of a preview ran out: the list is asked for anew. */
  onStale: () => void;
}

export function SuggestedTiles({ entries, kept, busy, onKeep, onStale }: Props) {
  const stale = useStale(onStale);
  const live = useLivePreviews(entries.map((entry) => entry.id));
  return (
    <div className="first-tiles">
      {/* In the page they keep the order of their ids and `order` puts the best first: a frame that moves in the page loads again. */}
      {entries
        .map((entry, order) => ({ entry, order }))
        .sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1))
        .map(({ entry, order }) => (
          <SuggestedTile
            key={`${entry.id}:${entry.version}`}
            entry={entry}
            order={order}
            kept={kept(entry)}
            busy={busy}
            onKeep={(keep) => onKeep(entry, keep)}
            live={live.ids.has(entry.id)}
            observe={live.observe(entry.id)}
            onStale={stale}
          />
        ))}
    </div>
  );
}

interface TileProps {
  entry: LibraryEntry;
  order: number;
  kept: boolean;
  busy: boolean;
  onKeep: (keep: boolean) => void;
  live: boolean;
  observe: (element: HTMLElement | null) => void;
  onStale: () => void;
}

function SuggestedTile({ entry, order, kept, busy, onKeep, live, observe, onStale }: TileProps) {
  const { tokens } = useSurroundings();
  const { paint } = usePaint(tokens, entry.widget);
  const name = useId();
  const about = useId();
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const wanted = live && full === null;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    loadFull(entry).then(
      (answer) => current && setFull(answer),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [wanted, entry]);
  const said = entry.description ? firstSentence(entry.description) : undefined;
  return (
    <div className="first-tile" style={{ ...(kept ? paint : undefined), order }} ref={observe} data-entry={entry.id} data-live={live && full ? '' : undefined} data-out={kept ? undefined : ''}>
      <label className="first-tile-bar">
        <input type="checkbox" className="sr-only" checked={kept} disabled={busy} aria-labelledby={name} aria-describedby={said && about} onChange={(event) => onKeep(event.target.checked)} />
        <span className="first-tile-name" id={name}>
          {entry.title}
        </span>
        <span className="first-tile-mark" aria-hidden="true">
          {kept && <CheckIcon size={12} />}
        </span>
      </label>
      {said && (
        <p className={kept ? 'sr-only' : 'first-tile-about'} id={about}>
          {said}
        </p>
      )}
      <div className="first-tile-cover">
        {live && full && entry.preview && (
          <PreviewFrame url={entry.preview} name={entry.widget} example={full.example} title={entry.title} tokens={tokens} onStale={onStale} tryIn={null} />
        )}
      </div>
    </div>
  );
}
