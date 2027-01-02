// Settings, Your account, "Language": a choice with each language named in its own language. It changes the page at once.

import { useId, useState } from 'react';
import { LANGUAGE_NAMES, t, useLanguage, type Language } from '../../i18n/index.ts';
import { LanguageTrouble, prepare } from '../../parts/LanguageButton.tsx';
import { chooseLanguage } from '../account.ts';
import { useSurroundings } from '../surroundings.ts';

const LANGUAGES: readonly Language[] = ['en', 'de'];

/** Named by what it stands in: saved to the account in server mode, kept in the browser in local mode. */
export function LanguageChoice() {
  const { accounts } = useSurroundings();
  const current = useLanguage();
  const name = useId();
  const [failed, setFailed] = useState(false);
  return (
    <div className="settings-section" data-testid="language-choice">
      <div className="segmented" role="radiogroup" aria-label={t('Language')}>
        {LANGUAGES.map((language) => (
          <label key={language} lang={language} onPointerEnter={() => prepare(language)}>
            <input
              type="radio"
              name={name}
              value={language}
              checked={current === language}
              onFocus={() => prepare(language)}
              onChange={() => {
                setFailed(false);
                void chooseLanguage(language, accounts).catch(() => setFailed(true));
              }}
            />
            <span>{LANGUAGE_NAMES[language]}</span>
          </label>
        ))}
      </div>
      {failed && (
        <p className="field-hint" role="alert">
          {t('The language only applies to this page. Your account couldn’t save it.')}
        </p>
      )}
      <LanguageTrouble />
    </div>
  );
}
