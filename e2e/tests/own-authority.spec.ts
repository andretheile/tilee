// The page that a device at home gets before it trusts the server's own authority (docker/own-authority/page.html).
// Caddy serves it without TLS; here the browser gets it as Caddy fills it in.

import fs from 'node:fs';
import path from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';

const PAGE = fs.readFileSync(path.join(import.meta.dirname, '../../docker/own-authority/page.html'), 'utf8').replace('{{env "BOARD_HOST"}}', 'ann-pc.fritz.box');

/** The server at home, and what it was asked for without TLS. */
async function atHome(page: Page) {
  const home = { isTrusted: false, asked: [] as string[] };
  await page.route('http://ann-pc.fritz.box/**', (route) => {
    home.asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await page.route('https://ann-pc.fritz.box/**', (route) => (home.isTrusted ? route.fulfill({ contentType: 'text/html', body: '<title>Tilee</title>' }) : route.abort('failed')));
  return home;
}

test('it shows this device how to trust the server, and leads on to what an invitation opens, which it tells nobody', async ({ page }) => {
  const home = await atHome(page);
  await page.goto('http://ann-pc.fritz.box/#/invite/made-up');
  await expect(page.getByRole('heading', { name: 'Set this device up for Tilee' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Load the certificate' })).toHaveAttribute('href', '/tilee.crt');
  await page.getByRole('radio', { name: 'Android' }).check();
  await expect(page.getByText('Choose the file tilee.crt.')).toBeVisible();
  home.isTrusted = true;
  await page.waitForURL('https://ann-pc.fritz.box/invite/made-up');
  expect(home.asked).toEqual(['http://ann-pc.fritz.box/']);
});

test('whoever trusts it already is led straight on, to the page they named', async ({ page }) => {
  const home = await atHome(page);
  home.isTrusted = true;
  await page.goto('http://ann-pc.fritz.box/settings/accounts');
  await page.waitForURL('https://ann-pc.fritz.box/settings/accounts');
});

test.describe('on a phone, in German', () => {
  const { defaultBrowserType: _, ...phone } = devices['iPhone 15'];
  test.use({ ...phone, locale: 'de-DE' });

  test('it begins with the steps of an iPhone, and nothing sticks out', async ({ page }) => {
    await atHome(page);
    await page.goto('http://ann-pc.fritz.box/');
    await expect(page.getByRole('radio', { name: 'iPhone, iPad' })).toBeChecked();
    await expect(page.getByText('Zertifikatsvertrauenseinstellungen')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});
