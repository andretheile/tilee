// The base every tile gets from the SDK, in a browser: a tile's page served as the tiles' origin
// serves it (the SDK put in, the same policy), framed by a page of the board's origin. Without
// Playwright's Chromium it is skipped.

import { chromium, type Browser, type Frame } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { injectSdk, sdkScriptTag } from '../src/sdk.ts';
import { DEFAULT_THEME, themeTokenSet } from '../src/shared/theme.ts';
import { widgetCsp } from '../src/widget-server.ts';

const BOARD = 'http://board.test';
const TILES = 'http://tiles.test';
const tokens = themeTokenSet(DEFAULT_THEME);

let browser: Browser | null = null;

beforeAll(async () => {
  browser = await chromium.launch().catch(() => null);
});

afterAll(async () => {
  await browser?.close();
});

/** The frame of a tile whose page is `html`, as the board shows it. */
async function tile(html: string): Promise<Frame> {
  const page = await browser!.newPage();
  await page.route(`${BOARD}/`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><iframe src="${TILES}/w/plain" sandbox="allow-scripts allow-forms" width="400" height="300"></iframe>` }));
  await page.route(`${TILES}/w/plain`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': widgetCsp(BOARD, TILES) },
      body: injectSdk(html, sdkScriptTag({ name: 'plain', shellOrigin: BOARD, theme: tokens })),
    }),
  );
  await page.goto(`${BOARD}/`);
  const frame = page.frames().find((f) => f.url() === `${TILES}/w/plain`)!;
  await frame.waitForSelector('#ready', { state: 'attached' });
  return frame;
}

/** Computed values in the frame, one per [selector, property]; a custom property as it is set. */
function computed(frame: Frame, pairs: Array<[string, string]>): Promise<string[]> {
  return frame.evaluate(`(${JSON.stringify(pairs)}).map(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p).trim())`) as Promise<string[]>;
}

describe('the base a tile gets', () => {
  it('arrives through the policy: the board\'s type, colours and tabular figures on a tile without CSS, the variables and the parts', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile('<!doctype html><html><head><meta charset="utf-8"></head><body><p>1,111</p><button class="t-button t-primary">Save</button><p id="ready"></p></body></html>');
    const [size, family, color, figures, scale, accent, background, radius] = await computed(frame, [
      ['body', 'font-size'],
      ['body', 'font-family'],
      ['body', 'color'],
      ['p', 'font-variant-numeric'],
      ['html', '--t-xl'],
      ['html', '--board-accent'],
      ['button', 'background-color'],
      ['button', 'border-radius'],
    ]);
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
    expect(await frame.evaluate('document.head.firstElementChild.hasAttribute("data-board-base")')).toBe(true);
    expect(size).toBe('13px');
    // The board's stack (Chromium writes some of its names its own way): its first font.
    const firstFont = (stack: string) => stack.split(',')[0]!.replace(/["'\s]/g, '');
    expect(firstFont(family!)).toBe(firstFont(tokens.light.font));
    expect(color).toBe(rgb(tokens.light.fg));
    expect(figures).toBe('tabular-nums');
    expect(scale).toBe('18px');
    expect(accent).toBe(tokens.light.accent);
    expect([background, radius]).toEqual([rgb(tokens.light.accent), '999px']);
    await frame.page().close();
  });

  it('loses to every rule the tile writes itself, layered or not', async (ctx) => {
    if (!browser) return ctx.skip();
    const frame = await tile(
      '<!doctype html><html><head><meta charset="utf-8"><style>@layer own { .t-chip { font-size: 20px; } } body { font-size: 15px; } .t-button { border-radius: 2px; }</style></head>' +
        '<body><span class="t-chip">3</span><button class="t-button">Go</button><p id="ready"></p></body></html>',
    );
    expect(await computed(frame, [['body', 'font-size'], ['.t-chip', 'font-size'], ['.t-button', 'border-radius']])).toEqual(['15px', '20px', '2px']);
    await frame.page().close();
  });
});
