// The switch between English and German: in the settings, a choice
// with each language named in its own language; on a page without a session, one link at its foot
// (Foot.tsx) with the other language. Both change the page at once, without loading it again; only the
// first switch to German waits for the German catalog, which is a file of its own (i18n/index.ts).

import { useId, useState, useSyncExternalStore } from 'react';
import type { BoardClient } from '../client.ts';
import { chooseLanguage, LANGUAGE_NAMES, languageTrouble, loadGerman, subscribeLanguage, t, useLanguage, type Language } from '../i18n/index.ts';

const LANGUAGES: readonly Language[] = ['en', 'de'];

/**
 * Starts loading what a switch to `language` needs when the pointer or the focus reaches its
 * control, so that the click often finds it there. A failure is the click's to report.
 */
function prepare(language: Language): void {
  if (language === 'de') void loadGerman().catch(() => {});
}

/**
 * Why the page is still in the language it was: the German texts are a file of their own, and they
 * did not come (or the hub has a newer build, which the page's notice for that says). The next
 * choice of the language asks again.
 */
function LanguageTrouble() {
  const trouble = useSyncExternalStore(subscribeLanguage, languageTrouble);
  if (!trouble) return null;
  return (
    <p className="field-hint language-trouble" role="alert" data-testid="language-trouble">
      {t('The German texts could not be loaded. Check your connection and try again, or reload the page.')}
    </p>
  );
}

/** At the foot of a page without a session: "Deutsch" on an English page, "English" on a German one. */
export function LanguageButton() {
  const current = useLanguage();
  const other: Language = current === 'de' ? 'en' : 'de';
  return (
    <>
      <button type="button" className="language-link" lang={other} data-testid="language-link" onPointerEnter={() => prepare(other)} onFocus={() => prepare(other)} onClick={() => void chooseLanguage(other)}>
        {LANGUAGE_NAMES[other]}
      </button>
      <LanguageTrouble />
    </>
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
          <label key={language} lang={language} onPointerEnter={() => prepare(language)}>
            <input
              type="radio"
              name={name}
              value={language}
              checked={current === language}
              onFocus={() => prepare(language)}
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
      <LanguageTrouble />
    </section>
  );
}
