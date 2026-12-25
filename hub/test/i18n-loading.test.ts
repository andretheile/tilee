// How the page's language changes while the German catalog is a file of its own (shell/src/i18n/index.ts):
// English switches at once, German once its file is there; of several switches the last one wins; the
// page's `lang`, the listeners and `t` change together; and a file that does not come leaves the page
// as it was and is asked for again by the next switch. Each test starts with the module new, so that
// the catalog is not loaded yet, as on a page that has just opened.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHELL_SRC } from './i18n-scan.ts';

type Index = typeof import('../../shell/src/i18n/index.ts');

const fakeDocument = { documentElement: { lang: 'en' } };

async function freshPage(): Promise<Index> {
  vi.resetModules();
  fakeDocument.documentElement.lang = 'en';
  (globalThis as { document?: unknown }).document = fakeDocument;
  const page = await import('../../shell/src/i18n/index.ts');
  await page.languageReady;
  return page;
}

beforeEach(() => {
  vi.doUnmock('../../shell/src/i18n/de.ts');
});

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  vi.doUnmock('../../shell/src/i18n/de.ts');
});

describe('the German catalog loads on its own', () => {
  it('keeps the page as it is until the catalog is there, and then changes lang, texts and listeners together', async () => {
    const page = await freshPage();
    const seen: { lang: string; language: string; text: string }[] = [];
    page.subscribeLanguage(() => seen.push({ lang: fakeDocument.documentElement.lang, language: page.language(), text: page.t('Settings') }));

    const switching = page.setLanguage('de');
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings')]).toEqual(['en', 'en', 'Settings']);
    await switching;
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings')]).toEqual(['de', 'de', 'Einstellungen']);
    expect(seen).toEqual([{ lang: 'de', language: 'de', text: 'Einstellungen' }]);

    // Back to English, and to German again: both at once now.
    void page.setLanguage('en');
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings')]).toEqual(['en', 'en', 'Settings']);
    void page.setLanguage('de');
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings')]).toEqual(['de', 'de', 'Einstellungen']);
    expect(seen.map((one) => one.lang)).toEqual(['de', 'en', 'de']);
  });

  it('ends in the last of two switches in quick order, whichever file comes first', async () => {
    const page = await freshPage();
    const toGerman = page.setLanguage('de');
    const toEnglish = page.setLanguage('en');
    await Promise.all([toGerman, toEnglish]);
    expect([page.language(), fakeDocument.documentElement.lang]).toEqual(['en', 'en']);

    // And German last, after an English in between: German it is.
    const first = page.setLanguage('de');
    void page.setLanguage('en');
    const last = page.setLanguage('de');
    await Promise.all([first, last]);
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings')]).toEqual(['de', 'de', 'Einstellungen']);
  });

  it('stays in its language when the file does not come, says so, and asks again at the next switch', async () => {
    let asked = 0;
    vi.doMock('../../shell/src/i18n/de.ts', async () => {
      asked++;
      if (asked === 1) throw new Error('Failed to fetch dynamically imported module');
      return await vi.importActual('../../shell/src/i18n/de.ts');
    });
    const page = await freshPage();
    const seen: string[] = [];
    page.subscribeLanguage(() => seen.push(`${page.language()}/${page.languageTrouble()}`));

    await page.setLanguage('de');
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings'), page.languageTrouble()]).toEqual(['en', 'en', 'Settings', 'de']);

    // Not kept as failed: the next switch loads again, and the trouble is gone.
    const again = page.setLanguage('de');
    expect(page.languageTrouble()).toBeNull();
    await again;
    expect(asked).toBe(2);
    expect([page.language(), fakeDocument.documentElement.lang, page.t('Settings'), page.languageTrouble()]).toEqual(['de', 'de', 'Einstellungen', null]);
    expect(seen).toEqual(['en/de', 'en/null', 'de/null']);
  });

  it('brings the page\'s sentences for what the hub says with it, which an English page does without', async () => {
    const page = await freshPage();
    const { saidText } = await import('../../shell/src/i18n/said.ts');
    const stopped = () => saidText('The run was stopped.', { code: 'run.stopped' });
    expect(page.saidSentences()).toBeNull();
    expect(stopped()).toBe('The run was stopped.');
    await page.setLanguage('de');
    expect(stopped()).toBe('Der Lauf wurde angehalten.');
  });

  it('loadGerman loads without switching, and again after a failure', async () => {
    let asked = 0;
    vi.doMock('../../shell/src/i18n/de.ts', async () => {
      asked++;
      if (asked === 1) throw new Error('gone');
      return await vi.importActual('../../shell/src/i18n/de.ts');
    });
    const page = await freshPage();
    await expect(page.loadGerman()).rejects.toThrow();
    await page.loadGerman();
    expect(page.language()).toBe('en');
    void page.setLanguage('de');
    expect(page.t('Settings')).toBe('Einstellungen');
  });
});

describe('the page keeps the catalog and the help out of its main script', () => {
  it('no file of the shell imports the German catalog, the table of what the hub says or a help text as a value, only as a type or with import()', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    walk(SHELL_SRC);
    // `import { x } from '…/de.ts'`, also over several lines; `import type` and `import('…')` are fine.
    const asValue = /^import\s+(?!type\b)[^;]*?from\s+'(?:[^']*\/)?(?:i18n\/de|help\/de|help\/en|\.\/de|said-table)\.ts';/ms;
    const found = files.filter((file) => asValue.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(SHELL_SRC, file));
    expect(found).toEqual([]);
  });
});
