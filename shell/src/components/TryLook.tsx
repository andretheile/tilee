// Trying a look before it is taken: the card of one that the builder made, under its answer
// (chat/OwnCards.tsx), and the line that stays in sight on every page of the board while the person tries that
// one or one of the gallery (SignedIn.tsx). Trying is this page's alone: nothing is sent before "Use
// this look" (client.tryLook).

import { useAction } from '../action.ts';
import { triedLook, type BoardClient, type ClientState } from '../client.ts';
import { revealNextLook } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import type { OwnLook, ThemeFile } from '../shared/index.ts';
import { CheckIcon, EyeIcon, SpinnerIcon } from './icons.tsx';
import { LookSamples, ownLookTitle } from './StylePicker.tsx';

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
export function TryingLook({ state, client }: { state: ClientState; client: BoardClient }) {
  const look = triedLook(state);
  const theme = state.board?.theme;
  // What shows is the board's theme in this look (client.ts, boardWithEdits).
  return look && theme ? <Trying key={look.name} look={look} theme={theme} client={client} /> : null;
}

function Trying({ look, theme, client }: { look: OwnLook; theme: ThemeFile; client: BoardClient }) {
  const { busy, error, run } = useAction();
  return (
    <div className="view-banner trying-look" role="status">
      <EyeIcon size={15} />
      <p>
        {t('You are trying “{title}”.', { title: ownLookTitle(look) })}
        {error && <span className="form-error"> {error}</span>}
      </p>
      <div className="trying-look-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void run(() => client.keepLook(theme))}>
          {busy && <SpinnerIcon size={12} />}
          {t('Use this look#own')}
        </button>
        <button
          type="button"
          className="button button-small"
          disabled={busy !== null}
          onClick={() => {
            revealNextLook();
            client.tryLook(null);
          }}
        >
          {t('Back')}
        </button>
      </div>
    </div>
  );
}
