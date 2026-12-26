// The second step of the First steps card (entry/first-visit/): the looks as in the Look settings, without
// the styles from before them. A press shows a look on the board behind the card at once and stores
// nothing (client.previewTheme); "Continue with this look" stores it, "Skip" keeps the one the board has. Who
// leaves the step without either finds the board as it was.

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ThemeFile, ThemeStyle } from '../shared/index.ts';
import { boardWithEdits, editWaits, type BoardClient } from '../client.ts';
import { revealNextLook } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { tidyTheme, withStyle } from '../theme-file.ts';
import { LookCards, lookText } from './StylePicker.tsx';
import { Onward } from './Steps.tsx';
import { WaitingForWorkspace } from './Waking.tsx';

interface Props {
  client: BoardClient;
  /** The person took a look, by its name, or skipped (null). */
  onDone: (look: string | null) => void;
}

export function ChooseLook({ client, onDone }: Props) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const own = state.board?.theme;
  return own && <Choice client={client} own={own} shown={boardWithEdits(state)?.theme ?? own} waiting={editWaits(state, 'theme')} onDone={onDone} />;
}

interface ChoiceProps extends Props {
  /** The board's own theme. */
  own: ThemeFile;
  /** What the page shows: the same, the look the person tries, or the one on its way to the board. */
  shown: ThemeFile;
  /** The look on its way waits for the workspace to wake. */
  waiting: boolean;
}

function Choice({ client, own, shown, waiting, onDone }: ChoiceProps) {
  const [saving, setSaving] = useState(false);
  // Left without an answer, the step takes back what it showed.
  useEffect(() => () => client.previewTheme(null), [client]);

  const show = (style: ThemeStyle) => {
    if (style === shown.style && !shown.look) return;
    revealNextLook();
    client.previewTheme(style === own.style ? null : withStyle(own, style));
  };
  const take = async () => {
    setSaving(true);
    await client.saveTheme(tidyTheme(shown));
    setSaving(false);
    // Not saved: the board says why, and the step stays.
    const { editNotice } = client.getState();
    if (editNotice?.edit === 'theme' && editNotice.tone !== 'info') return;
    onDone(lookText(shown).name());
  };

  return (
    <>
      <div className="first-step-looks">
        <LookCards theme={shown} label={t('Look')} onPick={show} />
      </div>
      {waiting && <WaitingForWorkspace />}
      <div className="first-step-actions">
        <Onward busy={saving} disabled={saving} onClick={() => void take()}>
          {t('Use this look')}
        </Onward>
        <button type="button" className="link-button" disabled={saving} onClick={() => onDone(null)}>
          {t('Skip')}
        </button>
      </div>
    </>
  );
}
