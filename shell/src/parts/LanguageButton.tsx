// The switch between English and German on a page without a session: one link at its foot (Foot.tsx) with the other
// language. It changes the page at once, without loading it again; only the first switch to German waits for the German
// catalog, which is a file of its own (i18n/index.ts). The settings have a choice of both.

import { useSyncExternalStore } from 'react';
import { LANGUAGE_NAMES, languageTrouble, loadGerman, subscribeLanguage, t, useLanguage, type Language, chooseLanguage } from '../i18n/index.ts';

/**
 * Starts loading what a switch to `language` needs when the pointer or the focus reaches its
 * control, so that the click often finds it there. A failure is the click's to report.
 */
export function prepare(language: Language): void {
  if (language === 'de') void loadGerman().catch(() => {});
}

/**
 * Why the page is still in the language it was: the German texts are a file of their own, and they
 * did not come (or the hub has a newer build, which the page's notice for that says). The next
 * choice of the language asks again.
 */
export function LanguageTrouble() {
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
