// Inlines the widget SDK into a widget document.

import fs from 'node:fs';
import type { ThemeTokenSet } from './shared/theme.ts';

const CONFIG_TOKEN = '__BOARD_SDK_CONFIG__';

interface SdkConfig {
  name: string;
  shellOrigin: string;
  theme: ThemeTokenSet;
  /** viewer-sealed picture addresses for `board.picture(key)`. */
  pictures?: Record<string, string>;
}

/** The SDK source, read once when this module loads: a file of the hub itself. It lives next to this module in src/ and in dist/. */
const SOURCE = ((): string => {
  const text = fs.readFileSync(new URL('./sdk/widget-sdk.js', import.meta.url), 'utf8');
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
  const json = scriptSafeJson(config);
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
