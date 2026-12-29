// What a stranger sees first at `/` of a server on which anyone may make a board: what this is in a
// few words and one picture, the way to a board of one's own, and three tiles to try. Whoever has a board goes
// on to the sign-in page at LOGIN_PATH. Everywhere else, and where something waits for the person's sign-in or
// is to be told there, `/` is the sign-in page itself (SignInPage.tsx decides).

import { useEffect } from 'react';
import { SOURCE_REPOSITORY_URL } from '../../shared/index.ts';
import { linkTo } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { LOGIN_PATH } from '../../words/login-path.ts';
import { BoardMark } from '../../parts/icons.tsx';
import { HELP_PATH, PageFoot } from '../../parts/Foot.tsx';
import type { SigninOptions } from '../../server/index.ts';
import { boardsLeft, noBoardLeft } from '../mail-words.ts';
import { FamilyWeek } from './FamilyWeek.tsx';

/** How to have a Tilee of one's own (page/SelfHostPage.tsx). */
const SELF_HOST_PATH = '/selfhost';
/** The tiles' place in the page, for the link to them. */
const TILES_ID = 'starters-to-try';

/** `tiles`: the three tiles to try, given their place in the page. */
export function FrontPage({ options, tiles }: { options: SigninOptions; tiles: (id: string) => React.ReactNode }) {
  const app = options.appName;
  // The browser's title says what this is, as a search engine shows it too (crates/hub/src/page/search_engines.rs).
  const what = t('Personal apps you can change until they fit.').replace(/\.$/, '');
  useEffect(() => {
    document.title = `${app} · ${what}`;
  }, [app, what]);
  const full = options.accountsLeft === 0;
  const left = full ? noBoardLeft() : boardsLeft(options.accountsLeft);
  return (
    <div className="front-page">
      <header className="front-bar">
        <div className="auth-brand">
          <BoardMark size={26} />
          <span className="auth-brand-name">{app}</span>
        </div>
        <nav className="front-links" aria-label={t('More about {app}', { app })}>
          <a className="front-link front-link-wide" href="/gallery" onClick={linkTo('/gallery')}>
            {t('Gallery')}
          </a>
          <a className="front-link" href={HELP_PATH} onClick={linkTo(HELP_PATH)}>
            {t('Help')}
          </a>
          <a className="front-link front-link-source" href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer" aria-label={t('Source on GitHub')}>
            GitHub
          </a>
          <a className="button" href={LOGIN_PATH} onClick={linkTo(LOGIN_PATH)}>
            {t('Sign in')}
          </a>
        </nav>
      </header>
      <main className="front-main">
        <div className="front-hero">
          <div>
            <h1 className="front-title">{t('Personal apps you can change until they fit.')}</h1>
            <p className="front-text">{t('They run on {app}, so there is nothing to host. Share them with your family, team or club, and they just use them.', { app })}</p>
            <div className="front-steps">
              {!full && (
                <a className="button button-primary" href="/signup" onClick={linkTo('/signup')}>
                  {t('Create a board')}
                </a>
              )}
              <a className="button" href="/gallery" onClick={toTiles}>
                {t('Try the tiles')}
              </a>
            </div>
            <p className="front-left">
              <a href={SELF_HOST_PATH} onClick={linkTo(SELF_HOST_PATH)}>
                {t('Or run it on a computer at home')}
              </a>
            </p>
            {left && (
              <p className="front-left" data-testid="accounts-left">
                {left}
              </p>
            )}
          </div>
          <FamilyWeek />
        </div>
        {tiles(TILES_ID)}
      </main>
      <PageFoot language />
    </div>
  );
}

/** To the tiles further down; where they did not come, the link leads to the gallery as it says. */
function toTiles(event: React.MouseEvent<HTMLAnchorElement>): void {
  const part = document.getElementById(TILES_ID);
  if (!part || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return linkTo('/gallery')(event);
  event.preventDefault();
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  part.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
}
