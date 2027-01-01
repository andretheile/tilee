// Settings, Your account, "Name": what the person is called, to change whenever they like.

import { useState } from 'react';
import { useAction } from '../../parts/action.ts';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { t } from '../../i18n/index.ts';
import { DISPLAY_NAME_MAX } from '../../shared/index.ts';
import { rename, useAccount } from '../account.ts';
import { FormError, messageFor } from '../forms.tsx';

export function NameSettings() {
  const me = useAccount();
  const name = (me?.actor ?? me?.user)?.name ?? '';
  const [typed, setTyped] = useState<string | null>(null);
  const { busy, error, run, clear } = useAction(messageFor);
  const [saved, setSaved] = useState(false);
  const value = typed ?? name;
  const changed = value.trim() !== '' && value.trim() !== name;
  useUnsaved(busy === null && typed !== null && changed);
  return (
    <form
      className="settings-section"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || busy !== null) return;
        void run(() => rename(value.trim()), 'name').then((done) => {
          if (!done) return;
          setTyped(null);
          setSaved(true);
        });
      }}
    >
      <div className="name-form">
        <input
          className="input"
          aria-label={t('Name')}
          autoComplete="name"
          maxLength={DISPLAY_NAME_MAX}
          value={value}
          onChange={(event) => {
            clear();
            setSaved(false);
            setTyped(event.target.value);
          }}
        />
        <button type="submit" className="button" disabled={!changed || busy !== null}>
          {busy !== null && <SpinnerIcon size={13} />}
          {t('Save')}
        </button>
      </div>
      <FormError message={error} />
      {saved && (
        <p className="field-hint" role="status">
          {t('Saved.')}
        </p>
      )}
    </form>
  );
}
