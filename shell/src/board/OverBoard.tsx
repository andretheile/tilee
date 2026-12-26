// What the page says over the board, under its bar.

import { CloseIcon, EyeIcon, WarningIcon } from '../parts/icons.tsx';
import { ActingBanner, signinFailureText, useSigninFailure } from '../entry/index.ts';
import { t, tx } from '../i18n/index.ts';
import { toldText, type Told } from '../i18n/said.ts';
import { dropBoardNotice, useBoardNotice } from '../parts/board-notice.ts';
import { useServerOptions } from '../parts/Foot.tsx';
import { MarkNotice } from '../tile/index.ts';
import { wall } from '../parts/wall.ts';
import { showView } from './loaded.ts';

interface Props {
  server: boolean;
  /** The board as others see it. */
  published: boolean;
}

export function OverBoard({ server, published }: Props) {
  const options = useServerOptions(server ? undefined : null);
  const [failure, dismiss] = useSigninFailure();
  return (
    <>
      {/* Also on a wall: nobody should use another person's account without seeing it. */}
      {server && <ActingBanner />}
      {!wall && (
        <>
          {published && <PublishedBanner onBack={() => showView('draft')} />}
          <SaidOverBoard />
          {/* Adding a sign-in or confirming through another service that failed there, once. */}
          {server && failure && <EditNotice message={() => signinFailureText(failure, options?.registration ?? null)} onDismiss={dismiss} />}
          {/* What the user's tiles marked in their name, said outside the tiles. */}
          {server && <MarkNotice />}
        </>
      )}
    </>
  );
}

function PublishedBanner({ onBack }: { onBack: () => void }) {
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
function EditNotice({ message, tone, onDismiss }: { message: Told; tone?: 'info'; onDismiss: () => void }) {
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
