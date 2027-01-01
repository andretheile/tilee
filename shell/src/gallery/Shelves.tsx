// What the gallery shows alike to a signed-in person (GalleryPage.tsx) and to a visitor (VisitorGallery.tsx): the filter
// and the search, and a section of cards. The actions are each gallery's own, and nothing here leads to them.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { SearchIcon, SpinnerIcon } from '../parts/icons.tsx';
import { replaceSearch, searchWith, useSearch } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { GalleryFilter } from './search.ts';

/** The gallery's address: for signed-in accounts of the server, and for visitors where anyone may register. */
export const GALLERY_ROUTE = /^\/gallery\/?$/;

/** The longest search, as the hub takes it. */
const SEARCH_MAX = 500;

/** How long the person has stopped typing before the search is in the address. */
const ADDRESS_DELAY_MS = 300;

/**
 * What a gallery shows: its filter, one of the kinds it offers, and its search. Both are in its address
 * (`?show=starters&q=rain`), so that a reload, Back or a link shows the same cards. The address follows
 * the typing after a moment: a browser takes only so many changes of it.
 */
export function useGalleryView(values: readonly GalleryFilter[]) {
  const search = useSearch();
  const asked = new URLSearchParams(search).get('show');
  const filter = values.find((value) => value === asked) ?? 'all';
  const setFilter = useCallback((next: GalleryFilter) => replaceSearch(searchWith('show', next === 'all' ? null : next)), []);
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q')?.slice(0, SEARCH_MAX) ?? '');
  const q = query.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => replaceSearch(searchWith('q', q || null)), ADDRESS_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [q]);
  return { filter, setFilter, query, setQuery, q };
}

/** The filter by kind; `values` are the kinds a page offers. */
function GalleryFilters({ filter, values, onFilter }: { filter: GalleryFilter; values: readonly GalleryFilter[]; onFilter: (filter: GalleryFilter) => void }) {
  const name = useId();
  // One row that scrolls sideways on a phone (gallery.css): the chosen segment is scrolled into it.
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current;
    const label = box?.querySelector('input:checked')?.closest('label');
    if (!box || !label) return;
    const start = label.offsetLeft;
    const end = start + label.offsetWidth;
    if (start < box.scrollLeft) box.scrollLeft = start - 3;
    else if (end > box.scrollLeft + box.clientWidth) box.scrollLeft = end - box.clientWidth + 3;
  }, [filter]);
  const labels: Record<GalleryFilter, () => string> = {
    all: () => t('All'),
    starters: () => t('Starters'),
    people: () => t('From people here'),
    galleries: () => t('From galleries'),
    looks: () => t('Looks'),
    ideas: () => t('Ideas'),
  };
  return (
    <div className="segmented gallery-filters" role="radiogroup" aria-label={t('Show')} ref={row}>
      {values.map((value) => (
        <label key={value}>
          <input type="radio" name={name} checked={filter === value} onChange={() => onFilter(value)} />
          <span>{labels[value]()}</span>
        </label>
      ))}
    </div>
  );
}

/** The filter and the search above the cards. `busy`: a search is on its way. */
export function GalleryTools({ view: { filter, setFilter, query, setQuery }, values, busy = false }: { view: ReturnType<typeof useGalleryView>; values: readonly GalleryFilter[]; busy?: boolean }) {
  return (
    <div className="gallery-tools">
      <GalleryFilters filter={filter} values={values} onFilter={setFilter} />
      <label className="gallery-search">
        <span className="sr-only">{t('Search the gallery')}</span>
        <SearchIcon size={14} />
        <input className="input" type="search" value={query} maxLength={SEARCH_MAX} placeholder={t('Search the gallery')} onChange={(event) => setQuery(event.target.value)} />
        {busy && (
          <span className="gallery-search-busy" aria-hidden="true">
            <SpinnerIcon size={13} />
          </span>
        )}
      </label>
    </div>
  );
}

interface ShelfProps {
  heading: string;
  hint?: string;
  /** The filter shows this kind alone, and says it: the heading is for a screen reader. */
  alone?: boolean;
  empty: React.ReactNode;
  count: number;
  id: string;
  /** Empty, it says nothing: other kinds follow. */
  hideEmpty?: boolean;
  children: React.ReactNode;
}

/** The cards of one kind. */
export function Shelf({ heading, hint, alone = false, empty, count, id, hideEmpty = false, children }: ShelfProps) {
  if (count === 0 && hideEmpty) return null;
  return (
    <section className="gallery-section" aria-labelledby={id}>
      <WithHint about={heading} hint={hint}>
        <h2 id={id} className={alone && !hint ? 'sr-only' : 'gallery-heading'}>
          {heading}
        </h2>
      </WithHint>
      {count === 0 ? <div className="sub-empty">{empty}</div> : <div className="gallery-grid">{children}</div>}
    </section>
  );
}

/** Those that fit the search, of every kind. `ask`: what goes on from here when none does. */
export const FoundShelf = ({ q, ask, ...rest }: { q: string; ask?: React.ReactNode } & Pick<ShelfProps, 'count' | 'children'>) => (
  <Shelf
    heading={t('Tiles that fit')}
    empty={
      <>
        <p>{t('No tile here fits “{q}”.', { q })}</p>
        {ask}
      </>
    }
    id="gallery-found"
    {...rest}
  />
);

type KindProps = { filter: GalleryFilter } & Pick<ShelfProps, 'count' | 'children'>;

export const StartersShelf = ({ filter, ...rest }: KindProps) =>
  (filter === 'all' || filter === 'starters') && <Shelf heading={t('Starters')} alone={filter === 'starters'} empty={t('No starters are shown on this server.')} id="gallery-starters" {...rest} />;

export const GalleriesShelf = ({ filter, ...rest }: KindProps) =>
  (filter === 'all' || filter === 'galleries') && (
    <Shelf
      heading={t('From galleries')}
      alone={filter === 'galleries'}
      hint={t('Tiles that people gave to everyone, from the galleries this server follows. Someone outside this server wrote them.')}
      empty={t('No tile of a gallery is shown on this server.')}
      id="gallery-shared"
      hideEmpty={filter === 'all'}
      {...rest}
    />
  );
