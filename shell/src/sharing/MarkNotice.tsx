// What was marked lately in the person's name in tiles that know their people.

import { useEffect } from 'react';
import { CloseIcon } from '../components/icons.tsx';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { settingsPath } from '../settings-place.ts';

/** What the frames marked since `at`, by tile. */
interface Marked {
  at: number;
  tiles: readonly { key: string; title: string; set: number; cleared: number; clearedAll: number }[];
}

/** How long the notice of marks stays after the last mark it tells of. */
const NOTICE_MS = 12_000;

/**
 * What the person's frames marked in their name lately, said by the page outside the frames,
 * gathered per tile; with the way to see and clear their marks in the settings.
 */
export function MarkNotice({ notice, onDismiss }: { notice: Marked | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(onDismiss, Math.max(0, notice.at + NOTICE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice, onDismiss]);
  if (!notice) return null;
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
      <a className="link-button" href={settingsPath('people')} onClick={linkTo(settingsPath('people'))}>
        {t('See your marks')}
      </a>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={onDismiss}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
