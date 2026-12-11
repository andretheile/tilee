// The reader of a channel's Markdown: the text a person reads in Telegram and its entities, and
// the plain text of a mail. Each construct, nesting, marks that are not closed, offsets in UTF-16
// units, the bound of 100 entities, and texts that are not Markdown at all, which come out unchanged.

import { describe, expect, it } from 'vitest';
import { lineFeeds, linkAddress, markdownAsPlainText, MAX_ENTITIES, MAX_URL, readMarkdown, type TextEntity } from '../src/markdown-text.ts';
import { markdownMessage } from '../src/telegram.ts';

/** The text each entity covers, with its type: easier to read than offsets. */
const covered = (source: string) => {
  const { text, entities } = readMarkdown(source);
  return entities.map((e) => [e.type, text.slice(e.offset, e.offset + e.length), ...(e.url ? [e.url] : []), ...(e.language ? [e.language] : [])]);
};

/** Telegram's own rules for entities, checked on every text of these tests. */
function valid(text: string, entities: TextEntity[]): void {
  expect(entities.length).toBeLessThanOrEqual(MAX_ENTITIES);
  for (const e of entities) {
    expect(e.length).toBeGreaterThan(0);
    expect(e.offset).toBeGreaterThanOrEqual(0);
    expect(e.offset + e.length).toBeLessThanOrEqual(text.length);
    // Never half of a surrogate pair at either end.
    expect(/[\uDC00-\uDFFF]/.test(text[e.offset] ?? '')).toBe(false);
    expect(/[\uD800-\uDBFF]/.test(text[e.offset + e.length - 1] ?? '')).toBe(false);
  }
  for (const a of entities) {
    for (const b of entities) {
      if (a === b) continue;
      const overlap = a.offset < b.offset + b.length && b.offset < a.offset + a.length;
      if (!overlap) continue;
      const aInB = a.offset >= b.offset && a.offset + a.length <= b.offset + b.length;
      const bInA = b.offset >= a.offset && b.offset + b.length <= a.offset + a.length;
      expect(aInB || bInA).toBe(true);
      // pre and code hold no other entity; a quote holds no quote.
      if (bInA && (a.type === 'pre' || a.type === 'code')) expect(aInB).toBe(true);
      if (a.type === 'blockquote') expect(b.type).not.toBe('blockquote');
    }
  }
}

const read = (source: string) => {
  const result = readMarkdown(source);
  valid(result.text, result.entities);
  return result;
};

describe('the constructs', () => {
  it('a heading is a bold line without its marks', () => {
    expect(read('## Your day ##\nnext').text).toBe('Your day\nnext');
    expect(covered('# Title')).toEqual([['bold', 'Title']]);
    // Not a heading: no space after the marks.
    expect(read('#hashtag and C# code').entities).toEqual([]);
  });

  it('bold, italic, bold italic, strikethrough and code', () => {
    expect(read('a **b** c').text).toBe('a b c');
    expect(covered('**b** __u__ *i* _j_ ***bi*** ~~s~~ `c`')).toEqual([
      ['bold', 'b'],
      ['bold', 'u'],
      ['italic', 'i'],
      ['italic', 'j'],
      ['italic', 'bi'],
      ['bold', 'bi'],
      ['strikethrough', 's'],
      ['code', 'c'],
    ]);
    // Code is taken as it is: no mark in it is read.
    expect(covered('`a **b** c`')).toEqual([['code', 'a **b** c']]);
    expect(read('``a ` b``').text).toBe('a ` b');
  });

  it('list items: "• " for a bullet, the number as written', () => {
    expect(read('- one\n* two\n+ three\n  - nested').text).toBe('• one\n• two\n• three\n  • nested');
    expect(read('1. first\n2) second').text).toBe('1. first\n2) second');
    expect(read('1. first\n2) second').entities).toEqual([]);
    // A rule stays as written; it is not a list.
    expect(read('* * *\n---').text).toBe('* * *\n---');
  });

  it('fenced code is pre with its language; the fences go', () => {
    const { text } = read('before\n```python\nx = 1\n\ny = **2**\n```\nafter');
    expect(text).toBe('before\nx = 1\n\ny = **2**\nafter');
    expect(covered('```python\nx = 1\n```')).toEqual([['pre', 'x = 1', 'python']]);
    expect(covered('~~~\nplain\n~~~')).toEqual([['pre', 'plain']]);
    // A language Telegram would not take is left out, the code still is code.
    expect(covered('```a<b>\nx\n```')).toEqual([['pre', 'x']]);
  });

  it('a quote is a blockquote; its lines lose their "> "', () => {
    expect(read('> one\n> two\nafter').text).toBe('one\ntwo\nafter');
    expect(covered('> one\n> two\nafter')).toEqual([['blockquote', 'one\ntwo']]);
    // A quote in a quote: Telegram nests none, so the inner mark stays.
    expect(read('> > inner').text).toBe('> inner');
  });

  it('a link to an http or https address is a text_link, sent as written; any other stays as written', () => {
    expect(read('see [the plan](https://example.org/a_(b)?q=1)').text).toBe('see the plan');
    expect(covered('see [the plan](https://example.org/a_(b)?q=1)')).toEqual([['text_link', 'the plan', 'https://example.org/a_(b)?q=1']]);
    expect(covered('[x](HTTP://EXAMPLE.ORG/%7e)')).toEqual([['text_link', 'x', 'HTTP://EXAMPLE.ORG/%7e']]);
    for (const other of ['[mail](mailto:ann@example.org)', '[run](javascript:alert(1))', '[file](ftp://example.org/x)', '[here](/relative)', '[who](https://ann:pw@example.org/)', '[spaced](https://example.org/a b)']) {
      expect(read(other)).toEqual({ text: other, entities: [] });
    }
    // An image is never shown: it stays as written.
    expect(read('![a cat](https://example.org/cat.png)').entities).toEqual([]);
    expect(read('![a cat](https://example.org/cat.png)').text).toBe('![a cat](https://example.org/cat.png)');
  });

  it('an address is bounded in length', () => {
    const long = `https://example.org/${'a'.repeat(MAX_URL)}`;
    expect(linkAddress(long)).toBe(false);
    expect(read(`[x](${long})`)).toEqual({ text: `[x](${long})`, entities: [] });
    expect(linkAddress(`https://example.org/${'a'.repeat(MAX_URL - 20)}`)).toBe(true);
  });

  it('a backslash takes the meaning from a mark, and only from a mark', () => {
    expect(read('2 \\* 3 \\_x\\_').text).toBe('2 * 3 _x_');
    expect(read('\\# not a heading').text).toBe('# not a heading');
    expect(read('C:\\Users\\ann and \\\\server\\share')).toEqual({ text: 'C:\\Users\\ann and \\\\server\\share', entities: [] });
  });
});

describe('nesting', () => {
  it('bold in a list item, code in a quote, a link in bold, bold in a link, bold in a heading', () => {
    expect(covered('- the **train** at `17:42`')).toEqual([
      ['bold', 'train'],
      ['code', '17:42'],
    ]);
    expect(covered('> run `make`\n> **now**')).toEqual([
      ['blockquote', 'run make\nnow'],
      ['code', 'make'],
      ['bold', 'now'],
    ]);
    expect(covered('**see [this](https://example.org)**')).toEqual([
      ['bold', 'see this'],
      ['text_link', 'this', 'https://example.org'],
    ]);
    expect(covered('[**big**](https://example.org)')).toEqual([
      ['text_link', 'big', 'https://example.org'],
      ['bold', 'big'],
    ]);
    // No code in a link: its backticks stay.
    expect(read('[`x`](https://example.org)').text).toBe('`x`');
    expect(covered('## The *new* plan')).toEqual([
      ['bold', 'The new plan'],
      ['italic', 'new'],
    ]);
    expect(covered('> ```sh\n> ls\n> ```')).toEqual([
      ['blockquote', 'ls'],
      ['pre', 'ls', 'sh'],
    ]);
  });
});

describe('what stays as written', () => {
  it('text without Markdown is unchanged, character for character', () => {
    for (const text of [
      '@some_name_here wrote to @other_one',
      '2 * 3 * 4 = 24',
      'snake_case_name and another_snake_case',
      'a_b_c * d ~ e',
      'Price: $5 & 10% off <b>not html</b> &amp;',
      'C# and F# and 1 < 2 > 0',
      '  leading spaces and trailing  \n\n\n\nmany blank lines  ',
      '| a | b |\n|---|---|\n| 1 | 2 |',
      'file*.txt and *.md',
      '',
      '\n',
    ]) {
      expect(read(text)).toEqual({ text, entities: [] });
      expect(markdownAsPlainText(text)).toBe(text);
    }
  });

  it('marks that are not closed stay, as in a text cut at the limit', () => {
    for (const text of ['cut **here', 'a *b', 'a `code', 'a ~~b', '[link](https://example.org', '```js\nlet a = **1**;\n']) {
      expect(read(text)).toEqual({ text, entities: [] });
    }
    // A cut text: what is closed is read, the rest stays.
    const cut = `**Done.** The list:\n\n- one\n- **two\n\n[…] The rest is on the board.`;
    expect(read(cut).text).toBe('Done. The list:\n\n• one\n• **two\n\n[…] The rest is on the board.');
    // An unclosed fence keeps everything after it as written, so nothing in it is read.
    expect(read('**a**\n```\n**b**').text).toBe('a\n```\n**b**');
  });

  it('only the marks go: every other character is there, in order', () => {
    const source = 'Héllo **wörld** 😀 _x_ ~~y~~ `z` [l](https://example.org) # no\n> q\n- i';
    const { text } = read(source);
    const marks = /[*_~`[\]()>#•-]|https:\/\/example\.org/g;
    expect(text.replace(marks, '').replace(/\s/g, '')).toBe(source.replace(marks, '').replace(/\s/g, ''));
  });
});

describe('offsets in UTF-16 units', () => {
  it('emoji before and inside an entity', () => {
    const { text, entities } = read('😀😀 **b😀ld** and _👍🏽_');
    expect(text).toBe('😀😀 b😀ld and 👍🏽');
    expect(entities).toEqual([
      { type: 'bold', offset: 5, length: 5 },
      { type: 'italic', offset: 15, length: 4 },
    ]);
  });

  it('CRLF line ends stay and are counted', () => {
    const { text, entities } = read('# T\r\n\r\n**b**\r\n- i\r\n```\r\nc\r\n```\r\nend');
    expect(text).toBe('T\r\n\r\nb\r\n• i\r\nc\r\nend');
    expect(entities).toEqual([
      { type: 'bold', offset: 0, length: 1 },
      { type: 'bold', offset: 5, length: 1 },
      { type: 'pre', offset: 13, length: 1 },
    ]);
    expect(read('plain\r\ntext\r\n')).toEqual({ text: 'plain\r\ntext\r\n', entities: [] });
  });
});

describe('the message for Telegram', () => {
  it('has every line end as "\\n", its entities counted on that text', () => {
    expect(markdownMessage('1', '# T\r\n\r\n**b**\r- i\r\n```\r\nc\r\n```\r\nend')).toEqual({
      chat_id: '1',
      text: 'T\n\nb\n• i\nc\nend',
      entities: [
        { type: 'bold', offset: 0, length: 1 },
        { type: 'bold', offset: 3, length: 1 },
        { type: 'pre', offset: 9, length: 1 },
      ],
      link_preview_options: { is_disabled: true },
    });
    expect(markdownMessage('1', 'plain\r\ntext')).toEqual({ chat_id: '1', text: 'plain\ntext', link_preview_options: { is_disabled: true } });
    expect(markdownAsPlainText('**a**\r\nb\rc')).toBe('a\nb\nc');
    // Without "\r", the text is the same string.
    const text = 'no *marks* closed\n';
    expect(lineFeeds(text)).toBe(text);
    expect(markdownMessage('1', 'a_b_c 2 * 3\n').text).toBe('a_b_c 2 * 3\n');
  });
});

describe('Telegram’s bounds', () => {
  it('at most 100 entities: the block that would pass them, and the rest, stay as written', () => {
    const lines = Array.from({ length: 150 }, (_, i) => `**${i}**`);
    const { text, entities } = read(lines.join('\n'));
    expect(entities).toHaveLength(MAX_ENTITIES);
    expect(text).toBe([...lines.slice(0, 100).map((_, i) => String(i)), ...lines.slice(100)].join('\n'));
    // On one line: that whole line stays as written.
    const one = Array.from({ length: 150 }, (_, i) => `*${i}*`).join(' ');
    expect(read(one)).toEqual({ text: one, entities: [] });
  });

  it('a text of 4,000 marks only is read fast and stays itself', () => {
    for (const marks of ['*'.repeat(4000), '_*'.repeat(2000), '**a'.repeat(1333), '`'.repeat(4000), '[['.repeat(2000), '~~'.repeat(2000), '> '.repeat(2000), '#'.repeat(4000)]) {
      const started = performance.now();
      const { text, entities } = read(marks);
      expect(performance.now() - started).toBeLessThan(500);
      expect(text.length).toBeLessThanOrEqual(marks.length);
      expect(entities.length).toBeLessThanOrEqual(MAX_ENTITIES);
    }
    expect(read('*'.repeat(4000)).text).toBe('*'.repeat(4000));
  });

  it('the text never grows', () => {
    const source = '# a\n- b\n> c\n```\nd\n```\n[e](https://example.org)\n'.repeat(80);
    expect(read(source).text.length).toBeLessThanOrEqual(source.length);
  });
});

describe('a mail', () => {
  it('reads as plain text, a link with its address after its text', () => {
    expect(markdownAsPlainText('## Today\n\n- **Bring** the [report](https://example.org/r).\n- see <https://example.org>\n\n> quoted')).toBe(
      'Today\n\n• Bring the report (https://example.org/r).\n• see <https://example.org>\n\nquoted',
    );
    expect(markdownAsPlainText('[https://example.org](https://example.org)')).toBe('https://example.org');
    // Past 100 constructs a mail is still read.
    expect(markdownAsPlainText(Array.from({ length: 150 }, () => '**x**').join('\n'))).toBe(Array.from({ length: 150 }, () => 'x').join('\n'));
  });
});
