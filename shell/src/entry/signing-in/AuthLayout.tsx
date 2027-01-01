// The frame of every page outside the board that is a card with a title: signing in, a link that was
// sent, an app's request for access, and the operator's texts.

import { useEffect } from 'react';
import { GALLERY_REPOSITORY_URL, SOURCE_REPOSITORY_URL } from '../../shared/index.ts';
import { t } from '../../i18n/index.ts';
import { useAppName } from '../../server/index.ts';
import { FormError } from '../forms.tsx';
import { FamilyWeek } from './FamilyWeek.tsx';
import { HelpMark, PageFoot } from '../../parts/Foot.tsx';
import { hasBoards } from '../../parts/has-boards.ts';
import { BoardMark } from '../../parts/icons.tsx';

/**
 * `picture`: a page a person arrives on, whose panel shows what a tile can do for them (FamilyWeek.tsx).
 */
export function AuthLayout({ title, lead, children, wide = false, picture = false }: { title: string; lead?: React.ReactNode; children: React.ReactNode; wide?: boolean; picture?: boolean }) {
  const app = useAppName();
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="auth-page">
      <div className="auth-column">
        <div className={wide ? 'auth-shell auth-shell-wide' : 'auth-shell'}>
          <aside className="auth-aside">
            <div className="auth-brand">
              <BoardMark size={26} />
              <span className="auth-brand-name">{app}</span>
              {hasBoards && <HelpMark />}
            </div>
            {/* What this is, in one sentence; the help says more. */}
            <p className="auth-text">{hasBoards ? t('Personal apps you can change until they fit.') : t('A chat with AI, for the people on this server.')}</p>
            {picture && hasBoards && <FamilyWeek />}
            <RepositoryLinks className="auth-links" />
          </aside>
          <main className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>
            <h1 className="auth-title">{title}</h1>
            {lead && <p className="auth-lead">{lead}</p>}
            {/* Said before an address is typed: without a cookie each code ends in "This page has expired". */}
            {picture && <FormError message={navigator.cookieEnabled ? null : t('Your browser blocks all cookies, and signing in needs one. Allow cookies for this page, then load it again.')} />}
            {children}
          </main>
        </div>
        {/* On narrow screens the panel is a strip above the form, and its links stand under the card. */}
        <RepositoryLinks className="auth-links auth-links-below" />
      </div>
      {/* On narrow screens the panel's "?" stands at the page's corner. */}
      {hasBoards && <HelpMark corner className="auth-help-below" />}
      {/* The server's links and, as none of these pages has a session, the language switch. */}
      <PageFoot language />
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
      {hasBoards && (
        <a href={GALLERY_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
          {t('Gallery on GitHub')}
        </a>
      )}
    </div>
  );
}
