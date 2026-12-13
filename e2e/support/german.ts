// The German of the page's sentences, from its catalog (shell/src/i18n/de.ts), so that the tests go
// on to hold when a translation changes.

import { de } from '../../shell/src/i18n/de.ts';

const catalog: Record<string, string> = de;

/**
 * The German of a sentence of the page, with its values, as the page shows it: the singular or the
 * plural form ("one|other") by `n`, numbers in German notation. A sentence the catalog lacks, or a
 * place without its value, throws.
 */
export function G(key: string, values: Record<string, string | number> = {}): string {
  const german = catalog[key];
  if (german === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  const [one, other = one] = german.split('|') as [string, string?];
  const form = 'n' in values && german.includes('|') ? (values.n === 1 ? one : other!) : german;
  return form.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for {${name}} in ${key}`);
    return typeof value === 'number' ? new Intl.NumberFormat('de-DE').format(value) : value;
  });
}
