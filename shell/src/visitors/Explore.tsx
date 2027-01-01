// /explore: the pages of this server whose owners chose to be listed. It
// exists only when the instance switches it on (EXPLORE=on); otherwise the hub answers 404.

import { useEffect, useState } from 'react';
import { StandardBackdrop } from '../look/index.ts';
import { AlertIcon, FlagIcon } from '../parts/icons.tsx';
import { MissingTile } from '../parts/MissingTile.tsx';
import { initials } from '../parts/people.ts';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { loadPage, useApplyTheme, useThemeTokens } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { ask, type ListedPages } from '../server/index.ts';
import { refusalOf, useVisitorSession } from './Visitor.tsx';
import { HelpMark, PageFoot } from '../parts/Foot.tsx';

type State = { kind: 'loading' } | { kind: 'ready'; pages: ListedPages['pages'] } | { kind: 'off' } | { kind: 'error' };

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
    ask('GET /api/explore').then(
      ({ pages }) => setState({ kind: 'ready', pages }),
      (error) => setState({ kind: refusalOf(error).kind === 'gone' ? 'off' : 'error' }),
    );
  }, []);

  if (state.kind !== 'ready') {
    return (
      <div className="public-page">
        <StandardBackdrop tokens={tokens} />
        <HelpMark corner />
        <main className="public-status">
          {state.kind === 'loading' && <LoadingRows />}
          {state.kind !== 'loading' && (
            <>
              {state.kind === 'off' ? (
                <MissingTile />
              ) : (
                <span className="public-status-icon" aria-hidden="true">
                  <AlertIcon size={18} />
                </span>
              )}
              <h1 className="status-title">{state.kind === 'off' ? t('Explore is switched off on this server') : t("Can't load this page")}</h1>
              <p className="status-text">{state.kind === 'off' ? t('This server doesn’t list its pages.') : t('Try again in a moment.')}</p>
              {state.kind === 'off' && (
                <a className="button" href="/">
                  {t('To the front page')}
                </a>
              )}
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
        <p className="sub-lead">{t('Pages on this server whose owners want to be found.')}</p>
      </header>
      {state.pages.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{t('No pages listed yet')}</p>
        </div>
      ) : (
        <ul className="explore-list">
          {state.pages.map((page) => (
            <li key={page.handle}>
              <a className="explore-card" href={`/${page.handle}`} onClick={(event) => (event.preventDefault(), loadPage(`/${page.handle}`))}>
                <span className={page.kind === 'page' ? 'avatar avatar-square' : 'avatar'} aria-hidden="true">
                  {initials(page.name)}
                </span>
                <span className="explore-names">
                  <span className="explore-name">
                    {page.name}
                    {page.kind === 'page' && <FlagIcon size={11} />}
                  </span>
                  <span className="explore-handle">@{page.handle}</span>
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
