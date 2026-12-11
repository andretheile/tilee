// The switch between English and German: in the settings, a choice
// with each language named in its own language; on a page without a session, one link at its foot
// (Foot.tsx) with the other language. Both change the page at once, without loading it again.

import { useId, useState } from 'react';
import type { BoardClient } from '../client.ts';
import { chooseLanguage, LANGUAGE_NAMES, t, useLanguage, type Language } from '../i18n/index.ts';

const LANGUAGES: readonly Language[] = ['en', 'de'];

/** At the foot of a page without a session: "Deutsch" on an English page, "English" on a German one. */
export function LanguageButton() {
  const current = useLanguage();
  const other: Language = current === 'de' ? 'en' : 'de';
  return (
    <button type="button" className="language-link" lang={other} data-testid="language-link" onClick={() => chooseLanguage(other)}>
      {LANGUAGE_NAMES[other]}
    </button>
  );
}

/** "Language" in the settings: saved to the account in server mode, kept in the browser in local mode. */
export function LanguageChoice({ client }: { client: BoardClient }) {
  const current = useLanguage();
  const name = useId();
  const [failed, setFailed] = useState(false);
  return (
    <section className="settings-section" data-testid="language-choice">
      <h3 className="settings-heading">{t('Language')}</h3>
      <div className="segmented" role="radiogroup" aria-label={t('Language')}>
        {LANGUAGES.map((language) => (
          <label key={language} lang={language}>
            <input
              type="radio"
              name={name}
              value={language}
              checked={current === language}
              onChange={() => {
                setFailed(false);
                void client.chooseLanguage(language).catch(() => setFailed(true));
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
    </section>
  );
}
