// What the page says over the board, under its bar.

import { CloseIcon, EyeIcon, WarningIcon } from '../components/icons.tsx';
import { t, tx } from '../i18n/index.ts';
import { toldText, type Told } from '../i18n/said.ts';
import { dropBoardNotice, useBoardNotice } from '../parts/board-notice.ts';

export function PublishedBanner({ onBack }: { onBack: () => void }) {
  return (
    <div className="view-banner" role="status">
      <EyeIcon size={15} />
      <p>{tx('This is your board {published}.', { published: <strong>{t('as others see it#board')}</strong> })}</p>
      <button type="button" className="button button-small" onClick={onBack}>
        {t('Back to your draft')}
      </button>
    </div>
  );
}

/** What is said over the board: something of the person's that was not saved, or that still waits. */
export function SaidOverBoard() {
  const said = useBoardNotice();
  return said && <EditNotice message={said.message} tone={said.tone} onDismiss={() => dropBoardNotice()} />;
}

/** An edit from the page that did not happen: the board went back. */
export function EditNotice({ message, tone, onDismiss }: { message: Told; tone?: 'info'; onDismiss: () => void }) {
  return (
    <div className="view-banner edit-notice" role={tone === 'info' ? 'status' : 'alert'} data-tone={tone}>
      {tone === 'info' ? <EyeIcon size={15} /> : <WarningIcon size={15} />}
      {/* In the page's language when it is shown, the runner's words too. */}
      <p>{toldText(message)}</p>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={onDismiss}>
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
