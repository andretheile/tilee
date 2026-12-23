import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createScanner, LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { sdkScriptTag, sdkSource, withoutCommentLines } from '../src/sdk.ts';
import { themeBase, themeTokenSet, DEFAULT_THEME } from '../src/shared/theme.ts';

/**
 * The tokens of `text` that are not comments, as TypeScript's scanner reads them: kind and text. A
 * `/` after something that ends a value is a division, anywhere else it starts a regular expression;
 * a `}` that closes a template's `${` goes on with the template. The comments go to `comments`.
 */
function tokens(text: string, comments: Array<[number, number]> = []): string[] {
  const scanner = createScanner(false, LanguageVariant.Standard, text);
  const out: string[] = [];
  const templates: number[] = [];
  let braces = 0;
  let previous: SyntaxKind | undefined;
  const endsValue = new Set([
    SyntaxKind.Identifier, SyntaxKind.NumericLiteral, SyntaxKind.StringLiteral, SyntaxKind.CloseParenToken,
    SyntaxKind.CloseBracketToken, SyntaxKind.RegularExpressionLiteral, SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.TemplateTail, SyntaxKind.ThisKeyword, SyntaxKind.NullKeyword, SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword,
  ]);
  for (;;) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    if (kind === SyntaxKind.WhitespaceTrivia || kind === SyntaxKind.NewLineTrivia) continue;
    if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) {
      comments.push([scanner.getTokenStart(), scanner.getTokenEnd()]);
      continue;
    }
    if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && (previous === undefined || !endsValue.has(previous))) {
      kind = scanner.reScanSlashToken();
    } else if (kind === SyntaxKind.CloseBraceToken && templates.length > 0 && templates.at(-1) === braces) {
      kind = scanner.reScanTemplateToken(false);
      if (kind === SyntaxKind.TemplateTail) templates.pop();
    } else if (kind === SyntaxKind.OpenBraceToken) braces++;
    else if (kind === SyntaxKind.CloseBraceToken) braces--;
    if (kind === SyntaxKind.TemplateHead) templates.push(braces);
    if (kind === SyntaxKind.Unknown || scanner.isUnterminated()) throw new Error(`cannot read ${scanner.getTokenText()} at ${scanner.getTokenStart()}`);
    out.push(`${kind} ${scanner.getTokenText()}`);
    previous = kind;
  }
  return out;
}

/**
 * The bound on the inlined SDK's size: a little over its 55,031 bytes since board.update keeps several
 * changes in order while the hub cannot be reached, a tile can open a question to the people who have
 * it and read its open ones, takes the CSS and the fonts of the board's look, and has the parts a look
 * draws (a figure, a box to tick, a meter) and board.fitRows from the base, a file dragged over a tile
 * is told to the board, and a tile on one line of a list says whether it has a form that fits there
 * (610 bytes; only the tile can see that) (see the test below).
 */
const SDK_MAX_BYTES = 55_100;

describe('widget SDK source', () => {
  it('is inlined without its comment lines, and every other token is as in the file', () => {
    const file = fs.readFileSync(new URL('../src/sdk/widget-sdk.js', import.meta.url), 'utf8');
    const inlined = sdkSource();
    expect(inlined.length).toBeLessThan(file.length);
    expect(tokens(inlined)).toEqual(tokens(file));
    expect(tokens(inlined).some((t) => t.startsWith(`${SyntaxKind.RegularExpressionLiteral} `))).toBe(true);
    // No comment of what is inlined stands alone on its lines (a few follow code), but the lines of
    // BASE_CSS (a template, whose lines read like comments) all came through.
    const comments: Array<[number, number]> = [];
    tokens(inlined, comments);
    for (const [start, end] of comments) {
      const before = inlined.slice(inlined.lastIndexOf('\n', start - 1) + 1, start);
      const after = inlined.slice(end, (inlined.indexOf('\n', end) + 1 || inlined.length + 1) - 1);
      expect(`${before.trim()}|${after.trim()}`, inlined.slice(start, end)).not.toBe('|');
    }
    const css = (text: string) => text.slice(text.indexOf('var BASE_CSS = `'), text.indexOf('}`;'));
    expect(css(inlined)).toBe(css(file));
    expect(css(inlined)).toContain('/* A list that scrolls fades out');
  });

  it('keeps what only looks like a comment inside strings, templates and regular expressions', () => {
    const text = [
      '// gone',
      'var a = "x // kept";',
      '  /* gone,',
      '     too */',
      'var b = `line',
      '// kept in the template ${ {c: 1}.c /* stays: after code */ }',
      '/* kept */`;',
      'var r = /\\/\\/ [/*]/g; // stays: after code',
      'var d = 4 / 2; /** a block after code */',
      '',
    ].join('\n');
    const out = withoutCommentLines(text);
    expect(out).toBe(text.split('\n').filter((l) => !/^\s*(\/\/ gone|\/\* gone|too \*\/)/.test(l)).join('\n'));
    expect(tokens(out)).toEqual(tokens(text));
  });

  it(`is ${SDK_MAX_BYTES} bytes at most inlined: growing past that is a decision`, () => {
    const bytes = Buffer.byteLength(sdkSource());
    expect(bytes).toBeLessThanOrEqual(SDK_MAX_BYTES);
  });

  it('contains its placeholder exactly once and nothing that ends an inline script', () => {
    const source = sdkSource();
    expect(source.split('__BOARD_SDK_CONFIG__')).toHaveLength(2);
    expect(source).not.toMatch(/<\/script|<!--/i);
  });

  it('is inlined with its config and no leftover placeholder', () => {
    const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(DEFAULT_THEME) });
    expect(tag).not.toContain('__BOARD_SDK_CONFIG__');
    expect(tag).toMatch(/^<script data-board-sdk>[\s\S]*\}\)\(\{"name":"todo","shellOrigin":"http:\/\/localhost:4400",[\s\S]*\);\s*<\/script>$/);
  });

  it('escapes config values that could end the script element', () => {
    const tag = sdkScriptTag({ name: '</script><b>', shellOrigin: 'x', theme: themeTokenSet(DEFAULT_THEME) });
    expect(tag.match(/<\/script>/g)).toHaveLength(1);
  });

  it('defines window.board, sets every CSS variable and runs in a fake page', () => {
    // Minimal DOM stand-ins: enough to run the SDK and observe what it does.
    const props = new Map<string, string>();
    const posted: unknown[] = [];
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const parent = { postMessage: (m: unknown) => posted.push(m) };
    const win: Record<string, unknown> = {
      parent,
      location: { hash: '' },
      matchMedia: () => ({ matches: true }),
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
      setTimeout: () => 0,
      clearTimeout: () => {},
    };
    const doc = {
      readyState: 'complete',
      documentElement: { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k), colorScheme: '' } },
      addEventListener: () => {},
      createElement: () => ({ setAttribute: () => {}, textContent: '' }),
      head: { firstChild: null, insertBefore: () => {} },
    };
    // A theme in `auto` on a dark system.
    const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet({ ...DEFAULT_THEME, mode: 'auto' }) });
    const code = tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, '');
    new Function('window', 'document', 'setTimeout', 'TextEncoder', code)(win, doc, () => 0, TextEncoder);

    const board = win.board as { name: string; data: unknown; theme: { mode: string } };
    expect(board.name).toBe('todo');
    expect(board.data).toBeUndefined();
    expect(board.theme.mode).toBe('dark');
    expect([...props.keys()].sort()).toEqual(
      [
        '--board-bg', '--board-surface', '--board-fg', '--board-muted', '--board-border', '--board-accent',
        '--board-accent-fg', '--board-danger', '--board-warning', '--board-success', '--board-radius',
        '--board-font', '--board-gap', '--board-shadow', '--board-glow',
      ].sort(),
    );
    expect(doc.documentElement.style.colorScheme).toBe('dark');
    expect(posted).toEqual([{ type: 'board:ready' }]);

    // board:init from the shell delivers data.
    const seen: unknown[] = [];
    (win.board as { onData: (fn: (d: unknown) => void) => void }).onData((d) => seen.push(d));
    for (const fn of listeners.message ?? []) {
      fn({ source: parent, origin: 'http://localhost:4400', data: { type: 'board:init', name: 'todo', data: { a: 1 }, theme: board.theme, readOnly: false } });
      fn({ source: parent, origin: 'http://evil.example', data: { type: 'board:data', data: 'ignored' } });
    }
    expect(seen).toEqual([{ a: 1 }]);
  });

  it('applies fontSize as a zoom, and leaves the surface to a translucent tile', () => {
    const props = new Map<string, string>();
    const doc = {
      readyState: 'complete',
      documentElement: { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k), colorScheme: '' } },
      addEventListener: () => {},
      createElement: () => ({ setAttribute: () => {}, textContent: '' }),
      head: { firstChild: null, insertBefore: () => {} },
    };
    const win: Record<string, unknown> = { parent: { postMessage: () => {} }, location: { hash: '' }, matchMedia: () => ({ matches: false }), addEventListener: () => {}, setTimeout: () => 0, clearTimeout: () => {} };
    const theme = { ...themeBase('soft'), mode: 'light' as const, fontSize: 'large' as const, background: { kind: 'gradient' as const, preset: 'dusk' as const }, tileOpacity: 0.7 };
    const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(theme) });
    new Function('window', 'document', 'setTimeout', 'TextEncoder', tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, ''))(win, doc, () => 0, TextEncoder);
    expect(props.get('zoom')).toBe('1.12');
    expect(props.get('--board-surface')).toBe('transparent');
    const board = win.board as { theme: { surface: string; zoom: number; style: string; fontSize: string } };
    // The token keeps the solid colour, for widgets that compute with it.
    expect(board.theme).toMatchObject({ surface: '#fdfcff', zoom: 1.12, style: 'soft', fontSize: 'large' });
    expect(props.get('--board-shadow')).toMatch(/rgb\(/);
    expect(props.get('--board-glow')).toBe('none');
  });
});

describe('a file dragged over the tile', () => {
  /** Runs the SDK in a page with or without a field for files, and what it posts for a drag of `types`. */
  function over(types: string[], { field = false, handled = false } = {}): unknown[] {
    const posted: unknown[] = [];
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const doc = {
      readyState: 'complete',
      documentElement: { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: () => {}, removeProperty: () => {}, colorScheme: '' } },
      addEventListener: () => {},
      querySelector: (selector: string) => (selector === 'input[type=file]' && field ? {} : null),
      createElement: () => ({ setAttribute: () => {}, textContent: '' }),
      head: { firstChild: null, insertBefore: () => {} },
    };
    const win: Record<string, unknown> = {
      parent: { postMessage: (m: unknown) => posted.push(m) },
      location: { hash: '' },
      matchMedia: () => ({ matches: false }),
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
      setTimeout: () => 0,
      clearTimeout: () => {},
    };
    const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(DEFAULT_THEME) });
    new Function('window', 'document', 'setTimeout', 'TextEncoder', tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, ''))(win, doc, () => 0, TextEncoder);
    posted.length = 0;
    for (const fn of listeners.dragover ?? []) fn({ dataTransfer: { types }, defaultPrevented: handled });
    return posted;
  }

  it('is told to the board, and nothing of the file with it', () => {
    expect(over(['Files'])).toEqual([{ type: 'board:file-drag' }]);
    expect(over(['application/x-moz-file', 'Files'])).toEqual([{ type: 'board:file-drag' }]);
  });

  it("stays the tile's own when it handles the drag or has a field for files, and when it is no file from outside", () => {
    expect(over(['Files'], { handled: true })).toEqual([]);
    expect(over(['Files'], { field: true })).toEqual([]);
    expect(over(['text/plain'])).toEqual([]);
    // A picture of the page itself.
    expect(over(['text/uri-list', 'text/html', 'Files'])).toEqual([]);
  });
});

describe('board.lang and board.locale', () => {
  /**
   * Runs the SDK with `extra` in its config, at an address whose query is `search`, in a page whose
   * root has the attributes `attributes`; its board and the root's language after.
   */
  function run(extra: Record<string, unknown>, search = '', attributes: Record<string, string> = {}, browser = 'en-US') {
    const attrs = new Map(Object.entries(attributes));
    const doc = {
      readyState: 'complete',
      documentElement: {
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        style: { setProperty: () => {}, removeProperty: () => {}, colorScheme: '' },
      },
      addEventListener: () => {},
      createElement: () => ({ setAttribute: () => {}, textContent: '' }),
      head: { firstChild: null, insertBefore: () => {} },
    };
    const win: Record<string, unknown> = { parent: { postMessage: () => {} }, location: { hash: '', search }, matchMedia: () => ({ matches: false }), addEventListener: () => {}, setTimeout: () => 0, clearTimeout: () => {} };
    const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(DEFAULT_THEME), ...extra });
    const code = tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, '');
    new Function('window', 'document', 'setTimeout', 'TextEncoder', 'navigator', code)(win, doc, () => 0, TextEncoder, { language: browser });
    return { board: win.board as { lang: string; locale: string }, lang: attrs.get('lang') };
  }

  it("are the page's language from the config and its locale from the frame's address, and the page's root says the language unless it says its own", () => {
    expect(run({ lang: 'de' }, '?v=draft&t=1.x&locale=de-AT')).toEqual({ board: expect.objectContaining({ lang: 'de', locale: 'de-AT' }), lang: 'de' });
    expect(run({ lang: 'de' }, '?locale=de-AT', { lang: 'en' }).lang).toBe('en');
    const { board } = run({ lang: 'en' }, '?locale=en-gb');
    expect([board.lang, board.locale]).toEqual(['en', 'en-GB']);
    // A locale that is not the pattern's, not of the language, or no locale for Intl: the language alone.
    for (const search of ['', '?locale=fr-FR', '?locale=de-AT', '?locale=en-a', '?locale=%E0', '?locale=en-GB-1-2-3']) {
      expect(run({ lang: 'en' }, search).board.locale, search).toBe('en');
    }
    // Fixed: they are getters of a frozen board.
    expect(() => Object.assign(board, { lang: 'de' })).toThrow();
  });

  it("follow the browser where the address named none: German for a German browser, else English", () => {
    expect(run({}, '', {}, 'de-CH').board).toMatchObject({ lang: 'de', locale: 'de' });
    expect(run({}, '', {}, 'fr-FR').board).toMatchObject({ lang: 'en', locale: 'en' });
    expect(run({}, '', {}, 'en-US').lang).toBe('en');
  });
});

/**
 * The SDK in a fake page, with the shell's side: what the widget posted, and a way to answer. Its
 * timers run at once, so that board.update's short wait before a new try takes no time here.
 */
function fakePage() {
  const posted: Record<string, any>[] = [];
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const parent = { postMessage: (m: Record<string, any>) => posted.push(m) };
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const win: Record<string, unknown> = {
    parent,
    location: { hash: '' },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
    // A short wait (board.update's) runs on the next turn; the 30-second answer timeouts never do.
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextTimer++;
      if (ms < 1000) setTimeout(fn, 0);
      else timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  };
  const doc = {
    readyState: 'complete',
    documentElement: { getAttribute: () => null, setAttribute: () => {}, style: { setProperty: () => {}, removeProperty: () => {}, colorScheme: '' } },
    addEventListener: () => {},
    createElement: () => ({ setAttribute: () => {}, textContent: '' }),
    head: { firstChild: null, insertBefore: () => {} },
  };
  const tag = sdkScriptTag({ name: 'todo', shellOrigin: 'http://localhost:4400', theme: themeTokenSet(DEFAULT_THEME) });
  new Function('window', 'document', 'setTimeout', 'TextEncoder', tag.replace(/^<script data-board-sdk>/, '').replace(/<\/script>$/, ''))(win, doc, () => 0, TextEncoder);
  const deliver = (data: Record<string, unknown>) => {
    for (const fn of listeners.message ?? []) fn({ source: parent, origin: 'http://localhost:4400', data });
  };
  const board = win.board as {
    data: unknown;
    by: { id: string; name: string } | null;
    byMe: boolean;
    readOnly: boolean;
    onData(fn: (d: unknown) => void): () => void;
    setData(v: unknown): Promise<void>;
    update(fn: (d: any) => unknown): Promise<unknown>;
  };
  const writes = () => posted.filter((m) => m.type === 'board:set-data');
  const flush = () => new Promise((r) => setTimeout(r, 5));
  /** The answer timeouts that run now. */
  const waited = () => timers.size;
  const runOut = () => [...timers].forEach(([id, fn]) => (timers.delete(id), fn()));
  return { board, posted, deliver, writes, flush, waited, runOut };
}

describe('board.update, board.by and board.byMe', () => {
  const bob = { id: 'bob', name: 'Bob' };
  const init = (page: ReturnType<typeof fakePage>, fields: Record<string, unknown> = {}) =>
    page.deliver({ type: 'board:init', name: 'todo', theme: {}, readOnly: false, data: { n: 1 }, updatedAt: 't1', by: null, byMe: false, ...fields });

  it('knows who changed the data last before any listener runs, and never who is looking', () => {
    const page = fakePage();
    const seen: unknown[] = [];
    page.board.onData(() => seen.push([page.board.by, page.board.byMe]));
    init(page, { by: bob, byMe: true });
    page.deliver({ type: 'board:data', data: { n: 2 }, updatedAt: 't2', by: null, byMe: false });
    // byMe without a writer is no writer at all.
    page.deliver({ type: 'board:data', data: { n: 3 }, updatedAt: 't3', byMe: true });
    // A malformed `by` is nobody.
    page.deliver({ type: 'board:data', data: { n: 4 }, updatedAt: 't4', by: { id: 7 }, byMe: false });
    expect(seen).toEqual([
      [bob, true],
      [null, false],
      [null, false],
      [null, false],
    ]);
    // The same version delivered twice reaches the widget once.
    page.deliver({ type: 'board:data', data: { n: 4 }, updatedAt: 't4', by: null, byMe: false });
    expect(seen).toHaveLength(4);
    expect(Object.keys(page.board)).not.toContain('viewer');
    expect(JSON.stringify(page.posted)).not.toContain('bob');
  });

  it('writes on top of the version it read, and resolves with what was stored', async () => {
    const page = fakePage();
    init(page);
    let given: any;
    const done = page.board.update((data) => {
      given = data;
      data.n = 99; // a careless fn: it must not change board.data
      return { n: 2 };
    });
    await page.flush();
    expect(page.writes()).toEqual([{ type: 'board:set-data', id: expect.any(Number), data: { n: 2 }, base: 't1' }]);
    expect(given).toEqual({ n: 99 });
    expect(page.board.data).toEqual({ n: 1 });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[0]!.id, ok: true, updatedAt: 't2' });
    await expect(done).resolves.toEqual({ n: 2 });
    // setData sends no base: it replaces whatever is there.
    void page.board.setData({ n: 5 });
    expect(page.writes()[1]).not.toHaveProperty('base');
  });

  it('calls fn again with the newer data when someone else changed it, five times in all, then rejects', async () => {
    const page = fakePage();
    init(page);
    const calls: unknown[] = [];
    const done = page.board.update((data) => {
      calls.push(data);
      return { n: data.n + 1 };
    });
    for (let i = 0; i < 5; i++) {
      await page.flush();
      const last = page.writes().at(-1)!;
      expect(last.base).toBe(i === 0 ? 't1' : `c${i}`);
      page.deliver({ type: 'board:set-data-result', id: last.id, ok: false, code: 'changed', error: 'changed', data: { n: 10 * (i + 1) }, updatedAt: `c${i + 1}` });
    }
    await expect(done).rejects.toThrow(/tried 5 times/);
    expect(calls).toEqual([{ n: 1 }, { n: 10 }, { n: 20 }, { n: 30 }, { n: 40 }]);
    expect(page.writes()).toHaveLength(5);

    // A change that succeeds on the second try stores fn's answer for the newer data.
    const again = page.board.update((data) => ({ n: (data?.n ?? 0) + 1 }));
    await page.flush();
    page.deliver({ type: 'board:set-data-result', id: page.writes().at(-1)!.id, ok: false, code: 'changed', data: null, updatedAt: null });
    await page.flush();
    expect(page.writes().at(-1)).toMatchObject({ data: { n: 1 }, base: null });
    page.deliver({ type: 'board:set-data-result', id: page.writes().at(-1)!.id, ok: true, updatedAt: 'x' });
    await expect(again).resolves.toEqual({ n: 1 });
  });

  it('makes a change of the one before it that is still on its way, and settles each with the write that stored it', async () => {
    const page = fakePage();
    init(page);
    const add = (text: string) => page.board.update((data) => ({ items: [...(data.items ?? []), text] }));
    const answer = (at: number, fields: Record<string, unknown>) => page.deliver({ type: 'board:set-data-result', id: page.writes()[at]!.id, ...fields });
    const first = add('a');
    await page.flush();
    const second = add('b');
    await page.flush();
    const third = add('c');
    await page.flush();
    const [a, b, c] = page.writes();
    expect(a).toEqual({ type: 'board:set-data', id: a!.id, data: { items: ['a'] }, base: 't1' });
    expect(b).toEqual({ type: 'board:set-data', id: b!.id, data: { items: ['a', 'b'] }, base: 't1', after: a!.id });
    expect(c).toEqual({ type: 'board:set-data', id: c!.id, data: { items: ['a', 'b', 'c'] }, base: 't1', after: b!.id });
    // The first is stored; the second gave its place to the third, which holds it.
    answer(0, { ok: true, updatedAt: 't2' });
    await expect(first).resolves.toEqual({ items: ['a'] });
    answer(1, { ok: false, error: 'replaced' });
    // The third meets somebody else's change: what is not stored yet is made again, in its order.
    answer(2, { ok: false, code: 'changed', data: { items: ['a', 'x'] }, updatedAt: 't3' });
    await page.flush();
    expect(page.writes()).toHaveLength(4);
    expect(page.writes()[3]).toMatchObject({ data: { items: ['a', 'x', 'b', 'c'] }, base: 't3' });
    expect(page.writes()[3]).not.toHaveProperty('after');
    answer(3, { ok: true, updatedAt: 't4' });
    await expect(second).resolves.toEqual({ items: ['a', 'x', 'b', 'c'] });
    await expect(third).resolves.toEqual({ items: ['a', 'x', 'b', 'c'] });
  });

  it('loses only the change that was refused, not the one before it or the one after it', async () => {
    const page = fakePage();
    init(page);
    const add = (n: number) => page.board.update((data) => ({ n: data.n + n }));
    const first = add(1);
    await page.flush();
    const second = add(10);
    const throws = page.board.update(() => {
      throw new Error('no');
    });
    void second.catch(() => {});
    await expect(throws).rejects.toThrow('no');
    await page.flush();
    expect(page.writes().map((w) => w.data)).toEqual([{ n: 2 }, { n: 12 }]);
    page.deliver({ type: 'board:set-data-result', id: page.writes()[1]!.id, ok: false, error: 'no press', code: 'no_gesture' });
    await expect(second).rejects.toThrow('no press');
    const third = add(100);
    await page.flush();
    expect(page.writes()[2]).toMatchObject({ data: { n: 102 }, after: page.writes()[0]!.id });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[0]!.id, ok: true, updatedAt: 't2' });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[2]!.id, ok: true, updatedAt: 't3' });
    await expect(first).resolves.toEqual({ n: 2 });
    await expect(third).resolves.toEqual({ n: 102 });
  });

  it('keeps every change on a board that knows nothing of `after`', async () => {
    const page = fakePage();
    init(page);
    const first = page.board.update((data) => ({ n: data.n + 1 }));
    await page.flush();
    const second = page.board.update((data) => ({ n: data.n + 1 }));
    await page.flush();
    page.deliver({ type: 'board:data', data: { n: 2 }, updatedAt: 't2', by: null, byMe: false });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[0]!.id, ok: true, updatedAt: 't2' });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[1]!.id, ok: false, code: 'changed', data: { n: 2 }, updatedAt: 't2' });
    await first;
    await page.flush();
    expect(page.writes()[2]).toMatchObject({ data: { n: 3 }, base: 't2' });
    page.deliver({ type: 'board:set-data-result', id: page.writes()[2]!.id, ok: true, updatedAt: 't3' });
    await expect(second).resolves.toEqual({ n: 3 });
  });

  it('gives up on an answer after its time, but never while the board says the write waits for the hub', async () => {
    const page = fakePage();
    init(page);
    const done = page.board.update(() => ({ n: 2 }));
    void done.catch(() => {});
    await page.flush();
    const { id } = page.writes()[0]!;
    expect(page.waited()).toBe(1);
    page.deliver({ type: 'board:set-data-waits', id, waiting: true });
    expect(page.waited()).toBe(0);
    page.deliver({ type: 'board:set-data-waits', id, waiting: false });
    expect(page.waited()).toBe(1);
    page.runOut();
    await expect(done).rejects.toThrow('board.update: the board did not answer');
    // The next change is made of what is stored.
    void page.board.update((data) => ({ n: data.n + 5 }));
    await page.flush();
    expect(page.writes()[1]).toEqual({ type: 'board:set-data', id: expect.any(Number), data: { n: 6 }, base: 't1' });
  });

  it('rejects at once when read-only, or when the error is not about a change; waits for the first data', async () => {
    const viewer = fakePage();
    init(viewer, { readOnly: true });
    await expect(viewer.board.update(() => ({}))).rejects.toThrow(/read-only/);
    await expect(viewer.board.setData({})).rejects.toThrow(/read-only/);
    expect(viewer.writes()).toEqual([]);

    const editor = fakePage();
    const early = editor.board.update((data) => ({ seen: data }));
    await editor.flush();
    expect(editor.writes()).toEqual([]);
    init(editor);
    await editor.flush();
    expect(editor.writes()[0]).toMatchObject({ data: { seen: { n: 1 } }, base: 't1' });
    editor.deliver({ type: 'board:set-data-result', id: editor.writes()[0]!.id, ok: false, error: 'This widget is read-only here.' });
    await expect(early).rejects.toThrow('This widget is read-only here.');
    expect(editor.writes()).toHaveLength(1);
    await expect(editor.board.update(() => undefined)).rejects.toThrow(/not JSON-serializable/);
  });
});

describe('board.ask, board.asks and board.canAsk', () => {
  const init = (page: ReturnType<typeof fakePage>, fields: Record<string, unknown> = {}) =>
    page.deliver({ type: 'board:init', name: 'todo', theme: {}, readOnly: false, data: { n: 1 }, updatedAt: 't1', by: null, byMe: false, ...fields });
  type Asking = { asks: { text: string }[] | null; canAsk: boolean; ask(request: unknown): Promise<void>; onAsks(fn: (asks: unknown) => void): () => void };
  const of = (page: ReturnType<typeof fakePage>) => page.board as unknown as Asking;
  const question = { id: 'as_1', text: 'Who can drive?', answers: ['Yes', 'No'], need: 1, until: '2027-01-08T08:00:00.000Z', asked: 3, counts: [0, 1], named: [], change: null };

  it('are null and false where the board gives none (a page, a public link, a preview), and asking is refused there without a message', async () => {
    const page = fakePage();
    const heard: unknown[] = [];
    of(page).onAsks((asks) => heard.push(asks));
    init(page);
    expect([of(page).asks, of(page).canAsk, heard]).toEqual([null, false, [null]]);
    await expect(of(page).ask({ text: 'Who can drive?' })).rejects.toMatchObject({ code: 'not_here' });
    // Nothing that comes later opens it either.
    page.deliver({ type: 'board:asks', asks: { asks: [question], can: true } });
    expect(of(page).asks).toBeNull();
    expect(page.posted.filter((m) => m.type === 'board:ask')).toEqual([]);
  });

  it('hold the open questions, frozen, and tell the listeners of every change after the data', () => {
    const page = fakePage();
    const heard: unknown[] = [];
    page.board.onData(() => heard.push('data'));
    of(page).onAsks((asks) => heard.push((asks as unknown[]).length));
    init(page, { asks: { asks: [], can: true } });
    page.deliver({ type: 'board:asks', asks: { asks: [question], can: false } });
    expect(heard).toEqual(['data', 0, 1]);
    expect(of(page).asks).toEqual([question]);
    expect(of(page).canAsk).toBe(false);
    expect(Object.isFrozen(of(page).asks![0])).toBe(true);
  });

  it('hands the question to the board, and rejects with the board’s code', async () => {
    const page = fakePage();
    init(page, { asks: { asks: [], can: true } });
    const asking = of(page).ask({ text: 'Who can drive?', until: new Date('2027-01-08T08:00:00Z'), change: { list: 'rides', id: 'r1', set: { who: '$name' } } });
    await page.flush();
    const [message] = page.posted.filter((m) => m.type === 'board:ask');
    expect(message!.request).toEqual({ text: 'Who can drive?', until: '2027-01-08T08:00:00.000Z', change: { list: 'rides', id: 'r1', set: { who: '$name' } } });
    page.deliver({ type: 'board:ask-result', id: message!.id, ok: true });
    await expect(asking).resolves.toBeUndefined();

    const refused = of(page).ask({ text: 'Who can drive?' });
    await page.flush();
    page.deliver({ type: 'board:ask-result', id: page.posted.filter((m) => m.type === 'board:ask')[1]!.id, ok: false, code: 'no_press', error: 'press first' });
    await expect(refused).rejects.toMatchObject({ code: 'no_press', message: 'board.ask: press first' });
    for (const wrong of [undefined, 'Who can drive?', { answers: ['Yes', 'No'] }]) await expect(of(page).ask(wrong)).rejects.toMatchObject({ code: 'invalid_ask' });
  });
});

describe('board.setNow', () => {
  const init = (page: ReturnType<typeof fakePage>) => page.deliver({ type: 'board:init', name: 'todo', theme: {}, readOnly: false, data: null, updatedAt: null, by: null, byMe: false });
  const setNow = (page: ReturnType<typeof fakePage>, lines: unknown) => (page.board as unknown as { setNow(l: unknown): Promise<void> }).setNow(lines);
  const said = (page: ReturnType<typeof fakePage>) => page.posted.filter((m) => m.type === 'board:now');

  it('sends the lines once the board is there, with Dates as ISO times, and resolves on the answer', async () => {
    const page = fakePage();
    const done = setNow(page, [{ text: 'Maya turns 30 tomorrow', from: new Date('2026-12-15T23:00:00Z'), until: new Date('2026-12-16T23:00:00Z') }, { text: 'Bin day', until: '2026-12-16T07:00:00Z', due: '2026-12-16' }, { text: 'Tax', until: '2026-12-16T07:00:00Z', due: new Date(2026, 0, 5, 23, 30), done: { list: 'items', id: 7, set: { done: true } } }]);
    await page.flush();
    expect(said(page)).toEqual([]);
    init(page);
    await page.flush();
    const [message] = said(page);
    expect(message).toEqual({
      type: 'board:now',
      id: message!.id,
      lines: [
        { text: 'Maya turns 30 tomorrow', from: '2026-12-15T23:00:00.000Z', until: '2026-12-16T23:00:00.000Z' },
        { text: 'Bin day', until: '2026-12-16T07:00:00Z', due: '2026-12-16' },
        // The day as the person looking has it.
        { text: 'Tax', until: '2026-12-16T07:00:00Z', due: '2026-01-05', done: { list: 'items', id: 7, set: { done: true } } },
      ],
    });
    page.deliver({ type: 'board:now-result', id: message!.id, ok: true });
    await expect(done).resolves.toBeUndefined();
  });

  it("rejects with the board's reason and code, and at once what is not a list", async () => {
    const page = fakePage();
    init(page);
    await expect(setNow(page, { text: 'one' })).rejects.toThrow(/board\.setNow expects a list/);
    const refused = setNow(page, [{ text: 'x'.repeat(81), until: '2026-12-16T07:00:00Z' }]);
    await page.flush();
    const [message] = said(page);
    page.deliver({ type: 'board:now-result', id: message!.id, ok: false, error: 'line 1: text may have at most 80 characters', code: 'invalid_lines' });
    await expect(refused).rejects.toMatchObject({ message: 'board.setNow: line 1: text may have at most 80 characters', code: 'invalid_lines' });
    // An answer to another call settles nothing.
    const waiting = setNow(page, []);
    await page.flush();
    const second = said(page)[1]!;
    let settled = false;
    void waiting.then(() => (settled = true));
    page.deliver({ type: 'board:now-result', id: second.id + 1, ok: true });
    await page.flush();
    expect(settled).toBe(false);
    page.deliver({ type: 'board:now-result', id: second.id, ok: true });
    await expect(waiting).resolves.toBeUndefined();
  });
});
