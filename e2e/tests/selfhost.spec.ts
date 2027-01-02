// The page about a Tilee of one's own, at /selfhost, for a visitor without an account: the front page leads to it;
// it has the installer for the visitor's system first and the others one press away, how to open it, the command for
// a terminal and the source; the address keeps the system that was chosen. That a release has files under these
// names is the release's to see to (.github/workflows/release.yml).

import { newBrowserContext, startMailHub } from '../support/mail.ts';
import { expect, test } from '../support/server.ts';
import { G } from '../support/german.ts';
import { fitsWidth } from '../support/page.ts';

const FILES = 'https://github.com/andretheile/tilee/releases/latest/download';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';

test('the front page leads to the installer for the computer it is read on, and to the command for a terminal', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 }, userAgent: WINDOWS, permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('link', { name: 'Or run it on a computer at home' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/selfhost`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('A Tilee of your own');
    await expect(page).toHaveTitle('A Tilee of your own · Example');

    const download = page.getByTestId('selfhost-download');
    await expect(page.getByRole('radio', { name: 'Windows' })).toBeChecked();
    await expect(download).toHaveText('Download for Windows');
    await expect(download).toHaveAttribute('href', `${FILES}/Tilee-Server-Windows.exe`);
    await expect(page.getByText('Run anyway')).toBeVisible();

    await page.getByText('Mac', { exact: true }).click();
    await expect(download).toHaveAttribute('href', `${FILES}/Tilee-Server-Mac.dmg`);
    await expect(page.getByText('Open Anyway')).toBeVisible();
    await expect(page.getByText('Run anyway')).toHaveCount(0);
    await expect(page).toHaveURL(`${mail.server.url}/selfhost?for=mac`);
    await page.getByText('Linux', { exact: true }).click();
    await page.reload();
    await expect(download).toHaveAttribute('href', `${FILES}/Tilee-Server-Linux-amd64.deb`);
    await expect(page.getByText('sudo apt install ./Tilee-Server-Linux-*.deb')).toBeVisible();
    await expect(page.getByRole('link', { name: 'For a Raspberry Pi and other ARM computers' })).toHaveAttribute('href', `${FILES}/Tilee-Server-Linux-arm64.deb`);

    await page.getByRole('button', { name: 'Copy code' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server');
    await expect(page.getByRole('main').getByRole('link', { name: 'Source on GitHub' })).toHaveAttribute('href', 'https://github.com/andretheile/tilee');
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('on a phone it says to open the page on the computer, in German in German, and fits', async ({ browser, server }) => {
  const context = await newBrowserContext(browser, server, { viewport: { width: 360, height: 740 }, userAgent: PHONE, locale: 'de-DE' });
  try {
    const page = await context.newPage();
    await page.goto('/selfhost');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('A Tilee of your own'));
    await expect(page.getByText(G('Open this page on the computer that Tilee should run on.'))).toBeVisible();
    await fitsWidth(page);
  } finally {
    await context.close();
  }
});
