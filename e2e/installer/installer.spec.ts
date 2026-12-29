// Somebody opens the installer on their computer and clicks their way to a Tilee of their own. It is a real one, on
// the computer this runs on: the program as it is downloaded, Docker from Docker itself where there is none, the
// images of these files (INSTALLER_IMAGES) or of the newest release, and what a person sees in a browser. README.md says how to run it.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/** The program to try, and an archive of `docker save` with the four images it is to use: without one, those of the newest release. */
const PROGRAM = process.env.INSTALLER ?? '';
const IMAGES = process.env.INSTALLER_IMAGES ?? '';

/** Docker's program once it is installed, where the installer looks for it too. */
const DOCKER = {
  darwin: '/Applications/Docker.app/Contents/Resources/bin/docker',
  win32: 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
}[process.platform as string] ?? 'docker';

const minutes = (n: number) => ({ timeout: n * 60_000 });

test.skip(PROGRAM === '', 'INSTALLER names the program to try');

test('a computer becomes a Tilee, with clicks alone', async ({ context }) => {
  let page = await context.newPage();
  const images = IMAGES ? { TILEE_SERVER_IMAGE: 'board-server:latest', TILEE_IMAGES: 'here' } : {};
  const installer = spawn(PROGRAM, ['--no-browser'], { env: { ...process.env, ...images }, stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await new Promise<string>((said, failed) => {
    installer.stdout.once('data', (line: Buffer) => said(line.toString().trim()));
    installer.once('exit', (code) => failed(new Error(`the installer ended with ${code}`)));
  });
  const ended = new Promise((done) => installer.once('exit', done));
  try {
    await page.goto(address);
    await press(page, 'Go on');
    await docker(page);

    await choose(page, 'How do people get to your Tilee?', /^Only on this machine/);
    // What this computer calls its person stands there already.
    await expect(page.getByRole('textbox', { name: /^Your own user name here/ })).not.toHaveValue('', minutes(5));
    await fill(page, /^Your own user name here/, 'mira');
    // Somebody takes the page for a leftover and closes it: what was begun goes on, and is there again.
    await expect(page.getByText(/^This page is Tilee Server: leave it open/)).toBeVisible();
    await page.close();
    page = await context.newPage();
    await page.goto(address);
    const open = page.getByRole('link', { name: 'Open' });
    await expect(open.or(page.getByRole('button', { name: 'Try again' })), 'the server starts').toBeVisible(minutes(15));

    // That link gets lost before anybody has used it, and is made anew: the way in that it shows then, in the same browser.
    await expect(open).toBeVisible();
    await press(page, 'What else you can do');
    await choose(page, /^Your Tilee .* You have no account there yet\. What next\?$/, 'Make my own account: mira');
    await expect(page.getByText(/^This link is your own way in: .* An earlier one leads nowhere now\.$/)).toBeVisible(minutes(2));
    const opened = context.waitForEvent('page');
    await open.last().click();
    const board = await opened;
    await board.getByLabel('Your name').fill('Mira');
    await board.getByLabel('Password').fill('correct horse battery staple');
    await board.getByRole('button', { name: 'Create my board' }).click();
    await board.getByRole('button', { name: "I don't have any of these" }).click(minutes(2));
    await board.getByRole('button', { name: 'Go to my board' }).click();
    await expect(board.locator('.account-button')).toBeVisible(minutes(2));

    // Later on, the same program looks after it.
    await press(page, 'What else you can do');
    await choose(page, /^Your Tilee .* is at http:\/\/localhost:4400\. What next\?$/, 'Check whether everything works');
    await expect(page.getByText(/^✓ The server runs/)).toBeVisible(minutes(2));
    await expect(page.getByText('✓ Workspaces are made by themselves')).toBeVisible(minutes(2));
    await press(page, 'What else you can do');
    await choose(page, /What next\?$/, 'Back up now');
    await expect(page.getByText(/^The backup is in /)).toBeVisible(minutes(5));
    const backups = path.join(os.homedir(), 'Tilee Backups');
    expect(fs.readdirSync(backups).some((name) => fs.statSync(path.join(backups, name)).size > 10_000)).toBe(true);

    // And takes all of it away again, but the backups and Docker.
    await press(page, 'What else you can do');
    await choose(page, /What next\?$/, 'Remove Tilee completely');
    await expect(page.getByText(/^This deletes your Tilee from this machine, for good: .* \(mira\)/)).toBeVisible(minutes(2));
    await choose(page, 'Back up before that?', 'No backup');
    await fill(page, /^This cannot be undone\. Type DELETE/, 'DELETE');
    await expect(page.getByText('Your Tilee is deleted.')).toBeVisible(minutes(5));
    await expect(page.getByRole('button', { name: 'Set it up anew' })).toBeVisible();
    // The volume of the program that did it goes a moment after it.
    const left = () => [
      inDocker('container', 'ls', '--all', '--format', '{{.Names}}'),
      inDocker('volume', 'ls', '--format', '{{.Name}}'),
      inDocker('network', 'ls', '--format', '{{.Name}}'),
      inDocker('image', 'ls', '--format', '{{.Repository}}'),
    ].flatMap((names) => names.split('\n')).filter((name) => /^board-|^tilee$|\/tilee/.test(name));
    await expect.poll(left, minutes(1)).toEqual([]);
    expect(fs.readdirSync(backups)).not.toEqual([]);

    await press(page, 'Close');
    await expect(page.getByText('You can close this page.')).toBeVisible();
    await ended;
  } finally {
    installer.kill();
  }
});

/** What Docker says. On Linux the session of this test is from before its person was allowed to use it. */
function inDocker(...words: string[]): string {
  const command = [...(process.platform === 'linux' ? ['sudo'] : []), DOCKER, ...words];
  return execFileSync(command[0]!, command.slice(1), { encoding: 'utf8' });
}

/** Docker is there, or gets there; and then the images are, which a release would fetch. */
async function docker(page: Page): Promise<void> {
  const first = page.getByRole('group', { name: 'How do people get to your Tilee?' });
  const install = page.getByRole('button', { name: 'Install Docker', exact: true });
  await expect(first.or(install)).toBeVisible(minutes(10));
  if (await first.isVisible()) return;
  await install.click();
  if (!IMAGES) {
    await expect(first, 'Docker is installed, runs and has fetched the program that asks').toBeVisible(minutes(25));
    return noOtherWindow();
  }
  // Of the images this tries, none has been published.
  await expect(page.getByText('Is this computer connected to the internet?').or(page.getByText(/^Docker was started and does not answer/)), 'Docker is installed and runs').toBeVisible(minutes(25));
  await noOtherWindow();
  console.log(inDocker('load', '--input', IMAGES));
  await press(page, 'Try again');
}

/** Docker started without a window of its own, with its tour and its sign-in, and so did the Linux in Windows: they only confuse. */
async function noOtherWindow(): Promise<void> {
  // It opens a moment after Docker answers.
  await new Promise((done) => setTimeout(done, 30_000));
  const screen = test.info().outputPath('what-the-computer-shows.png');
  const windows = {
    darwin: () => {
      execFileSync('/usr/sbin/screencapture', ['-x', screen]);
      return execFileSync('/usr/bin/osascript', ['-e', 'tell application "System Events" to get name of windows of (processes whose background only is false)'], { timeout: 20_000 });
    },
    win32: () => {
      const picture = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $p.Save('${screen}')`;
      return execFileSync('powershell.exe', ['-NoProfile', '-Command', `${picture}; Get-Process | Where-Object MainWindowTitle | ForEach-Object { $_.ProcessName + ': ' + $_.MainWindowTitle }`]);
    },
  }[process.platform as string];
  if (!windows) return;
  let open = '';
  try {
    open = windows().toString();
  } catch (error) {
    console.log(`The computer's windows could not be looked at: ${String(error)}`);
  }
  console.log(`The windows that are open:\n${open}`);
  expect(open).not.toMatch(/Docker Desktop|Windows Subsystem for Linux/);
}

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).last().click(minutes(5));

async function choose(page: Page, question: string | RegExp, answer: string | RegExp): Promise<void> {
  const card = page.getByRole('group', { name: question });
  await expect(card).toBeVisible(minutes(5));
  await page.screenshot();
  await card.getByRole('button', { name: answer }).click();
}

async function fill(page: Page, question: RegExp, answer: string): Promise<void> {
  const field = page.getByRole('textbox', { name: question });
  await expect(field).toBeVisible(minutes(5));
  await field.fill(answer);
  await field.press('Enter');
}
