// Somebody opens the installer on their computer and clicks their way to a Tilee of their own. It is a real one, on the
// computer this runs on: the program as it is downloaded, Docker from Docker itself where there is none, or on Windows
// in a small Linux (TILEE_OWN_LINUX=on), the images of these files (INSTALLER_IMAGES) or of the newest release, and
// what a person sees: on Windows the program's own window, elsewhere its page in a browser. README.md says how to run
// it.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, chromium, expect, test, type Page } from '@playwright/test';

/** The program to try, and an archive of `docker save` with the four images it is to use: without one, those of the newest release. */
const PROGRAM = process.env.INSTALLER ?? '';
const IMAGES = process.env.INSTALLER_IMAGES ?? '';
/** One for Windows from before the small Linux, which sets Tilee up in Docker Desktop: 0.6.17 or an earlier one. */
const EARLIER = process.env.INSTALLER_EARLIER ?? '';

/** Docker's program once it is installed, where the installer looks for it too. */
const DOCKER = {
  darwin: '/Applications/Docker.app/Contents/Resources/bin/docker',
  win32: 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
}[process.platform as string] ?? 'docker';

/** Where Docker Desktop keeps its settings; Linux has none. */
const SETTINGS = {
  darwin: path.join(os.homedir(), 'Library/Group Containers/group.com.docker/settings-store.json'),
  win32: path.join(process.env.APPDATA ?? '', 'Docker', 'settings-store.json'),
}[process.platform as string];

/**
 * The window's engine is a Chromium on Windows, which can be spoken to at this port: a policy of the machine tells it so
 * (installer.yml). For a program with an administrator's rights, as here, it heeds no variable. That of a Mac cannot
 * be spoken to at all (on-a-mac.sh).
 */
const IN_WINDOW = process.platform === 'win32';
const ENGINE = 9333;

/** Where the small Linux of Tilee's own is on Windows, and its Docker. */
const OWN_LINUX = path.join(process.env.LOCALAPPDATA ?? '', 'Tilee Server', 'linux');
const hasOwnLinux = () => IN_WINDOW && fs.existsSync(path.join(OWN_LINUX, 'used'));

const minutes = (n: number) => ({ timeout: n * 60_000 });

test.skip(PROGRAM === '', 'INSTALLER names the program to try');

/** What has the program take the images of these files. */
const THESE: Record<string, string> = IMAGES ? { TILEE_SERVER_IMAGE: 'board-server:latest', TILEE_IMAGES: 'here' } : {};

test('a computer becomes a Tilee, with clicks alone', async ({ context }) => {
  const { installer, address, ended, page: opened } = await opens(context, THESE);
  let page = opened;
  try {
    await expect(page.getByRole('heading', { name: 'Set up Tilee' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go on' })).toBeVisible();
    windows('opened');
    await press(page, 'Go on');
    await docker(page);

    await choose(page, 'What do you want to set up?', /^Chat and boards/);
    await choose(page, 'How do people get to your Tilee?', /^Only on this computer/);
    // What this computer calls its person stands there already.
    await expect(page.getByRole('textbox', { name: /^Your username here/ })).not.toHaveValue('', minutes(5));
    await fill(page, /^Your username here/, 'mira');
    // Somebody takes it for a leftover and closes it: what was begun goes on, and is there again.
    if (IN_WINDOW) {
      await goesAsideAndComesBack(page, installer.pid!);
    } else {
      await expect(page.getByText(/^Leave this page open until everything is done/)).toBeVisible();
      await page.close();
      page = await context.newPage();
      await page.goto(address);
    }
    const open = page.getByRole('link', { name: 'Open' });
    await expect(open.or(page.getByRole('button', { name: 'Try again' })), 'the server starts').toBeVisible(minutes(15));

    // That link gets lost before anybody has used it, and is made anew: the way in that it shows then, in the same browser.
    await expect(open).toBeVisible();
    await press(page, 'To the overview');
    await press(page, 'Show my link');
    await expect(page.getByText(/^This link makes your account: .* Earlier links no longer work\.$/)).toBeVisible(minutes(2));
    const inBrowser = IN_WINDOW ? context.newPage() : context.waitForEvent('page');
    await open.last().click();
    const board = await inBrowser;
    if (IN_WINDOW) {
      // The person's own browser has it now, and this one after it.
      await board.goto((await open.last().getAttribute('href'))!);
      windows('the link');
      expect(page.url().replace('?tab=overview', ''), 'its own window still shows the program').toBe(address);
      expect(OWN_PLACE.every(fs.existsSync), 'it is in the Start menu').toBe(true);
    }
    await getsBoard(board);

    // Later on, the same program looks after it, each thing in its tab.
    await press(page, 'Done');
    await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible();
    await expect(page.getByText('You have no account yet, mira.'), 'it sees that there is one now').toBeHidden(minutes(1));
    await press(page, 'Check everything');
    await expect(page.getByText(/^✓ The server runs/)).toBeVisible(minutes(2));
    await expect(page.getByText('✓ New accounts get their workspace automatically')).toBeVisible(minutes(2));
    await press(page, 'Done');

    await press(page, 'People');
    await expect(page.locator('summary', { hasText: 'mira' })).toHaveText(/admin, active/, minutes(2));
    await press(page, 'Invite somebody');
    await expect(open).toHaveAttribute('href', /^http:\/\/localhost:4400\/./, minutes(2));
    await press(page, 'Done');

    await press(page, 'Settings');
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Our Tilee');
    await press(page, 'Save');
    await expect(page.getByRole('status')).toHaveText('Saved.', minutes(5));
    await expect(async () => {
      await board.goto('http://localhost:4400/', { timeout: 10_000 });
      await expect(board).toHaveTitle(/Our Tilee/, { timeout: 3000 });
    }).toPass(minutes(2));

    await press(page, 'Logs');
    await expect(page.getByRole('log')).toContainText('hub, server mode', minutes(1));

    await press(page, 'Overview');
    await press(page, 'Stop');
    await expect(page.getByRole('heading', { name: 'Your Tilee is stopped' })).toBeVisible(minutes(3));
    expect(await fetch('http://localhost:4400/').then(() => true, () => false), 'nobody gets in').toBe(false);
    await press(page, 'Start');
    await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible(minutes(5));
    await isThere(board, 'http://localhost:4400/');

    if (hasOwnLinux()) {
      await comesBackWithTheComputer(page, board, 'http://localhost:4400/');
      await getsANewLinux(page, board, 'http://localhost:4400/');
    } else if (SETTINGS) {
      await dockerGoesToTheBackground(page, SETTINGS);
    }

    await press(page, 'Backups');
    await press(page, 'Back up now');
    await expect(page.getByText(/^The backup is in /)).toBeVisible(minutes(5));
    const backups = path.join(os.homedir(), 'Tilee Backups');
    expect(fs.readdirSync(backups).some((name) => fs.statSync(path.join(backups, name)).size > 10_000)).toBe(true);
    await expect(page.getByRole('listitem').filter({ hasText: '.tar' })).not.toHaveCount(0);

    // That brings everything back as it was then: who had signed in has to do it again.
    await page.getByRole('listitem').filter({ hasText: '.tar' }).first().getByRole('button', { name: 'Bring back' }).click();
    await expect(page.getByText(/^This replaces all accounts, boards, chats and files/)).toBeVisible(minutes(2));
    await press(page, 'Yes');
    await expect(page.getByText('Everything is as it was in the backup.')).toBeVisible(minutes(10));
    await board.goto('http://localhost:4400/');
    await board.getByLabel('Username').fill('mira');
    await board.getByLabel('Password').fill('correct horse battery staple');
    await board.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(board.locator('.account-button')).toBeVisible(minutes(2));
    await press(page, 'Done');

    // Copies of them go to a folder of this computer, as to one on another disk.
    const copies = fs.mkdtempSync(path.join(os.homedir(), 'Copies of Tilee '));
    await press(page, 'Choose a place');
    await choose(page, /^Where should copies of your backups go\?/, /^A folder/);
    await fill(page, /^The whole path of the folder/, copies);
    await fill(page, /^How many copies stay there\?/, '2');
    await expect(page.getByText(/^This key opens the copies\./)).toBeVisible(minutes(5));
    await press(page, 'I saved it in another place');
    await expect(page.getByText('It has arrived.')).toBeVisible(minutes(5));
    const copied = () => fs.readdirSync(copies).filter((name) => name.endsWith('.tar.age'));
    expect(copied()).toHaveLength(1);
    await press(page, 'Done');
    await expect(page.getByText(/; the newest 2 are kept$/)).toBeVisible(minutes(1));

    // And takes all of it away again, but the backups, their copies and Docker.
    await press(page, 'Settings');
    await press(page, 'Remove Tilee completely');
    await expect(page.getByText(/^This deletes your Tilee from this computer for good: .* \(mira\)/)).toBeVisible(minutes(2));
    await deletes(page);
    await nothingIsLeft();
    expect(fs.readdirSync(backups)).not.toEqual([]);
    expect(copied()).toHaveLength(1);

    await closes(page);
    if (!IN_WINDOW) await expect(page.getByText('You can close this page.')).toBeVisible();
    await ended();
    if (IN_WINDOW) await expect.poll(() => OWN_PLACE.filter(fs.existsSync), minutes(1)).toEqual([]);
  } finally {
    installer.kill();
  }
});

// The setup of an earlier release lies there still, and the new program does not go on with that one.
test('a computer with an earlier release gets the newest setup, which can take all of it away', async ({ context }) => {
  const image = 'ghcr.io/andretheile/tilee-server';
  const before = await opens(context, { TILEE_SERVER_IMAGE: `${image}:0.6.8` });
  try {
    await press(before.page, 'Go on');
    await docker(before.page, 'Where is this machine?', '');
    await choose(before.page, 'Where is this machine?', /^At home/);
    await choose(before.page, 'How do people get to your Tilee?', /^Only in your home network/);
    await fill(before.page, /^This machine's address in your home network/, 'localhost');
    await fill(before.page, /^Your own user name here/, 'mira');
    await choose(before.page, 'Is that right?', 'Yes');
    if (IN_WINDOW) await goesAsideAndComesBack(before.page, before.installer.pid!);
    await expect(before.page.getByRole('link', { name: 'Open' })).toBeVisible(minutes(15));
    // Whoever has no use for it now closes it as any other page or window, and it ends. The link comes before the last
    // sentences, and until those are there something is still at work.
    await expect(before.page.getByRole('button', { name: 'To the overview' })).toBeVisible(minutes(1));
    if (IN_WINDOW) closesWindow(before.installer.pid!);
    else await before.page.close();
    await before.ended();
  } finally {
    before.installer.kill();
  }
  inDocker('tag', `${image}:0.6.8`, `${image}:latest`);

  const { installer, page, ended } = await opens(context, {});
  try {
    // The setup of a release before 0.6.16 cannot say how the server is, and has a menu in place of the tabs. That can
    // change while somebody looks at it, as soon as the newest one is there.
    const [settings, goesOn] = ['Settings', 'Go on'].map((name) => page.getByRole('button', { name, exact: true }));
    await expect(async () => {
      if (await settings!.isVisible()) {
        await settings!.click();
        await page.getByRole('button', { name: 'Remove Tilee completely' }).click({ timeout: 5_000 });
      } else {
        if (await goesOn!.isVisible()) await goesOn!.click();
        await page.getByRole('group', { name: /^Your Tilee 0\.6\.8 is at http:\/\/localhost:4400\./ }).getByRole('button', { name: 'Remove Tilee completely' }).click(minutes(3));
      }
      await expect(page.getByRole('group', { name: 'Back up before that?' })).toBeVisible();
    }).toPass(minutes(8));
    expect(inDocker('image', 'inspect', '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}', `${image}:latest`).trim()).not.toBe('0.6.8');
    await deletes(page);
    await nothingIsLeft();
    await closes(page);
    await ended();
  } finally {
    installer.kill();
  }
});

// What every Tilee on Windows was at first. Here it is for the home network, as Windows by itself leads only this
// computer into the small Linux.
test('a Tilee in Docker Desktop stays in the background there, and moves out of it', async ({ context }) => {
  test.skip(EARLIER === '', 'INSTALLER_EARLIER names a program that sets Tilee up in Docker Desktop on Windows');
  const board = await context.newPage();
  const before = await opens(context, {}, EARLIER);
  let home = '';
  try {
    await press(before.page, 'Go on');
    await docker(before.page, undefined, '');
    await choose(before.page, 'What do you want to set up?', /^Chat and boards/);
    await choose(before.page, 'How do people get to your Tilee?', /^Only in your home network(?!, encrypted)/);
    await fill(before.page, /^Your username here/, 'mira');
    const open = before.page.getByRole('link', { name: 'Open' });
    await expect(open).toBeVisible(minutes(15));
    await expect(before.page.getByRole('button', { name: 'To the overview' })).toBeVisible(minutes(1));
    await board.goto((await open.getAttribute('href'))!);
    home = `${new URL(board.url()).origin}/`;
    expect(home).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:4400\/$/);
    await getsBoard(board);
    await expect(async () => void inDocker('exec', '--user', 'work', 'board-ws-mira', 'sh', '-c', 'echo "from before" > /home/work/note.txt')).toPass(minutes(5));
    closesWindow(before.installer.pid!);
    await before.ended();
  } finally {
    before.installer.kill();
  }

  if (IMAGES) loads(IMAGES);
  const { installer, page } = await opens(context, { ...THESE, TILEE_OWN_LINUX: 'on' });
  try {
    await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible(minutes(5));
    await dockerGoesToTheBackground(page, SETTINGS!);

    await press(page, 'Settings');
    await press(page, 'Move out of Docker Desktop');
    await choose(page, 'Move it now?', 'Move it');
    const moved = page.getByText(/^Your Tilee runs without Docker Desktop now\./);
    await expect(moved.or(page.getByRole('button', { name: 'Try again' }))).toBeVisible(minutes(20));
    await expect(moved).toBeVisible();
    windows('moved');
    await press(page, 'Done');
    await press(page, 'Overview');
    await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible(minutes(2));
    await isThere(board, home);
    await expect(async () => expect(inDocker('exec', '--user', 'work', 'board-ws-mira', 'cat', '/home/work/note.txt')).toBe('from before\n')).toPass(minutes(5));

    await staysWholeBesideAnotherDocker();
    await isThere(board, home);

    // What is in Docker Desktop goes once somebody says so, and the one that runs now stays.
    await press(page, 'Delete it there');
    await choose(page, /^In Docker Desktop, your Tilee is still as it was/, 'Delete it there');
    await expect(page.getByText(/^It is deleted\./)).toBeVisible(minutes(5));
    await press(page, 'Done');
    await expect(page.getByRole('button', { name: 'Delete it there' })).toBeHidden(minutes(1));
    await nothingIsLeftIn([DOCKER]);
    await isThere(board, home);

    await getsANewLinux(page, board, home);
    await expect(async () => expect(inDocker('exec', '--user', 'work', 'board-ws-mira', 'cat', '/home/work/note.txt')).toBe('from before\n')).toPass(minutes(5));

    // For this computer alone, a browser finds it as well: it tries `localhost` over IPv6 first.
    await press(page, 'Set up');
    await page.getByRole('button', { name: 'Change', exact: true }).first().click();
    await choose(page, 'How do people get to your Tilee?', /^Only on this computer/);
    await choose(page, 'Is that right?', 'Yes');
    await expect(page.getByText(/^Tilee is now at http:\/\/localhost:4400 /)).toBeVisible(minutes(5));
    await expect(async () => {
      await board.goto('http://localhost:4400/', { timeout: 10_000 });
      await expect(board.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible({ timeout: 5_000 });
    }).toPass(minutes(2));
  } finally {
    installer.kill();
  }
});

/** What somebody does with their link. */
async function getsBoard(board: Page): Promise<void> {
  await board.getByLabel('Your name').fill('Mira');
  await board.getByLabel('Password').fill('correct horse battery staple');
  await board.getByRole('button', { name: 'Create my board' }).click();
  // A release before 0.7 writes it with another apostrophe.
  await board.getByRole('button', { name: /^I don['’]t have any of these$/ }).click(minutes(2));
  await board.getByRole('button', { name: 'Go to my board' }).click();
  await expect(board.locator('.account-button')).toBeVisible(minutes(2));
}

/** Their board, and they are still signed in. */
async function isThere(board: Page, address: string): Promise<void> {
  await expect(async () => {
    await board.goto(address, { timeout: 10_000 });
    await expect(board.locator('.account-button')).toBeVisible({ timeout: 10_000 });
  }).toPass(minutes(3));
}

/** Somebody who develops software may have a Docker in WSL already, or get one, and all Linuxes in there share one network. */
async function staysWholeBesideAnotherDocker(): Promise<void> {
  const wsl = (...words: string[]) => execFileSync('wsl.exe', words, { stdio: 'inherit', timeout: 5 * 60_000 });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'another-linux-'));
  const archive = path.join(folder, 'root.tar.gz');
  const [address] = /https:\S+minirootfs\S+\.tar\.gz/.exec(fs.readFileSync('crates/installer/src/own_linux.rs', 'utf8'))!;
  fs.writeFileSync(archive, Buffer.from(await (await fetch(address)).arrayBuffer()));
  wsl('--import', 'Another', path.join(folder, 'disk'), archive, '--version', '2');
  try {
    wsl('-d', 'Another', '-u', 'root', '--exec', '/sbin/apk', 'add', '--no-cache', '--quiet', 'docker');
    const another = spawn('wsl.exe', ['-d', 'Another', '-u', 'root', '--exec', '/usr/bin/dockerd', '--log-level', 'warn'], { stdio: 'ignore' });
    await expect(async () => void asks(['wsl.exe', '-d', 'Another', '-u', 'root', '--exec', 'docker'], 'version')).toPass(minutes(2));
    await expect(async () => void inDocker('exec', '--user', 'work', 'board-ws-mira', 'curl', '--fail', '--silent', '--max-time', '5', 'http://hub:4400/api/health')).toPass(minutes(1));
    another.kill();
  } finally {
    wsl('--unregister', 'Another');
  }
}

/** The program, opened with these variables, and its page. */
async function opens(context: BrowserContext, images: Record<string, string>, program = PROGRAM) {
  // The engine of one before it ends a moment after it.
  if (IN_WINDOW) await expect.poll(() => fetch(`http://127.0.0.1:${ENGINE}/json/version`).then(() => true, () => false), minutes(1)).toBe(false);
  const installer = spawn(program, IN_WINDOW ? [] : ['--no-browser'], { env: { ...process.env, ...images }, stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await new Promise<string>((said, failed) => {
    installer.stdout.once('data', (line: Buffer) => said(line.toString().trim()));
    installer.once('exit', (code) => failed(new Error(`the installer ended with ${code}`)));
  });
  // With a limit of its own, so that one that stays is seen here and not at the end of all the time there is.
  const ended = () => expect.poll(() => installer.exitCode ?? installer.signalCode, { message: 'the program ends', timeout: 60_000 }).not.toBeNull();
  const page = IN_WINDOW ? await inWindow(address) : await context.newPage();
  if (!IN_WINDOW) await page.goto(address);
  return { installer, address, ended, page };
}

/** A window can be gone before the click on that is through. */
async function closes(page: Page): Promise<void> {
  await press(page, 'Close').catch((error: unknown) => {
    if (!page.isClosed()) throw error;
  });
}

async function deletes(page: Page): Promise<void> {
  await choose(page, 'Back up before that?', 'No backup');
  await fill(page, /^This cannot be undone\. Type DELETE/, 'DELETE');
  await expect(page.getByText('Your Tilee is deleted.')).toBeVisible(minutes(5));
  // The images of the program go once the last of its containers has ended.
  await expect(page.getByRole('button', { name: 'Set up Tilee again' })).toBeVisible(minutes(3));
}

/** On Windows its small Linux goes as a whole, and what starts it. */
async function nothingIsLeft(): Promise<void> {
  if (process.env.TILEE_OWN_LINUX !== 'on') return nothingIsLeftIn(itsDocker());
  const named = (program: string, ...words: string[]) => spawnSync(program, words, { encoding: 'utf8', env: { ...process.env, WSL_UTF8: '1' } }).stdout.includes('Tilee');
  await expect.poll(() => [named('wsl.exe', '--list', '--all', '--quiet'), named('schtasks.exe', '/query'), fs.existsSync(OWN_LINUX)], minutes(1)).toEqual([false, false, false]);
}

/** The volume of the program that did it goes a moment after it. */
async function nothingIsLeftIn(docker: string[]): Promise<void> {
  const left = () => [
    asks(docker, 'container', 'ls', '--all', '--format', '{{.Names}}'),
    asks(docker, 'volume', 'ls', '--format', '{{.Name}}'),
    asks(docker, 'network', 'ls', '--format', '{{.Name}}'),
    asks(docker, 'image', 'ls', '--format', '{{.Repository}}'),
  ].flatMap((names) => names.split('\n')).filter((name) => /^board-|^tilee$|\/tilee/.test(name));
  await expect.poll(left, minutes(1)).toEqual([]);
}

/** The page in the program's window. */
async function inWindow(address: string): Promise<Page> {
  let page: Page | undefined;
  try {
    await expect(async () => {
      const engine = await chromium.connectOverCDP(`http://127.0.0.1:${ENGINE}`);
      page = engine.contexts().flatMap((context) => context.pages()).find((one) => one.url() === address);
      expect(page).toBeDefined();
    }).toPass(minutes(1));
  } catch (error) {
    windows('no window');
    throw error;
  }
  return page!;
}

/** Where the program stays on Windows: its folder, and its entry in the Start menu. */
const OWN_PLACE = IN_WINDOW
  ? [path.join(process.env.LOCALAPPDATA!, 'Programs', 'Tilee Server'), path.join(process.env.APPDATA!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Tilee Server.lnk')]
  : [];

/** As the button at its corner does. */
const CLOSES = '[Tilee.Windows]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)';
const closesWindow = (program: number) => itsWindow(program, CLOSES);

/** Closed while something is at work, the window is only in the taskbar, and opened once more it is the same one. */
async function goesAsideAndComesBack(page: Page, program: number): Promise<void> {
  await expect(page.getByText(/^You can minimise this window/)).toBeVisible();
  const isAside = '[Tilee.Windows]::IsIconic($window)';
  // It comes back by itself once the work is done, which can be sooner than PowerShell starts again. So one PowerShell closes it and looks.
  expect(itsWindow(program, `[void]${CLOSES}; foreach ($try in 1..150) { if (${isAside}) { 'aside'; break }; Start-Sleep -Milliseconds 100 }`), 'it is put aside').toBe('aside');
  windows('put aside');
  execFileSync(PROGRAM, { timeout: 60_000 });
  await expect.poll(() => itsWindow(program, isAside), { message: 'it is there again' }).toBe('False');
}

/**
 * What Windows says to `asks` about the program's `$window`. What Get-Process calls its main window will not do: the
 * program has another one, which is made not to be seen.
 */
function itsWindow(program: number, asks: string): string {
  const script = `$ProgressPreference = 'SilentlyContinue'
Add-Type -Namespace Tilee -Name Windows -MemberDefinition @'
public delegate bool Each(IntPtr window, IntPtr more);
[DllImport("user32.dll")] public static extern bool EnumWindows(Each each, IntPtr more);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint program);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr window);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr one, IntPtr two);
public static IntPtr Of(uint program) {
  IntPtr found = IntPtr.Zero;
  EnumWindows((window, more) => {
    uint its;
    GetWindowThreadProcessId(window, out its);
    if (its == program && IsWindowVisible(window) && GetWindowTextLength(window) > 0) found = window;
    return found == IntPtr.Zero;
  }, IntPtr.Zero);
  return found;
}
'@
$window = [Tilee.Windows]::Of(${program})
if ($window -eq [IntPtr]::Zero) { 'no window' } else { ${asks} }`;
  return execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 60_000 }).trim();
}

const IN_OWN_LINUX = ['wsl.exe', '-d', 'Tilee', '-u', 'root', '--exec'];

/** The Docker that Tilee is in. On Linux the session of this test is from before its person was allowed to use it. */
function itsDocker(): string[] {
  if (hasOwnLinux()) return [...IN_OWN_LINUX, '/usr/local/bin/tilee-docker', 'in', 'one', 'docker'];
  return process.platform === 'linux' ? ['sudo', DOCKER] : [DOCKER];
}

/** What it says. The images take a Mac of GitHub's four to six minutes. */
const inDocker = (...words: string[]) => asks(itsDocker(), ...words);

function asks([program, ...first]: string[], ...words: string[]): string {
  return execFileSync(program!, [...first, ...words], { encoding: 'utf8', timeout: 15 * 60_000, killSignal: 'SIGKILL' });
}

function loads(images: string): void {
  const [program, ...first] = itsDocker();
  const archive = fs.openSync(images, 'r');
  execFileSync(program!, [...first, 'load'], { stdio: [archive, 'inherit', 'inherit'], timeout: 15 * 60_000, killSignal: 'SIGKILL' });
  fs.closeSync(archive);
}

/** Docker is there, or gets there, up to the first question; and then the images are, which a release would fetch. */
async function docker(page: Page, question = 'What do you want to set up?', images = IMAGES): Promise<void> {
  const first = page.getByRole('group', { name: question });
  const install = page.getByRole('button', { name: 'Install Docker', exact: true }).or(page.getByRole('group', { name: 'Set up Linux and Docker?' }).getByRole('button'));
  await expect(first.or(install)).toBeVisible(minutes(10));
  if (await first.isVisible()) return;
  await install.click();
  if (!images) {
    await expect(first, 'Docker is installed, runs and has fetched the program that asks').toBeVisible(minutes(25));
    return noOtherWindow();
  }
  // Of the images this tries, none has been published.
  await expect(page.getByText('Is this computer connected to the internet?').or(page.getByText(/^(Docker was started but doesn't answer|It doesn't run)/)), 'Docker is installed and runs').toBeVisible(minutes(25));
  await noOtherWindow();
  loads(images);
  await press(page, 'Try again');
}

/**
 * As on a computer whose Docker was there before Tilee Server: it opens its window each time and waits for somebody to start
 * it. One click changes both, and it keeps to that when it starts the next time.
 */
async function dockerGoesToTheBackground(page: Page, file: string): Promise<void> {
  const entry = ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', '/v', 'Docker Desktop'];
  const settings = () => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  const startsAnew = () => inDocker('desktop', 'restart', '--timeout', '300');
  if (IN_WINDOW) {
    execFileSync('reg.exe', ['add', ...entry, '/t', 'REG_BINARY', '/d', '030000000000000000000000', '/f']);
    // Docker hears of that, and writes its settings anew.
    await expect.poll(() => settings().AutoStart, minutes(1)).toBe(false);
  }
  fs.writeFileSync(file, JSON.stringify({ ...settings(), AutoStart: false, OpenUIOnStartupDisabled: false }));
  startsAnew();
  await expect.poll(() => windows('Docker in front'), { ...minutes(2), intervals: [10_000] }).toMatch(/Docker Desktop/);

  await expect(page.getByText(/^Docker doesn’t start with this computer and opens its window every time\./)).toBeVisible(minutes(5));
  await press(page, 'Keep Docker in the background');
  await expect(page.getByRole('status')).toHaveText(/^Docker now starts by itself/, minutes(1));
  await expect(page.getByText(/^Docker doesn’t start with this computer/)).toBeHidden(minutes(1));
  startsAnew();
  await noOtherWindow();
  expect(settings()).toMatchObject({ AutoStart: true, OpenUIOnStartupDisabled: true });
  if (IN_WINDOW) expect(execFileSync('reg.exe', ['query', ...entry], { encoding: 'utf8' })).toMatch(/REG_BINARY\s+0[0246]/);
  await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible(minutes(5));
}

/** As after a restart of the computer: Windows starts the small Linux, and with that Tilee does, before anybody has signed in. */
async function comesBackWithTheComputer(page: Page, board: Page, home: string, ends = ['--shutdown']): Promise<void> {
  execFileSync('wsl.exe', ends, { timeout: 60_000 });
  // What ran there ends a moment later, and until then Windows starts no second one.
  const task = () => execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-ScheduledTask 'Tilee Server').State"], { encoding: 'utf8', timeout: 60_000 }).trim();
  await expect.poll(task, minutes(1)).toBe('Ready');
  execFileSync('schtasks.exe', ['/run', '/tn', 'Tilee Server'], { timeout: 60_000 });
  await isThere(board, home);
  await noOtherWindow();
  await expect(page.getByRole('heading', { name: 'Your Tilee runs' })).toBeVisible(minutes(2));
}

/** The Linux and its Docker are replaced by new ones, and everything of the Tilee is there as before. */
async function getsANewLinux(page: Page, board: Page, home: string): Promise<void> {
  const before = asks(IN_OWN_LINUX, 'sh', '-c', 'cat /tilee/one || echo a');
  await press(page, 'Settings');
  await press(page, 'Renew the Linux');
  await choose(page, 'Renew it now?', 'Renew it');
  const renewed = page.getByText('Your Tilee runs in the new Linux now.');
  await expect(renewed.or(page.getByText(/in the old one|in the old Linux\.$/))).toBeVisible(minutes(15));
  await expect(renewed).toBeVisible();
  windows('renewed');
  await press(page, 'Done');
  await isThere(board, home);
  expect(asks(IN_OWN_LINUX, 'sh', '-c', 'cat /tilee/one || echo a')).not.toBe(before);
  // The old one is gone.
  expect(asks(IN_OWN_LINUX, 'ls', '/tilee').split('\n').filter((name) => /^[ab]$/.test(name))).toHaveLength(1);
  // It still starts with the computer. Another Docker beside it is left alone.
  await press(page, 'Overview');
  await comesBackWithTheComputer(page, board, home, ['--terminate', 'Tilee']);
}

/** Docker started without a window of its own, with its tour and its sign-in, and so did the Linux in Windows: they only confuse. */
async function noOtherWindow(): Promise<void> {
  // It opens a moment after Docker answers.
  await new Promise((done) => setTimeout(done, 30_000));
  expect(windows('Docker runs')).not.toMatch(/Docker Desktop|Windows Subsystem for Linux|wsl\.exe/i);
}

/** Takes a picture of everything that this computer shows, and says which windows are open. */
function windows(when: string): string {
  const screen = test.info().outputPath(`${when}.png`);
  const looks = {
    darwin: () => {
      execFileSync('/usr/sbin/screencapture', ['-x', screen], { timeout: 20_000 });
      return execFileSync('/usr/bin/osascript', ['-e', 'tell application "System Events" to get name of windows of (processes whose background only is false)'], { timeout: 20_000 });
    },
    win32: () => {
      const picture = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $p.Save('${screen}')`;
      return execFileSync('powershell.exe', ['-NoProfile', '-Command', `${picture}; Get-Process | Where-Object MainWindowTitle | ForEach-Object { $_.ProcessName + ': ' + $_.MainWindowTitle }`], { timeout: 60_000 });
    },
  }[process.platform as string];
  if (!looks) return '';
  let open = '';
  try {
    open = looks().toString();
  } catch (error) {
    console.log(`The computer's windows could not be looked at: ${String(error)}`);
  }
  console.log(`The windows that are open (${when}):\n${open}`);
  return open;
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
