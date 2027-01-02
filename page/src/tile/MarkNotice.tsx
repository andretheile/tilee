import { useEffect } from 'react';
import { CloseIcon } from '../parts/icons.tsx';
import { linkTo } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { settingsPath } from '../words/settings-place.ts';
import { marked } from './people.ts';

/** How long the notice of marks stays after the last mark it tells of. */
const NOTICE_MS = 12_000;

/**
 * What the person's frames marked in their name lately, said by the page outside the frames,
 * gathered per tile; with the way to see and clear their marks in the settings.
 */
export function MarkNotice() {
  const notice = useHeld(marked);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => marked.set(null), Math.max(0, notice.at + NOTICE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const settings = settingsPath('people');
  return (
    <div className="mark-notice" role="status" aria-live="polite" data-testid="mark-notice">
      <ul>
        {notice.tiles.map((tile) => (
          <li key={tile.key}>
            {[
              tile.set > 0 ? t('You marked 1 thing in “{title}”.|You marked {n} things in “{title}”.', { n: tile.set, title: tile.title }) : null,
              tile.cleared > 0 ? t('You cleared 1 of your marks in “{title}”.|You cleared {n} of your marks in “{title}”.', { n: tile.cleared, title: tile.title }) : null,
              tile.clearedAll > 0
                ? t('You cleared everyone’s marks of 1 thing in “{title}”.|You cleared everyone’s marks of {n} things in “{title}”.', { n: tile.clearedAll, title: tile.title })
                : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </li>
        ))}
      </ul>
      <a className="link-button" href={settings} onClick={linkTo(settings)}>
        {t('See your marks')}
      </a>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => marked.set(null)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
