// The bar over the pages that a stranger reads before they have a board: the front page, what Tilee is, and how to have
// one of one's own. It is the same on each of them, and in the main script, so that it stands still while the next page comes.

import { SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { useAppName } from '../server/index.ts';
import { LOGIN_PATH } from '../words/login-path.ts';
import { HELP_PATH, useServerOptions } from './Foot.tsx';
import { BoardMark } from './icons.tsx';
import { linkTo } from './hooks.ts';

/** What Tilee is, and what speaks for it (page/AboutPage.tsx). */
const ABOUT_PATH = '/about';

/** `here`: the page it stands on. */
export function FrontBar({ here }: { here: 'front' | 'about' | 'selfhost' }) {
  const options = useServerOptions();
  const app = useAppName();
  // Where nobody can come by themselves, a stranger has neither a front page nor the gallery.
  const open = !options || (options.registration === 'open' && options.codes);
  const brand = (
    <>
      <BoardMark size={26} />
      <span className="auth-brand-name">{app}</span>
    </>
  );
  return (
    <header className="front-bar">
      {here === 'front' ? (
        <div className="auth-brand">{brand}</div>
      ) : (
        <a className="auth-brand front-home" href="/" onClick={linkTo('/')}>
          {brand}
        </a>
      )}
      <nav className="front-links" aria-label={t('More about {app}', { app })}>
        {open && (
          <>
            <a className="front-link front-link-about" href={ABOUT_PATH} onClick={linkTo(ABOUT_PATH)} aria-current={here === 'about' ? 'page' : undefined}>
              {t('What is {app}?', { app })}
            </a>
            <a className="front-link front-link-wide" href="/gallery" onClick={linkTo('/gallery')}>
              {t('Gallery')}
            </a>
          </>
        )}
        <a className="front-link front-link-help" href={HELP_PATH} onClick={linkTo(HELP_PATH)}>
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
  );
}
