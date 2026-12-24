// What the hub and the runner say to a person: every sentence of
// theirs has a code, and the page has a sentence for every code, with exactly the same English, and
// German (i18n.test.ts checks the German of every sentence of the page, these too). The page falls
// back to the English text for a code it does not know, and never decides by the English words.

import fs from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HUB_SAID, plain, say, wire } from '../src/said.ts';
import { sentenceOf } from '@tilee/rules/said-engine';
import { RUNNER_SAID } from '../../runner/src/said.ts';
import { SAID_CODE_PATTERN, saidOf } from '../src/shared/types.ts';
import { loadGerman, setLanguage } from '../../shell/src/i18n/index.ts';
import { saidText, toldText } from '../../shell/src/i18n/said.ts';
import { SAID_SENTENCES } from '../../shell/src/i18n/said-table.ts';
import { cannotSentence } from '../src/said.ts';
import { INTERNET_LEVELS, internetFit } from '../src/shared/types.ts';
import { scanAll } from './said-scan.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

const TABLES: Record<'hub' | 'runner', Readonly<Record<string, string>>> = { hub: HUB_SAID, runner: RUNNER_SAID };
const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

/** Values for every place of a template: a marked word for a text, 1 and then 2 for `n`. */
function samples(template: string): Record<string, string | number>[] {
  const names = [...new Set([...template.matchAll(PLACE)].map((m) => m[1]!))];
  const base = Object.fromEntries(names.filter((n) => n !== 'n').map((n) => [n, `‹${n}›`]));
  return names.includes('n') ? [{ ...base, n: 1 }, { ...base, n: 2 }] : [base];
}

afterEach(() => setLanguage('en'));

describe('the codes of the hub and the runner', () => {
  it('are codes, and none is in both tables', () => {
    for (const [who, table] of Object.entries(TABLES)) {
      for (const code of Object.keys(table)) expect(code, `${who}: ${code}`).toMatch(SAID_CODE_PATTERN);
    }
    const both = Object.keys(HUB_SAID).filter((code) => code in RUNNER_SAID);
    expect(both, 'a code of the hub and of the runner').toEqual([]);
  });

  it("are the same in Rust, the hub's", () => {
    const source = fs.readFileSync(new URL('../../crates/rules/src/said/hub.rs', import.meta.url), 'utf8');
    const table = /table! (\{[^]*\});/.exec(source)![1]!.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*\}$/, '}');
    expect(JSON.parse(table)).toEqual(HUB_SAID);
  });

  // The runner in Rust has the codes of what it does already. It gets the others with the rest of its work.
  it("are the same in Rust, the runner's as far as it has them", () => {
    const source = fs.readFileSync(new URL('../../crates/runner/src/said.rs', import.meta.url), 'utf8');
    const table = /table! (\{[^]*?\n\});/.exec(source)![1]!.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*\}$/, '}');
    expect(RUNNER_SAID).toMatchObject(JSON.parse(table));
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
          const english = sentenceOf(template, code, values).text;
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
      const template = HUB_SAID[code as keyof typeof HUB_SAID] ?? RUNNER_SAID[code as keyof typeof RUNNER_SAID] ?? '';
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

describe('a sentence of the hub or the runner', () => {
  it('is its English text, and its code with its values', () => {
    const { text, said } = sentenceOf('{agent} has {n} file.|{agent} has {n} files.', 'test.files', { agent: 'Codex', n: 2 });
    expect(text).toBe('Codex has 2 files.');
    expect(said).toEqual({ code: 'test.files', values: { agent: 'Codex', n: 2 } });
    expect(sentenceOf('{agent} has {n} file.|{agent} has {n} files.', 'test.files', { agent: 'Codex', n: 1 }).text).toBe('Codex has 1 file.');
    expect(sentenceOf('Stopped.', 'test.stopped')).toEqual({ text: 'Stopped.', said: { code: 'test.stopped' } });
  });

  it('holds a sentence among its values as its said, and has none when that one has none', () => {
    const inner = sentenceOf('the time is up', 'test.inner');
    const outer = sentenceOf('Not started: {reason}.', 'test.outer', { reason: inner });
    expect(outer).toEqual({ text: 'Not started: the time is up.', said: { code: 'test.outer', values: { reason: { code: 'test.inner' } } } });
    const free = sentenceOf('Not started: {reason}.', 'test.outer', { reason: plain('Something the CLI said') });
    expect(free).toEqual({ text: 'Not started: Something the CLI said.', said: null });
  });

  it('goes out as the field and its said', () => {
    expect(wire('message', say('chat.new_conversation'))).toEqual({ message: 'New conversation', messageSaid: { code: 'chat.new_conversation' } });
    expect(wire('message', plain('free text'))).toEqual({ message: 'free text' });
  });
});

describe('the said the hub takes from a runner', () => {
  it('is a code with plain values, or nothing', () => {
    expect(saidOf({ code: 'run.stopped' })).toEqual({ code: 'run.stopped' });
    expect(saidOf({ code: 'run.x', values: { agent: 'Codex', n: 3, why: { code: 'run.y' } } })).toEqual({ code: 'run.x', values: { agent: 'Codex', n: 3, why: { code: 'run.y' } } });
    expect(saidOf({ code: 'run.x', values: {} })).toEqual({ code: 'run.x' });
    for (const bad of [null, 'run.x', [], {}, { code: 'Run.X' }, { code: 'run x' }, { code: 'run.x', values: [] }, { code: 'run.x', values: { 'a-b': '1' } }, { code: 'run.x', values: { a: true } }, { code: 'run.x', values: { a: Infinity } }, { code: 'run.x', values: { a: 'x'.repeat(2001) } }, { code: 'run.x', values: { a: { code: 'bad code' } } }]) {
      expect(saidOf(bad), JSON.stringify(bad)).toBeNull();
    }
    let deep: unknown = { code: 'a' };
    for (let i = 0; i < 5; i++) deep = { code: 'a', values: { v: deep } };
    expect(saidOf(deep)).toBeNull();
  });

  it('is untrusted: a name every object has, a value that is no text, number or said, and a said too large in all are refused', () => {
    // A runner's token can be in an agent's hands; nothing it sends may reach what an object inherits.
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
      { code: 'chat.signed_in', values: { agent: ['Codex'] } },
      { code: 'chat.signed_in', values: { agent: null } },
      { code: 'chat.signed_in', values: { agent: { code: 'constructor' } } },
      { code: 'chat.signed_in', values: { agent: 'Codex', toString: 'x' } },
      { code: 'chat.signed_in', values: { agent: 'Codex', constructor: 'x' } },
      JSON.parse('{"code":"chat.signed_in","values":{"agent":"Codex","__proto__":"x"}}'),
      ['run.stopped'],
      { code: 7 },
    ];
    for (const said of odd) expect(saidText('As it came.', said as never), JSON.stringify(said)).toBe('As it came.');
    expect(saidText('As it came.', { code: 'chat.signed_in', values: { agent: 'Codex' } })).toBe('Wieder bei Codex angemeldet. Schick deine Nachricht noch einmal, um weiterzumachen.');
  });

  it('keeps a sentence of its own and one of the hub, read when shown', () => {
    expect(toldText(() => 'the page’s own')).toBe('the page’s own');
    setLanguage('de');
    expect(toldText({ text: 'The run was stopped.', said: { code: 'run.stopped' } })).toBe('Der Lauf wurde angehalten.');
    setLanguage('en');
    expect(toldText({ text: 'The run was stopped.', said: { code: 'run.stopped' } })).toBe('The run was stopped.');
  });
});

describe('the hub and the runner', () => {
  it('make every sentence for a person in the files that say such things from a table of codes', () => {
    // As far as a scan of the source can tell (said-scan.ts): a text that starts with a capital letter
    // and has three words or more. A sentence of the developers' kind (a small letter first), and one
    // made at run time from parts, are beyond it; the tests of each part check those.
    const found = scanAll();
    expect(found.map((f) => `${f.file}:${f.line}  ${JSON.stringify(f.text)}`), 'a sentence without a code (say() it, or mark a text that is not for a person with said-ignore)').toEqual([]);
  });

  it('say what an agent does with a level it cannot give with a code', () => {
    const combos: (readonly ('off' | 'search' | 'sites' | 'open')[])[] = [[], ['off'], ['search'], ['open'], ['off', 'open'], ['search', 'open'], ['off', 'search', 'open'], ['sites', 'open'], ['search', 'sites', 'open'], ['off', 'search', 'sites', 'open']];
    for (const level of INTERNET_LEVELS) {
      for (const levels of combos) {
        const sentence = cannotSentence('Codex', level, levels);
        if (internetFit(level, levels)?.kind === 'gives') expect(sentence, `${level} with ${levels.join(',')}`).toBeNull();
        else expect(sentence?.said, `${level} with ${levels.join(',')}`).toBeTruthy();
      }
    }
  });
});
