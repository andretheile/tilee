// Inlines the widget SDK into a widget document.

import fs from 'node:fs';
import { tileLook } from './shared/looks.ts';
import type { ThemeTokenSet } from './shared/theme.ts';
import type { Language } from './shared/types.ts';

const CONFIG_TOKEN = '__BOARD_SDK_CONFIG__';

interface SdkConfig {
  name: string;
  shellOrigin: string;
  theme: ThemeTokenSet;
  /** viewer-sealed picture addresses for `board.picture(key)`. */
  pictures?: Record<string, string>;
  /** The page's language (`board.lang`); left out where the frame's address names none. The SDK reads the locale from its address. */
  lang?: Language;
}

/** Words after which a `/` starts a regular expression and not a division. */
const BEFORE_REGEX_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/**
 * `text` without its comment lines: every `//` comment and every comment block that stands alone on
 * its line(s) goes with its line; a comment after code on the same line stays. Strings, template
 * literals and regular expressions are read through as they are, so a line inside one is kept.
 * Nothing else changes. hub/test/sdk.test.ts proves it with TypeScript's scanner.
 */
export function withoutCommentLines(text: string): string {
  const cut: Array<[number, number]> = [];
  let i = 0;
  /** The last thing read that was not white space or a comment: a punctuator, or a word. */
  let last = '';
  const regexMayStart = (): boolean =>
    last === '' || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(last) || BEFORE_REGEX_WORDS.has(last);
  const comment = (start: number, end: number): void => {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (text.slice(lineStart, start).trim() !== '') return;
    const newline = text.indexOf('\n', end);
    const lineEnd = newline === -1 ? text.length : newline;
    if (text.slice(end, lineEnd).trim() !== '') return;
    cut.push([lineStart, newline === -1 ? text.length : newline + 1]);
  };
  const quoted = (quote: string): void => {
    i++;
    while (i < text.length && text[i] !== quote && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
    i++;
  };
  const regex = (): void => {
    i++;
    let inClass = false;
    while (i < text.length && text[i] !== '\n') {
      const c = text[i];
      if (c === '\\') i += 2;
      else {
        i++;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
    }
    while (i < text.length && /[a-z]/i.test(text[i] ?? '')) i++;
  };
  /** Reads code up to the end, or (within a template) up to the `}` that closes `${`. */
  const code = (inTemplate: boolean): void => {
    let depth = 0;
    while (i < text.length) {
      const c = text[i] ?? '';
      const next = text[i + 1];
      if (c === '/' && next === '/') {
        const newline = text.indexOf('\n', i);
        const end = newline === -1 ? text.length : newline;
        comment(i, end);
        i = end;
      } else if (c === '/' && next === '*') {
        const close = text.indexOf('*/', i + 2);
        const end = close === -1 ? text.length : close + 2;
        comment(i, end);
        i = end;
      } else if (c === '"' || c === "'") {
        quoted(c);
        last = '"';
      } else if (c === '`') {
        template();
        last = '`';
      } else if (c === '/' && regexMayStart()) {
        regex();
        last = '/re/';
      } else if (/[\w$]/.test(c)) {
        const start = i;
        while (i < text.length && /[\w$]/.test(text[i] ?? '')) i++;
        last = text.slice(start, i);
      } else if (/\s/.test(c)) {
        i++;
      } else {
        if (c === '{') depth++;
        else if (c === '}') {
          if (inTemplate && depth === 0) {
            i++;
            return;
          }
          depth--;
        }
        last = c;
        i++;
      }
    }
  };
  const template = (): void => {
    i++;
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        last = '{';
        code(true);
      } else i++;
    }
    i++;
  };
  code(false);
  let out = '';
  let from = 0;
  for (const [start, end] of cut) {
    out += text.slice(from, start);
    from = end;
  }
  return out + text.slice(from);
}

/**
 * The SDK source, read once when this module loads: a file of the hub itself. It lives next to this
 * module in src/ and in dist/. Every tile carries it, so it goes out without its comment lines.
 */
const SOURCE = ((): string => {
  const text = withoutCommentLines(fs.readFileSync(new URL('./sdk/widget-sdk.js', import.meta.url), 'utf8'));
  if (text.split(CONFIG_TOKEN).length !== 2) throw new Error('widget-sdk.js must contain its config placeholder exactly once');
  if (/<\/script|<!--/i.test(text)) throw new Error('widget-sdk.js must not contain "</script" or "<!--"');
  return text;
})();

export function sdkSource(): string {
  return SOURCE;
}

/** JSON that is safe inside an inline script element. */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function sdkScriptTag(config: SdkConfig): string {
  // The tiles' CSS of the board's look goes in with it, so that the tile is drawn in the look at once.
  const look = tileLook(config.theme.light.style);
  const json = scriptSafeJson(look ? { ...config, look } : config);
  return `<script data-board-sdk>${sdkSource().replace(CONFIG_TOKEN, () => json)}</script>`;
}

/**
 * Inserts `tag` so that it runs before any script of the document: right after `<head>` when the
 * document has one, otherwise before the first element (after the doctype and leading comments).
 * Comments are skipped, so a commented-out script cannot swallow the SDK.
 */
export function injectSdk(html: string, tag: string): string {
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skipWhitespace = (): void => {
    while (i < html.length && /\s/.test(html[i] ?? '')) i++;
  };
  const skipPrologue = (): void => {
    for (;;) {
      skipWhitespace();
      if (html.startsWith('<!--', i)) {
        const end = html.indexOf('-->', i + 4);
        i = end === -1 ? html.length : end + 3;
      } else if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
        const end = html.indexOf('>', i);
        i = end === -1 ? html.length : end + 1;
      } else return;
    }
  };
  const openTag = (name: string): boolean => {
    if (html.slice(i, i + name.length + 1).toLowerCase() !== `<${name}`) return false;
    const next = html[i + name.length + 1] ?? '';
    return next === '>' || next === '/' || /\s/.test(next);
  };
  const skipTag = (): void => {
    const end = html.indexOf('>', i);
    i = end === -1 ? html.length : end + 1;
  };

  skipPrologue();
  if (openTag('html')) {
    skipTag();
    skipPrologue();
  }
  if (openTag('head')) skipTag();
  return html.slice(0, i) + tag + html.slice(i);
}
