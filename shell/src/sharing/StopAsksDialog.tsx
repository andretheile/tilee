// "No more questions", from the tile or from whoever asks.

import { useId } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { Ask } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { stopAsks } from './asks.ts';

/** No more questions: from this tile, or from whoever asked; what waits from there goes. */
export function StopAsksDialog({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const { busy, error, run } = useAction();
  const stop = async (from: 'tile' | 'person') => {
    if (await run(() => stopAsks(ask.id, from), from)) onClose();
  };
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="stop-asks">
      <div className="dialog-body">
        <Head
          id={titleId}
          title={t('No more questions?')}
          lead={t('Questions from there no longer reach you, and what waits from there goes. Whoever asks sees only that you cannot be asked. You can allow it again in {place}.', { place: settingsPlace('people') })}
          onClose={onClose}
        />
        <ul className="folder-choices">
          {ask.ref.startsWith('@') && (
            <li>
              <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void stop('tile')}>
                {busy === 'tile' && <SpinnerIcon size={12} />}
                {t('None from the tile “{title}”', { title: ask.title })}
              </button>
            </li>
          )}
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void stop('person')}>
              {busy === 'person' && <SpinnerIcon size={12} />}
              {t('None from {name}', { name: ask.asker })}
            </button>
          </li>
        </ul>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
