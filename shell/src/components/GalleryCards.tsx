// What the gallery shows alike to a signed-in person (Gallery.tsx) and to a visitor (VisitorGallery.tsx):
// the filter and the search, a section of cards, a card's face with its live preview, and which previews are live. The
// actions are each gallery's own, and nothing here leads to them.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { GalleryCardEntry, ThemeTokens } from '../shared/index.ts';
import { chooseLive, gallerySource, playbookSentence, type GalleryFilter } from '../gallery.ts';
import { replaceSearch, searchWith, useSearch } from '../hooks.ts';
import { language, t } from '../i18n/index.ts';
import { joinAnd } from '../tile-names.ts';
import { WithHint } from './Hint.tsx';
import { KeyIcon, PlugIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';

/** How far beyond the visible part a card counts as near. */
const NEAR_MARGIN = '400px 0px';
/** The longest search, as the hub takes it. */
export const SEARCH_MAX = 500;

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
export function GalleryFilters({ filter, values, onFilter }: { filter: GalleryFilter; values: readonly GalleryFilter[]; onFilter: (filter: GalleryFilter) => void }) {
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

export function GallerySection({
  heading,
  hint,
  alone = false,
  empty,
  count,
  id,
  hideEmpty = false,
  children,
}: {
  heading: string;
  hint?: string;
  /** The filter shows this kind alone, and says it: the heading is for a screen reader. */
  alone?: boolean;
  empty: string;
  count: number;
  id: string;
  hideEmpty?: boolean;
  children: React.ReactNode;
}) {
  if (count === 0 && hideEmpty) return null;
  return (
    <section className="gallery-section" aria-labelledby={id}>
      <WithHint about={heading} hint={hint}>
        <h2 id={id} className={alone && !hint ? 'sr-only' : 'gallery-heading'}>
          {heading}
        </h2>
      </WithHint>
      {count === 0 ? <p className="sub-empty">{empty}</p> : <div className="gallery-grid">{children}</div>}
    </section>
  );
}

// --- which previews are live ------------------------------------------------------------

/**
 * Watches the cards' previews and keeps at most 12 of those near the visible part live. `observe`
 * is the ref of a card's preview, which carries its id. `margin` is how far beyond the visible part
 * a card counts as near.
 */
export function useLivePreviews(order: readonly string[], margin = NEAR_MARGIN): { ids: ReadonlySet<string>; observe: (id: string) => (element: HTMLElement | null) => void } {
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());
  const observer = useRef<IntersectionObserver | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const refs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const liveRef = useRef<string[]>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const watcher = new IntersectionObserver(
      (records) => {
        setNear((before) => {
          const next = new Set(before);
          for (const record of records) {
            const id = (record.target as HTMLElement).dataset.entry;
            if (!id) continue;
            if (record.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { rootMargin: margin },
    );
    observer.current = watcher;
    for (const element of elements.current.values()) watcher.observe(element);
    return () => {
      watcher.disconnect();
      observer.current = null;
    };
  }, [margin]);

  const observe = useCallback((id: string) => {
    let ref = refs.current.get(id);
    if (!ref) {
      ref = (element: HTMLElement | null) => {
        const before = elements.current.get(id);
        if (before && before !== element) {
          observer.current?.unobserve(before);
          elements.current.delete(id);
          setNear((set) => {
            if (!set.has(id)) return set;
            const next = new Set(set);
            next.delete(id);
            return next;
          });
        }
        if (element) {
          elements.current.set(id, element);
          observer.current?.observe(element);
        }
      };
      refs.current.set(id, ref);
    }
    return ref;
  }, []);

  const ids = chooseLive(order, near, liveRef.current);
  liveRef.current = ids;
  return { ids: new Set(ids), observe };
}

// --- a card's face ---------------------------------------------------------------------------------

/** Who made it: a person here, or the gallery it comes from. One that comes with the product says nothing. */
function byline(entry: GalleryCardEntry, appName: string): string | null {
  if (entry.gallery) return gallerySource(entry.gallery, appName);
  return entry.starter ? null : t('by {name}', { name: entry.by.name });
}

/** The first sentence of what a tile says of itself: what its card shows while it is not open. */
export function firstSentence(text: string): string {
  const [first] = new Intl.Segmenter(language(), { granularity: 'sentence' }).segment(text);
  return first?.segment.trim() ?? text;
}

interface CardFaceProps {
  entry: GalleryCardEntry;
  titleId: string;
  /** The preview may be live now (useLivePreviews). */
  live: boolean;
  /** Its made-up example, once loaded; null before. */
  example: { value: unknown } | null;
  tokens: ThemeTokens;
  observe: (id: string) => (element: HTMLElement | null) => void;
  onStale: () => void;
  appName: string;
  /** It says "Needs your workspace" (needsWorkspace). */
  needsWorkspace: boolean;
  /** The board lives on the hub: what the instructions for the assistant come to. */
  hubBoard: boolean;
  /** Whether the tile stands open in the card. */
  onOpen?: (open: boolean) => void;
}

/**
 * What a card shows of a tile, the same for a signed-in person and a visitor: its name, one sentence, its
 * live preview with the made-up example, who made it and what it needs. A press on the card opens the tile
 * in it, to be tried, and with it the rest of what is said of it. The actions are each card's own.
 */
export function CardFace({ entry, titleId, live, example, tokens, observe, onStale, appName, needsWorkspace: needs, hubBoard, onOpen }: CardFaceProps) {
  /** Where the preview puts "Try it": beside the name, and so before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const preview = entry.preview;
  const [open, setOpen] = useState(false);
  const opened = (now: boolean) => {
    setOpen(now);
    onOpen?.(now);
  };
  const by = byline(entry, appName);
  const contacts = open && entry.hasScript && entry.contacts.length > 0;
  const facts = by !== null || contacts || (open && (entry.project || entry.playbook)) || entry.wantsSecrets.length > 0 || needs;
  return (
    <>
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {entry.title}
        </h3>
        <div className="preview-try-slot" ref={setTrySlot} />
      </div>
      {entry.description && (
        <p className="gallery-card-desc">{open ? entry.description : firstSentence(entry.description)}</p>
      )}
      <div className="tile gallery-preview" ref={observe(entry.id)} data-entry={entry.id} data-live={live && example && preview ? '' : undefined}>
        {live && example && preview ? (
          // Keyed by the version: every listing seals a new address, and a frame keeps the one it loaded.
          <PreviewFrame
            key={`${entry.id}:${entry.version}`}
            url={preview}
            name={entry.widget}
            example={example.value}
            title={entry.title}
            tokens={tokens}
            onStale={onStale}
            tryIn={trySlot}
            opens
            onOpen={opened}
          />
        ) : (
          <div className="gallery-plain" aria-hidden="true">
            <span>{entry.title}</span>
          </div>
        )}
      </div>
      {facts && (
        <ul className="gallery-facts">
          {by !== null && <li className="gallery-by">{by}</li>}
          {entry.gallery && entry.by.name && <li className="gallery-credit">{t('by {name}', { name: entry.by.name })}</li>}
          {contacts && (
            <li>
              <PlugIcon size={11} /> {t('Gets its data from {hosts}', { hosts: joinAnd(entry.contacts) })}
            </li>
          )}
          {open && entry.project && (
            <li data-testid="gallery-project">
              <PlugIcon size={11} />{' '}
              {entry.gallery
                ? t('Sets up {package} {version} from PyPI, as the gallery has it, reaching {hosts}', { package: entry.project.package, version: entry.project.version, hosts: joinAnd(entry.project.hosts) })
                : t('Sets up {package} {version} from PyPI, reaching {hosts}', { package: entry.project.package, version: entry.project.version, hosts: joinAnd(entry.project.hosts) })}
            </li>
          )}
          {entry.wantsSecrets.map((name) => (
            <li key={name}>
              <KeyIcon size={11} /> {t('Needs {name}', { name })}
            </li>
          ))}
          {open && entry.playbook && <li data-testid="gallery-playbook">{playbookSentence(entry, hubBoard)}</li>}
          {needs && <li data-testid="gallery-needs-workspace">{t('Needs your AI')}</li>}
        </ul>
      )}
    </>
  );
}
