// Draws the looks: the board, further down, an opened tile, the chat, the settings and the gallery, in
// light and dark, at 390 and 1440 px, and the board in German too. Run it with `pnpm looks` after
// `pnpm build`; the pictures and what they were measured for (measure.ts) go to e2e/looks/out/.
//
//   pnpm looks                      every look of the picker, without the variants
//   LOOKS=calm,cookbook pnpm looks  only these: styles, or looks of a person's own from own/
//   LOOKS=looks/quay.json …         the look of a file: one's own, or as a gallery has it

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { STYLE_LOOKS } from '../../shell/src/shared/looks.ts';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { THEME_STYLES, type ThemeFile, type ThemeStyle } from '../../shell/src/shared/theme-file.ts';
import { apiCall, claudeReady, expect, test } from '../support/server.ts';
import { ownLook, ownLooks, sampleBoard, type Lang } from './board.ts';
import { measure } from './measure.ts';
import { OUT } from './report.ts';

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const looks: readonly string[] = process.env.LOOKS
  ? process.env.LOOKS.split(',').map((name) => (name.trim().endsWith('.json') ? name.trim() : ([...THEME_STYLES, ...ownLooks].find((look) => look === name.trim()) ?? unknown(name))))
  : THEME_STYLES.filter((style) => !STYLE_LOOKS[style].variantOf);

function unknown(name: string): never {
  throw new Error(`LOOKS: there is no look "${name}"; the styles are ${THEME_STYLES.join(', ')}, the looks of one's own ${ownLooks.join(', ')}, and any file of a look`);
}

async function draw(page: Page, name: string, touch: boolean): Promise<void> {
  // Every frame in sight has drawn its data; what moves has come to rest.
  await page.waitForTimeout(700);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled' });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(await measure(page, touch)));
}

for (const asked of looks) {
  const own = asked.endsWith('.json') || ownLooks.includes(asked) ? ownLook(asked) : null;
  const look = own?.name ?? asked;
  const style = own?.base ?? (look as ThemeStyle);
  for (const mode of ['light', 'dark'] as const) {
    for (const lang of ['en', 'de'] as const satisfies readonly Lang[]) {
      test(`${look}, ${mode}, ${lang}`, async ({ world, server, browser }) => {
        const theme: ThemeFile = { ...(look === DEFAULT_THEME.style ? DEFAULT_THEME : themeBase(style)), ...(own ? { look } : {}), mode };
        const board = sampleBoard(lang, theme);
        const { page, runner } = await claudeReady(world, 'look', { files: () => ({ ...board.files, ...own?.files }), viewport: DESK });
        for (const [widget, data] of Object.entries(board.data)) await runner.putData(widget, data);
        const put = async (at: string, body: unknown) => expect(await apiCall(page, server, 'PUT', at, body), at).toBe(200);
        await put('/api/me', { language: lang });
        const until = new Date(Date.now() + 20 * 3_600_000).toISOString();
        await put('/api/now', { entries: [{ widget: 'shopping', reason: lang === 'de' ? 'Kerzen für den Kuchen' : 'Candles for the cake', until }] });

        const session = await page.context().storageState();
        for (const [size, viewport] of [['desk', DESK], ['phone', PHONE]] as const) {
          const touch = size === 'phone';
          const context = await browser.newContext({ baseURL: server.url, storageState: session, viewport, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch });
          const shown = await context.newPage();
          // What only a run of the assistant writes: its sentence for the day, and today's order.
          const at = new Date().toISOString();
          await shown.route('**/api/board*', async (route) => {
            const response = await route.fetch();
            const nowNote = { text: lang === 'de' ? 'Maya wird heute 30. Du bringst den Kuchen mit.' : 'Maya turns 30 today. You bring the cake.', until, by: 'routine', at };
            const arranged = { order: ['weather'], routine: lang === 'de' ? 'Morgen' : 'Morning', at };
            await route.fulfill({ response, json: { ...((await response.json()) as object), nowNote, arranged } });
          });
          const name = (scene: string) => `${look}-${mode}-${size}-${scene}${lang === 'de' ? '-de' : ''}`;
          await shown.goto('/');
          await expect(shown.locator('html')).toHaveAttribute('data-style', style);
          await shown.locator('.cell iframe').first().waitFor();
          await draw(shown, name('board'), touch);
          if (lang === 'en') {
            await shown.evaluate(() => window.scrollTo(0, window.innerHeight * 0.9));
            await draw(shown, name('further'), touch);
            for (const [scene, address] of [['tile', '/widget/todo'], ['settings', '/settings/look'], ['gallery', '/gallery']] as const) {
              await shown.goto(address);
              await draw(shown, name(scene), touch);
            }
            await shown.goto('/');
            await shown.locator('.chat-button').first().click();
            await draw(shown, name('chat'), touch);
          }
          await context.close();
        }
      });
    }
  }
}

test('sign-in, in the standard look', async ({ browser, server }) => {
  for (const [size, viewport] of [['desk', DESK], ['phone', PHONE]] as const) {
    const context = await browser.newContext({ baseURL: server.url, viewport, deviceScaleFactor: 2, hasTouch: size === 'phone', isMobile: size === 'phone' });
    const page = await context.newPage();
    await page.goto('/');
    await page.locator('form').first().waitFor();
    await draw(page, `standard-${size}-sign-in`, size === 'phone');
    await context.close();
  }
});
