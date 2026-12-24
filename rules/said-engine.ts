// How a sentence for a person is made from its code: the English text with its values in their
// places, and beside it the code with its values (a `said`), from which the page makes its own
// sentence in its language (shell/src/i18n/said.ts). The hub and the runner both make their sentences
// so; each keeps its own codes and their English (crates/rules/src/said/hub.rs HUB_SAID, runner/src/said.ts
// RUNNER_SAID).

/** A sentence as a code and its named values. */
export interface Said {
  code: string;
  values?: Record<string, SaidValue>;
}

export type SaidValue = string | number | Said;

/** A sentence for a person: its English text, and its code with its values; `said` is null when a part of it has none. */
export interface Sentence {
  text: string;
  said: Said | null;
}

/** A value for `say`: a text or a number as it is, or a sentence of its own. */
export type SayValue = string | number | Sentence;

const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;
const plural = new Intl.PluralRules('en');

/**
 * `template` with its values in their places, and its code with the values: the English text and
 * the said of one sentence. A template is the English with `{name}` for a value, and `one|other` for
 * the two forms of a sentence with a number `{n}`. A sentence among the values gives its text to the
 * English and its said to the said; one without a said leaves the whole sentence without one, so
 * that the page shows it in English rather than half translated.
 */
export function sentenceOf(template: string, code: string, values: Record<string, SayValue> = {}): Sentence {
  let form = template;
  // Two forms only in a sentence with a number: a `|` elsewhere is text (`/web off|search|sites|open`).
  if (template.includes('|') && template.includes('{n}')) {
    const [one = '', other = one] = template.split('|');
    form = typeof values.n === 'number' && plural.select(values.n) === 'one' ? one : other;
  }
  const text = form.replace(PLACE, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : typeof value === 'object' ? value.text : String(value);
  });
  const said: Record<string, SaidValue> = {};
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'object') said[name] = value;
    else if (value.said) said[name] = value.said;
    else return { text, said: null };
  }
  return { text, said: Object.keys(said).length > 0 ? { code, values: said } : { code } };
}

/** A text no code covers, as a sentence: shown as it is. */
export function plain(text: string): Sentence {
  return { text, said: null };
}

const JOIN_NAMES = ['a', 'b', 'c', 'd', 'e', 'f'] as const;

/**
 * Sentences one after another, joined by a space, each keeping its own code: the code `sentences`
 * of the hub's table (crates/rules/src/said/hub.rs), which the page knows; at most six.
 */
export function sentences(...parts: Sentence[]): Sentence {
  const list = parts.filter((p) => p.text);
  if (list.length === 1) return list[0]!;
  if (list.length > JOIN_NAMES.length) return plain(list.map((p) => p.text).join(' '));
  return sentenceOf(
    JOIN_NAMES.slice(0, list.length).map((n) => `{${n}}`).join(' '),
    'sentences',
    Object.fromEntries(list.map((p, i) => [JOIN_NAMES[i]!, p])),
  );
}
