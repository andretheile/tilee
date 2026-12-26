// Settings, "Language": a choice with each language named in its own language. It changes the page at once.

import { useId, useState } from 'react';
import { LANGUAGE_NAMES, t, useLanguage, type Language } from '../../i18n/index.ts';
import { LanguageTrouble, prepare } from '../../parts/LanguageButton.tsx';
import { chooseLanguage } from '../account.ts';
import { useSurroundings } from '../surroundings.ts';

const LANGUAGES: readonly Language[] = ['en', 'de'];

/** The settings' Language, named and explained by the window: saved to the account in server mode, kept in the browser in local mode. */
export function LanguageChoice() {
  const { accounts } = useSurroundings();
  const current = useLanguage();
  const name = useId();
  const [failed, setFailed] = useState(false);
  return (
    <div className="settings-body">
    <section className="settings-section" data-testid="language-choice">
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
          {t('The page is in this language now, but your account could not keep it. Try again in a moment.')}
        </p>
      )}
      <LanguageTrouble />
    </section>
    </div>
  );
}
