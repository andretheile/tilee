// Files attached to a chat message, end to end: a file attached with the
// button, by dropping it on the chat, or by pasting a picture goes to the hub as soon as it is
// attached, as a chip with its progress; the message names it, the fake runner fetches and confirms
// it, and the "agent" says what it got. The message keeps each file's name and size and a picture's
// preview, also after a reload. A file too large, too many files, or a workspace without a file space
// say why, in place; a chip can be removed before sending; on a phone the chips, the attach button and
// the send button fit.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { expect, test, type UserOptions, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A picture of one red pixel, a real PNG the browser can draw. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const CSV = Buffer.from('day,km\n2026-11-24,8.2\n2026-11-25,10.5\n');

/** The fake agent answers with what its runner fetched for the run. */
async function answer(run: Trigger & { run: string }, r: FakeRunner): Promise<void> {
  const got = r.fetchedFiles.filter((f) => f.run === run.run).map((f) => `${f.name} (${f.size} bytes, ${f.type})`);
  await r.runEvents(run.run, [{ type: 'end', ok: true, text: got.length ? `Got ${got.join(' and ')}.` : 'Got no file.', error: null, commit: null }]);
}

async function ready(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', onRun: answer, ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  const res = await user.page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: user.runner.hubUrl }, data: { agent: 'claude' } });
  expect(res.status()).toBe(200);
  await user.page.goto('/');
  await user.page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  return user;
}

async function openChat(page: Page) {
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  return panel;
}

const SHOTS = process.env.SHOTS_DIR;

/** With SHOTS_DIR set, a screenshot to look at (light and dark). */
async function shot(page: Page, name: string, target?: Locator) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}-light.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}-dark.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
}

const chips = (page: Page) => page.getByRole('list', { name: 'Files attached to the message' }).locator('.chat-file');

test('attached with the button: two files go to the hub with their chips, the agent gets them, and the message keeps them after a reload', async ({ world }) => {
  const { page, runner } = await ready(world, 'atb');
  const panel = await openChat(page);
  await panel.getByLabel('Files to attach').setInputFiles([
    { name: 'Läufe November.csv', mimeType: 'text/csv', buffer: CSV },
    { name: 'watch.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).nth(0)).toContainText('Läufe November.csv');
  await expect(chips(page).nth(0)).toHaveAttribute('data-state', 'ready');
  await expect(chips(page).nth(1)).toHaveAttribute('data-state', 'ready');
  // The page made the picture's preview itself.
  await expect(chips(page).nth(1).locator('img.chat-file-preview')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.getByLabel('Message to the assistant').fill('What do these say?');
  await shot(page, 'attach-chips', panel);
  await panel.getByRole('button', { name: 'Send' }).click();
  const answered = panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last();
  await expect(answered).toHaveText(`Got Läufe November.csv (${CSV.length} bytes, text/csv) and watch.png (${PNG.length} bytes, image/png).`);
  // The runner got exactly the bytes, and confirmed each: the hub keeps none.
  expect(runner.fetchedFiles.map((f) => [f.name, f.bytes.equals(f.name.endsWith('.csv') ? CSV : PNG)])).toEqual([
    ['Läufe November.csv', true],
    ['watch.png', true],
  ]);
  const trigger = runner.received.find((t) => t.type === 'agent-run')!;
  expect(trigger.attachments?.map((a) => a.name)).toEqual(['Läufe November.csv', 'watch.png']);
  await expect(chips(page)).toHaveCount(0);
  const sent = panel.locator('.chat-msg[data-role="user"]').last();
  await expect(sent.locator('.chat-bubble')).toHaveText('What do these say?');
  await expect(sent.locator('.chat-msg-file')).toHaveCount(2);
  await expect(sent.locator('.chat-msg-file').nth(0)).toContainText('Läufe November.csv');
  await expect(sent.locator('.chat-msg-file').nth(0)).toContainText(`${CSV.length} B`);
  await expect(sent.locator('img.chat-msg-file-preview')).toHaveAttribute('alt', 'watch.png');
  await shot(page, 'attach-sent', panel);

  // After a reload, as on a second device: the message with its files and the preview.
  await page.reload();
  const again = await openChat(page);
  const kept = again.locator('.chat-msg[data-role="user"]').last();
  await expect(kept.locator('.chat-msg-file')).toHaveCount(2);
  await expect(kept.locator('img.chat-msg-file-preview')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  // Nowhere does the page ask the hub for a file again.
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.waitForTimeout(300);
  expect(asked.filter((url) => url.includes('/uploads/'))).toEqual([]);
});

test('dropped on the chat, a chip removed before sending, a file too large, and a message of files only', async ({ world }) => {
  const { page, runner } = await ready(world, 'atd');
  const panel = await openChat(page);
  await panel.getByRole('tab', { name: 'Builder' }).click();
  // Two files dropped onto the conversation.
  const dropped = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['keep me'], 'keep.txt', { type: 'text/plain' }));
    transfer.items.add(new File(['drop me'], 'remove.txt', { type: 'text/plain' }));
    return transfer;
  });
  const view = panel.locator('.chat-view');
  await view.dispatchEvent('dragover', { dataTransfer: dropped });
  await expect(panel.locator('.chat-drop')).toBeVisible();
  await view.dispatchEvent('drop', { dataTransfer: dropped });
  await expect(chips(page)).toHaveCount(2);
  await expect(panel.locator('.chat-drop')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Remove remove.txt' }).click();
  await expect(chips(page)).toHaveCount(1);
  // A file larger than 25 MB says so in place and is not sent.
  await panel.getByLabel('Files to attach').setInputFiles({ name: 'export.zip', mimeType: 'application/zip', buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  const big = chips(page).filter({ hasText: 'export.zip' });
  await expect(big).toHaveAttribute('data-state', 'failed');
  await expect(big.getByRole('alert')).toHaveText('Larger than 25 MB, so it cannot be attached.');
  await shot(page, 'attach-too-large', panel);
  await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Remove export.zip' }).click();
  // Files only, no text.
  await expect(chips(page).first()).toHaveAttribute('data-state', 'ready');
  await expect(panel.getByRole('button', { name: 'Send' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Got keep.txt (7 bytes, text/plain).');
  expect(runner.fetchedFiles.map((f) => f.name)).toEqual(['keep.txt']);
  const sent = panel.locator('.chat-msg[data-role="user"]').last();
  await expect(sent.locator('.chat-bubble')).toHaveCount(0);
  await expect(sent.locator('.chat-msg-file')).toHaveText(['keep.txt7 B']);
  // More than five at once: five are attached, and the rest is said.
  const six = Array.from({ length: 6 }, (_, i) => ({ name: `part-${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`part ${i}`) }));
  await panel.getByLabel('Files to attach').setInputFiles(six);
  await expect(chips(page)).toHaveCount(5);
  await expect(panel.locator('.chat-attach-error')).toHaveText('At most 5 files per message: one was not attached.');
});

test('a picture pasted into the input is attached', async ({ world }) => {
  const { page } = await ready(world, 'atp');
  const panel = await openChat(page);
  const input = page.getByLabel('Message to the assistant');
  await input.focus();
  await page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
    document.querySelector('textarea.chat-input')!.dispatchEvent(event);
  }, PNG.toString('base64'));
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toContainText('pasted.png');
  await expect(chips(page).first().locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await expect(input).toHaveValue('');
  await expect(panel.locator('.chat-file[data-state="ready"]')).toHaveCount(1);
});

test('a workspace without a file space says why, and attaches nothing', async ({ world }) => {
  const { page } = await ready(world, 'atn', { usage: false });
  const panel = await openChat(page);
  await panel.getByRole('button', { name: 'Attach files' }).click();
  await expect(panel.locator('.chat-attach-error')).toHaveText('Your workspace has no file space yet, so files cannot be attached. Its runner needs an update.');
  await expect(chips(page)).toHaveCount(0);
});

test('on a phone: the system\'s picker, chips that do not push the send button away, 44 px to touch, nothing scrolls sideways', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const { page, runner } = await ready(world, 'atm', { viewport: phone, touch: true });
  const panel = await openChat(page);
  const attachButton = panel.getByRole('button', { name: 'Attach files' });
  const box = await attachButton.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  // The button opens the system's own picker (which offers the camera on a phone).
  const chooser = page.waitForEvent('filechooser');
  await attachButton.click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles([1, 2, 3, 4, 5].map((i) => ({ name: `a-long-name-of-a-photo-from-the-phone-${i}.png`, mimeType: 'image/png', buffer: PNG })));
  await expect(chips(page)).toHaveCount(5);
  await expect(panel.locator('.chat-file[data-state="ready"]')).toHaveCount(5);
  const send = panel.getByRole('button', { name: 'Send' });
  const sendBox = await send.boundingBox();
  expect(sendBox!.x + sendBox!.width).toBeLessThanOrEqual(phone.width);
  expect(sendBox!.y + sendBox!.height).toBeLessThanOrEqual(phone.height);
  const remove = panel.getByRole('button', { name: /^Remove a-long-name/ }).first();
  // The remove button's own box is small; its target reaches 44 px around it (::after).
  expect(await remove.evaluate((el) => {
    const after = getComputedStyle(el, '::after');
    const rect = el.getBoundingClientRect();
    return rect.width + 2 * -parseFloat(after.left || '0') >= 44 || rect.width >= 44;
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await shot(page, 'attach-phone');
  await send.click();
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toContainText('Got a-long-name-of-a-photo-from-the-phone-1.png');
  expect(runner.fetchedFiles).toHaveLength(5);
  await expect(panel.locator('.chat-msg[data-role="user"]').last().locator('img.chat-msg-file-preview')).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
});
