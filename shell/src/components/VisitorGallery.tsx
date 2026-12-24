// /gallery for a visitor without an account, only on a hub where anyone may register (the hub's
// `registration` is `open`); on every other hub the address shows the sign-in page, as before. The
// starters of the product and the ideas of the galleries the hub follows, each with its live preview
// and its made-up example (one answer of the hub, the same for everyone), the word search and the
// filter by kind filtered in the page (no request to the hub's search), and one action: register.
// "Sign up to take it" keeps the chosen card in this browser's session (chosen-tile.ts) and leads
// to the sign-up; once the person reaches their own gallery, that card is shown and marked
// (Gallery.tsx). Nothing is taken for them.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SigninOptions, ThemeTokens, VisitorEntry } from '../shared/index.ts';
import { errorSentence, type BoardClient } from '../client.ts';
import { keepChosenTile } from '../chosen-tile.ts';
import { entriesFor, entryMatches, needsWorkspace, type GalleryFilter } from '../gallery.ts';
import { linkTo, navigate } from '../hooks.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { SignInPage } from './Account.tsx';
import { HelpMark, PageFoot } from './Foot.tsx';
import { CardFace, GalleryFilters, GallerySection, useLivePreviews } from './GalleryCards.tsx';
import { BoardMark, SearchIcon } from './icons.tsx';
import { noBoardLeft } from './Mail.tsx';

/** The kinds a visitor can filter by: there are no people's tiles and no ideas in words for them. */
const FILTERS: readonly GalleryFilter[] = ['all', 'starters', 'galleries'];

/** /gallery without a session: the visitor's gallery where anyone may register, else the sign-in page. */
export function VisitorGalleryPage({ client, tokens }: { client: BoardClient; tokens: ThemeTokens }) {
  const [options, setOptions] = useState<SigninOptions | 'failed' | null>(null);
  useEffect(() => {
    let active = true;
    client.signinOptions().then(
      (answer) => active && setOptions(answer),
      () => active && setOptions('failed'),
    );
    return () => {
      active = false;
    };
  }, [client]);
  if (options === null) return null;
  if (options === 'failed' || options.registration !== 'open') return <SignInPage client={client} />;
  return <VisitorGallery client={client} options={options} tokens={tokens} />;
}

function VisitorGallery({ client, options, tokens }: { client: BoardClient; options: SigninOptions; tokens: ThemeTokens }) {
  const lang = useLanguage();
  const app = options.appName;
  const title = t('Gallery');
  useEffect(() => {
    document.title = [title, app].join(' · ');
  }, [title, app]);

  const [entries, setEntries] = useState<VisitorEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let current = true;
    client.visitorGallery(lang).then(
      (answer) => {
        if (!current) return;
        setEntries(answer.entries);
        setError(null);
      },
      (failure: unknown) => current && setError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, [client, lang, reloads]);
  /** A frame whose document did not start asks for the list again, at most every 20 seconds. */
  const lastStale = useRef(0);
  const onStale = useCallback(() => {
    if (Date.now() - lastStale.current < 20_000) return;
    lastStale.current = Date.now();
    setReloads((n) => n + 1);
  }, []);

  const [filter, setFilter] = useState<GalleryFilter>('all');
  const [query, setQuery] = useState('');
  const q = query.trim();
  const shown = useMemo(() => (entries ? entriesFor(filter, entries).filter((e) => entryMatches(e, q)) : []), [entries, filter, q]);
  const starters = shown.filter((e) => e.starter);
  const shared = shown.filter((e) => e.gallery);
  const order = useMemo(() => (q ? shown : [...starters, ...shared]).map((e) => e.id), [q, shown, starters, shared]);
  const live = useLivePreviews(order);
  // With no place left, the sign-in page's words, and nothing that leads on.
  const full = options.accountsLeft === 0;
  const cardProps = { tokens, live: live.ids, observe: live.observe, onStale, appName: app, full };

  return (
    <div className="page page-sub gallery-page visitor-gallery">
      <header className="topbar">
        <div className="topbar-heading visitor-brand">
          <BoardMark size={24} />
          <span className="visitor-brand-name">{app}</span>
          <HelpMark />
        </div>
        <div className="topbar-actions">
          <a className="button" href="/" onClick={linkTo('/')}>
            {t('Sign in')}
          </a>
          {!full && (
            <a className="button button-primary" href="/signup" onClick={linkTo('/signup')}>
              {t('Sign up')}
            </a>
          )}
        </div>
      </header>
      <main className="sub-main">
        <div className="sub-intro">
          <h1 className="sub-title">{title}</h1>
          <p className="sub-lead">{t('Small apps for you and the people around you, built by your own AI.')}</p>
          <p className="sub-lead">{t('Ready-made tiles you can take onto your board once you have one. Each one shows made-up data, never anybody’s own.')}</p>
          {full && (
            <p className="sub-lead" data-testid="accounts-left">
              {noBoardLeft()}
            </p>
          )}
        </div>
        <div className="gallery-tools">
          <GalleryFilters filter={filter} values={FILTERS} onFilter={setFilter} />
          <label className="gallery-search">
            <span className="sr-only">{t('Search the gallery')}</span>
            <SearchIcon size={14} />
            <input className="input" type="search" value={query} maxLength={500} placeholder={t('Search the gallery')} onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        <p className="sr-only" role="status" aria-live="polite">
          {q && entries ? t('{n} tile found|{n} tiles found', { n: shown.length }) : ''}
        </p>
        {error && (
          <p className="panel-notice" data-tone="danger" role="alert">
            {error}
          </p>
        )}
        {!entries && !error && <p className="sub-empty">{t('Loading…')}</p>}
        {entries && q && (
          <GallerySection heading={t('Tiles that fit')} empty={t('No tile here fits “{q}”.', { q })} count={shown.length} id="gallery-found">
            {shown.map((entry) => (
              <VisitorCard key={entry.id} entry={entry} {...cardProps} />
            ))}
          </GallerySection>
        )}
        {entries && !q && (filter === 'all' || filter === 'starters') && (
          <GallerySection heading={t('Starters')} text={t('They come with {app} and work without an account, a key or a secret.', { app })} empty={t('No starters are shown on this server.')} count={starters.length} id="gallery-starters">
            {starters.map((entry) => (
              <VisitorCard key={entry.id} entry={entry} {...cardProps} starterSaid />
            ))}
          </GallerySection>
        )}
        {entries && !q && (filter === 'all' || filter === 'galleries') && (
          <GallerySection
            heading={t('From galleries')}
            text={t('Tiles that people gave to everyone, from the galleries this server follows. Each card says which gallery it comes from; its page was written by someone outside this server.')}
            empty={t('No tile of a gallery is shown on this server.')}
            count={shared.length}
            id="gallery-shared"
            hideEmpty={filter === 'all'}
          >
            {shared.map((entry) => (
              <VisitorCard key={entry.id} entry={entry} {...cardProps} />
            ))}
          </GallerySection>
        )}
      </main>
      <PageFoot options={options} language />
    </div>
  );
}

interface VisitorCardProps {
  entry: VisitorEntry;
  tokens: ThemeTokens;
  live: ReadonlySet<string>;
  observe: (id: string) => (element: HTMLElement | null) => void;
  onStale: () => void;
  appName: string;
  /** No place is left on the server: the card says so in place of its action. */
  full: boolean;
  /** What stands above the card says that it is a starter. */
  starterSaid?: boolean;
}

export function VisitorCard({ entry, tokens, live, observe, onStale, appName, full, starterSaid }: VisitorCardProps) {
  const titleId = useId();
  return (
    <article className="gallery-card" aria-labelledby={titleId} data-entry={entry.id} data-starter={entry.starter ? '' : undefined} data-gallery={entry.gallery ? entry.gallery.id : undefined}>
      {/* A new account starts with a board on the hub: open registration never makes a workspace by itself. */}
      <CardFace entry={entry} titleId={titleId} live={live.has(entry.id)} example={{ value: entry.example }} tokens={tokens} observe={observe} onStale={onStale} appName={appName} needsWorkspace={needsWorkspace(entry, true)} hubBoard starterSaid={starterSaid} />
      <div className="gallery-actions">
        {full ? (
          <p className="field-hint">{noBoardLeft()}</p>
        ) : (
          <button
            type="button"
            className="button button-primary"
            aria-describedby={titleId}
            onClick={() => {
              keepChosenTile(entry.id);
              navigate('/signup');
            }}
          >
            {t('Sign up to take it')}
          </button>
        )}
      </div>
    </article>
  );
}
