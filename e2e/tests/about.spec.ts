// What Tilee is, at /about, for a visitor without an account: the front page's bar leads there and stays as it is; it says
// what speaks for Tilee, without what this server does not offer, shows a film that loads only when it is started, and ends
// with the way to a board where anyone may make one.

import fs from 'node:fs';
import path from 'node:path';
import { STAND_IN_TOKEN, TelegramStandIn } from '../api/support/telegram-stand-in.ts';
import { G } from '../support/german.ts';
import { newBrowserContext, startMailHub } from '../support/mail.ts';
import { fitsWidth } from '../support/page.ts';
import { expect, test } from '../support/server.ts';
import { tempFolder } from '../support/temp.ts';

const ALWAYS = ['On your own PC, with its own AI', 'Or with the AI you already have', 'Share single tiles', 'Changes can be undone', 'Tiles are kept apart', 'Download your data', 'Free and open source'];

test('the front page leads to what Tilee is, with all that an open server offers, and on to a board', async ({ browser }) => {
  const telegram = await TelegramStandIn.start();
  const token = path.join(tempFolder('tilee-e2e-about-'), 'telegram-token');
  fs.writeFileSync(token, STAND_IN_TOKEN, { mode: 0o600 });
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', PAGES: 'on', TELEGRAM_TOKEN_FILE: token, TELEGRAM_API_URL: telegram.url } });
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    const films: string[] = [];
    page.on('request', (request) => request.url().endsWith('.mp4') && films.push(request.url()));
    await page.goto('/');
    const bar = page.getByRole('navigation', { name: 'More about Example' });
    const inBar = async () => Promise.all((await bar.getByRole('link').all()).map((link) => link.boundingBox()));
    await expect(bar.getByRole('link')).toHaveCount(5);
    const before = await inBar();
    await bar.getByRole('link', { name: 'What is Example?' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/about`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What is Example?');
    await expect(page).toHaveTitle('What is Example?');
    await expect(bar.getByRole('link', { name: 'What is Example?' })).toHaveAttribute('aria-current', 'page');
    expect(await inBar()).toEqual(before);

    await expect(page.getByRole('heading', { level: 2 })).toHaveText([...ALWAYS.slice(0, 3), 'A page of your own', 'In Telegram too', ...ALWAYS.slice(3)]);
    const film = page.locator('video');
    await expect(film).toHaveAttribute('poster', /\.jpg$/);
    expect(films).toEqual([]);
    const file = await page.request.get((await film.getAttribute('src'))!);
    expect([file.status(), file.headers()['content-type']]).toEqual([200, 'video/mp4']);

    await page.getByRole('link', { name: 'Get Tilee Server' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/selfhost`);
    await bar.getByRole('link', { name: 'What is Example?' }).click();
    await page.getByRole('link', { name: 'Create a board' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/signup`);

    // The narrowest phone has no room for the link with a name as long as this one, least of all in German: it gives way.
    const narrow = await newBrowserContext(browser, mail.server, { viewport: { width: 320, height: 640 }, locale: 'de-DE' });
    const phone = await narrow.newPage();
    await phone.goto('/');
    await expect(phone.getByRole('link', { name: 'Was ist Example?' })).toBeVisible();
    await fitsWidth(phone);
    await narrow.close();
  } finally {
    await context.close();
    await mail.stop();
    await telegram.close();
  }
});

test('a server of invitations leaves out what it does not offer, and the page fits a phone in German', async ({ browser, server }) => {
  const context = await newBrowserContext(browser, server, { viewport: { width: 320, height: 640 }, locale: 'de-DE' });
  try {
    const page = await context.newPage();
    const answered = page.waitForResponse('**/api/signin/options');
    await page.goto('/about');
    const offers = (await (await answered).json()) as { pages?: true; telegram?: true };
    expect(offers.telegram).toBeUndefined();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Was ist .+\?$/);
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([...ALWAYS.slice(0, 3), ...(offers.pages ? ['A page of your own'] : []), ...ALWAYS.slice(3)].map((name) => G(name)));
    await expect(page.getByRole('link', { name: G('Create a board') })).toHaveCount(0);
    await expect(page.getByRole('link', { name: G('Gallery') })).toHaveCount(0);
    await fitsWidth(page);
  } finally {
    await context.close();
  }
});
