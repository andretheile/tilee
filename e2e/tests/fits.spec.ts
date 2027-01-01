// What must fit, end to end: the assistant proposes a rule in the chat, the card says what it reads and
// what it finds now, and only the person's "Watch this" makes the hub watch it. From then on the hub says by
// itself, without a run, what does not fit: one line in Today that goes when it fits again. A tile whose data
// changes its form leaves a notice and never a silence.

import type { FakeRunner, Files, Trigger } from '../support/fake-runner.ts';
import { apiCall, boardFiles, claudeReady, expect, test } from '../support/server.ts';
import { noticeOf, openNotices, openSetting } from '../support/menu.ts';

/** The day `days` from today, as a tile stores it. */
const inDays = (days: number): string => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return day.toLocaleDateString('en-CA');
};

const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>Matches</p></body></html>';

/** The test board with a tile of matches; `dataVersion` as its builder counts the forms of its data. */
function footballBoard(dataVersion: number): Files {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json'] as string) as { pinned: object[] };
  return {
    ...files,
    'board.json': JSON.stringify({ ...board, pinned: [{ widget: 'football', x: 6, y: 2, w: 6, h: 2 }, ...board.pinned] }),
    'widgets/football/index.html': PAGE,
    'widgets/football/widget.json': JSON.stringify({ version: 1, title: 'Football', size: { w: 6, h: 2 }, dataVersion }),
  };
}

const match = (id: string, days: number, cars: number) => ({ id, title: `Match ${id}`, date: inDays(days), drivers: Array.from({ length: cars }, (_, i) => `Driver ${i + 1}`) });

const RULE = {
  say: 'Every match has four cars',
  each: { tile: 'football', list: 'matches', day: 'date', within: 14 },
  must: { atLeast: 4, in: 'drivers' },
  gap: '{title}: too few cars',
  gaps: '{n} matches: too few cars',
};

test('a rule said in the chat is watched after "Watch this", says in Today what does not fit, and tells when it can no longer be checked', async ({ world, server }) => {
  test.setTimeout(90_000);
  const runs: string[] = [];
  const answers: number[] = [];
  const { page, runner } = await claudeReady(world, 'fit', {
    files: () => footballBoard(1),
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      runs.push(run.run);
      answers.push((await r.asAgent(run, 'POST', '/api/rules', { rule: RULE })).status);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Shall Tilee watch this?', error: null, commit: null }]);
    },
  });
  expect(await apiCall(page, server, 'PUT', '/api/data/football', { matches: [match('a', 2, 4), match('b', 5, 3), match('c', 9, 0), match('d', 40, 0)] })).toBe(200);

  // The assistant proposes; the card says what the rule reads in the page's own words, and what it finds now.
  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Every match needs four cars', conversation: 'assistant' })).toBe(202);
  await expect.poll(() => answers).toEqual([201]);
  await page.locator('.chat-button').click();
  const card = page.getByRole('group', { name: 'Rule “Every match has four cars”: waiting for you' });
  await expect(card.getByTestId('rule-reading')).toContainText('“matches” in “Football”, from today to 14 days ahead, by “date”');
  await expect(card.getByTestId('rule-reading')).toContainText('at least 4 in “drivers”');
  await expect(card.getByTestId('rule-result')).toContainText(/^2 of 3 do not fit: /);

  // Nothing is watched, and Today says nothing, before the person's press.
  const line = page.locator('.today-line', { hasText: 'too few cars' });
  await expect(line).toHaveCount(0);
  await card.getByRole('button', { name: 'Watch this' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.chat-proposals [data-state="allowed"]')).toContainText('watches this: Every match has four cars. You find it in Settings, Rules and instructions, What must fit.');
  await page.keyboard.press('Escape');
  await expect(line).toContainText('2 matches: too few cars');

  // A car more: the hub finds out by itself, without a run.
  expect(await apiCall(page, server, 'PUT', '/api/data/football', { matches: [match('a', 2, 4), match('b', 5, 4), match('c', 9, 0)] })).toBe(200);
  await expect(line).toContainText('Match c: too few cars', { timeout: 15_000 });
  expect(await apiCall(page, server, 'PUT', '/api/data/football', { matches: [match('a', 2, 4), match('b', 5, 4), match('c', 9, 4)] })).toBe(200);
  await expect(line).toHaveCount(0, { timeout: 15_000 });
  expect(runs).toHaveLength(1);

  // The settings list it, with what it reads and its last result.
  const settings = await openSetting(page, 'What must fit');
  const row = settings.locator('.routine-row');
  await expect(row).toContainText('Every match has four cars');
  await expect(row.getByTestId('rule-result')).toHaveText('3 entries, and all fit.');

  // The builder gives the tile's data another form: the rule says so, and never that all is well.
  await runner.commit('Football keeps its cars otherwise', footballBoard(2));
  await expect(row.getByTestId('rule-result')).toHaveText('The tile “Football” keeps its data in another form now than when you said yes to the rule.', { timeout: 15_000 });
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const notice = noticeOf(await openNotices(page), 'rule-unchecked');
  await expect(notice.locator('.notice-title')).toContainText('can no longer check “Every match has four cars”');

  // "Have it repaired" hands it to the assistant: in its input, for the person to send.
  await notice.getByRole('button', { name: 'Have it repaired' }).click();
  const input = page.locator('textarea.chat-input');
  await expect(input).toHaveValue(/^My rule “Every match has four cars” \([\w-]+\) can no longer be checked\./);
  expect(runs).toHaveLength(1);
});

test('a proposal can be turned down, a rule switched off and deleted, and hostile words stay words', async ({ world, server }) => {
  const hostile = '<img src=x onerror=alert(1)> **now** [press](https://example.com)';
  const { page } = await claudeReady(world, 'fit', {
    files: () => footballBoard(1),
    viewport: { width: 390, height: 844 },
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      await r.asAgent(run, 'POST', '/api/rules', { rule: { ...RULE, say: hostile } });
      await r.asAgent(run, 'POST', '/api/rules', { rule: { say: 'Every match has a title', each: { tile: 'football', list: 'matches' }, must: { filled: ['title'] }, gap: 'A match has no title' } });
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Two rules.', error: null, commit: null }]);
    },
  });
  expect(await apiCall(page, server, 'PUT', '/api/data/football', { matches: [match('a', 2, 1), { ...match('b', 5, 4), title: '' }] })).toBe(200);
  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Two rules, please', conversation: 'assistant' })).toBe(202);

  const settings = await openSetting(page, 'What must fit');
  const cards = settings.locator('.routine-proposal[data-state="waiting"]');
  await expect(cards).toHaveCount(2);
  const first = cards.filter({ hasText: 'onerror' });
  await expect(first.locator('strong')).toHaveText(hostile);
  await expect(first.locator('img, a')).toHaveCount(0);
  await first.getByRole('button', { name: 'No' }).click();
  await expect(cards).toHaveCount(1);
  await cards.getByRole('button', { name: 'Watch this' }).click();
  await expect(cards).toHaveCount(0);

  const row = settings.locator('.routine-row');
  await expect(row.getByTestId('rule-result')).toContainText('1 of 2 does not fit');
  // Switched off, it says so and nothing of a result.
  await row.locator('label.switch').click();
  await expect(row.getByRole('switch')).not.toBeChecked();
  await expect(row.getByTestId('rule-result')).toHaveText('Switched off: it is not checked.');
  const question = row.getByRole('group', { name: 'Delete Every match has a title?' });
  await row.getByRole('button', { name: 'Delete Every match has a title' }).dblclick();
  await expect(question).toContainText('This cannot be undone. To stop it for a while, switch it off.');
  await question.getByRole('button', { name: 'Keep it' }).click();
  await expect(question).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Delete Every match has a title' }).click();
  await question.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(settings.locator('.chat-empty-title')).toHaveText('No rules yet');
});

test('a rule that asks for each day finds the day nobody has entered, until somebody does', async ({ world, server }) => {
  const rule = {
    say: 'Every day somebody collects',
    each: { tile: 'football', list: 'days', day: 'date', within: 4, every: 'day', except: { list: 'closed', day: 'date' } },
    must: { filled: 'collect' },
    gap: 'Nobody collects',
  };
  const { page } = await claudeReady(world, 'fit', {
    files: () => footballBoard(1),
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      await r.asAgent(run, 'POST', '/api/rules', { rule });
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Shall Tilee watch this?', error: null, commit: null }]);
    },
  });
  const days = (...entries: [number, string][]) => entries.map(([ahead, collect]) => ({ date: inDays(ahead), collect }));
  const store = (entered: object[]) => apiCall(page, server, 'PUT', '/api/data/football', { days: entered, closed: [{ date: inDays(3) }] });
  // Tomorrow is empty, the day after has no entry, the one after that is closed.
  expect(await store(days([0, 'Kim'], [1, ''], [4, 'Alex']))).toBe(200);
  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Somebody has to collect every day', conversation: 'assistant' })).toBe(202);
  await page.locator('.chat-button').click();
  const card = page.getByRole('group', { name: 'Rule “Every day somebody collects”: waiting for you' });
  const reading = card.getByTestId('rule-reading');
  await expect(reading).toContainText('“days” in “Football”, each day, from today to 4 days ahead, by “date”');
  await expect(reading).toContainText('days with an entry in “closed” in “Football”, by “date”');
  await expect(reading).toContainText('an entry on each of these days, and something in “collect”');
  await expect(card.getByTestId('rule-result')).toHaveText(/^1 day has no entry: .+ 1 of 3 entries does not fit: .+ 1 day is left out\.$/);
  await card.getByRole('button', { name: 'Watch this' }).click();
  await expect(card).toHaveCount(0);
  await page.keyboard.press('Escape');
  const line = page.locator('.today-line', { hasText: 'Nobody collects' });
  await expect(line).toHaveCount(1);

  expect(await store(days([0, 'Kim'], [1, 'Kim'], [2, 'Alex'], [4, 'Alex']))).toBe(200);
  await expect(line).toHaveCount(0, { timeout: 15_000 });
  const settings = await openSetting(page, 'What must fit');
  await expect(settings.locator('.routine-row').getByTestId('rule-result')).toHaveText('4 days, each with an entry, and all fit. 1 day is left out.');
});
