// Three of the product's starters under the form of the sign-in page, to touch before signing up:
// only on a hub where anyone may register, and only where no task waits for the sign-in (BoardApp.tsx).
// They are the cards of the visitor's gallery (VisitorGallery.tsx), "Sign up to take it" included.
//
// The page is for signing in first, and most who open it do that and never scroll. So the first screen
// ends with this part's heading (styles.css, .auth-more), which costs no request; the visitor's list is
// asked for once the tiles' place is in sight, and each tile's document once its own card is. When the
// list fails or takes too long, the whole part is gone and the page is as it is without it: the link
// to the gallery in the card above stays the way there.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ThemeTokens, VisitorEntry } from '../shared/index.ts';
import type { BoardClient } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { useServerOptions } from './Foot.tsx';
import { useLivePreviews } from './GalleryCards.tsx';
import { VisitorCard } from './VisitorGallery.tsx';

/** The shopping list, shared costs and chores: what people share a home with, and each needs no script. */
const TO_TRY: readonly string[] = ['st_shopping', 'st_owes', 'st_chores'];
/** Only what is in sight loads, nothing near it. */
const IN_SIGHT = '0px';
/** A list that takes longer counts as failed. */
const LIST_WITHIN_MS = 8000;
const nothing = () => {};

export function StartersToTry({ client, tokens }: { client: BoardClient; tokens: ThemeTokens }) {
  const lang = useLanguage();
  const options = useServerOptions();
  const headingId = useId();
  const place = useRef<HTMLDivElement>(null);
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
  }, []);

  const [entries, setEntries] = useState<VisitorEntry[] | 'failed' | null>(null);
  useEffect(() => {
    if (!seen) return;
    let current = true;
    // In another language, the cards that are there stay until the new ones come.
    const fail = () => current && setEntries((before) => before ?? 'failed');
    const timer = window.setTimeout(fail, LIST_WITHIN_MS);
    client
      .visitorGallery(lang)
      // A starter an administrator hid is not in the list, and not here.
      .then((answer) => current && setEntries(TO_TRY.flatMap((id) => answer.entries.find((entry) => entry.id === id) ?? [])), fail)
      .finally(() => window.clearTimeout(timer));
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [client, lang, seen]);

  const cards = Array.isArray(entries) ? entries : null;
  const order = useMemo(() => (cards ?? []).map((entry) => entry.id), [cards]);
  const { ids, observe } = useLivePreviews(order, IN_SIGHT);
  /** Three frames may stay: scrolled away and back, a tile still holds what was tried in it. */
  const [live, setLive] = useState<ReadonlySet<string>>(() => new Set());
  if ([...ids].some((id) => !live.has(id))) setLive(new Set([...live, ...ids]));
  if (entries === 'failed' || cards?.length === 0) return null;
  return (
    <section className="auth-more" aria-labelledby={headingId} data-testid="starters-to-try">
      <h2 id={headingId} className="auth-more-title">
        {t('Try a few tiles')}
      </h2>
      <p className="auth-more-text">{t('This is only for trying out: the data is made up, and nothing is saved.')}</p>
      <div ref={place} className="gallery-grid">
        {!cards && <p className="auth-more-text">{t('Loading…')}</p>}
        {cards?.map((entry) => (
          <VisitorCard key={entry.id} entry={entry} tokens={tokens} live={live} observe={observe} onStale={nothing} appName={options?.appName ?? ''} full={options?.accountsLeft === 0} starterSaid />
        ))}
      </div>
      {/* What a new account holds: open registration never makes a workspace by itself. */}
      <p className="auth-more-text">{t('Using tiles needs no AI. To build your own, you need your own AI and a workspace for it to work in; a new board here starts without one.')}</p>
      <p className="auth-more-text">
        <a className="auth-link" href="/gallery" onClick={linkTo('/gallery')}>
          {t('See the whole gallery')}
        </a>
      </p>
    </section>
  );
}
