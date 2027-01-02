// One's own page at its address while it is off.

import { BackIcon, PageIcon } from '../parts/icons.tsx';
import { loadPage } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { ask } from '../server/index.ts';
import { settingsPath } from '../words/settings-place.ts';
import { whoIsHere } from './Visitor.tsx';

/** `waiting`: how many tiles are marked "On my page". */
export interface OwnPage {
  waiting: number;
}

/**
 * The hub answers a page that is off as it answers an unknown handle,
 * to its owner too; the page asks the session's own paths whether this visitor is the signed-in owner
 * of `handle` with the page off, and how many tiles are marked "On my page". Nothing about the
 * handle is asked of the hub, so a visitor who is not its owner learns nothing from it. Null for
 * anyone else, without pages on this server, and for a handle that cannot have a page.
 */
export async function ownPageOff(handle: string): Promise<OwnPage | null> {
  try {
    if ((await whoIsHere())?.user.handle !== handle) return null;
    const page = await ask('GET /api/me/page');
    if (page.enabled || page.unavailable) return null;
    const { widgets } = await ask('GET /api/shares').catch(() => ({ widgets: {} }));
    return { waiting: Object.values(widgets).filter((audience) => audience.page).length };
  } catch {
    return null;
  }
}

/**
 * What its owner sees there: that it is off, that nobody else can see it, how many widgets wait on it, and the way to the
 * page settings, where it is switched on.
 */
export function OwnPageOff({ waiting }: { waiting: number }) {
  return (
    <section className="own-page-off" aria-labelledby="own-page-off" data-testid="own-page-off">
      <span className="public-status-icon" aria-hidden="true">
        <PageIcon size={18} />
      </span>
      <h1 className="status-title" id="own-page-off">
        {t('Your page is off')}
      </h1>
      <p className="status-text">{t('Only you can see it. For everyone else, there’s no page at this address.')}</p>
      {waiting > 0 && (
        <p className="status-text" data-testid="own-page-waiting">
          {t('{n} tile is set to show on your page. It appears when you switch the page on.|{n} tiles are set to show on your page. They appear when you switch the page on.', { n: waiting })}
        </p>
      )}
      <div className="own-page-off-actions">
        <a className="button button-primary" href={settingsPath('page')} onClick={(event) => (event.preventDefault(), loadPage(settingsPath('page')))}>
          <PageIcon size={13} />
          {t('Open page settings')}
        </a>
        <a className="button" href="/" onClick={(event) => (event.preventDefault(), loadPage('/'))}>
          <BackIcon size={13} />
          {t('Back to your board')}
        </a>
      </div>
    </section>
  );
}
