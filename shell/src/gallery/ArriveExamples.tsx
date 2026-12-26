// Beside the First steps card's two questions (SuggestTiles.tsx), where there is room for it: what the tiles suggested from
// the answers so far look like, with made-up data. It is something to look at: nothing in it can be pressed, and it says
// that these are examples, so that nobody takes them for tiles of their own. The questions say everything without it, so a
// narrow card leaves it out and asks the hub for nothing, and so does one whose gallery does not answer.

import { useEffect, useId, useState } from 'react';
import { PreviewFrame } from '../components/Preview.tsx';
import { useMedia } from '../hooks.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import type { LibraryEntry, LibraryEntryFull } from '../server/index.ts';
import { libraryEntries, loadFull } from './library.ts';
import { useLivePreviews, useStale } from './previews.ts';
import { useSurroundings } from './surroundings.ts';

/** The narrowest window with room for them; styles.css shows them by the card's own width. */
const ROOM = '(min-width: 1000px)';

/** `choose`: the tiles to show of the gallery's starters, best first. */
export function ArriveExamples({ choose }: { choose: (entries: readonly LibraryEntry[]) => LibraryEntry[] }) {
  const room = useMedia(ROOM);
  const heading = useId();
  const { value: entries, again } = useAnswer(room ? () => libraryEntries() : null, [useLanguage()]);
  const onStale = useStale(again);
  const chosen = room && entries ? choose(entries).filter((entry) => entry.preview) : [];
  const live = useLivePreviews(chosen.map((entry) => entry.id));
  if (chosen.length === 0) return null;
  return (
    <div className="arrive-examples" role="group" aria-labelledby={heading} data-testid="arrive-examples">
      <p className="arrive-examples-title" id={heading}>
        {t('Examples with made-up data')}
      </p>
      <div className="arrive-examples-tiles">
        {/* In the page they keep the order of their ids and `order` puts the best first: a frame that moves in the page loads again. */}
        {chosen
          .map((entry, order) => ({ entry, order }))
          .sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1))
          .map(({ entry, order }) => (
            <Example key={`${entry.id}:${entry.version}`} entry={entry} order={order} live={live.ids.has(entry.id)} observe={live.observe(entry.id)} onStale={onStale} />
          ))}
      </div>
    </div>
  );
}

function Example({ entry, order, live, observe, onStale }: { entry: LibraryEntry; order: number; live: boolean; observe: (element: HTMLElement | null) => void; onStale: () => void }) {
  const { tokens } = useSurroundings();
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
  return (
    <div className="arrive-example" style={{ order }} ref={observe} data-entry={entry.id} data-live={live && full ? '' : undefined}>
      <span className="arrive-example-name">{entry.title}</span>
      <div className="arrive-example-cover">
        {live && full && entry.preview && (
          <PreviewFrame url={entry.preview} name={entry.widget} example={full.example} title={entry.title} tokens={tokens} onStale={onStale} tryIn={null} />
        )}
      </div>
    </div>
  );
}
