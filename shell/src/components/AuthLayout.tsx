// The frame of every page outside the board that is a card with a title: signing in, a link that was
// sent, an app's request for access, and the operator's texts.

import { useEffect } from 'react';
import { GALLERY_REPOSITORY_URL, SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { knownAppName } from '../signin-options.ts';
import { HelpMark, PageFoot } from './Foot.tsx';
import { BoardMark } from './icons.tsx';
import { SampleBoard } from './SampleBoard.tsx';

/**
 * `more` stands under all of it, in the page's whole width: the tiles to try of the sign-in page.
 * `sample`: a page a person arrives on, whose panel shows a small board (SampleBoard.tsx).
 * `about`: what this server is, which the browser's title then says beside its name, instead of the card's title.
 */
export function AuthLayout({ title, about, lead, children, wide = false, sample = false, more }: { title: string; about?: string; lead?: React.ReactNode; children: React.ReactNode; wide?: boolean; sample?: boolean; more?: React.ReactNode }) {
  const app = knownAppName();
  useEffect(() => {
    document.title = about ? `${app} · ${about}` : title;
  }, [title, about, app]);
  return (
    <div className="auth-page">
      <div className="auth-column">
        <div className={wide ? 'auth-shell auth-shell-wide' : 'auth-shell'}>
          <aside className="auth-aside">
            <div className="auth-brand">
              <BoardMark size={26} />
              <span className="auth-brand-name">{app}</span>
              <HelpMark />
            </div>
            {/* What this is, in one sentence; the help says more. */}
            <p className="auth-text">{t('Small apps for you and the people around you, built by your own AI.')}</p>
            {sample && <SampleBoard />}
            <RepositoryLinks className="auth-links" />
          </aside>
          <main className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>
            <h1 className="auth-title">{title}</h1>
            {lead && <p className="auth-lead">{lead}</p>}
            {children}
          </main>
        </div>
        {/* On narrow screens the panel is a strip above the form, and its links stand under the card. */}
        <RepositoryLinks className="auth-links auth-links-below" />
      </div>
      {/* On narrow screens the panel's "?" stands at the page's corner. */}
      <HelpMark corner className="auth-help-below" />
      {/* The server's links and, as none of these pages has a session, the language switch. */}
      <PageFoot language />
      {more}
    </div>
  );
}

/** The product's source and its gallery, each opened in a new tab. */
function RepositoryLinks({ className }: { className: string }) {
  return (
    <div className={className}>
      <a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
        {t('Source on GitHub')}
      </a>
      <a href={GALLERY_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
        {t('Gallery on GitHub')}
      </a>
    </div>
  );
}
