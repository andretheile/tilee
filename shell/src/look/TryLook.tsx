// Trying a look before it is taken: the card of one that the builder made, under its answer
// (chat/OwnCards.tsx), and the line that stays in sight on every page of the board while the person tries that
// one or one of the gallery (SignedIn.tsx), or one that they chose in the settings. Trying is this page's alone: nothing is sent before "Use
// this look".

import { useAction } from '../parts/action.ts';
import { CheckIcon, EyeIcon, SpinnerIcon } from '../parts/icons.tsx';
import { revealNextLook } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { OwnLook } from '../server/index.ts';
import type { ThemeFile } from '../shared/index.ts';
import { openSettings } from '../parts/settings-window.ts';
import { LookSamples, lookText, ownLookTitle } from './StylePicker.tsx';
import { keepLook, tryLook, useTriedFromSettings, useTriedLook, type HasLook } from './theme.ts';

interface ChatLookProps {
  look: OwnLook;
  /** What the board shows now. */
  theme: ThemeFile;
  trying: boolean;
  /** Shows the look on the board, or the board's own again. */
  onTry: (name: string | null) => void;
}

export function ChatLook({ look, theme, trying, onTry }: ChatLookProps) {
  const title = ownLookTitle(look);
  return (
    <div className="chat-look" data-look={look.name} role="group" aria-label={title}>
      <p className="chat-copy-title">{title}</p>
      <LookSamples look={look} theme={theme} />
      {theme.look === look.name && !trying ? (
        <p className="chat-look-worn">
          <CheckIcon size={13} /> {t('Your board has this look.')}
        </p>
      ) : (
        <button
          type="button"
          className="button button-small"
          aria-label={trying ? undefined : t('Try it: {title}', { title })}
          onClick={() => {
            revealNextLook();
            onTry(trying ? null : look.name);
          }}
        >
          {trying ? t('Back') : t('Try it')}
        </button>
      )}
    </div>
  );
}

/** Which look the person is trying, and the two ways out of it. */
export function TryingLook({ board }: { board: HasLook }) {
  const look = useTriedLook(board);
  // What shows is the board's theme in this look (theme.ts).
  if (!look) return null;
  if ('css' in look) return <Trying what={t('You are trying your own CSS.')} theme={board.theme} />;
  const title = 'style' in look ? lookText(look).name() : ownLookTitle(look);
  return <Trying key={title} what={t('You are trying “{title}”.', { title })} theme={board.theme} />;
}

/** `what`: the sentence that says what is tried. */
function Trying({ what, theme }: { what: string; theme: ThemeFile }) {
  const { busy, error, run } = useAction();
  const fromSettings = useTriedFromSettings();
  return (
    <div className="view-banner trying-look" role="status">
      <EyeIcon size={15} />
      <p>
        {what}
        {error && <span className="form-error"> {error}</span>}
      </p>
      <div className="trying-look-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => keepLook(theme))}>
          {busy && <SpinnerIcon size={12} />}
          {t('Use this look#own')}
        </button>
        <button
          type="button"
          className="button button-small"
          data-way-out
          disabled={busy !== null}
          onClick={() => {
            revealNextLook();
            tryLook(null);
            if (fromSettings) openSettings('look');
          }}
        >
          {t('Back')}
        </button>
      </div>
    </div>
  );
}
