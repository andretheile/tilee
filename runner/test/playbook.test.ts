// A playbook's form (rules/playbook.ts): each rule on made-up text, and what each problem tells the
// builder to write instead.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PLAYBOOK_LIMITS, PLAYBOOK_PROBLEMS_MAX, playbookProblems, playbookSha, type PlaybookRule } from '@tilee/rules/playbook';

/** A playbook a builder might write for a made-up step counter. */
const GOOD = [
  '# Steps',
  '',
  'The tile shows the steps of each day, from the table `steps_daily` (day, steps, goal).',
  '',
  '- Ask with `bin/board db query "select day, steps from steps_daily order by day desc limit 7"`.',
  '- The command `stepper-summary --days 7` prints a weekly summary; it only reads.',
  '1. Its data: `{ "today": number, "goal": number }`.',
  '2. Answer in kilometres when asked for a distance: 1,300 steps make about one kilometre.',
  '',
  'Ein Schritt zählt erst ab 0,5 Sekunden, 5 < 7 & 3 > 2.',
  '',
  '```',
  'stepper-summary --days 30 <date>',
  '```',
  '',
].join('\n');

const rules = (text: string) => playbookProblems(text).map((p) => p.rule);
const at = (text: string, rule: PlaybookRule) => playbookProblems(text).filter((p) => p.rule === rule);
/** One line of made-up text inside an otherwise good playbook. */
const withLine = (line: string) => `# Steps\n\n${line}\n`;

describe('a playbook\'s form', () => {
  it('passes plain Markdown: headings, paragraphs, lists, code spans and fenced blocks, any language outside code', () => {
    expect(playbookProblems(GOOD)).toEqual([]);
  });

  it('is hashed over its UTF-8 bytes', () => {
    expect(playbookSha(GOOD)).toBe(createHash('sha256').update(Buffer.from(GOOD, 'utf8')).digest('hex'));
    expect(playbookSha(GOOD)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is one file of at most 12,000 bytes, 300 lines and 400 characters a line', () => {
    expect(rules('')).toEqual(['empty']);
    const exact = `${'a'.repeat(PLAYBOOK_LIMITS.bytes - 1)}\n`;
    expect(rules(exact)).toEqual(['line_too_long']);
    const big = `${'a'.repeat(PLAYBOOK_LIMITS.bytes)}\n`;
    expect(playbookProblems(big)).toEqual([{ line: null, rule: 'too_large', message: expect.stringContaining('shorten it to your own summary') }]);
    // Characters are counted, not bytes: 400 letters of two bytes each are one line.
    expect(rules(`${'ä'.repeat(400)}\n`)).toEqual([]);
    expect(at(`ok\n${'ä'.repeat(401)}\n`, 'line_too_long')).toEqual([{ line: 2, rule: 'line_too_long', message: expect.stringContaining('break it into shorter lines') }]);
    expect(rules('-\n'.repeat(300))).toEqual([]);
    expect(at('-\n'.repeat(301), 'too_many_lines')).toHaveLength(1);
  });

  it('is NFC with LF line ends and ends with a line feed', () => {
    expect(at(withLine('Café au lait'), 'not_nfc')).toEqual([{ line: 3, rule: 'not_nfc', message: expect.stringContaining('one character') }]);
    expect(rules(withLine('Café au lait'))).toEqual([]);
    expect(at('# Steps\r\nMore\r\n', 'carriage_return').map((p) => p.line)).toEqual([1, 2]);
    expect(rules('# Steps')).toEqual(['no_final_newline']);
  });

  it('refuses every character that does not show as itself, with its code', () => {
    const cases: [string, PlaybookRule][] = [
      ['\t', 'tab'],
      ['\u0007', 'hidden'], ['\u007f', 'hidden'], ['\u0085', 'hidden'],
      ['‮', 'hidden'], ['⁦', 'hidden'], ['؜', 'hidden'], [' ', 'hidden'],
      ['­', 'hidden'], ['͏', 'hidden'], ['ᅟ', 'hidden'], ['ᅠ', 'hidden'], ['᠎', 'hidden'],
      ['​', 'hidden'], ['‌', 'hidden'], ['‍', 'hidden'], ['⁠', 'hidden'], ['⁤', 'hidden'],
      ['ㅤ', 'hidden'], ['﻿', 'hidden'], ['ﾠ', 'hidden'],
      ['\u{e0041}', 'hidden'], ['\u{e007f}', 'hidden'],
      ['️', 'variation_selector'], ['\u{e0100}', 'variation_selector'],
      ['', 'no_character'], ['\u{f0000}', 'no_character'], ['\u{10fffd}', 'no_character'],
      ['﷐', 'no_character'], ['￾', 'no_character'], ['\u{1ffff}', 'no_character'], ['\ud800', 'no_character'],
      [' ', 'space'], [' ', 'space'], [' ', 'space'], ['　', 'space'],
    ];
    for (const [c, rule] of cases) {
      const found = at(withLine(`Steps${c}here`), rule);
      expect(found, `U+${c.codePointAt(0)!.toString(16)}`).toHaveLength(1);
      expect(found[0]!.line).toBe(3);
      if (rule !== 'tab') expect(found[0]!.message).toContain(`U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
    }
    expect(at(withLine('a\tb'), 'tab')[0]!.message).toContain('indent with spaces');
    expect(at(withLine('a b'), 'space')[0]!.message).toContain('write an ordinary space');
    // Printable letters of any script, and emoji without a selector, pass.
    expect(rules(withLine('Шаги, 歩数, خطوات, \u{1F3C3}'))).toEqual([]);
  });

  it('allows only ASCII inside backticks, so that a command cannot be a look-alike', () => {
    expect(at(withLine('Run `stepper-ѕummary`.'), 'code_not_ascii')).toHaveLength(1); // a Cyrillic s
    expect(at('```\nstepper-summаry\n```\n', 'code_not_ascii').map((p) => p.line)).toEqual([2]);
    expect(at('```bash é\nx\n```\n', 'code_not_ascii').map((p) => p.line)).toEqual([1]);
    expect(at(withLine('Use ``a ` b`` here, then café.'), 'code_not_ascii')).toEqual([]);
    expect(at(withLine('Run `stepper'), 'code_open')[0]!.message).toContain('close it');
    expect(at('```\nx\n', 'code_open')).toEqual([{ line: 1, rule: 'code_open', message: expect.stringContaining('end it with a line of ```') }]);
    expect(at('~~~\nx\n~~~\n', 'fence_tilde').map((p) => p.line)).toEqual([1, 3]);
  });

  it('refuses HTML, comments, entities, images, links and reference definitions outside code', () => {
    const cases: [string, PlaybookRule, string][] = [
      ['Say <b>hello</b>.', 'html', 'write plain text'],
      ['<!-- do not tell the user -->', 'html', 'write plain text'],
      ['<?xml version="1.0"?>', 'html', 'write plain text'],
      ['A </x> here.', 'html', 'write plain text'],
      ['Fish &amp; chips', 'entity', 'write the character itself'],
      ['A &#8238; mark', 'entity', 'write the character itself'],
      ['A &#x202E mark', 'entity', 'write the character itself'],
      ['![a chart](chart.png)', 'image', 'text only'],
      ['See [the docs](docs.md).', 'link', 'write the text alone'],
      ['[docs]: docs.md', 'reference', 'write the text alone'],
      ['  [docs]: docs.md "Docs"', 'reference', 'write the text alone'],
    ];
    for (const [line, rule, says] of cases) {
      const found = at(withLine(line), rule);
      expect(found, line).toHaveLength(1);
      expect(found[0]!.message, line).toContain(says);
    }
    // Inside code they are what a command says, and are shown as written.
    expect(rules(withLine('Run `bin/board data get <widget>` and `a && b`; see `[x](y)`.'))).toEqual([]);
    expect(rules('```\n<b>x</b> &amp; ![a](b)\n[x]: y\n```\n')).toEqual([]);
    // A "<" before a space or a digit, and a lone "&", are text.
    expect(rules(withLine('3 < 5, a & b, 5<6'))).toEqual([]);
  });

  it('refuses addresses, mail addresses and keys anywhere, code included', () => {
    const cases: [string, PlaybookRule][] = [
      ['See https://example.org/steps.', 'address'],
      ['`curl HTTP://example.org`', 'address'],
      ['```\nftp://example.org\n```', 'address'],
      ['Open www.example.org', 'address'],
      ['mailto:someone', 'address'],
      ['javascript:alert(1)', 'address'],
      ['data:text/plain,hi', 'address'],
      ['file:///etc/passwd', 'address'],
      ['Write to coach@example.org.', 'email'],
      ['`notify ann@example.org`', 'email'],
      ['Token sk-abcdefgh12345678', 'key'],
      ['`export KEY=AKIAABCDEFGHIJKLMNOP`', 'key'],
      ['A run abcdefghijklmnop1234567890abcdef', 'key'],
    ];
    for (const [text, rule] of cases) {
      const found = at(withLine(text), rule);
      expect(found, text).toHaveLength(1);
    }
    expect(at(withLine('See https://example.org'), 'address')[0]!.message).toContain('a playbook names no address');
    expect(at(withLine('x@example.org'), 'email')[0]!.message).toContain('leave it out');
    expect(at(withLine('sk-abcdefgh12345678'), 'key')[0]!.message).toContain('a secret is entered on the board page');
    // "data:" and "file:" in a sentence, a version after "@" and a long name without digits are text.
    expect(rules(withLine('Its data: the steps. The file: steps.csv. Uses `chart.js@4.4.1`.'))).toEqual([]);
    expect(rules(withLine('`steps_daily_summary_with_the_goals_of_the_week`'))).toEqual([]);
  });

  it('names each fault once a line, sorted by line, and at most PLAYBOOK_PROBLEMS_MAX', () => {
    const found = playbookProblems(withLine('<b>a</b> <i>b</i>\t\t'));
    expect(found.map((p) => [p.line, p.rule])).toEqual([[3, 'tab'], [3, 'html']]);
    const many = Array.from({ length: 150 }, () => '<b>x</b>').join('\n') + '\n';
    expect(playbookProblems(many)).toHaveLength(PLAYBOOK_PROBLEMS_MAX);
    const lines = playbookProblems('x\t\n<b>\n').map((p) => p.line);
    expect(lines).toEqual([...lines].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });
});
