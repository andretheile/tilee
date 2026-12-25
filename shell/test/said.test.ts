// What the hub and the runner say to a person: every sentence of theirs has a code, and the page has a sentence for every
// code, with exactly the same English, and German (i18n.test.ts checks the German of every sentence of the page, these
// too). The page falls back to the English text for a code it does not know, and never decides by the English words.

import fs from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SAID_CODE_PATTERN, saidOf } from '../src/shared/index.ts';
import { loadGerman, setLanguage } from '../src/i18n/index.ts';
import { saidText, toldText } from '../src/i18n/said.ts';
import { SAID_SENTENCES } from '../src/i18n/said-table.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);
afterEach(() => setLanguage('en'));

/** The table in a source in Rust: a JSON object with comments and a comma at its end. */
function tableIn(file: string): Record<string, string> {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const table = /table! (\{[^]*?\n\});/.exec(source)![1]!.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*\}$/, '}');
  return JSON.parse(table) as Record<string, string>;
}

const HUB_SAID = tableIn('../../crates/rules/src/said/hub.rs');
const RUNNER_SAID = tableIn('../../crates/runner/src/said.rs');
const TABLES: Record<'hub' | 'runner', Readonly<Record<string, string>>> = { hub: HUB_SAID, runner: RUNNER_SAID };
const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

/** A template with these values, as the server fills it (crates/rules/src/said): `one|other` are its two forms by `{n}`. */
function filled(template: string, values: Record<string, string | number>): string {
  const [one, other = one] = template.includes('{n}') ? template.split('|') : [template];
  return (values.n === 1 ? one : other)!.replace(PLACE, (_, name: string) => String(values[name]));
}

/** Values for every place of a template: a marked word for a text, 1 and then 2 for `n`. */
function samples(template: string): Record<string, string | number>[] {
  const names = [...new Set([...template.matchAll(PLACE)].map((m) => m[1]!))];
  const base = Object.fromEntries(names.filter((n) => n !== 'n').map((n) => [n, `‹${n}›`]));
  return names.includes('n') ? [{ ...base, n: 1 }, { ...base, n: 2 }] : [base];
}

describe('the codes of the hub and the runner', () => {
  it('are codes, and none is in both tables', () => {
    for (const [who, table] of Object.entries(TABLES)) {
      expect(Object.keys(table).length, who).toBeGreaterThan(100);
      for (const code of Object.keys(table)) expect(code, `${who}: ${code}`).toMatch(SAID_CODE_PATTERN);
    }
    const both = Object.keys(HUB_SAID).filter((code) => code in RUNNER_SAID);
    expect(both, 'a code of the hub and of the runner').toEqual([]);
  });

  it('each have a sentence of the page with the same English', () => {
    setLanguage('en');
    const wrong: string[] = [];
    for (const [who, table] of Object.entries(TABLES)) {
      for (const [code, template] of Object.entries(table)) {
        const sentence = SAID_SENTENCES[code];
        if (!sentence) {
          wrong.push(`${who} ${code}: the page has no sentence`);
          continue;
        }
        for (const values of samples(template)) {
          const english = filled(template, values);
          const page = sentence(values);
          if (page !== english) wrong.push(`${who} ${code}: the hub says ${JSON.stringify(english)}, the page ${JSON.stringify(page)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('are all the page knows: no sentence of the page for a code nobody says', () => {
    const stale = Object.keys(SAID_SENTENCES).filter((code) => !(code in HUB_SAID) && !(code in RUNNER_SAID));
    expect(stale).toEqual([]);
  });

  it('each have German that differs or is a name', () => {
    for (const [code, sentence] of Object.entries(SAID_SENTENCES)) {
      const template = TABLES.hub[code] ?? TABLES.runner[code] ?? '';
      for (const values of samples(template)) {
        setLanguage('en');
        const english = sentence!(values);
        setLanguage('de');
        const german = sentence!(values);
        expect(german, code).not.toMatch(/\{[a-zA-Z]+\}/);
        // A sentence with words of its own has German words; one that only joins others has none.
        if (/[A-Za-z]{2}/.test(template.replace(PLACE, ''))) expect(german, code).not.toBe(english);
      }
    }
  });
});

describe('the said the page takes from an answer', () => {
  it('is a code with plain values, or nothing', () => {
    expect(saidOf({ code: 'run.stopped' })).toEqual({ code: 'run.stopped' });
    expect(saidOf({ code: 'run.x', values: { agent: 'ChatGPT', n: 3, why: { code: 'run.y' } } })).toEqual({ code: 'run.x', values: { agent: 'ChatGPT', n: 3, why: { code: 'run.y' } } });
    expect(saidOf({ code: 'run.x', values: {} })).toEqual({ code: 'run.x' });
    for (const bad of [null, 'run.x', [], {}, { code: 'Run.X' }, { code: 'run x' }, { code: 'run.x', values: [] }, { code: 'run.x', values: { 'a-b': '1' } }, { code: 'run.x', values: { a: true } }, { code: 'run.x', values: { a: Infinity } }, { code: 'run.x', values: { a: 'x'.repeat(2001) } }, { code: 'run.x', values: { a: { code: 'bad code' } } }]) {
      expect(saidOf(bad), JSON.stringify(bad)).toBeNull();
    }
    let deep: unknown = { code: 'a' };
    for (let i = 0; i < 5; i++) deep = { code: 'a', values: { v: deep } };
    expect(saidOf(deep)).toBeNull();
  });

  it('is untrusted: a name every object has, a value that is no text, number or said, and a said too large in all are refused', () => {
    // What a runner sent can stand in it; nothing of that may reach what an object inherits.
    for (const code of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) expect(saidOf({ code }), code).toBeNull();
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'toLocaleString']) {
      expect(saidOf({ code: 'run.x', values: { [name]: 'x' } }), name).toBeNull();
    }
    // `__proto__` as JSON makes an own key; its name is no value's name.
    expect(saidOf(JSON.parse('{"code":"run.x","values":{"__proto__":{"code":"run.y"}}}'))).toBeNull();
    expect(saidOf(JSON.parse('{"code":"run.x","__proto__":{"values":{"a":"b"}}}'))).toEqual({ code: 'run.x' });
    for (const value of [['a'], { a: 'b' }, { code: 'run.y', values: { a: ['b'] } }, null, true]) {
      expect(saidOf({ code: 'run.x', values: { a: value } }), JSON.stringify(value)).toBeNull();
    }
    // At most 60 values and 8,000 characters of text in all, sentences inside it counted.
    const inner = (text: string) => ({ code: 'run.y', values: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`v${i}`, text])) });
    expect(saidOf({ code: 'run.x', values: { a: inner('x'), b: inner('x') } })).not.toBeNull();
    expect(saidOf({ code: 'run.x', values: { a: inner('x'), b: inner('x'), c: inner('x') } })).toBeNull();
    expect(saidOf({ code: 'run.x', values: { a: 'x'.repeat(2000), b: 'x'.repeat(2000), c: 'x'.repeat(2000), d: 'x'.repeat(2000) } })).not.toBeNull();
    expect(saidOf({ code: 'run.x', values: { a: 'x'.repeat(2000), b: 'x'.repeat(2000), c: 'x'.repeat(2000), d: 'x'.repeat(2000), e: 'x' } })).toBeNull();
  });
});

describe('the page', () => {
  it('shows its own sentence for a code it knows, in its language', () => {
    setLanguage('en');
    expect(saidText('The run was stopped.', { code: 'run.stopped' })).toBe('The run was stopped.');
    setLanguage('de');
    expect(saidText('The run was stopped.', { code: 'run.stopped' })).toBe('Der Lauf wurde angehalten.');
  });

  it('shows the English text for a code it does not know, and for a sentence without one', () => {
    setLanguage('de');
    expect(saidText('Something newer.', { code: 'run.from_a_newer_runner' })).toBe('Something newer.');
    expect(saidText('Stored before the codes.', null)).toBe('Stored before the codes.');
    expect(saidText('Stored before the codes.', undefined)).toBe('Stored before the codes.');
  });

  it('knows only its own codes, and shows the English for a said that is not one, whatever came', () => {
    setLanguage('de');
    for (const code of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) expect(saidText('As it came.', { code }), code).toBe('As it came.');
    const odd: unknown[] = [
      { code: 'run.stopped', values: [] },
      { code: 'chat.signed_in', values: { agent: ['ChatGPT'] } },
      { code: 'chat.signed_in', values: { agent: null } },
      { code: 'chat.signed_in', values: { agent: { code: 'constructor' } } },
      { code: 'chat.signed_in', values: { agent: 'ChatGPT', toString: 'x' } },
      { code: 'chat.signed_in', values: { agent: 'ChatGPT', constructor: 'x' } },
      JSON.parse('{"code":"chat.signed_in","values":{"agent":"ChatGPT","__proto__":"x"}}'),
      ['run.stopped'],
      { code: 7 },
    ];
    for (const said of odd) expect(saidText('As it came.', said as never), JSON.stringify(said)).toBe('As it came.');
    expect(saidText('As it came.', { code: 'chat.signed_in', values: { agent: 'ChatGPT' } })).toBe('ChatGPT ist wieder verbunden. Schick deine Nachricht noch einmal, um weiterzumachen.');
  });

  it('keeps a sentence of its own and one of the hub, read when shown', () => {
    expect(toldText(() => 'the page’s own')).toBe('the page’s own');
    setLanguage('de');
    expect(toldText({ text: 'The run was stopped.', said: { code: 'run.stopped' } })).toBe('Der Lauf wurde angehalten.');
    setLanguage('en');
    expect(toldText({ text: 'The run was stopped.', said: { code: 'run.stopped' } })).toBe('The run was stopped.');
  });
});
