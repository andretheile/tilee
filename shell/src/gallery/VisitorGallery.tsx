// /gallery for a visitor without an account, only on a hub where anyone may register (the hub's `registration` is `open`);
// on every other hub the address shows the sign-in page. The starters of the product and the ideas of the galleries the hub
// follows, each with its live preview and its made-up example (one answer of the hub, the same for everyone), the word
// search and the filter by kind filtered in the page (no request to the hub's search), and one action: register. "Sign up
// to take it" keeps the chosen card in this browser's session (entry/signing-in/chosen-tile.ts) and leads to the sign-up; once the person
// reaches their own gallery, that card is shown and marked (GalleryPage.tsx). Nothing is taken for them.

import { useEffect, useId } from 'react';
import { BoardMark } from '../parts/icons.tsx';
import { LoadingCards } from '../parts/Skeleton.tsx';
import { keepChosenTile, noBoardLeft } from '../entry/index.ts';
import { linkTo, navigate } from '../parts/hooks.ts';
import { useKeptPlace } from '../parts/kept-place.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { HelpMark, PageFoot } from '../parts/Foot.tsx';
import { useAnswer } from '../parts/use-answer.ts';
import { askSigninOptions, errorSentence, type SigninOptions, type VisitorEntry } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { LOGIN_PATH } from '../words/login-path.ts';
import { CardFace, type CardsHere } from './CardFace.tsx';
import { visitorEntries } from './library.ts';
import { needsWorkspace } from './needs.ts';
import { OpenedEntry } from './OpenedEntry.tsx';
import { useLivePreviews, useStale } from './previews.ts';
import { entriesFor, entryMatches, type GalleryFilter } from './search.ts';
import { FoundShelf, GalleriesShelf, GalleryTools, StartersShelf, useGalleryView } from './Shelves.tsx';

/** The kinds a visitor can filter by: there are no people's tiles and no ideas in words for them. */
const FILTERS: readonly GalleryFilter[] = ['all', 'starters', 'galleries'];

/** /gallery without a session: the visitor's gallery where anyone may register, else the sign-in page (`signIn`). */
export function VisitorGalleryPage({ tokens, signIn }: { tokens: ThemeTokens; signIn: React.ReactNode }) {
  const { value: options, error } = useAnswer(askSigninOptions, []);
  if (!options && !error) return null;
  return options?.registration === 'open' ? <VisitorGallery options={options} tokens={tokens} /> : signIn;
}

function VisitorGallery({ options, tokens }: { options: SigninOptions; tokens: ThemeTokens }) {
  const lang = useLanguage();
  const app = options.appName;
  const title = t('Gallery');
  useKeptPlace();
  useEffect(() => {
    document.title = [title, app].join(' · ');
  }, [title, app]);

  const { value: entries, error, again } = useAnswer(visitorEntries, [lang]);
  const view = useGalleryView(FILTERS);
  const { filter, q } = view;
  const shown = entries ? entriesFor(filter, entries).filter((entry) => entryMatches(entry, q)) : [];
  const starters = shown.filter((entry) => entry.starter);
  const shared = shown.filter((entry) => entry.gallery);
  const live = useLivePreviews((q ? shown : [...starters, ...shared]).map((entry) => entry.id));
  const cards: CardsHere = { tokens, live, onStale: useStale(again), appName: app };
  // With no place left, the sign-in page's words, and nothing that leads on.
  const full = options.accountsLeft === 0;
  const cardsOf = (some: readonly VisitorEntry[]) => some.map((entry) => <VisitorCard key={entry.id} entry={entry} cards={cards} full={full} />);

  return (
    <div className="page page-sub gallery-page visitor-gallery">
      <VisitorBar app={app} full={full} />
      <main className="sub-main">
        <div className="sub-intro">
          <h1 className="sub-title">{title}</h1>
          <p className="sub-lead">{t('Personal apps you can change until they fit.')}</p>
          <p className="sub-lead">{t('All tiles here show example data.')}</p>
          {full && (
            <p className="sub-lead" data-testid="accounts-left">
              {noBoardLeft()}
            </p>
          )}
        </div>
        <GalleryTools view={view} values={FILTERS} />
        <p className="sr-only" role="status" aria-live="polite">
          {q && entries ? t('{n} tile found|{n} tiles found', { n: shown.length }) : ''}
        </p>
        {error !== null && (
          <p className="panel-notice" data-tone="danger" role="alert">
            {errorSentence(error)}
          </p>
        )}
        {!entries && error === null && <LoadingCards n={8} headed />}
        {entries && q && (
          <FoundShelf q={q} count={shown.length}>
            {cardsOf(shown)}
          </FoundShelf>
        )}
        {entries && !q && (
          <>
            <StartersShelf filter={filter} count={starters.length}>
              {cardsOf(starters)}
            </StartersShelf>
            <GalleriesShelf filter={filter} count={shared.length}>
              {cardsOf(shared)}
            </GalleriesShelf>
          </>
        )}
      </main>
      <PageFoot options={options} language />
    </div>
  );
}

function VisitorBar({ app, full }: { app: string; full: boolean }) {
  return (
    <header className="topbar">
      <div className="topbar-heading visitor-brand">
        <BoardMark size={24} />
        <span className="visitor-brand-name">{app}</span>
        <HelpMark />
      </div>
      <div className="topbar-actions">
        <a className="button" href={LOGIN_PATH} onClick={linkTo(LOGIN_PATH)}>
          {t('Sign in')}
        </a>
        {!full && (
          <a className="button button-primary" href="/signup" onClick={linkTo('/signup')}>
            {t('Sign up')}
          </a>
        )}
      </div>
    </header>
  );
}

/** `full`: no place is left on the server: the card says so in place of its action. */
export function VisitorCard({ entry, cards, full }: { entry: VisitorEntry; cards: CardsHere; full: boolean }) {
  const titleId = useId();
  // A new account starts with a board on the hub: open registration never makes a workspace by itself.
  const shown = { ...cards, entry, example: { value: entry.example, wide: entry.wide }, needsWorkspace: needsWorkspace(entry, true), onHub: true };
  const signUp = (primary: boolean) =>
    full ? (
      <p className="field-hint">{noBoardLeft()}</p>
    ) : (
      <button
        type="button"
        className={primary ? 'button button-primary' : 'button'}
        aria-describedby={titleId}
        onClick={() => {
          keepChosenTile(entry.id);
          navigate('/signup');
        }}
      >
        {t('Sign up to take it')}
      </button>
    );
  return (
    <>
      <article className="gallery-card" aria-labelledby={titleId} data-entry={entry.id} data-starter={entry.starter ? '' : undefined} data-gallery={entry.gallery ? entry.gallery.id : undefined}>
        <CardFace {...shown} titleId={titleId} />
        <div className="gallery-actions">{signUp(false)}</div>
      </article>
      <OpenedEntry {...shown}>{signUp(true)}</OpenedEntry>
    </>
  );
}
