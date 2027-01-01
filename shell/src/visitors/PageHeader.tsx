// What stands over the tiles of somebody's page: whose it is, and for its owner as whom they look at it.

import { ConnectionIndicator, type Connection } from '../parts/Connection.tsx';
import { HelpMark } from '../parts/Foot.tsx';
import { ArrangeIcon, BackIcon, BoardMark, EyeIcon, FlagIcon, PageIcon } from '../parts/icons.tsx';
import { initials } from '../parts/people.ts';
import { loadPage } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { LOGIN_PATH } from '../words/login-path.ts';
import type { AccountPage } from '../server/index.ts';
import { settingsPath } from '../words/settings-place.ts';

export function PageHeader({ page, full, connection }: { page: AccountPage; full: boolean; connection: Connection }) {
  const { owner, viewer } = page;
  const action =
    viewer.kind === 'anonymous' ? (
      <a className="button button-small page-sign-in" href={LOGIN_PATH} onClick={(event) => (event.preventDefault(), loadPage(LOGIN_PATH))}>
        {t('Sign in')}
      </a>
    ) : (
      <a className="button button-small" href="/" onClick={(event) => (event.preventDefault(), loadPage('/'))}>
        <BackIcon size={13} />
        {viewer.kind === 'owner' ? t('Back to your board') : t('Your board')}
      </a>
    );
  return (
    <header className="page-head" data-full={full ? '' : undefined}>
      <div className="page-identity">
      <span className={owner.kind === 'page' ? 'avatar avatar-square page-avatar' : 'avatar page-avatar'} aria-hidden="true">
        {initials(owner.name)}
      </span>
      <div className="page-heading">
        <h1 className="page-name">
          {owner.name} <span className="page-handle">@{owner.handle}</span>
          {owner.kind === 'page' && (
            <span className="page-kind" title={t('This page belongs to a project or a thing. People on this server look after it.')}>
              <FlagIcon size={11} />
              {t('Page')}
            </span>
          )}
        </h1>
        {!full && owner.about && <p className="page-about-line">{owner.about}</p>}
        {!full && (
          <p className="page-made">
            <BoardMark size={11} /> {t('Made by a user of {app}', { app: page.appName })}
          </p>
        )}
      </div>
      </div>
      <div className="page-head-actions">
        <ConnectionIndicator connection={connection} />
        <HelpMark />
        {action}
      </div>
    </header>
  );
}

/** A choice of "view as": the hub's two audiences by their id, a list by its name. */
function viewLabel(view: { id: string; label: string }): string {
  if (view.id === 'public') return t('Anyone');
  if (view.id === 'signed-in') return t('Anyone signed in here');
  return view.id.startsWith('list:') ? t('People on {list}', { list: view.label }) : view.label;
}

/** The owner's "view as": the same page as a stranger, anyone signed in, or a list sees it. */
export function ViewAsBar({ page }: { page: AccountPage }) {
  if (page.viewer.kind !== 'owner') return null;
  const { as, views } = page.viewer;
  // One sentence around the choice: "You see your page as [Anyone] would see it."
  const [before = '', after = ''] = t('You see your page as {who} would see it.', { who: '\u0000' }).split('\u0000');
  return (
    <div className="view-banner view-as" role="region" aria-label={t('View your page as')}>
      <EyeIcon size={15} />
      <label className="view-as-field">
        {before.trim() && <span>{before.trim()}</span>}
        <select
          className="input"
          value={as}
          aria-label={t('View as')}
          onChange={(event) => loadPage(`/${page.owner.handle}${event.target.value === 'public' ? '' : `?as=${encodeURIComponent(event.target.value)}`}`)}
        >
          {views.map((view) => (
            <option key={view.id} value={view.id}>
              {viewLabel(view)}
            </option>
          ))}
        </select>
        {after.trim() && <span>{after.trim()}</span>}
      </label>
      <span className="view-as-actions">
        <a className="button button-small" href="/?arrange=page" onClick={(event) => (event.preventDefault(), loadPage('/?arrange=page'))}>
          <ArrangeIcon size={13} />
          {t('Arrange')}
        </a>
        <a className="button button-small" href={settingsPath('page')} onClick={(event) => (event.preventDefault(), loadPage(settingsPath('page')))}>
          <PageIcon size={13} />
          {t('Settings')}
        </a>
      </span>
    </div>
  );
}
