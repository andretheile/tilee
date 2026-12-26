import { MoveDownIcon, MoveUpIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';

/**
 * Arranging on a phone, over one entry of the column: up and down in the column (the phone's own
 * order; the wide grid stays as it is). Things to press of 44 px; the first entry has no way up and
 * the last none down. The layer lets a swipe scroll the board.
 */
export function PhoneMoves({ entryKey, title, folder, first, last, onMove }: { entryKey: string; title: string; folder: boolean; first: boolean; last: boolean; onMove: (by: -1 | 1) => void }) {
  return (
    <div className="arrange-phone" role="group" aria-label={folder ? t('Folder {title}', { title }) : title} data-key={entryKey}>
      {!first && (
        <button type="button" className="arrange-phone-button" data-by="-1" aria-label={t('Move {title} up', { title })} title={t('Move up')} onClick={() => onMove(-1)}>
          <MoveUpIcon size={18} />
        </button>
      )}
      {!last && (
        <button type="button" className="arrange-phone-button" data-by="1" aria-label={t('Move {title} down', { title })} title={t('Move down')} onClick={() => onMove(1)}>
          <MoveDownIcon size={18} />
        </button>
      )}
    </div>
  );
}
