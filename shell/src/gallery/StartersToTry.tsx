// Three of the product's starters on the front page (FrontPage.tsx), to touch before signing up. They are the cards of the
// visitor's gallery (VisitorGallery.tsx), "Sign up to use it" included.
//
// Many who open the page never scroll. So the visitor's list is asked for once the tiles' place is in sight, and each
// tile's document once its own card is. When the list fails or takes too long, the whole part is gone: the page's links to
// the gallery stay the way there.

import { useEffect, useId, useRef, useState } from 'react';
import { LoadingCards } from '../parts/Skeleton.tsx';
import { linkTo } from '../parts/hooks.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { useServerOptions } from '../parts/Foot.tsx';
import type { VisitorEntry } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { visitorEntries } from './library.ts';
import { useLivePreviews } from './previews.ts';
import { useTried } from './trying.ts';
import { VisitorCard } from './VisitorGallery.tsx';

/** The shopping list, shared costs and chores: what people share a home with, and each needs no script. */
const TO_TRY: readonly string[] = ['st_shopping', 'st_owes', 'st_chores'];
/** Only what is in sight loads, nothing near it. */
const IN_SIGHT = '0px';
/** A list that takes longer counts as failed. */
const LIST_WITHIN_MS = 8000;
const nothing = () => {};

/** Whether `place` was in sight once. */
function useSeen(place: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!place.current || typeof IntersectionObserver === 'undefined') return;
    const watcher = new IntersectionObserver((records) => {
      if (!records.some((record) => record.isIntersecting)) return;
      watcher.disconnect();
      setSeen(true);
    });
    watcher.observe(place.current);
    return () => watcher.disconnect();
  }, [place]);
  return seen;
}

/** The three, once they are `wanted`; null while they load. */
function useToTry(wanted: boolean): VisitorEntry[] | 'failed' | null {
  const lang = useLanguage();
  const [entries, setEntries] = useState<VisitorEntry[] | 'failed' | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    // In another language, the cards that are there stay until the new ones come.
    const fail = () => current && setEntries((before) => before ?? 'failed');
    const timer = window.setTimeout(fail, LIST_WITHIN_MS);
    visitorEntries()
      // A starter an administrator hid is not in the list, and not here.
      .then((all) => current && setEntries(TO_TRY.flatMap((id) => all.find((entry) => entry.id === id) ?? [])), fail)
      .finally(() => window.clearTimeout(timer));
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [lang, wanted]);
  return entries;
}

/** `id`: the part's place in the page, for a link to it. */
export function StartersToTry({ id, tokens }: { id: string; tokens: ThemeTokens }) {
  const options = useServerOptions();
  const headingId = useId();
  const place = useRef<HTMLDivElement>(null);
  const seen = useSeen(place);
  // A link to one that stands open needs no scrolling.
  const linked = useTried() !== null;
  const entries = useToTry(seen || linked);
  const cards = Array.isArray(entries) ? entries : null;
  const { ids, observe } = useLivePreviews((cards ?? []).map((entry) => entry.id), IN_SIGHT);
  /** Three frames may stay: scrolled away and back, none loads again. */
  const [live, setLive] = useState<ReadonlySet<string>>(() => new Set());
  if ([...ids].some((one) => !live.has(one))) setLive(new Set([...live, ...ids]));
  if (entries === 'failed' || cards?.length === 0) return null;
  return (
    <section className="auth-more" id={id} aria-labelledby={headingId} data-testid="starters-to-try">
      <h2 id={headingId} className="auth-more-title">
        {t('Try a few tiles')}
      </h2>
      <div ref={place} className={cards ? 'auth-more-tiles gallery-grid' : 'auth-more-tiles'}>
        {!cards && <LoadingCards n={3} />}
        {cards?.map((entry) => (
          <VisitorCard key={entry.id} entry={entry} cards={{ tokens, live: { ids: live, observe }, onStale: nothing, appName: options?.appName ?? '' }} full={options?.accountsLeft === 0} />
        ))}
      </div>
      {/* What a new account holds: open registration never makes a workspace by itself. */}
      <p className="auth-more-text">{t('You don’t need an AI to use tiles. To build your own, connect one you already have, such as Claude or ChatGPT.')}</p>
      <p className="auth-more-text">
        <a className="auth-link" href="/gallery" onClick={linkTo('/gallery')}>
          {t('See the whole gallery')}
        </a>
      </p>
    </section>
  );
}
