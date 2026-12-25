// "To check", what only the person can decide about their assistant's notes, in the browser: two notes
// that disagree, one that is over, two pages about the same thing, and what somebody else wrote; in the
// opened tile Memory for all assistants, and in the window for one. Nothing is changed but by a press,
// and the last one can be taken back to the letter. While the assistant works nothing is written, and a
// question about a note that is another one by now goes. "Tidy notes": offered once there are more than
// thirty pages, made with a schedule of once a month, run, or not wanted; and in the form of a routine.
// At 390 and 360 pixels, in German and in the dark too. A fake runner plays the workspace, with the
// runner's own answers about notes (support/fake-notes.ts).
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { Routine, RoutinesResponse } from '../../shell/src/shared/types.ts';
import { memoryManifest } from '../../rules/tile-kinds.ts';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { family, many, suggested, training } from '../support/known-pages.ts';
import { tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;
const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A board with the tiles Memory and Coach. */
const files = (mode: string, style: string) => () => {
  const all = boardFiles(1) as Record<string, string>;
  const { 'widgets/echo/index.html': html, 'widgets/echo/widget.json': manifest, ...rest } = all;
  const pinned = [{ widget: 'memory', x: 0, y: 0, w: 4, h: 4 }, { widget: 'coach', x: 4, y: 0, w: 4, h: 4 }];
  return {
    ...rest,
    'board.json': JSON.stringify({ ...(JSON.parse(all['board.json']!) as object), title: 'Our board', pinned }),
    'theme.json': JSON.stringify({ version: 1, mode, style }),
    'widgets/coach/index.html': html!,
    'widgets/coach/widget.json': JSON.stringify({ ...(JSON.parse(manifest!) as object), title: 'Coach' }),
    'widgets/memory/widget.json': memoryManifest(),
  };
};

/** The family's notes and the coach's, with one suggestion of every kind; and one note is from a mail. */
const notes = (): Record<string, string> =>
  suggested(
    suggested({ ...family(), ...training() }, 'memory/board', [
      ['clash', ['f-lind0000', 'f-swim0001'], 'The last train is at 15:04, and swimming begins at four.'],
      ['over', ['f-part0001'], 'The choir lent them in June.'],
      ['same', ['school', 'kindergarten']],
    ]),
    'memory/tiles/coach',
    [['over', ['shoes'], 'You bought them.']],
  );

async function shot(on: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await on.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await on.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

interface Options {
  notes: Record<string, string>;
  width?: number;
  mode?: string;
  style?: string;
  language?: 'de';
  onRun?: (run: Trigger & { run: string }, runner: FakeRunner) => Promise<void>;
}
/** A person with this board and these notes, their workspace running; with `onRun` their agent answers too. */
async function board(world: World, handle: string, { notes, width = 1440, mode = 'light', style = 'day', language, onRun }: Options) {
  const { runner, page } = await world.user(handle, { files: files(mode, style), notes, onRun, viewport: { width, height: width < 720 ? 844 : 900 }, touch: width < 720 });
  await runner.connect();
  if (onRun) await runner.reportAgents({ claude: agent });
  await page.goto('/');
  if (language) await api(page, 'PUT', '/api/me', { language });
  if (onRun) await api(page, 'PUT', '/api/agents/active', { agent: 'claude' });
  if (language) await page.reload();
  await workspaceOffline(page, false);
  return { runner, page };
}
async function api<T>(page: Page, method: string, url: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url, { method, headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });
  expect(res.status(), `${method} ${url}`).toBeLessThan(300);
  return (await res.json()) as T;
}
const routines = async (page: Page): Promise<Routine[]> => (await api<RoutinesResponse>(page, 'GET', '/api/routines')).routines;

const toCheck = (on: Page): Locator => on.getByTestId('to-check');
const row = (on: Page, why: string): Locator => toCheck(on).locator(`.to-check-row[data-why="${why}"]`);
const done = (on: Page): Locator => toCheck(on).getByTestId('knows-done');

async function openChecks(page: Page): Promise<void> {
  await page.getByTestId('memory-rest').click();
  await page.getByTestId('memory-check').click();
  await expect(toCheck(page)).toBeVisible();
}

test('two notes disagree: the one that is not right goes with a press, and comes back to the letter; both may be right', async ({ world }) => {
  const { runner, page } = await board(world, 'check', { notes: notes() });
  await expect(page.getByTestId('memory-rest').locator('.memory-count')).toHaveText('3 new this week, 5 to check');
  const before = new Map(runner.notes.files);
  await openChecks(page);
  await expect(page.getByTestId('memory-check')).toHaveText('To check 5');
  // What disagrees first, then the other suggestions; and last what somebody else wrote.
  expect(await toCheck(page).locator('.to-check-row').evaluateAll((all) => all.map((el) => el.getAttribute('data-why')))).toEqual(['clash', 'over', 'same', 'other', 'over']);
  await expect(row(page, 'clash')).toContainText('Two notes disagree. Which one is right?');
  await expect(row(page, 'clash')).toContainText('Your assistant: “The last train is at 15:04, and swimming begins at four.”');
  await expect(row(page, 'clash').locator('.to-check-choice')).toHaveCount(2);
  await shot(page, 'check-1440');
  // To look at them changes nothing.
  expect(new Map(runner.notes.files)).toEqual(before);

  await row(page, 'clash').getByRole('button', { name: /^Somebody has to be back/ }).click();
  await expect(done(page)).toContainText('It no longer finds this in its notes.');
  expect(runner.notes.files.get('memory/board/lindau.md')).not.toContain('15:04');
  expect(runner.notes.files.get('memory/board/swimming.md')).toBe(before.get('memory/board/swimming.md'));
  // It stays where it was, with the focus, and the way back is the next stop.
  await expect(toCheck(page).locator('.to-check-row').first()).toBeFocused();
  await expect(page.getByTestId('memory-check')).toHaveText('To check 4');
  await shot(page, 'check-done-1440');
  await page.keyboard.press('Tab');
  await expect(done(page).getByRole('button', { name: 'Undo' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'clash').locator('.to-check-choice')).toHaveCount(2);
  await expect(page.getByTestId('memory-check')).toHaveText('To check 5');
  expect(new Map(runner.notes.files)).toEqual(before);

  // Both stay, and nobody asks again; that can be taken back too.
  await row(page, 'clash').getByRole('button', { name: 'Both are right' }).click();
  await expect(done(page)).toHaveText(/^It stays\. You are not asked about it again\.\s*Undo$/);
  await expect(page.getByTestId('memory-check')).toHaveText('To check 4');
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('memory-check')).toHaveText('To check 5');
  await row(page, 'clash').getByRole('button', { name: 'Both are right' }).click();
  await expect(page.getByTestId('memory-check')).toHaveText('To check 4');
  for (const [file, text] of before) if (!file.endsWith('.json')) expect(runner.notes.files.get(file), file).toBe(text);
  await page.reload();
  await expect(page.getByTestId('memory-rest').locator('.memory-count')).toHaveText('3 new this week, 4 to check');
});

test('what is over goes or stays, what somebody else wrote is confirmed, and every page can be looked at first', async ({ world }) => {
  const { runner, page } = await board(world, 'check-rest', { notes: notes() });
  const text = (file: string) => runner.notes.files.get(`memory/${file}.md`);
  const [party, nora, shoes] = [text('board/party')!, text('board/nora')!, text('tiles/coach/shoes')!];
  await openChecks(page);

  const over = row(page, 'over').filter({ hasText: 'The tables come from the choir.' });
  await over.getByRole('button', { name: 'Delete' }).click();
  await expect(done(page)).toBeVisible();
  expect(text('board/party')).not.toContain('tables');
  expect(text('board/party')).toContain('Is outside');

  // A whole page of another assistant's; only the last answer can be taken back, and it stays to be read.
  const page2 = row(page, 'over').filter({ hasText: 'This page seems to be over.' });
  await expect(page2).toContainText('Coach');
  await page2.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => text('tiles/coach/shoes')).toBeUndefined();
  await expect(done(page)).toHaveCount(1);
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => text('tiles/coach/shoes')).toBe(shoes);
  await page2.getByRole('button', { name: 'Keep it' }).click();
  await expect(done(page)).toContainText('It stays.');
  expect(text('tiles/coach/shoes')).toBe(shoes);

  // From a mail: with "That is right" the note keeps its words, and who wrote them.
  await expect(row(page, 'other')).toContainText('The parents’ evening is on the 14th.');
  await expect(row(page, 'other')).toContainText('From a mail');
  await row(page, 'other').getByRole('button', { name: 'That is right' }).click();
  await expect(row(page, 'other').getByTestId('knows-done')).toContainText('It stays.');
  expect(text('board/nora')).toMatch(/The parents’ evening is on the 14th\. \[\[school\|third year\]\] <!-- f-nora0001 mail - ok:[0-9a-f]{8} -->/);
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => text('board/nora')).toBe(nora);
  await expect(page.getByTestId('memory-check')).toHaveText('To check 3');

  // To the page, and back to the questions.
  await row(page, 'same').getByRole('button', { name: 'Kindergarten' }).click();
  await expect(page.getByTestId('memory').getByRole('heading', { name: 'Kindergarten' })).toBeFocused();
  await page.getByTestId('memory-check').click();
  await expect(toCheck(page).locator('.to-check-row')).toHaveCount(3);
  // Only the coach's: nothing.
  await page.getByRole('radio', { name: 'Coach' }).check({ force: true });
  await expect(toCheck(page)).toHaveText('Nothing to check.');
  expect(party).toContain('tables');
});

test('two pages about the same thing: the assistant is asked in the chat to put them together', async ({ world }) => {
  const prompts: string[] = [];
  const { runner, page } = await board(world, 'check-same', {
    notes: notes(),
    onRun: async (run, r) => {
      prompts.push(run.prompt ?? '');
      r.notes.files.delete('memory/board/kindergarten.md');
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'They are one page now.', error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await openChecks(page);
  await row(page, 'same').getByRole('button', { name: 'Put them together' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel.locator('.chat-msg[data-role="user"]')).toContainText('Please put your pages “school” and “kindergarten” together');
  await expect(done(page)).toHaveText('Your assistant is at it. You can see in the chat what it does.');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toContainText('They are one page now.');
  expect(prompts[0]).toContain('then delete the empty page');
  await expect(page.getByTestId('memory-check')).toHaveText('To check 4');
  expect(runner.notes.files.has('memory/board/school.md')).toBe(true);
});

test('in the window of one assistant: while it works nothing is written, and a question about a note that is another one by now goes', async ({ world }) => {
  const { runner, page } = await board(world, 'check-window', { notes: notes() });
  const coach = page.locator('.zone-pinned .tile[data-widget="coach"]');
  await (await tileMenuEntry(coach, 'What “Coach” knows')).click();
  const dialog = page.getByRole('dialog', { name: 'What “Coach” knows' });
  await expect(dialog.getByTestId('knows-check').getByRole('heading')).toHaveText('To check 1');
  await expect(row(page, 'over')).toHaveCount(1);
  await shot(page, 'check-window-1440');

  const file = 'memory/tiles/coach/shoes.md';
  const before = runner.notes.files.get(file)!;
  runner.notes.working = true;
  await row(page, 'over').getByRole('button', { name: 'Delete' }).click();
  await expect(row(page, 'over').getByRole('alert')).toHaveText('Your assistant is working. Try again when it has answered.');
  expect(runner.notes.files.get(file)).toBe(before);

  // The page is another one: what the question was about is not there any more, and nothing is deleted.
  runner.notes.working = false;
  runner.notes.files.delete(file);
  await row(page, 'over').getByRole('button', { name: 'Delete' }).click();
  await expect(toCheck(page).getByRole('alert')).toHaveText('This is no longer in the notes.');
  await expect(row(page, 'over')).toHaveCount(0);
  runner.notes.files.set(file, before);
  await dialog.getByRole('button', { name: 'Close' }).click();

  // The last answer stays with its way back, also when nothing else is left.
  await (await tileMenuEntry(coach, 'What “Coach” knows')).click();
  await row(page, 'over').getByRole('button', { name: 'Delete' }).click();
  await expect(done(page)).toBeVisible();
  await expect(dialog.getByTestId('knows-check').getByRole('heading')).toHaveText('To check');
  await expect(dialog.getByTestId('knows-noted').locator('.knows-entry-title')).toHaveText(['The long run', 'Half marathon in April']);
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'over').getByRole('button', { name: 'Keep it' })).toBeVisible();
  await expect(dialog.getByTestId('knows-noted').locator('.knows-entry-title')).toHaveCount(3);
  expect(runner.notes.files.get(file)).toBe(before);
});

test('with more than thirty pages "Tidy notes" is offered: once a month, at once if wanted, and its run is told that it changes nothing', async ({ world }) => {
  const prompts: string[] = [];
  const { runner, page } = await board(world, 'tidy', {
    notes: many(31),
    onRun: async (run, r) => {
      prompts.push(run.prompt ?? '');
      for (const [file, text] of Object.entries(suggested(many(31), 'memory/board', [['same', ['page-1', 'page-2']]]))) r.notes.files.set(file, text);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'There is one suggestion for you to check.', error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await page.getByTestId('memory-rest').click();
  const offer = page.getByTestId('tidy-offer');
  await expect(offer).toContainText('It changes nothing: what it finds waits for you under “To check”.');
  await shot(page, 'tidy-offer-1440');
  expect(await routines(page)).toEqual([]);
  // The box stays the one it is while the routine is made, so that the focus is not lost with it.
  await offer.evaluate((box) => box.setAttribute('data-same', ''));
  await offer.getByRole('button', { name: 'Yes, once a month' }).click();
  await expect(offer).toBeFocused();
  await expect(offer).toHaveAttribute('data-same', '');
  await expect(offer).toContainText('It looks through your notes every month from now on. You can change that in Settings, Routines.');
  const [made] = await routines(page);
  expect(made).toMatchObject({ title: 'Tidy notes', schedule: { kind: 'monthly', day: Math.min(new Date().getDate(), 28), time: '10:00' }, quiet: true, tidies: true, approved: true, enabled: true, widget: null });
  await offer.getByRole('button', { name: 'Look now' }).click();
  await expect(offer).toContainText('It is looking through your notes.');
  await expect(page.getByTestId('memory-check')).toHaveText('To check 1');
  expect(prompts[0]).toContain('This routine goes through the notes and suggests what the user could tidy; it changes, adds and deletes none.');
  expect(runner.received.find((trigger) => trigger.type === 'agent-run')).toMatchObject({ notes: { own: null, read: 'all', look: true } });

  // There is one now: it is not offered again. The tile is still open after a reload.
  await page.reload();
  await expect(page.getByTestId('memory-check')).toBeVisible();
  await expect(offer).toHaveCount(0);
});

test('it is not offered with thirty pages, and never again after "No, thanks"; the form of a routine still has it, with its day of the month', async ({ world }) => {
  const { runner, page } = await board(world, 'tidy-not', { notes: many(30) });
  await page.getByTestId('memory-rest').click();
  await expect(page.getByTestId('memory-picture')).toBeVisible();
  const offer = page.getByTestId('tidy-offer');
  await expect(offer).toHaveCount(0);
  for (const [file, text] of Object.entries(many(32))) runner.notes.files.set(file, text);
  await page.reload();
  await offer.getByRole('button', { name: 'No, thanks' }).click();
  await expect(offer).toContainText('You are not asked again. You can still add such a routine in Settings, Routines.');
  await page.reload();
  await expect(page.getByTestId('memory-picture')).toBeVisible();
  await expect(offer).toHaveCount(0);
  expect(await routines(page)).toEqual([]);

  await page.goto('/settings/routines');
  const panel = page.locator('dialog.settings-dialog');
  await panel.getByRole('button', { name: 'Add a routine' }).click();
  await panel.getByLabel('Title').fill('Notes');
  await panel.getByRole('radio', { name: 'Once a month' }).check({ force: true });
  await panel.getByLabel('Day of the month').fill('31');
  await panel.getByLabel('What the assistant does').fill('Look through the notes.');
  await panel.getByRole('switch', { name: 'Goes through the notes' }).check({ force: true });
  await shot(page, 'routine-form-1440');
  await panel.getByRole('button', { name: 'Create routine' }).click();
  // Every month has the 28th; the field itself says so where the browser does.
  await expect(panel.locator('.routine-row')).toHaveCount(0);
  await panel.getByLabel('Day of the month').fill('15');
  await panel.getByRole('button', { name: 'Create routine' }).click();
  const made = panel.locator('.routine-row');
  await expect(made.getByTestId('routine-tidies')).toHaveText('Goes through the notes');
  await expect(made.locator('.routine-schedule')).toContainText('On day 15 of the month at 10:00');
  await shot(page, 'routine-monthly-1440');
  // One routine does it: the mark moves on.
  await panel.getByRole('button', { name: 'Add a routine' }).click();
  await panel.getByLabel('Title').fill('Others');
  await panel.getByLabel('What the assistant does').fill('Look through the notes.');
  await panel.getByRole('switch', { name: 'Goes through the notes' }).check({ force: true });
  await panel.getByRole('button', { name: 'Create routine' }).click();
  await expect(made).toHaveCount(2);
  await expect(made.getByTestId('routine-tidies')).toHaveCount(1);
  await expect(made.filter({ hasText: 'Others' }).getByTestId('routine-tidies')).toBeVisible();
});

for (const [width, mode, style] of [[390, 'light', 'day'], [360, 'dark', 'calm']] as const) {
  test(`at ${width} pixels, in German: nothing runs over, and everything to press is large enough`, async ({ world }) => {
    const { page } = await board(world, `check-${width}`, { notes: { ...many(31), ...notes() }, width, mode, style, language: 'de' });
    await shot(page, `check-rest-${width}-${mode}-de`);
    await page.getByTestId('memory-rest').click();
    await expect(page.getByTestId('tidy-offer')).toBeVisible();
    await page.getByTestId('memory-check').click();
    await expect(row(page, 'clash')).toContainText('Zwei Notizen widersprechen sich. Welche stimmt?');
    const fits = async () => {
      await fitsWidth(page);
      expect(
        await page.getByTestId('memory').locator('button:visible').evaluateAll((all) => all.flatMap((el) => (el.getBoundingClientRect().height < 43.5 ? [`${el.textContent} ${Math.round(el.getBoundingClientRect().height)}`] : []))),
      ).toEqual([]);
    };
    await fits();
    await shot(page, `check-${width}-${mode}-de`);
    await row(page, 'same').scrollIntoViewIfNeeded();
    await shot(page, `check-lower-${width}-${mode}-de`);
    await row(page, 'other').getByRole('button', { name: 'Löschen' }).click();
    await expect(done(page)).toBeVisible();
    await fits();
    await shot(page, `check-done-${width}-${mode}-de`);
  });
}
