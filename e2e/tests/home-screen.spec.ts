// Opened from an iPhone's home screen, the page begins right below the clock and scrolls through under it, and iOS blurs
// what is there and some way below. While the page is at its top the clock stands on the body's colour. iOS paints the
// clock's place in one plain colour instead when something fixed or sticky as wide as the screen has one at the point it
// looks at, 4 pixels down in the middle. Chromium cannot be such an app, so the tests answer the page's two questions about
// that with yes; what iOS then draws only an iPhone shows.

import type { Page } from '@playwright/test';
import { ModelStandIn } from '../api/support/model-stand-in.ts';
import { GRADIENT_EDGES, GRADIENTS } from '../../shell/src/look/gradients.ts';
import type { GradientPreset } from '../../shell/src/shared/theme-file.ts';
import { startServerHub } from '../support/hub.ts';
import { boardFiles, claudeReady, createAccount, expect, serverWorld, test } from '../support/server.ts';

/** As wide as an iPhone, and so low that the four small tiles of the test's board are something to scroll in every look. */
const PHONE = { width: 393, height: 400 };

/** The page takes itself for an iPhone's app from the home screen. */
async function fromHomeScreen(page: Page): Promise<void> {
  await page.route('**/assets/*.css', async (route) => {
    const response = await route.fetch();
    const css = await response.text();
    await route.fulfill({ response, body: css.replace(/@supports ?\(-webkit-touch-callout: ?none\)/g, '@supports (display:block)').replace(/\(display-mode: ?standalone\)/g, '(min-width:0)') });
  });
}

/** What stands at the point iOS looks at, fixed or sticky and as wide as the screen, with a colour of its own. */
const paintsTheClock = (page: Page) =>
  page.evaluate(() => {
    for (let at = document.elementFromPoint(innerWidth / 2, 4); at; at = at.parentElement) {
      const { position, backgroundColor } = getComputedStyle(at);
      if (/fixed|sticky/.test(position) && at.getBoundingClientRect().width >= innerWidth * 0.9 && backgroundColor !== 'rgba(0, 0, 0, 0)') return at.className;
    }
    return null;
  });

/** Where iOS's blur has ended, on an iPhone's picture with some pixels to spare (--clock-room in parts/base.css). */
const CLEAR = 40;

const topOf = async (page: Page, name: string) => (await page.getByRole('button', { name }).first().boundingBox())!.y;

/** The mean colour of what the page shows between two heights, as red, green and blue. */
async function shown(page: Page, from: number, to: number): Promise<number[]> {
  const picture = (await page.screenshot({ clip: { x: 0, y: from, width: PHONE.width, height: to - from } })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
    canvas.drawImage(image, 0, 0);
    const pixels = canvas.getImageData(0, 0, image.width, image.height).data;
    return [0, 1, 2].map((part) => pixels.reduce((sum, value, i) => (i % 4 === part ? sum + value : sum), 0) / (pixels.length / 4));
  }, picture);
}

/** The body's colour, on which the clock stands while the page is at its top, and which the device is told. */
async function aroundThePage(page: Page): Promise<number[]> {
  const [body, told] = await page.evaluate(() => {
    const painted = (colour: string) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    return [getComputedStyle(document.body).backgroundColor, document.querySelector('meta[name="theme-color"]')!.getAttribute('content')!].map(painted);
  });
  expect(told).toEqual(body);
  return body!;
}

/** The three numbers of a colour such as #1c1914. */
const bytes = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));

const apart = (one: number[], other: number[]) => Math.max(...one.map((value, i) => Math.abs(value - other[i]!)));

const LOOKS = {
  ...Object.fromEntries(['day', 'glaze', 'leaf', 'lines', 'terminal', 'contrast'].map((style) => [style, { style, mode: 'light' }])),
  'day, on a blurred and dimmed gradient': { style: 'day', mode: 'dark', background: { kind: 'gradient', preset: 'aurora', dim: 0.3, blur: 10 } },
};

for (const [look, theme] of Object.entries(LOOKS)) {
  test(`the board scrolls through under the clock in the look ${look}, and its buttons stand clear of the blur`, async ({ world }) => {
    const files = { ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, ...theme }) };
    const { page } = await claudeReady(world, 'clock', { files: () => files, viewport: PHONE });
    await fromHomeScreen(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-style', theme.style);
    expect(await topOf(page, 'Notifications')).toBeGreaterThanOrEqual(CLEAR);
    expect(await paintsTheClock(page)).toBeNull();
    // No edge between the clock's place and the page.
    await expect.poll(async () => apart(await shown(page, 0, 1), await aroundThePage(page))).toBeLessThan(3);
    await expect.poll(() => page.evaluate(() => (window.scrollTo(0, 120), window.scrollY))).toBeGreaterThan(60);
    expect(await paintsTheClock(page)).toBeNull();
  });
}

test('what is around the page has the mean colour of the gradient at the upper edge', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 793 });
  for (const [preset, gradient] of Object.entries(GRADIENTS)) {
    for (const mode of ['light', 'dark'] as const) {
      const edge = GRADIENT_EDGES[preset as GradientPreset][mode];
      await page.setContent(`<body style="margin: 0"><div style="position: fixed; inset: 0; background: ${gradient[mode]}"></div>`);
      expect(apart(await shown(page, 0, CLEAR), bytes(edge)), `${preset}, ${mode}`).toBeLessThan(3);
    }
  }
});

test('the plain chat has its bar clear of the clock', async ({ browser }, testInfo) => {
  const model = await ModelStandIn.start();
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', ...model.env });
  await createAccount(hub, 'chief', 'Chief Admin');
  await serverWorld(browser, hub, async (world) => {
    const page = await world.page('chief', PHONE);
    await fromHomeScreen(page);
    await page.goto('/chat');
    expect(await topOf(page, 'Conversations')).toBeGreaterThanOrEqual(CLEAR);
    expect(apart(await shown(page, 0, 1), await aroundThePage(page))).toBeLessThan(3);
    await page.getByRole('button', { name: 'Conversations' }).click();
    expect(await topOf(page, 'Close')).toBeGreaterThanOrEqual(CLEAR);
  }, testInfo);
  await stop();
  await model.close();
});
