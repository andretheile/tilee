// A tile in its frame, on a board that the test plays itself: for what the two say to each other. The tile's document and
// its headers are the server's own, so its script interface (`board`) and its base are the real ones.

import { expect, type Frame, type Page } from '@playwright/test';
import { tileeGallery } from '../../gallery/starters.mjs';
import { themeBase, themeTokenSet } from '../../shell/src/shared/theme.ts';

export const BOARD = 'http://board.test';
export const TILES = 'http://tiles.test';
/** A style that draws nothing of its own in the tiles: what shows is the base. */
export const TOKENS = themeTokenSet(themeBase('calm'));

/** What a tile and its board say to each other. */
export interface Message {
  type: string;
  [field: string]: any;
}

/** What the board answers to a tile's first message. */
export const init = (fields: Record<string, unknown> = {}): Message => ({
  type: 'board:init', name: 'todo', theme: TOKENS.light, readOnly: false, data: null, updatedAt: null, by: null, byMe: false, ...fields,
});

export interface TileOptions {
  name?: string;
  language?: string;
  theme?: unknown;
  look?: string;
  /** What the board says of the tile in the address of its frame. */
  view?: string;
  query?: string;
  width?: number;
  height?: number;
  /** Said to the tile as soon as it asks. Left out, the test says it. */
  answer?: Message;
}

const BARE = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';

export class TileFrame {
  readonly page: Page;
  readonly frame: Frame;
  #marks = 0;

  private constructor(page: Page, frame: Frame) {
    this.page = page;
    this.frame = frame;
  }

  /** Shows a tile whose page is `html` on this page, and waits until it asked its board for its data. */
  static async open(page: Page, html = BARE, { name = 'todo', language, theme = TOKENS, look = '', view, query = '', width = 400, height = 300, answer }: TileOptions = {}): Promise<TileFrame> {
    const tile = { boardOrigin: BOARD, tilesOrigin: TILES, name, page: html, language, theme, look, pictures: {} };
    const { document, headers } = JSON.parse(tileeGallery(['document'], JSON.stringify(tile)));
    const address = `${TILES}/w/${name}`;
    const board = `<!doctype html><iframe src="${address}${query}${view ? `#view=${view}` : ''}" sandbox="allow-scripts allow-forms" width="${width}" height="${height}"></iframe><script>
      const said = [];
      const tile = document.querySelector('iframe');
      const tell = (message) => tile.contentWindow.postMessage(message, '*');
      addEventListener('message', ({ data, source }) => {
        if (source !== tile.contentWindow) return;
        said.push(data);
        if (data.type === 'board:ready' && ${Boolean(answer)}) tell(${JSON.stringify(answer ?? null)});
      });
    </script>`;
    await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: board }));
    await page.route((url) => url.origin + url.pathname === address, (route) => route.fulfill({ contentType: 'text/html', headers, body: document }));
    await page.goto(`${BOARD}/`);
    const frame = page.frames().find((one) => one.url().startsWith(address))!;
    const shown = new TileFrame(page, frame);
    await shown.hears('board:ready');
    // Later than the listener of the tile's own script interface: what was said before a mark has been heard by the tile.
    await frame.evaluate('addEventListener("message", ({ data }) => { if (data.type === "test:mark") window.testMark = data.mark; })');
    return shown;
  }

  /** What the tile has said to its board so far. */
  async said(type?: string): Promise<Message[]> {
    const said = (await this.page.evaluate('said')) as Message[];
    return type ? said.filter((message) => message.type === type) : said;
  }

  /** What the tile says to its board, once it has said so many of this type. */
  async hears(type: string, at = 0): Promise<Message> {
    await expect.poll(async () => (await this.said(type)).length, { message: `${type}, number ${at}` }).toBeGreaterThan(at);
    return (await this.said(type))[at]!;
  }

  /** The board says something to its tile, which has heard it afterwards. */
  async tell(...messages: Message[]): Promise<void> {
    const mark = { type: 'test:mark', mark: ++this.#marks };
    await this.page.evaluate(`${JSON.stringify([...messages, mark])}.forEach(tell)`);
    await this.frame.waitForFunction(`window.testMark === ${mark.mark}`);
  }

  /** The value of an expression in the tile, awaited where it is a promise. */
  is<T = unknown>(expression: string): Promise<T> {
    return this.frame.evaluate(expression) as Promise<T>;
  }

  /** With what code and words a promise in the tile is refused; null when it is not. */
  refusal(promise: string): Promise<{ code?: string; message: string } | null> {
    return this.is(`(${promise}).then(() => null, ({ code, message }) => ({ code, message }))`);
  }

  /** Computed values, one per [selector, property]; a custom property as it is set. */
  styles(...pairs: Array<[string, string]>): Promise<string[]> {
    return this.is(`(${JSON.stringify(pairs)}).map(([selector, property]) => getComputedStyle(document.querySelector(selector)).getPropertyValue(property).trim())`);
  }

  async resize(height: number): Promise<void> {
    await this.page.evaluate((to) => (document.querySelector('iframe')!.height = String(to)), height);
  }
}
