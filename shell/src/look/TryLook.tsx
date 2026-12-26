// Trying a look of the person's own before they take it: its card under the builder's answer that made
// it (chat/OwnCards.tsx), and the line that stays in sight on every page of the board while they try it
// (SignedIn.tsx). Trying is this page's alone: nothing is sent before "Use this look".

import { revealNextLook } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saveTheme, tryLook, useTriedLook, type HasLook } from './theme.ts';
import type { OwnLook } from '../server/index.ts';
import type { ThemeFile } from '../shared/index.ts';
import { CheckIcon, EyeIcon } from '../components/icons.tsx';
import { ownLookTitle, StyleSample } from './StylePicker.tsx';

/** The look in light and in dark, whichever of the two the board is in now. */
const MODES = ['light', 'dark'] as const;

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
      <div className="chat-look-samples">
        {MODES.map((mode) => (
          <StyleSample key={mode} drawn={{ style: look.base, wears: look.wears }} theme={{ ...theme, mode }} />
        ))}
      </div>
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
  if (!look) return null;
  return (
    <div className="view-banner trying-look" role="status">
      <EyeIcon size={15} />
      <p>{t('You are trying “{title}”.', { title: ownLookTitle(look) })}</p>
      <div className="trying-look-actions">
        {/* What shows is the board's theme in this look (look/theme.ts). */}
        <button type="button" className="button button-small button-primary" onClick={() => void saveTheme(board.theme)}>
          {t('Use this look#own')}
        </button>
        <button
          type="button"
          className="button button-small"
          onClick={() => {
            revealNextLook();
            tryLook(null);
          }}
        >
          {t('Back')}
        </button>
      </div>
    </div>
  );
}
