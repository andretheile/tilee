// What stands in the place of the tiles while there are none.

import { SpinnerIcon } from '../parts/icons.tsx';
import { linkTo } from '../parts/hooks.ts';
import { noBuilderSentence } from '../i18n/errors.ts';
import { t, tx } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { Said } from '../shared/index.ts';

/** In place of the tiles while the workspace is not ready; a workspace that failed says so. */
export function WorkspaceWait({ message }: { message: { text: string; said?: Said | null } | null }) {
  return (
    <div className="board-wait" role="status" data-testid="workspace-wait">
      {!message && <SpinnerIcon size={16} />}
      {/* A workspace that could not be made: the hub's sentence in the page's language. */}
      <p>{message ? saidText(message.text, message.said) : t('Your board is still being set up. It appears here in a moment.')}</p>
    </div>
  );
}

export function EmptyBoard({ server, noWorkspace, noBuilder, withCard, onConnectAi, onSuggest }: { server: boolean; noWorkspace: boolean; noBuilder: boolean; withCard: boolean; onConnectAi: () => void; onSuggest: (() => void) | undefined }) {
  // An empty board of a person's own suggests tiles (the First steps card's first step, again) and
  // points to the gallery; then, without a workspace, to the offer to connect an AI (there is no builder yet); with
  // the builder, to it; without the builder (switched off by an administrator), the one sentence that
  // says so. Where the person cannot be asked (another view of it), only the sentence. Below the First
  // steps card, which shows the next step itself, only the way back to its first.
  if (server) {
    const gallery = (
      <a href="/gallery" onClick={linkTo('/gallery')}>
        {t('the gallery')}
      </a>
    );
    const then = withCard ? null : noBuilder ? (
      <p className="empty-text" data-testid="no-builder">
        {noBuilderSentence()}
      </p>
    ) : noWorkspace ? (
      <p className="empty-text">
        {tx('For tiles made just for you, {connect}.', {
          connect: (
            <button type="button" className="link-button" onClick={onConnectAi}>
              {t('connect your AI')}
            </button>
          ),
        })}
      </p>
    ) : (
      <p className="empty-text">{t('Or tell the builder what you’d like to see.')}</p>
    );
    return (
      <div className="empty">
        <p className="empty-title">{t('Nothing here yet.')}</p>
        {onSuggest && (
          <p className="empty-suggest">
            <button type="button" className="button button-primary" onClick={onSuggest}>
              {t('Suggest tiles')}
            </button>
          </p>
        )}
        <p className="empty-text">{onSuggest ? tx('or take one from {gallery}.', { gallery }) : tx('Take one from {gallery}.', { gallery })}</p>
        {then}
      </div>
    );
  }
  return (
    <div className="empty">
      <p className="empty-title">{t('Nothing on the board yet')}</p>
      <p className="empty-text">
        {tx('Ask the builder for a tile. Each one lives in {folder}, and {file} says where it goes.', {
          // i18n-ignore: a folder and a file of the workspace
          folder: <code>widgets/&lt;name&gt;/</code>,
          // i18n-ignore
          file: <code>board.json</code>,
        })}
      </p>
    </div>
  );
}

export function EmptyWall() {
  return (
    <div className="empty">
      <p className="empty-title">{t('Nothing here yet.')}</p>
      <p className="empty-text">{t('Leave the wall mode to put tiles on this board: press the screen, then the button in the corner.')}</p>
    </div>
  );
}
