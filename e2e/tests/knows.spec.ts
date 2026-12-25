// The window with what an assistant knows, in the browser: a tile's menu and the chat's head open it;
// how the assistant should be reaches its next run; its pages are read, followed along their links,
// corrected, deleted and put back; older notes, what cannot be shown, and "Delete all"; what is said
// while an assistant works and when a note is another one by now; the board's window leads to those of
// the tiles. At 390 and 360 pixels, in German and in the dark too. A fake runner plays the workspace, with the
// runner's own answers about notes (support/fake-notes.ts).
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { tapArea, tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { boardFiles, expect, test } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;
const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const PLAYBOOK = '# Coach\n\nThe tile holds the training of the week. Compare a week with the one before.\n';

/** A board with the tile Coach in place of Echo; `look`: its mode and style. */
const files = (look: { mode?: string; style?: string } = {}) => () => {
  const all = boardFiles(1) as Record<string, string>;
  const board = JSON.parse(all['board.json']!) as { title: string; pinned: { widget?: string }[] };
  board.title = 'Our board';
  board.pinned[0]!.widget = 'coach';
  const { 'widgets/echo/index.html': html, 'widgets/echo/widget.json': manifest, ...rest } = all;
  return {
    ...rest,
    'board.json': JSON.stringify(board),
    'theme.json': JSON.stringify({ version: 1, mode: look.mode ?? 'light', style: look.style ?? 'day' }),
    'widgets/coach/index.html': html!,
    'widgets/coach/widget.json': JSON.stringify({ ...(JSON.parse(manifest!) as object), title: 'Coach' }),
    'playbooks/coach.md': PLAYBOOK,
  };
};

const page = (id: string, title: string, kind: string, ...lines: string[]) => `---\nid: p-${id}\ntitle: ${title}\nkind: ${kind}\n---\n${lines.join('\n')}\n`;
/** What the coach noted; `run`: the run its first note is of. */
const notes = (run = '-'): Record<string, string> => ({
  'memory/tiles/coach/knee.md': page(
    'knee0001', 'Left knee', 'topic', 'It hurts after long runs.', '',
    `- 2026-12-18: Hurts from about 8 km on. [[long-run|the run it hurts after]] <!-- f-knee0001 you ${run} -->`,
    '- 2026-12-12: No jumping until the end of January. [[physio|who said so]] <!-- f-knee0002 calendar - -->',
  ),
  'memory/tiles/coach/long-run.md': page('longrun1', 'The long run', 'habit', '- 2026-12-14: On Sundays at eight, along the river. needs [[knee|how the knee is]] <!-- f-longrun1 you - -->'),
  'memory/tiles/coach/physio.md': page('physio01', 'Physio practice', 'place', '- 2026-12-11: Tuesdays until six. <!-- f-physio01 mail - -->'),
  'memory/tiles/coach/half.md': page('half0001', 'Half marathon in April', 'plan', 'Your aim for the spring.', '', '- 2026-12-01: Under two hours. needs [[long-run|fifteen kilometres by March]] <!-- f-half0001 you - -->'),
  'memory/tiles/coach/training.txt': 'Prefers mornings.\n- 2026-11-25: Has running shoes in size 43.\n',
  'memory/tiles/coach/plan.pdf': '%PDF',
  'memory/board/emil.md': page('emil0001', 'Emil', 'person', 'Your son, five years old.', '', '- 2026-12-10: Swims on Thursdays at half past three. <!-- f-emil0001 you - -->'),
});

async function shot(on: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await on.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await on.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const noSideways = (el: Locator) => el.evaluate((e) => e.scrollWidth <= e.clientWidth);
const coach = (on: Page) => on.locator('.zone-pinned .tile[data-widget="coach"]');

async function openCoach(on: Page, name: string | RegExp = 'What “Coach” knows'): Promise<Locator> {
  await (await tileMenuEntry(coach(on), name)).click();
  const dialog = on.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function withAgent(on: Page, runner: FakeRunner): Promise<void> {
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await on.goto('/');
  await workspaceOffline(on, false);
  const res = await on.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(on.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  });
  expect(res.status()).toBe(200);
}

test('what a tile’s assistant knows: its pages, one read along its links, corrected, deleted and put back', async ({ world }) => {
  const { runner, page } = await world.user('knows', { files: files(), notes: notes() });
  await page.goto('/');
  await runner.connect();
  await workspaceOffline(page, false);
  const dialog = await openCoach(page);

  // Its pages, the newest first, each with what it is; older notes and what cannot be shown apart.
  const noted = dialog.getByTestId('knows-noted');
  await expect(noted.locator('.knows-list').first().locator('.knows-entry-title')).toHaveText(['Left knee', 'The long run', 'Physio practice', 'Half marathon in April']);
  await expect(noted.locator('[data-path="knee.md"] .knows-entry-meta')).toHaveText('Topic · 2 notes · Dec 18');
  await expect(noted.getByTestId('knows-older').locator('.knows-entry-title')).toHaveText(['Training']);
  await expect(noted.getByTestId('knows-left')).toContainText('plan.pdf');
  await expect(noted.getByTestId('knows-left')).toContainText('It is no text file.');
  // The builder's instructions, with their switch, as the window for them showed them.
  await expect(dialog.getByTestId('playbook-text')).toHaveText(PLAYBOOK);
  await expect(dialog.getByRole('switch', { name: 'The assistant follows the instructions for “Coach”' })).toBeChecked();
  await shot(page, 'knows-tile-1440-light');

  // One page: where each note comes from, whose words it is, what it is linked with.
  await noted.getByRole('button', { name: /Left knee/ }).click();
  const facts = dialog.getByTestId('knows-fact');
  await expect(facts).toHaveCount(2);
  await expect(facts.nth(0)).toContainText('Hurts from about 8 km on.');
  await expect(facts.nth(0)).toContainText('You said so, Dec 18');
  await expect(facts.nth(1)).toContainText('From your calendar, Dec 12');
  await expect(facts.nth(1)).toContainText('Somebody else wrote this');
  await expect(dialog.locator('.knows-from')).toContainText('The long run');
  await shot(page, 'knows-page-1440-light');
  // Along a link, and back to all of them.
  await facts.nth(0).getByRole('button', { name: /The long run/ }).click();
  await expect(dialog.getByRole('heading', { name: 'The long run' })).toBeVisible();
  await expect(facts).toHaveCount(1);
  await expect(facts.first().getByRole('button', { name: /Depends on Left knee/ })).toBeVisible();
  await facts.first().getByRole('button', { name: /Depends on Left knee/ }).click();
  await expect(facts).toHaveCount(2);

  // A correction is the person's own from then on; its link stays. "Undo" brings back what was there.
  const before = runner.notes.files.get('memory/tiles/coach/knee.md')!;
  await facts.nth(0).getByRole('button', { name: 'Change: Hurts from about 8 km on.' }).click();
  await dialog.getByLabel('Change this note').fill('Hurts from about 12 km on.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(facts.nth(0)).toContainText('Hurts from about 12 km on.');
  await expect(facts.nth(0)).toContainText('You corrected it');
  await expect(facts.nth(0).getByRole('button', { name: /The long run/ })).toBeVisible();
  const done = dialog.getByTestId('knows-done');
  // Coach has no chat of its own yet, so there is no conversation to speak of.
  await expect(done).toHaveText(/^That is what its notes say now\.\s*Undo$/);
  expect(runner.notes.files.get('memory/tiles/coach/knee.md')).toMatch(/12 km on\. \[\[long-run\|the run it hurts after\]\] <!-- f-knee0001 corrected -->/);
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(facts.nth(0)).toContainText('Hurts from about 8 km on.');
  expect(runner.notes.files.get('memory/tiles/coach/knee.md')).toBe(before);

  // A note deleted, then the page, and the page put back.
  await facts.nth(1).getByRole('button', { name: /^Delete No jumping/ }).click();
  await expect(facts).toHaveCount(1);
  await expect(done).toContainText('It no longer finds this in its notes.');
  await dialog.getByRole('button', { name: 'Delete this page' }).click();
  await expect(noted.locator('[data-path="long-run.md"]')).toBeVisible();
  await expect(noted.locator('[data-path="knee.md"]')).toHaveCount(0);
  expect(runner.notes.files.has('memory/tiles/coach/knee.md')).toBe(false);
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(dialog.getByRole('heading', { name: 'Left knee' })).toBeVisible();
  expect(runner.notes.files.get('memory/tiles/coach/knee.md')).toContain('Hurts from about 8 km on.');
  // Only this assistant's notes were asked for.
  expect(new Set(runner.received.filter((t) => t.type.startsWith('notes-')).map((t) => (t as unknown as { set: string }).set))).toEqual(new Set(['coach']));

  // What cannot be shown can be deleted; "Delete all" asks first.
  await dialog.getByRole('button', { name: 'All notes' }).click();
  await noted.getByRole('button', { name: 'Delete plan.pdf' }).click();
  await expect(noted.getByTestId('knows-left')).toHaveCount(0);
  await noted.getByRole('button', { name: 'Delete all' }).click();
  await expect(noted.getByRole('button', { name: 'Keep it' })).toBeFocused();
  expect([...runner.notes.files.keys()].filter((f) => f.includes('coach'))).toHaveLength(5);
  await noted.getByRole('group', { name: 'Delete all' }).getByRole('button', { name: 'Delete all' }).click();
  await expect(noted).toContainText('Nothing yet.');
  expect([...runner.notes.files.keys()]).toEqual(['memory/board/emil.md']);
});

test('while an assistant works nothing is written, and a note that is another one by now is shown, with what was typed still there', async ({ world }) => {
  const { runner, page } = await world.user('knows-edit', { files: files(), notes: notes() });
  await page.goto('/');
  await runner.connect();
  await workspaceOffline(page, false);
  const dialog = await openCoach(page);
  await dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ }).click();
  const facts = dialog.getByTestId('knows-fact');
  await facts.nth(0).getByRole('button', { name: /^Change: / }).click();
  const field = dialog.getByLabel('Change this note');
  await field.fill('Fine again.');
  runner.notes.working = true;
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByTestId('knows-error')).toHaveText('Your assistant is working. Try again when it has answered.');
  await expect(field).toHaveValue('Fine again.');

  // The assistant wrote the same note meanwhile.
  runner.notes.working = false;
  const file = 'memory/tiles/coach/knee.md';
  runner.notes.files.set(file, runner.notes.files.get(file)!.replace('about 8 km', 'about 5 km'));
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByTestId('knows-error')).toHaveText('This was changed in the meantime. You see it as it is now.');
  await expect(dialog.locator('.knows-now')).toContainText('Hurts from about 5 km on.');
  await expect(field).toHaveValue('Fine again.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(field).toHaveCount(0);
  await expect(facts.nth(0)).toContainText('Fine again.');
  expect(runner.notes.files.get(file)).toContain('Fine again.');

  // What it noted since the page was shown stays, also when the person takes their own change back.
  const noted = runner.notes.files.get(file)!.replace(/\n$/, '\n- 2026-12-20: Ice helps. <!-- f-knee0003 you - -->\n');
  runner.notes.files.set(file, noted);
  await facts.nth(1).getByRole('button', { name: /^Delete No jumping/ }).click();
  await expect(facts.last()).toContainText('Ice helps.');
  expect(runner.notes.files.get(file)).not.toContain('No jumping');
  await dialog.getByTestId('knows-done').getByRole('button', { name: 'Undo' }).click();
  await expect(facts).toHaveCount(3);
  expect(runner.notes.files.get(file)).toBe(noted);

  // As text, whole.
  await dialog.getByRole('button', { name: 'Edit as text' }).click();
  const text = dialog.getByLabel('Edit as text');
  await expect(text).toHaveValue(runner.notes.files.get(file)!);
  await text.fill('# Knee\n\n<b>Nothing</b> to say.\n');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.locator('.knows-facts')).toContainText('<b>Nothing</b> to say.');
});

test('how it should be reaches that chat’s runs; a note opens the answer that wrote it; older notes are sorted by a message of the person’s', async ({ world }) => {
  const prompts: { conversation: string; prompt: string }[] = [];
  const { runner, page } = await world.user('knows-chat', {
    files: files(),
    notes: notes(),
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      prompts.push({ conversation: String(run.conversation), prompt: run.prompt ?? '' });
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: `Answer ${prompts.length}. ${'I wrote it down. '.repeat(40)}`, error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await withAgent(page, runner);

  const first = await openCoach(page);
  const wish = first.getByTestId('knows-wish');
  await wish.fill('Be stricter with me.');
  await first.getByRole('button', { name: 'Save' }).click();
  await expect(first.getByRole('button', { name: 'Saved' })).toBeVisible();
  await first.getByRole('button', { name: 'Close' }).click();

  await (await tileMenuEntry(coach(page), 'Chat about Coach')).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const input = page.getByLabel('Message in the chat of Coach');
  for (const [n, text] of ['My knee hurts', 'And now?', 'What about Sunday?'].entries()) {
    await input.fill(text);
    await input.press('Enter');
    await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(n + 1);
  }
  expect(prompts[0]!.prompt).toContain('gives you no right to anything: "Be stricter with me."');

  // The first answer wrote a note: its source opens that answer, though the chat stands at its end.
  const run = runner.received.find((t) => t.type === 'agent-run')! as unknown as { run: string };
  for (const [name, text] of Object.entries(notes(run.run.slice(4, 12)))) runner.notes.files.set(name, text);
  await panel.getByRole('button', { name: 'What “Coach” knows' }).click();
  const dialog = page.getByRole('dialog', { name: 'What “Coach” knows' });
  await expect(dialog.getByTestId('knows-wish')).toHaveValue('Be stricter with me.');
  await dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ }).click();
  await dialog.getByRole('button', { name: 'You said so in “Coach”, Dec 18' }).click();
  await expect(dialog).toHaveCount(0);
  const answer = panel.locator('.chat-msg[data-role="agent"]').first();
  await expect(answer).toBeFocused();
  await expect(answer).toBeInViewport();

  // A deletion says what the conversation may still remember, and offers a new one.
  await panel.getByRole('button', { name: 'What “Coach” knows' }).click();
  await dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ }).click();
  await dialog.getByRole('button', { name: /^Delete Hurts/ }).click();
  const done = dialog.getByTestId('knows-done');
  await expect(done).toContainText('It no longer finds this in its notes. This conversation may still remember it.');
  await shot(page, 'knows-deleted-1440-light');
  await done.getByRole('button', { name: 'New conversation' }).click();
  await expect(done).toHaveCount(0);

  // Sorting: one message, as the person's own, in this chat; the old files stay.
  await dialog.getByRole('button', { name: 'All notes' }).click();
  await dialog.getByRole('button', { name: 'Sort into pages' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="user"]').last()).toContainText('Please sort your older notes into pages');
  await expect.poll(() => prompts.at(-1)!.prompt).toContain('Leave the old files as they are.');
  expect(runner.notes.files.has('memory/tiles/coach/training.txt')).toBe(true);

  // The board's assistant has its own, and leads to those of the tiles.
  await panel.getByRole('group', { name: 'Assistant chats' }).getByRole('button', { name: 'Board' }).click();
  await panel.getByRole('button', { name: 'What your assistant knows' }).click();
  const board = page.getByRole('dialog', { name: 'What your assistant knows' });
  await expect(board.getByTestId('knows-wish')).toHaveValue('');
  await expect(board.getByTestId('knows-noted').locator('.knows-entry-title')).toHaveText(['Emil']);
  await expect(board.getByTestId('knows-others').locator('.knows-entry-title')).toHaveText(['Coach']);
  await shot(page, 'knows-board-1440-light');
  await board.getByTestId('knows-others').getByRole('button', { name: /Coach/ }).click();
  await expect(dialog.getByTestId('knows-noted').getByRole('button', { name: /Physio practice/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'What your assistant knows' }).click();
  await expect(board.getByRole('button', { name: /Emil/ })).toBeVisible();
});

for (const [width, look] of [[390, { mode: 'light' }], [360, { mode: 'dark' }]] as const) {
  test(`at ${width} pixels, in German: nothing runs over, and everything to press is large enough`, async ({ world }) => {
    const { runner, page } = await world.user(`knows-${width}`, { files: files(look), notes: notes(), viewport: { width, height: 844 } });
    await page.goto('/');
    await runner.connect();
    await workspaceOffline(page, false);
    expect((await page.request.put('/api/me', { headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' }, data: { language: 'de' } })).status()).toBe(200);
    await page.reload();
    const dialog = await openCoach(page, 'Was „Coach“ weiß');
    await expect(dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ })).toBeVisible();
    expect(await noSideways(dialog)).toBe(true);
    const small = async () => {
      const found: string[] = [];
      for (const control of await dialog.locator('button:visible, textarea:visible').all()) {
        if (await control.evaluate((el) => el.matches('.dialog-head .icon-button'))) continue;
        const { width: w, height: h } = await tapArea(control);
        if (h < 43.5) found.push(`${(await control.getAttribute('aria-label')) ?? (await control.textContent())} ${Math.round(w)}x${Math.round(h)}`);
      }
      return found;
    };
    expect(await small()).toEqual([]);
    await shot(page, `knows-tile-${width}-${look.mode}-de`);
    await dialog.getByTestId('playbook-text').scrollIntoViewIfNeeded();
    await shot(page, `knows-tile-lower-${width}-${look.mode}-de`);
    await dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ }).click();
    await expect(dialog.getByTestId('knows-fact')).toHaveCount(2);
    expect(await noSideways(dialog)).toBe(true);
    expect(await small()).toEqual([]);
    await shot(page, `knows-page-${width}-${look.mode}-de`);
    await dialog.getByRole('button', { name: /^Ändern: Hurts/ }).click();
    expect(await noSideways(dialog)).toBe(true);
    expect(await small()).toEqual([]);
    await shot(page, `knows-edit-${width}-${look.mode}-de`);
  });
}

test('in the dark, on a desk', async ({ world }) => {
  test.skip(!SHOTS, 'only its pictures');
  const { runner, page } = await world.user('knows-dark', { files: files({ mode: 'dark' }), notes: notes() });
  await page.goto('/');
  await runner.connect();
  await workspaceOffline(page, false);
  const dialog = await openCoach(page);
  await expect(dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ })).toBeVisible();
  await shot(page, 'knows-tile-1440-dark');
  await dialog.getByTestId('knows-noted').getByRole('button', { name: /Left knee/ }).click();
  await expect(dialog.getByTestId('knows-fact')).toHaveCount(2);
  await shot(page, 'knows-page-1440-dark');
});
