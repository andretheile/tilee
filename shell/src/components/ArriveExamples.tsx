// Beside the First steps card's two questions (SuggestTiles.tsx), where there is room for it: what the
// tiles suggested from the answers so far look like, with made-up data. It is something to look at:
// nothing in it can be pressed, and it says that these are examples, so that nobody takes them for
// tiles of their own. The questions say everything without it, so a narrow card leaves it out and asks
// the hub for nothing, and so does one whose gallery does not answer.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { LibraryEntry, LibraryEntryFull, ThemeTokens } from '../shared/index.ts';
import type { BoardClient } from '../client.ts';
import { useMedia } from '../hooks.ts';
import { language, t } from '../i18n/index.ts';
import { loadFull } from './Gallery.tsx';
import { useLivePreviews } from './GalleryCards.tsx';
import { PreviewFrame } from '../tile/index.ts';

/** The narrowest window with room for them; styles.css shows them by the card's own width. */
const ROOM = '(min-width: 1000px)';
/** A frame whose address went stale asks for the gallery's list again, at most this often. */
const STALE_MS = 20_000;

interface Props {
  client: BoardClient;
  tokens: ThemeTokens;
  /** The tiles to show of the gallery's starters, best first. */
  choose: (entries: readonly LibraryEntry[]) => LibraryEntry[];
}

export function ArriveExamples({ client, tokens, choose }: Props) {
  const room = useMedia(ROOM);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [asked, setAsked] = useState(0);
  const heading = useId();
  const lang = language();
  useEffect(() => {
    if (!room) return;
    let current = true;
    client.library(lang).then(
      (answer) => current && setEntries(answer.entries),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, room, lang, asked]);
  const lastStale = useRef(0);
  const onStale = useCallback(() => {
    if (Date.now() - lastStale.current < STALE_MS) return;
    lastStale.current = Date.now();
    setAsked((n) => n + 1);
  }, []);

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
            <Example key={`${entry.id}:${entry.version}`} entry={entry} order={order} client={client} tokens={tokens} live={live.ids.has(entry.id)} observe={live.observe(entry.id)} onStale={onStale} />
          ))}
      </div>
    </div>
  );
}

interface ExampleProps {
  entry: LibraryEntry;
  order: number;
  client: BoardClient;
  tokens: ThemeTokens;
  live: boolean;
  observe: (element: HTMLElement | null) => void;
  onStale: () => void;
}

function Example({ entry, order, client, tokens, live, observe, onStale }: ExampleProps) {
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const wanted = live && full === null;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    loadFull(client, entry, language()).then(
      (answer) => current && setFull(answer),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [wanted, client, entry]);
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
