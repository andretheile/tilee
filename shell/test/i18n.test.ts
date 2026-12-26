// The page's two languages: a sentence the page can show has German.
// Read from the shell's source (i18n-scan.ts): every key given to `t` or `tx` is in the German
// catalog with the same places and both forms of a number; no text that looks like words is shown
// without going through the catalog; and the catalog holds nothing the page does not say. Then
// the runtime: the sentences, their plurals and the dates in both languages.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { de } from '../src/i18n/de.ts';
import { formatDate, formatFixed, formatNumber, formatRelative, loadGerman, setLanguage, t, tx } from '../src/i18n/index.ts';
import { ERROR_SENTENCES, secretNameText } from '../src/i18n/errors.ts';
import { englishOf, placesOf, scanShell, type Found } from './i18n-scan.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

const catalog: Record<string, string> = de;
const scan = scanShell();
const where = (list: Found[]) => list.map((f) => `${f.file}:${f.line}  ${JSON.stringify(f.text)}`).join('\n');

describe('the German catalog', () => {
  it('has German for every sentence the page gives to t or tx', () => {
    const missing = scan.keys.filter((f) => !(f.text in catalog));
    expect(missing, `no German for:\n${where(missing)}`).toEqual([]);
    expect(scan.keys.length).toBeGreaterThan(1000);
  });

  it('is given every sentence as a plain string, so that this test can read it', () => {
    expect(scan.dynamic, `a key that is not a plain string (use a table typed Phrase instead):\n${where(scan.dynamic)}`).toEqual([]);
  });

  it('is used for every text of the page that looks like words', () => {
    expect(scan.untranslated, `shown without the catalog (wrap it in t(), or mark a text that is not words with i18n-ignore):\n${where(scan.untranslated)}`).toEqual([]);
  });

  it('calls a thing by the word a person knows (DESIGN.md, "What a page shows"); the workspace only where an administrator reads', () => {
    /** Names of files and commands, words that mean something else, and what Google calls its own page. */
    const literal = /compose\.workspace\.yaml|\/workspace|\.env\.workspace|connector-token|opencode auth login|exec .* workspace <|privacy notice|notices? (?:by itself|something|nothing)|keep it secret|a full commit|ganzen Commit|(?:Google's|its) Antigravity|antigravity\.google/gi;
    const inside = /\b(?:hub|workspaces?|agents?|secrets?|tokens?|notices?|committed|commits?|logins?|Claude Code|Codex|Antigravity|Grok Build)\b/i;
    const insideGerman = /\b(?:Hub|Arbeitsbereich(?:s|e|en)?|Agent(?:en)?|Tokens?|Secrets?|Benachrichtigung(?:en)?|Commits?|committet|Claude Code|Codex|Grok Build)\b/;
    const words = (text: string) => text.replace(/\{\w+\}/g, '').replace(literal, '');
    const administrators = new Set([...['AccountRow.tsx', 'DeletePanel.tsx', 'NewAccounts.tsx', 'Removals.tsx', 'words.ts'].map((file) => `entry/admin/${file}`), 'page/notices/administrator.ts', 'i18n/errors.ts']);
    const found = scan.keys
      .filter((f) => !f.text.endsWith('#search') && (inside.test(words(f.text)) || insideGerman.test(words(catalog[f.text]!))))
      .filter((f) => !(administrators.has(f.file) && /workspace/i.test(f.text)));
    expect(found, `say it in the person's words:\n${where(found)}`).toEqual([]);
  });

  it('gives each sentence the same places, and a sentence with a number both forms', () => {
    const wrong: string[] = [];
    for (const [key, german] of Object.entries(catalog)) {
      const english = englishOf(key);
      if (!german.trim()) wrong.push(`${key}: empty`);
      if (placesOf(english).join() !== placesOf(german).join()) wrong.push(`${key}: places ${placesOf(english)} but ${placesOf(german)}`);
      const forms = (text: string) => text.split('|').length;
      if (forms(english) !== forms(german) || forms(english) > 2) wrong.push(`${key}: ${forms(english)} English and ${forms(german)} German forms`);
      if (forms(english) === 2 && !placesOf(english).includes('n')) wrong.push(`${key}: two forms without {n}`);
    }
    expect(wrong).toEqual([]);
  });

  it('holds nothing the page does not say', () => {
    const stale = Object.keys(catalog).filter((key) => !scan.strings.has(key));
    expect(stale, 'in the catalog, but no file of the page has it').toEqual([]);
  });

  it('has each sentence in one of its files only, where the last would hide the others', async () => {
    const files = import.meta.glob<Record<string, Record<string, string>>>('../src/i18n/de/*.ts', { eager: true });
    const at = new Map<string, string[]>();
    for (const [file, sentences] of Object.entries(files)) {
      for (const key of Object.values(sentences).flatMap((part) => Object.keys(part))) at.set(key, [...(at.get(key) ?? []), file]);
    }
    expect([...at].filter(([, where]) => where.length > 1)).toEqual([]);
    expect([...at.keys()].sort()).toEqual(Object.keys(catalog).sort());
  });

  it('has a sentence of the page for the error codes it knows, in both languages', () => {
    for (const [code, sentence] of Object.entries(ERROR_SENTENCES)) {
      setLanguage('en');
      const english = sentence!();
      setLanguage('de');
      const german = sentence!();
      setLanguage('en');
      expect(english, code).toMatch(/^[A-Z].*[.!?]$/);
      expect(german, code).not.toBe(english);
      expect(german, code).not.toMatch(/\{[a-z]+\}/i);
    }
    expect(Object.keys(ERROR_SENTENCES).length).toBeGreaterThan(100);
  });
});

describe('a sentence in each language', () => {
  afterEach(() => setLanguage('en'));

  it('shows the English as it is, and the German from the catalog', () => {
    setLanguage('en');
    expect(t('Language')).toBe('Language');
    setLanguage('de');
    expect(t('Language')).toBe('Sprache');
  });

  it('puts values in their places, with numbers in the language’s form', () => {
    setLanguage('en');
    expect(t('{n} invitation is waiting|{n} invitations are waiting', { n: 1 })).toBe('1 invitation is waiting');
    expect(t('{n} invitation is waiting|{n} invitations are waiting', { n: 2 })).toBe('2 invitations are waiting');
    expect(t('{n} page|{n} pages', { n: 0 })).toBe('0 pages');
    expect(t('{n} page|{n} pages', { n: 1200 })).toBe('1,200 pages');
    setLanguage('de');
    expect(t('{n} invitation is waiting|{n} invitations are waiting', { n: 1 })).toBe('1 Einladung wartet');
    expect(t('{n} invitation is waiting|{n} invitations are waiting', { n: 2 })).toBe('2 Einladungen warten');
    expect(t('{n} page|{n} pages', { n: 1 })).toBe('1 Seite');
    expect(t('{n} page|{n} pages', { n: 2 })).toBe('2 Seiten');
    expect(t('{n} page|{n} pages', { n: 1200 })).toBe('1.200 Seiten');
  });

  it('writes numbers, sizes and dates in the language’s form', () => {
    const at = Date.UTC(2026, 10, 27, 17, 30);
    setLanguage('en');
    expect(formatFixed(4.25, 1)).toBe('4.3');
    expect(formatNumber(1234.5)).toBe('1,234.5');
    expect(formatDate(at, { day: 'numeric', month: 'long', timeZone: 'UTC' })).toBe('November 27');
    expect(formatRelative(-3, 'minute')).toBe('3 minutes ago');
    expect(formatRelative(-1, 'day')).toBe('yesterday');
    setLanguage('de');
    expect(formatFixed(4.25, 1)).toBe('4,3');
    expect(formatNumber(1234.5)).toBe('1.234,5');
    expect(formatDate(at, { day: 'numeric', month: 'long', timeZone: 'UTC' })).toBe('27. November');
    expect(formatDate(at, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })).toBe('17:30');
    expect(formatRelative(-3, 'minute')).toBe('vor 3 Minuten');
    expect(formatRelative(-1, 'day')).toBe('gestern');
  });

  it('says what the hub’s shared checks say, in English the same words', () => {
    setLanguage('en');
    const form = 'The name of a key is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.';
    const prefix = "The name of a key may not start with NODE_: such a name could change how the server's tools run.";
    const reserved = "PATH cannot be the name of a key: it would change how the server's tools run.";
    expect(['', 'lower_case', 'NODE_OPTIONS', 'PATH', 'WEATHER_API_KEY', 'A'].map(secretNameText)).toEqual([form, form, prefix, reserved, null, form]);
    setLanguage('de');
    expect(secretNameText('NODE_OPTIONS')).toContain('NODE_');
    expect(secretNameText('NODE_OPTIONS')).not.toBe(prefix);
  });

  it('puts elements in their places with tx', () => {
    setLanguage('de');
    const node = tx('{n} page|{n} pages', { n: 3 }) as { props: { children: unknown[] } };
    expect(node.props.children).toEqual(['3', ' Seiten']);
  });
});
