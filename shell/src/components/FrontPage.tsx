// What a stranger sees first at `/` of a server on which anyone may make a board: what this is in a
// few words and one picture, the way to a board of one's own, and three tiles to try. Whoever has a board goes
// on to the sign-in page at LOGIN_PATH. Everywhere else, and where something waits for the person's sign-in or
// is to be told there, `/` is the sign-in page itself (SignInPage in Account.tsx decides).

import { useEffect } from 'react';
import { SOURCE_REPOSITORY_URL, type SigninOptions, type ThemeTokens } from '../shared/index.ts';
import type { BoardClient } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { LOGIN_PATH } from '../login-path.ts';
import { FamilyWeek } from './FamilyWeek.tsx';
import { HELP_PATH, PageFoot } from './Foot.tsx';
import { BoardMark } from './icons.tsx';
import { boardsLeft, noBoardLeft } from './Mail.tsx';
import { STARTERS_TO_TRY_ID, StartersToTry } from './StartersToTry.tsx';

export function FrontPage({ client, tokens, options }: { client: BoardClient; tokens: ThemeTokens; options: SigninOptions }) {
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
            {left && (
              <p className="front-left" data-testid="accounts-left">
                {left}
              </p>
            )}
          </div>
          <FamilyWeek />
        </div>
        <StartersToTry client={client} tokens={tokens} />
      </main>
      <PageFoot language />
    </div>
  );
}

/** To the tiles further down; where they did not come, the link leads to the gallery as it says. */
function toTiles(event: React.MouseEvent<HTMLAnchorElement>): void {
  const part = document.getElementById(STARTERS_TO_TRY_ID);
  if (!part || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return linkTo('/gallery')(event);
  event.preventDefault();
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  part.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
}
