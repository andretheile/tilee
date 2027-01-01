// /gallery: what a board can hold, to take from and to get ideas from. Five kinds of card: what people of this server
// offered (first), the starters that come with the product, the ideas of the galleries this server follows (each marked
// with its gallery), looks for the whole board (LooksShelf.tsx), and ideas in words, which are a request in a person's
// words without code. A card of an entry or a
// starter shows the widget itself, live, fed with its example (preview.ts answers it and nothing else does). The search
// field asks the hub for tiles; looks and ideas are filtered by their words here.

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { chosenTile, forgetChosenTile, goToFirstSteps, session } from '../entry/index.ts';
import { PlugIcon } from '../parts/icons.tsx';
import { LoadingCards } from '../parts/Skeleton.tsx';
import { navigate } from '../parts/hooks.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { useKeptPlace } from '../parts/kept-place.ts';
import { toChat } from '../parts/to-chat.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { errorSentence, HubError, type GalleryIdea, type LibraryEntry } from '../server/index.ts';
import { showWhenThere } from '../parts/show-place.ts';
import type { CardsHere } from './CardFace.tsx';
import { EntryCard } from './EntryCard.tsx';
import { galleryIdeas, libraryEntries } from './library.ts';
import { LooksShelf } from './LooksShelf.tsx';
import { useLibraryNews } from './news.ts';
import { useOwnCards } from './OwnCards.tsx';
import { useLivePreviews, useStale } from './previews.ts';
import { entriesFor, ideasFor, NO_TILES, type GalleryFilter } from './search.ts';
import { FoundShelf, GalleriesShelf, GalleryTools, Shelf, StartersShelf, useGalleryView } from './Shelves.tsx';
import { useSurroundings } from './surroundings.ts';

/** How long the search waits after the last key before it asks the hub. */
const SEARCH_DELAY_MS = 350;
/** The filter's kinds, in their order. */
const KINDS: readonly GalleryFilter[] = ['all', 'starters', 'people', 'galleries', 'looks', 'ideas'];
const NO_ENTRIES: readonly LibraryEntry[] = [];

export function GalleryPage() {
  const { board, tokens } = useSurroundings();
  const { acting, noBuilder } = session.use();
  const title = t('Gallery');
  useKeptPlace();
  useEffect(() => {
    document.title = [title, board.appName].join(' · ');
  }, [title, board.appName]);

  // Without the builder: no ideas, which are requests to it.
  const kinds = noBuilder ? KINDS.filter((value) => value !== 'ideas') : KINDS;
  const view = useGalleryView(kinds);
  const { filter, q } = view;
  const { all, listed, busy, error, again } = useListed(q);
  const entries = entriesFor(filter, listed ?? []);
  const people = entries.filter((e) => !e.starter && !e.gallery);
  const starters = entries.filter((e) => e.starter);
  const shared = entries.filter((e) => e.gallery);
  const live = useLivePreviews((q ? entries : [...people, ...starters, ...shared]).map((e) => e.id));
  const cards: CardsHere = { tokens, live, onStale: useStale(again), appName: board.appName };
  const chosen = useChosen(all);
  const own = useOwnCards(q);
  const cardsOf = (some: readonly LibraryEntry[]) => some.map((entry) => <EntryCard key={entry.id} entry={entry} cards={cards} chosen={chosen === entry.id} onGone={again} />);

  return (
    <>
      <div className="sub-intro">
        <h1 className="sub-title">{t('Gallery')}</h1>
        <p className="sub-lead">{t('All tiles here show example data.')}</p>
        {!acting && (
          // The first step of First steps, on the board: two sentences to complete and the tiles they come to. The gallery stays the full list.
          <p className="sub-lead">
            <button type="button" className="link-button gallery-arrive" onClick={() => goToFirstSteps('tiles')}>
              {t('Not sure where to start? Complete two sentences')}
            </button>
          </p>
        )}
      </div>
      <GalleryTools view={view} values={kinds} busy={busy} />
      <p className="sr-only" role="status" aria-live="polite">
        {q && listed ? t('{n} tile found|{n} tiles found', { n: entries.length + own.length }) : ''}
      </p>
      {error && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {error}
        </p>
      )}
      {!listed && !error && !NO_TILES.has(filter) && <LoadingCards n={8} headed />}
      {listed && q && !NO_TILES.has(filter) && (
        <FoundShelf q={q} count={entries.length + own.length} ask={!noBuilder && <AskBuilder q={q} />}>
          {own}
          {cardsOf(entries)}
        </FoundShelf>
      )}
      {listed && !q && (
        <>
          {(filter === 'all' || filter === 'people') && (
            <Shelf
              heading={t('From people here')}
              alone={filter === 'people'}
              empty={t('Nobody here has offered a tile yet. You can offer one of yours in its Share dialog.')}
              count={people.length}
              id="gallery-people"
              hideEmpty={filter === 'all'}
            >
              {cardsOf(people)}
            </Shelf>
          )}
          <StartersShelf filter={filter} count={starters.length + own.length}>
            {own}
            {cardsOf(starters)}
          </StartersShelf>
          <GalleriesShelf filter={filter} count={shared.length}>
            {cardsOf(shared)}
          </GalleriesShelf>
        </>
      )}
      <LooksShelf filter={filter} q={q} />
      {!noBuilder && (all || error) && <Ideas filter={filter} q={q} entries={all ?? NO_ENTRIES} />}
    </>
  );
}

/** Every entry, and those that are listed now: all, or what the hub finds for the search, once the person stops typing for a moment. */
function useListed(q: string) {
  const lang = useLanguage();
  const news = useLibraryNews();
  const all = useAnswer(() => libraryEntries(), [lang, news]);
  const [found, setFound] = useState<{ q: string; entries: LibraryEntry[] } | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    setBusy(q !== '');
    if (!q) {
      setFound(null);
      setFailed(null);
      return;
    }
    let current = true;
    const timer = window.setTimeout(() => {
      void libraryEntries(q)
        .then(
          (entries) => current && (setFound({ q, entries }), setFailed(null)),
          (error: unknown) => current && setFailed(error),
        )
        .finally(() => current && setBusy(false));
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [lang, q, news, asked]);
  const askAll = all.again;
  const again = useCallback(() => {
    askAll();
    setAsked((n) => n + 1);
  }, [askAll]);
  const failure = q ? failed : all.error;
  return {
    all: all.value,
    listed: q ? (found?.q === q ? found.entries : null) : all.value,
    busy,
    error: failure ? (q ? searchError(failure) : errorSentence(failure)) : null,
    again,
  };
}

/** The search's own sentences: a request too long, or too many searches. */
function searchError(error: unknown): string {
  if (error instanceof HubError && error.code === 'rate_limited') return t('That was a lot of searches in a short time. Wait a minute, then search again.');
  if (error instanceof HubError && error.code === 'invalid_query') return t('Search for 1 to 500 characters.');
  return errorSentence(error);
}

/** The tile chosen before the sign-up, in this browser's session: its card is scrolled to and marked, once. */
function useChosen(all: readonly LibraryEntry[] | null): string | null {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!all) return;
    const id = chosenTile();
    if (!id) return;
    forgetChosenTile();
    if (!all.some((e) => e.id === id)) return;
    setChosen(id);
    showWhenThere(`article.gallery-card[data-entry="${CSS.escape(id)}"]`);
  }, [all]);
  return chosen;
}

/** `entries`: every tile of the gallery. An idea that became one of them is not shown beside it. */
function Ideas({ filter, q, entries }: { filter: GalleryFilter; q: string; entries: readonly LibraryEntry[] }) {
  const lang = useLanguage();
  const made = useMemo(() => new Set(entries.map((entry) => entry.widget)), [entries]);
  const { value, error } = useAnswer(galleryIdeas, [lang]);
  if ((!value && !error) || (filter !== 'all' && filter !== 'ideas')) return null;
  const ideas = ideasFor(filter, error ? [] : value!, q, made);
  return (
    <Shelf
      heading={t('Ideas')}
      alone={filter === 'ideas'}
      empty={
        q ? (
          <>
            <p>{t('No idea fits “{q}”.', { q })}</p>
            <AskBuilder q={q} />
          </>
        ) : (
          t('No ideas here yet.')
        )
      }
      count={ideas.length}
      id="gallery-ideas"
      hideEmpty={filter === 'all' && Boolean(q)}
    >
      {ideas.map((idea) => (
        <IdeaCard key={idea.id} idea={idea} />
      ))}
    </Shelf>
  );
}

/** Puts a request into the builder's input on the board; nothing is sent by itself. */
function askBuilder(request: string): void {
  toChat.askBuilder(request);
  navigate('/');
}

/** Where the gallery has nothing for a search: the builder makes it, from the words that were searched for. */
function AskBuilder({ q }: { q: string }) {
  return (
    <button type="button" className="button" onClick={() => askBuilder(t('Make me a tile for this: {q}', { q }))}>
      {t('Ask the builder for it')}
    </button>
  );
}

function IdeaCard({ idea }: { idea: GalleryIdea }) {
  const titleId = useId();
  return (
    <article className="gallery-card gallery-idea" aria-labelledby={titleId} data-idea={idea.id}>
      <h3 id={titleId} className="gallery-card-title">
        {idea.title}
      </h3>
      <p className="gallery-idea-text">{idea.text}</p>
      {idea.needs && (
        <p className="gallery-idea-needs">
          <PlugIcon size={11} /> {t('Needs: {what}', { what: idea.needs })}
        </p>
      )}
      <div className="gallery-actions">
        <button type="button" className="button" aria-describedby={titleId} onClick={() => askBuilder(idea.ask)}>
          {t('Ask for this')}
        </button>
      </div>
    </article>
  );
}
