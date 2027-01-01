// The looks of the person's own, in the settings: to wear one, to remove one for good, and to have the builder make another.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { AskFirst } from '../parts/AskFirst.tsx';
import { lookText, OwnLookCards, ownLookTitle } from './StylePicker.tsx';
import { WrenchIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { LookForOthers } from '../parts/look-for-others.ts';
import type { OwnLook } from '../server/index.ts';
import type { ThemeFile } from '../shared/index.ts';

interface OwnLooksProps {
  looks: readonly OwnLook[];
  theme: ThemeFile;
  onPick: (look: OwnLook) => void;
  onRemove: (look: OwnLook) => Promise<void>;
  /** They can be given to others here. */
  shares: boolean;
  /** Asks the builder for one; left out where there is no builder. */
  onBuilder?: () => void;
}

/** The looks of the person's own. Removing one asks first: the builder made it, and only the board's history has it then. */
export function OwnLooks({ looks, theme, onPick, onRemove, shares, onBuilder }: OwnLooksProps) {
  const [shared, setShared] = useState<string | null>(null);
  const sharing = looks.find(({ name }) => name === shared);
  const [asked, setAsked] = useState<string | null>(null);
  const { busy, error, clear, run } = useAction();
  const look = looks.find(({ name }) => name === asked);
  const title = look && ownLookTitle(look);
  const ask = (name: string | null) => {
    clear();
    setAsked(name);
  };
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{t('Your looks')}</h3>
      {looks.length > 0 ? (
        <OwnLookCards looks={looks} theme={theme} asked={look?.name} onPick={onPick} onShare={shares ? ({ name }) => setShared(name) : undefined} onRemove={({ name }) => ask(name)} />
      ) : (
        <p className="field-hint">{t('Say what your board should feel like, and the builder makes a look from it.')}</p>
      )}
      {look && title !== undefined && (
        <AskFirst key={look.name} about={t('Remove {title}', { title })} yes={t('Remove')} busy={busy !== null} onYes={() => void run(() => onRemove(look))} onNo={() => ask(null)}>
          {theme.look === look.name
            ? t('Remove “{title}”? Your board then has the look {look}. History can bring yours back.', { title, look: lookText(theme).name() })
            : t('Remove “{title}”? History can bring it back.', { title })}
        </AskFirst>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {onBuilder && (
        <button type="button" className="button button-small" onClick={onBuilder}>
          <WrenchIcon size={13} /> {t('Make a look with the builder')}
        </button>
      )}
      {sharing && <LookForOthers look={sharing} onClose={() => setShared(null)} />}
    </section>
  );
}
