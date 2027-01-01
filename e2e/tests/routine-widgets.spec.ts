// Routines and widgets, end to end: a routine the agent made for a shared
// widget waits for the user in the notices, asks to write it, the user agrees in the routines panel,
// and the routine's run may then write it; the tile says which routine keeps it current and runs it. And a narrow tile keeps its title.

import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, pinned, test } from '../support/server.ts';
import { noticeOf, openNotices, openSetting, tileMenuEntry } from '../support/menu.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

test('a routine asks to write a shared widget, the user agrees, and its write then succeeds', async ({ world, server }) => {
  const writes: number[] = [];
  let made: number | undefined;
  const { page, runner } = await world.user('rw', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      if (run.mode === 'builder') {
        // The builder makes a routine for the widget and asks to write it: `bin/board routine add`,
        // which the runner answers with the builder run's own token.
        const routine = { title: 'Echo keeper', prompt: 'Keep the echo current.', schedule: { kind: 'every', minutes: 60 }, widget: 'echo', wantsWrites: ['echo'] };
        made = (await r.asAgent(run, 'POST', '/api/routines', routine)).status;
        await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Echo keeper waits for you.', error: null, commit: null }]);
        return;
      }
      // The routine's agent writes the widget it keeps current, with its own run token.
      const res = await r.asAgent(run, 'PUT', '/api/data/echo', { text: `kept current ${writes.length + 1}` });
      writes.push(res.status);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'NOTHING', error: null, commit: null }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/shares/echo', { lists: [], instance: 'view' })).toBe(200);
  await page.reload();
  await expect(page.locator(`${pinned('echo')} .share-badge`)).toBeVisible();

  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Keep the echo current with a routine', conversation: 'builder' })).toBe(202);
  await expect.poll(() => made).toBe(201);

  // An agent's routine is a proposal: it waits in the notices; the tile cannot run it and says nothing of it.
  const tile = page.locator(pinned('echo'));
  const run = await tileMenuEntry(tile, 'Run the routine “Echo keeper” now');
  await expect(run).toBeDisabled();
  await expect(run).toHaveAttribute('title', 'Allow the routine in the routines panel first');
  await page.keyboard.press('Escape');
  await expect(tile.locator('.tile-routine')).toHaveCount(0);
  const waits = noticeOf(await openNotices(page), 'routine-proposed');
  await expect(waits.locator('.notice-title')).toHaveText('Allow the routine “Echo keeper”?');
  // The builder's run proposed it, and the notice says so.
  await expect(waits.locator('.notice-sentence')).toHaveText('A routine the builder proposed for the tile “Echo”.');

  // "Look at it": the routines panel shows it in full; the user allows it.
  await waits.getByRole('button', { name: 'Look at it' }).click();
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.locator('.routine-row[data-waiting]')).toBeFocused();
  const proposal = dialog.getByRole('group', { name: 'Routine “Echo keeper”: needs your answer' });
  await expect(proposal.locator('.routine-proposal-prompt')).toHaveText('Keep the echo current.');
  await expect(proposal).toContainText('Every hour');
  await expect(dialog.locator('.routine-waiting')).toHaveText('waiting for you');
  // Its switch is off until the yes, and it cannot be run yet: no "Run now" on its card.
  const onSchedule = dialog.getByRole('switch', { name: 'Echo keeper runs on its schedule' });
  await expect(onSchedule).not.toBeChecked();
  await expect(onSchedule).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Run Echo keeper now' })).toHaveCount(0);
  await proposal.getByRole('button', { name: 'Allow' }).click();
  await expect(proposal).toHaveCount(0);
  await expect(onSchedule).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Run Echo keeper now' })).toHaveText('Run now');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // The tile says which routine keeps it current; its refresh action runs the routine.
  await expect(tile.locator('.tile-routine .tile-refresh-label')).toHaveText('Kept current by Echo keeper');
  await (await tileMenuEntry(tile, 'Run the routine “Echo keeper” now')).click();
  await expect.poll(() => writes).toEqual([403]);

  // The routines panel asks the user, naming the widget and who sees it.
  await openSetting(page, 'Routines');
  const question = dialog.getByRole('group', { name: 'Echo keeper asks to write Echo' });
  await expect(question).toContainText('Shared with everyone on this server.');
  await expect(dialog.locator('.routine-widget')).toHaveText('Keeps Echo current');
  await question.getByRole('button', { name: 'Allow' }).click();
  await expect(question).toHaveCount(0);
  await expect(dialog.locator('.routine-writes')).toContainText('May write Echo while it is shared.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // Now the routine's run may write it, and the widget shows it.
  await expect(tile.locator('.tile-refresh-label')).toHaveText(/^Kept current by Echo keeper, /);
  await (await tileMenuEntry(tile, 'Run the routine “Echo keeper” now')).click();
  await expect.poll(() => writes).toEqual([403, 200]);
  await expect(frame(page, 'echo').locator('#value')).toHaveText('kept current 2');

  // The widget leaves the draft: the routine is switched off, and the panel offers to delete it.
  const files = { ...runner.draft };
  delete files['widgets/echo/index.html'];
  delete files['widgets/echo/widget.json'];
  const board = JSON.parse(files['board.json'] ?? '{}') as { pinned: { widget: string }[] };
  board.pinned = board.pinned.filter((e) => e.widget !== 'echo');
  files['board.json'] = JSON.stringify(board);
  await runner.edit(files);
  await openSetting(page, 'Routines');
  const orphan = dialog.locator('.routine-orphan');
  await expect(orphan).toContainText('is gone, so it is off');
  await expect(dialog.getByRole('switch', { name: 'Echo keeper runs on its schedule' })).not.toBeChecked();
  await orphan.getByRole('button', { name: 'Delete it' }).click();
  await expect(dialog.getByText('No routines yet')).toBeVisible();
});

test('in a narrow tile the title keeps its room, and the refresh status shortens first', async ({ world }) => {
  const { page, runner } = await world.user('ttl', { viewport: { width: 1280, height: 860 } });
  await runner.connect();
  await runner.uploadRefreshStatus({ weather: { ok: null, lastRun: null, lastSuccess: null, nextRun: null, message: '' } });
  await page.goto('/');
  const title = page.locator(`${pinned('weather')} .tile-title`);
  await expect(title).toHaveText('Weather');
  const truncated = () => title.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await truncated()).toBe(false);
  // A narrower window makes the board, and the tile, narrower (the open chat lies over the board and no longer does).
  await page.setViewportSize({ width: 880, height: 860 });
  const width = await page.locator(pinned('weather')).evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBeLessThan(300);
  expect(await truncated()).toBe(false);
  // The status is down to its icon; its words are in the tooltip.
  await expect(page.locator(`${pinned('weather')} .tile-refresh-label`)).toBeHidden();
  await expect(page.locator(`${pinned('weather')} .tile-refresh`)).toHaveAttribute('data-state', 'never');
});

test('in German, chosen a moment ago, the form of a routine names the tiles in German, and begins at its top below a long list', async ({ world, server }) => {
  const files = boardFiles(1);
  const echo = JSON.parse(files['widgets/echo/widget.json'] as string) as object;
  const { page } = await claudeReady(world, 'rwform', {
    viewport: { width: 390, height: 844 },
    files: () => ({ ...files, 'widgets/echo/widget.json': JSON.stringify({ ...echo, de: { title: 'Widerhall' } }) }),
  });
  for (let n = 1; n <= 8; n++) {
    const routine = { title: `Routine ${n}`, prompt: 'Look around.', schedule: { kind: 'daily', times: ['07:00'] }, widget: n === 1 ? 'echo' : null };
    expect(await apiCall(page, server, 'POST', '/api/routines', routine)).toBe(201);
  }
  await page.reload();
  await openSetting(page, 'Language');
  await page.getByRole('radiogroup', { name: 'Language' }).getByText('Deutsch').click();
  const dialog = await openSetting(page, G('Routines'));
  await expect(dialog.locator('.routine-row').first()).toContainText('Widerhall');
  await dialog.getByRole('button', { name: G('New routine') }).click();
  await expect(dialog.getByRole('textbox', { name: G('Title') })).toBeFocused();
  expect(await dialog.locator('.settings-content').evaluate((content) => content.scrollTop)).toBe(0);
  await expect(dialog.getByRole('option', { name: 'Widerhall' })).toBeAttached();
});
