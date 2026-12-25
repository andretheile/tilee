// What the runner says to a person is made from a table of codes (src/said.ts), so that the page can say it in the
// person's language. That the page knows every code, with the same English, is shell/test/said.test.ts.

import { describe, expect, it } from 'vitest';
import { plain, sentenceOf } from '@tilee/rules/said-engine';
import { scanAll } from './said-scan.ts';

describe('a sentence of the runner', () => {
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
});

it('makes every sentence for a person, in the files that say such things, from a table of codes', () => {
  // As far as a scan of the source can tell (said-scan.ts): a text that starts with a capital letter and has three
  // words or more. A sentence of the developers' kind (a small letter first), and one made at run time from parts, are
  // beyond it; the tests of each part check those.
  const found = scanAll();
  expect(found.map((f) => `${f.file}:${f.line}  ${JSON.stringify(f.text)}`), 'a sentence without a code (say() it, or mark a text that is not for a person with said-ignore)').toEqual([]);
});
