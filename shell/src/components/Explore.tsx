// /explore: the pages of this server whose owners chose to be listed. It
// exists only when the instance switches it on (EXPLORE=on); otherwise the hub answers 404.

import { useEffect, useState } from 'react';
import type { ExploreResponse } from '@tilee/hub/shared';
import { loadPage } from '../client.ts';
import { hubGet } from '../reach.ts';
import { useApplyTheme, useThemeTokens } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { AlertIcon, FlagIcon, LockIcon } from './icons.tsx';
import { StandardBackdrop } from './Backdrop.tsx';
import { HelpMark, PageFoot } from './Foot.tsx';
import { useVisitorSession } from './PageView.tsx';
import { initials } from './people.ts';

type State = { kind: 'loading' } | { kind: 'ready'; pages: ExploreResponse['pages'] } | { kind: 'off' } | { kind: 'error' };

export function ExploreView() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const tokens = useThemeTokens(undefined);
  useApplyTheme(tokens, true, true);
  // Anyone may open it: a visitor with a session sees it in their account's language, one without gets the switch.
  const session = useVisitorSession(undefined);
  // The server's links, and for a visitor without a session the language switch.
  const foot = <PageFoot language={session === false} />;
  const title = t('Explore');
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    hubGet('/api/explore', { headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (res.status === 404) setState({ kind: 'off' });
        else if (!res.ok) setState({ kind: 'error' });
        else setState({ kind: 'ready', pages: ((await res.json()) as ExploreResponse).pages });
      })
      .catch(() => setState({ kind: 'error' }));
  }, []);

  if (state.kind !== 'ready') {
    return (
      <div className="public-page">
        <StandardBackdrop tokens={tokens} />
        <HelpMark corner />
        <main className="public-status">
          {state.kind === 'loading' && <p className="status-text status-loading">{t('Loading…')}</p>}
          {state.kind !== 'loading' && (
            <>
              <span className="public-status-icon" aria-hidden="true">
                {state.kind === 'off' ? <LockIcon size={18} /> : <AlertIcon size={18} />}
              </span>
              <h1 className="status-title">{state.kind === 'off' ? t('Explore is not on here') : t("Can't load this page")}</h1>
              <p className="status-text">{state.kind === 'off' ? t('This server does not list its pages.') : t('Try again in a moment.')}</p>
            </>
          )}
        </main>
        {foot}
      </div>
    );
  }
  return (
    <div className="page explore-page">
      <StandardBackdrop tokens={tokens} />
      <HelpMark corner />
      <header className="sub-intro">
        <h1 className="sub-title">{t('Explore')}</h1>
        <p className="sub-lead">{t('Pages of this server whose owners chose to be listed here.')}</p>
      </header>
      {state.pages.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{t('No pages listed yet')}</p>
        </div>
      ) : (
        <ul className="explore-list">
          {state.pages.map((page) => (
            <li key={page.id}>
              <a className="explore-card" href={`/${page.id}`} onClick={(event) => (event.preventDefault(), loadPage(`/${page.id}`))}>
                <span className={page.kind === 'page' ? 'avatar avatar-square' : 'avatar'} aria-hidden="true">
                  {initials(page.name)}
                </span>
                <span className="explore-names">
                  <span className="explore-name">
                    {page.name}
                    {page.kind === 'page' && <FlagIcon size={11} />}
                  </span>
                  <span className="explore-handle">@{page.id}</span>
                  {page.about && <span className="explore-about">{page.about}</span>}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {foot}
    </div>
  );
}
