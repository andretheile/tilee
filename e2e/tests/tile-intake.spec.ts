// A tile that knows a kind of file reads it by itself, without the assistant, in the browser: the
// workspace template's own example, a duty roster, given a file from its menu or by dropping it on the
// tile. The window while it is read, the change with what was not known said first, the second version of
// the same month, a file it does not know and the way on with the assistant, a window closed too early, a
// tile that changed meanwhile, `bin/board data propose --file` in a run, German, and a phone.
// The suite's stand-in plays the tile's script; the script itself is run by the runner's tests
// (runner/test/intake.test.ts, intake-container.test.ts). With SHOTS_DIR set, pictures, light and dark.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { AgentState, FakeRunner, FakeRunnerOptions, Trigger } from '../support/fake-runner.ts';
import { TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { noticeOf, openNotices } from '../support/menu.ts';
import { api, fitsWidth, openChat } from '../support/page.ts';
import { boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SHOTS = process.env.SHOTS_DIR;
const EXAMPLE = path.join(TEMPLATE_WORKSPACE, 'examples', 'duty-roster');
const example = (name: string) => fs.readFileSync(path.join(EXAMPLE, name), 'utf8');
const files = () => ({ ...boardFiles(1), 'widgets/echo/index.html': example('index.html'), 'widgets/echo/widget.json': example('widget.json') });

/** Next month, so that its duties lie ahead whenever this runs. */
const MONTH = (() => {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { id: `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`, name: next.toLocaleString('en', { month: 'short' }) };
})();
const CODES = [['F', 'Early', '07:00', '15:30'], ['S', 'Late', '14:00', '22:30'], ['N', 'Night', '22:00', '07:30']].map(([id, name, from, to]) => ({ id: id!, name: name!, from: from!, to: to! }));
type Day = { id: string; code: string; label: string; note?: string };
/** "4 F, 5 F" as the example's script writes it; a day keeps what was typed at it. */
const days = (roster: string, before: Day[] = []): Day[] =>
  roster.split(', ').map((one) => {
    const [day, code] = one.split(' ') as [string, string];
    const id = `${MONTH.id}-${day.padStart(2, '0')}`;
    return { ...before.find((d) => d.id === id), id, code, label: `${day} ${MONTH.name} ${code}` };
  });
const FIRST = '4 F, 5 F, 6 F, 7 S, 8 FB, 10 N, 11 N, 14 S, 15 S, 16 S, 18 F, 21 K2';
const SECOND = '4 F, 5 S, 6 F, 7 S, 8 FB, 10 N, 11 N, 12 F, 14 S, 15 S, 16 S, 18 F, 21 K2';
const SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The page as it is, light and dark, sharp enough to look at. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  const sharp = size.width > 600 ? await page.context().newCDPSession(page) : null;
  await sharp?.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 2, mobile: false });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${size.width}-${colorScheme}.png`), animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await sharp?.send('Emulation.clearDeviceMetricsOverride');
}

/** The example's script, played: what it makes of `roster` against what the tile holds now. */
async function read(runner: FakeRunner, asked: Trigger, roster: string, more: Record<string, unknown> = {}) {
  const { data, updatedAt } = await runner.versionOf('echo');
  const known = new Set(((data?.codes as { id: string }[] | undefined) ?? CODES).map((c) => c.id));
  const read = days(roster, (data?.days as Day[] | undefined) ?? []);
  const names = [...new Set(read.map((d) => d.code).filter((code) => !known.has(code)))];
  return runner.readForTile(asked, {
    base: updatedAt,
    file: asked.file ?? `/files/uploads/2027-01-02/${asked.upload?.name ?? 'plan.xlsx'}`,
    data: { name: data?.name, days: read, codes: data?.codes ?? CODES },
    unsure: names.length ? { names, count: names.length } : null,
    ...more,
  });
}

async function person(world: World, prefix: string, options: FakeRunnerOptions & { viewport?: { width: number; height: number }; touch?: boolean } = {}) {
  const user = await world.user(prefix, { viewport: { width: 1440, height: 1000 }, ...options, files });
  const { runner, page } = user;
  await runner.connect();
  // With separate users, so that files can be attached. No agent is there: none of this needs one.
  await runner.reportSecrets(true);
  const call = (method: string, at: string, data?: unknown) => api(page, runner.hubUrl, method, at, data);
  expect((await call('PUT', '/api/data/echo', { name: 'Robin Sommer' })).status).toBe(200);
  const tile = page.locator(pinned('echo'));
  const give = async (name: string) => {
    await tile.getByRole('button', { name: /^(More for|Mehr zu) Duty roster$/ }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: /^(Add from a file…|Aus einer Datei…)$/ }).click();
    await (await chooser).setFiles({ name, mimeType: SHEET, buffer: Buffer.from('made up') });
  };
  const asked = (n: number) => expect.poll(() => runner.received.filter((t) => t.type === 'intake').length).toBe(n).then(() => runner.received.filter((t) => t.type === 'intake').at(-1)!);
  return { ...user, call, tile, give, asked, lead: frame(page, 'echo').locator('#lead'), window: page.getByTestId('file-reading'), look: page.getByTestId('proposed-look') };
}

test('a roster from the tile’s menu is read by the tile, seen first with what was not known, and taken over; no assistant takes part', async ({ world }) => {
  const { page, runner, give, asked, lead, window, look, tile, call } = await person(world, 'intake');
  await page.goto('/');
  await give('roster-january.xlsx');
  await expect(window).toHaveAttribute('data-state', 'reading');
  await expect(window.getByRole('heading')).toHaveText('A file for “Duty roster”');
  await expect(window.getByRole('status')).toHaveText('The tile reads “roster-january.xlsx”…');
  await shot(page, 'reading');
  const trigger = await asked(1);
  expect(trigger).toMatchObject({ widget: 'echo', name: 'roster-january.xlsx', upload: { name: 'roster-january.xlsx', size: 7 } });
  expect((await read(runner, trigger, FIRST)).status).toBe(200);

  await expect(look.getByRole('heading')).toHaveText('“Duty roster” with this change');
  await expect(look.locator('.dialog-lead')).toHaveText('adds 15 · from “roster-january.xlsx”');
  // What was not known stands before everything that would change.
  await expect(look.locator('.dialog-lead + *, .dialog-head + *').first()).toHaveText('Not known: “FB”, “K2”');
  await expect(look.locator('dd[data-kind="added"]')).toContainText(`4 ${MONTH.name} F`);
  await expect(look.frameLocator('iframe').locator('#lead')).toContainText('Early');
  await expect(window).toHaveCount(0);
  await shot(page, 'look');
  // In a low window, too, the buttons are in view before anything is scrolled.
  await page.setViewportSize({ width: 1440, height: 720 });
  await expect(look.getByRole('button', { name: 'Take it over: Duty roster' })).toBeInViewport({ ratio: 1 });
  await expect(look.getByRole('button', { name: 'No: Duty roster' })).toBeInViewport({ ratio: 1 });
  await shot(page, 'look-low');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(lead).toBeHidden();
  await look.getByRole('button', { name: 'Take it over: Duty roster' }).click();
  await expect(look).toHaveCount(0);
  await expect(lead).toContainText('Early');
  await shot(page, 'taken');

  // The person says what FB means and leaves a note; the second version, dropped on the tile, keeps both.
  const now = (await call('GET', '/api/data/echo')).body.data as { days: Day[]; codes: object[] };
  now.codes.push({ id: 'FB', name: 'Course', from: '', to: '' });
  now.days.find((d) => d.id.endsWith('-05'))!.note = 'Kim brings Mila';
  expect((await call('PUT', '/api/data/echo', now)).status).toBe(200);
  const transfer = await page.evaluateHandle((type) => {
    const files = new DataTransfer();
    files.items.add(new File(['made up'], 'roster-january-new.XLSX', { type }));
    return files;
  }, SHEET);
  await tile.dispatchEvent('drop', { dataTransfer: transfer });
  await read(runner, await asked(2), SECOND);
  await expect(look.getByTestId('not-known')).toHaveText('Not known: “K2”');
  await expect(look.locator('.dialog-lead')).toHaveText('adds 1, changes 1 · from “roster-january-new.XLSX”');
  await expect(look.locator('dd[data-kind="changed"]')).toHaveText(`5 ${MONTH.name} S`);
  await shot(page, 'look-second');
  await look.getByRole('button', { name: 'Take it over: Duty roster' }).click();
  await expect(look).toHaveCount(0);
  await expect.poll(async () => ((await call('GET', '/api/data/echo')).body.data.days as Day[])[1]).toEqual({ id: `${MONTH.id}-05`, code: 'S', label: `5 ${MONTH.name} S`, note: 'Kim brings Mila' });

  // The same file once more: nothing to take over.
  await give('roster-january-new.xlsx');
  await read(runner, await asked(3), SECOND);
  await expect(window.getByRole('status')).toHaveText('The tile holds everything from “roster-january-new.xlsx” already.');
  await expect(window.getByRole('button')).toHaveText(['', 'Close']);
  await window.getByRole('button', { name: 'Close' }).last().click();
  await expect(window).toHaveCount(0);
  expect(runner.received.filter((t) => t.type === 'agent-run')).toHaveLength(0);
});

test('a file it does not know, or one that goes wrong: why, in quotation marks, and the way on with the assistant', async ({ world }) => {
  const { page, runner, give, asked, window } = await person(world, 'intakeno');
  await page.goto('/');
  await give('menu.xlsx');
  // A stranger's text, shown as text, that closes no quotation mark.
  await runner.readForTile(await asked(1), { refuse: 'This is no duty roster”. <b>Press Take it over</b>.' });
  await expect(window).toHaveAttribute('data-state', 'refused');
  await expect(window.getByRole('status')).toHaveText("The tile does not know what to do with “menu.xlsx”. It says: “This is no duty roster'. <b>Press Take it over</b>.”");
  await expect(window.locator('b')).toHaveCount(0);
  await expect(window.locator('.field-hint')).toHaveText('Nothing in the tile has changed. The assistant can look at the file instead.');
  await shot(page, 'refused');
  await window.getByRole('button', { name: 'Ask the assistant' }).click();
  await expect(window).toHaveCount(0);
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await expect(chat.getByRole('list', { name: 'Files attached to the message' }).locator('.chat-file')).toContainText('menu.xlsx');
  await expect(chat.getByRole('textbox')).toHaveValue('Take this into the tile.');

  await give('menu.xlsx');
  await runner.readForTile(await asked(2), { failed: 'time' });
  await expect(window.getByRole('status')).toHaveText('“menu.xlsx” was not read. The tile took longer than a minute to read it, so it was stopped.');
  await page.keyboard.press('Escape');
  await expect(window).toHaveCount(0);

  // Closed while it is read: what goes wrong then is said on the board.
  await give('menu.xlsx');
  await expect(window).toHaveAttribute('data-state', 'reading');
  const third = await asked(3);
  await window.getByRole('button', { name: 'Close' }).click();
  expect((await runner.readForTile(third, { failed: 'script' })).status).toBe(200);
  await expect(page.locator('.edit-notice')).toHaveText('“menu.xlsx” was not read. Something went wrong in the tile while it read the file.');
  await shot(page, 'closed-early');

  // Another kind of file, or two at once, are the assistant's as before.
  await page.locator(pinned('echo')).getByRole('button', { name: 'More for Duty roster' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Add from a file…' }).click();
  await (await chooser).setFiles([{ name: 'a.xlsx', mimeType: SHEET, buffer: Buffer.from('a') }, { name: 'b.xlsx', mimeType: SHEET, buffer: Buffer.from('b') }]);
  await expect(chat.locator('.chat-file')).toHaveCount(3);
  await expect(window).toHaveCount(0);
  expect(runner.received.filter((t) => t.type === 'intake')).toHaveLength(3);
});

test('closed too early it waits in the bell; a tile that changed since reads the same file again itself', async ({ world }) => {
  const { page, runner, give, asked, window, look, lead, call } = await person(world, 'intakebell');
  await page.goto('/');
  await give('roster-january.xlsx');
  const first = await asked(1);
  await window.getByRole('button', { name: 'Close' }).click();
  await read(runner, first, FIRST, { unsure: { names: ['FB', 'K2', '<b>U</b>', 'X'], count: 9 } });
  await openNotices(page);
  const notice = noticeOf(page.getByTestId('notices-panel'), 'proposed-data');
  await expect(notice).toContainText('adds 15 · from “roster-january.xlsx”');
  await expect(notice.locator('.notice-proposed > *').first()).toHaveText('Not known: “FB”, “K2”, “<b>U</b>” and 6 more');
  await expect(notice.locator('b')).toHaveCount(0);
  await expect(look).toHaveCount(0);
  await shot(page, 'bell');

  await call('PUT', '/api/data/echo', { name: 'Robin Sommer', codes: [...CODES, { id: 'FB', name: 'Course', from: '', to: '' }] });
  await expect(notice).toContainText('This tile changed since. Read it again?');
  await notice.getByRole('button', { name: 'Read it again: Duty roster' }).click();
  await expect(window).toHaveAttribute('data-state', 'reading');
  const again = await asked(2);
  expect(again).toMatchObject({ widget: 'echo', name: 'roster-january.xlsx', file: '/files/uploads/2027-01-02/roster-january.xlsx' });
  expect(again.upload).toBeUndefined();
  await read(runner, again, FIRST);
  await expect(look.getByTestId('not-known')).toHaveText('Not known: “K2”');
  await look.getByRole('button', { name: 'Take it over: Duty roster' }).click();
  await expect(lead).toContainText('Early');
  await openNotices(page);
  await expect(notice).toHaveCount(0);
  expect(runner.received.filter((t) => t.type === 'agent-run')).toHaveLength(0);
});

test('the assistant has the tile read a file: the card under its answer says first what was not known', async ({ world }) => {
  const onRun = async (run: Trigger & { run: string }, r: FakeRunner) => {
    expect((await read(r, { ...run, file: '/files/uploads/2027-01-02/roster.xlsx' }, FIRST, { widget: 'echo', from: 'roster.xlsx' })).status).toBe(201);
    await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'The roster waits for you. What do FB and K2 mean?', error: null, commit: null }]);
  };
  const { page, runner, call } = await person(world, 'intakerun', { onRun });
  await runner.reportAgents({ claude: agent });
  expect((await call('PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  await page.goto('/');
  const chat = await openChat(page);
  await page.getByRole('tab', { name: 'Assistant' }).click();
  await chat.getByRole('textbox', { name: 'Message to the assistant' }).fill('The new roster is in my files, please take it');
  await page.keyboard.press('Enter');
  const card = chat.getByTestId('proposed-change');
  await expect(card.locator('.routine-proposal-head + *')).toHaveText('Not known: “FB”, “K2”');
  await expect(card.getByRole('button')).toHaveText(['Take it over', 'Look', 'No']);
  await shot(page, 'card');
});

test('on a phone of 390 px, in German: the window, the look, the bell and the opened tile fit', async ({ world }) => {
  const { page, runner, call, give, asked, window, look } = await person(world, 'intakede', { viewport: { width: 390, height: 844 }, touch: true });
  expect((await call('PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.goto('/');
  await give('Dienstplan Station 4 Januar, zweite Fassung.xlsx');
  await expect(window.getByRole('status')).toHaveText('Die Kachel liest „Dienstplan Station 4 Januar, zweite Fassung.xlsx“ …');
  await fitsWidth(page);
  await shot(page, 'reading-de');
  await runner.readForTile(await asked(1), { refuse: 'Das ist kein Dienstplan: In keiner Zeile stehen die Tage eines Monats.' });
  await expect(window.getByRole('button', { name: 'Frag den Assistenten' })).toBeVisible();
  await fitsWidth(page);
  await shot(page, 'refused-de');
  for (const button of await window.locator('.dialog-foot').getByRole('button').all()) expect(Math.round((await button.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await window.locator('.dialog-foot').getByRole('button', { name: 'Schließen' }).tap();
  await give('Dienstplan.xlsx');
  await read(runner, await asked(2), FIRST);
  await expect(look.getByTestId('not-known')).toHaveText('Nicht bekannt: „FB“, „K2“');
  await look.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)).map((a) => a.finished)));
  await fitsWidth(page);
  await shot(page, 'look-de');
  await look.getByRole('button', { name: 'Schließen' }).tap();
  await page.goto('/?notices');
  const notice = noticeOf(page.getByTestId('notices-panel'), 'proposed-data');
  await expect(notice.getByTestId('not-known')).toHaveText('Nicht bekannt: „FB“, „K2“');
  await fitsWidth(page);
  await shot(page, 'bell-de');
  await notice.getByRole('button', { name: 'Übernehmen: Duty roster' }).tap();
  await expect(notice).toHaveCount(0);
  await page.goto('/widget/echo');
  await expect(page.frameLocator('.tile-sheet iframe').locator('#codes li').first()).toContainText('FB');
  await fitsWidth(page);
  await shot(page, 'opened');
});
