// A tile of the product's gallery that brings instructions for the assistant (playbook.md), in a
// browser at phone width: the card says so; the take's step shows their whole text, where they come
// from, what they reach and an unticked box, and the tick sends the yes to exactly that text, which
// the take writes as playbooks/<name>.md; the tile's menu then shows where they came from. An update
// that changes them shows a line diff and asks again; left unticked, the tile is updated and they are
// off. The real hub, the fake runner of e2e/support, and the idea put into the hub's record of its
// build's copy of the product's gallery as loadBuild would.
//
// With SHOTS_DIR set, the test also leaves pictures there.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { GalleryStore } from '../../hub/src/galleries.ts';
import { checkGalleryFolder, indexEntryOf } from '../../hub/src/gallery-idea.ts';
import { Database } from '../../hub/src/sqlite-db.ts';
import type { AgentState } from '../support/fake-runner.ts';
import { openCard } from '../support/gallery.ts';
import type { ServerHub } from '../support/hub.ts';
import { tileMenuEntry } from '../support/menu.ts';
import { boardFiles, expect, pinned, test } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;
const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const TEXT = [
  '# Trip notes',
  '',
  'The tile lists what to pack for a trip, by bag.',
  '',
  '- Answer with what is still missing first.',
  '- Name a thing as the tile shows it.',
  '',
].join('\n');
const NEWER = [
  '# Trip notes',
  '',
  'The tile lists what to pack for a trip, by bag and by day.',
  '',
  '- Answer with what is still missing first.',
  '- Name a thing as the tile shows it.',
  '- Never add a thing yourself: the person ticks it.',
  '',
].join('\n');
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const PAGE_HTML = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:8px 12px;font:13px/1.4 var(--board-font);color:var(--board-fg)}</style></head><body><p id="v">–</p><script>board.onData(function (d) { document.getElementById("v").textContent = d && d.items !== undefined ? d.items + " things to pack" : "–"; });</script></body></html>\n';

/** The idea's files at `version`, with `playbook`. */
function tile(version: number, playbook: string): Record<string, string> {
  return {
    'idea.json': `${JSON.stringify({ version, size: { w: 4, h: 2 }, tags: ['travel'], licence: 'Apache-2.0', en: { title: 'Trip notes', description: 'What to pack, by bag.' }, de: { title: 'Reisenotizen', description: 'Was einzupacken ist, nach Tasche.' } }, null, 2)}\n`,
    'index.html': PAGE_HTML,
    'widget.json': `${JSON.stringify({ version: 1, title: 'Trip notes', size: { w: 4, h: 2 }, dataVersion: 1 }, null, 2)}\n`,
    'example.json': '{ "items": 3 }\n',
    'playbook.md': playbook,
  };
}
const IDEA = 'gi_product_trip-notes';

/** The idea in the hub's record of its build's copy of the product's gallery, judged as loadBuild judges it. */
function putIntoGallery(server: ServerHub, files: Record<string, string>): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-playbook-takes-'));
  try {
    fs.mkdirSync(path.join(dir, 'tiles', 'trip-notes'), { recursive: true });
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'tiles', 'trip-notes', file), text);
    const checked = checkGalleryFolder(dir, { product: true });
    expect(checked.faults).toEqual([]);
    const made = indexEntryOf('trip-notes', Object.entries(files).map(([p, text]) => ({ path: p, bytes: new TextEncoder().encode(text) })));
    if (!('entry' in made)) throw new Error('the made-up idea has no index entry');
    const db = new Database(path.join(server.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      new GalleryStore(db, [{ id: 'product', url: null, host: null }]).keep('product', 'build', made.entry, checked.ideas[0]!.verdict!);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

test('the take shows the instructions and takes them only with the tick; the menu says where they came from; an update shows the diff and, unticked, leaves them off', async ({ world, server }) => {
  putIntoGallery(server, tile(1, TEXT));
  const { runner, page } = await world.user('pbtake', {
    files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, mode: 'light', style: 'calm' }) }),
    viewport: { width: 390, height: 844 },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await runner.reportSecrets(true);

  // The card says what comes with it.
  await page.goto('/gallery');
  const card = page.locator(`article.gallery-card[data-entry="${IDEA}"]`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect((await openCard(card)).getByTestId('gallery-playbook')).toHaveText(
    'It comes with instructions for your assistant, reviewed in the gallery shared with everyone. You read them when you take it and decide whether your assistant follows them.',
  );

  // The step: the whole text, where it comes from, what it reaches, and the box, unticked.
  await card.getByRole('button', { name: 'Add to my board' }).click();
  const dialog = page.locator('dialog.take-dialog');
  const part = dialog.getByTestId('take-instructions');
  await expect(part.getByRole('heading', { name: 'Instructions for your assistant' })).toBeVisible();
  await expect(part).toContainText('From the gallery shared with everyone, reviewed there, version 1.');
  await expect(part).toContainText('Your assistant follows them for this tile, within its own rules, with what it reaches');
  expect(await part.getByTestId('take-instructions-text').textContent()).toBe(TEXT);
  const box = part.getByRole('checkbox', { name: 'Let my assistant follow these instructions.' });
  await expect(box).not.toBeChecked();
  await expect(dialog.getByTestId('take-playbook')).toHaveCount(0);
  await part.scrollIntoViewIfNeeded();
  await shot(page, 'playbooks4-take-390');
  await box.check();
  await dialog.getByRole('button', { name: 'Add to my board' }).click();
  const trigger = await runner.waitForTrigger('library-take');
  expect(trigger.playbook).toEqual({ text: TEXT, sha256: sha(TEXT) });
  await expect.poll(() => runner.head?.message).toBe('Add widgets/trip-notes/ and playbooks/trip-notes.md from the library');
  expect(runner.head?.files['playbooks/trip-notes.md']).toBe(TEXT);

  // The tile's menu has its instructions, with where they came from.
  await page.goto('/');
  const tileOnBoard = page.locator(pinned('trip-notes'));
  await expect(tileOnBoard).toBeVisible();
  const entry = await tileMenuEntry(tileOnBoard, /^What “.+” knows$/);
  await shot(page, 'playbooks4-menu-390');
  await entry.click();
  const instructions = page.getByTestId('knows');
  await expect(instructions.getByTestId('playbook')).toHaveAttribute('data-state', 'on');
  await expect(instructions.getByTestId('playbook-taken')).toContainText('From the gallery shared with everyone, reviewed there, version 1. You let your assistant follow them on');
  await shot(page, 'playbooks4-menu-dialog-390');
  await page.keyboard.press('Escape');

  // Version 2 changes them: the update shows the diff and the whole new text, and asks again.
  putIntoGallery(server, tile(2, NEWER));
  await page.reload();
  const update = await tileMenuEntry(page.locator(pinned('trip-notes')), 'Update to version 2…');
  await update.click();
  const updating = page.getByTestId('tile-update');
  const section = updating.getByTestId('update-playbook');
  await expect(section).toHaveAttribute('data-change', 'changed');
  await expect(updating.getByTestId('update-changes')).toContainText('Its instructions for your assistant change.');
  await expect(section.locator('.playbook-diff-line[data-kind="added"]')).toHaveText(['+The tile lists what to pack for a trip, by bag and by day.', '+- Never add a thing yourself: the person ticks it.']);
  await expect(section.locator('.playbook-diff-line[data-kind="removed"]')).toHaveText(['−The tile lists what to pack for a trip, by bag.']);
  expect(await section.getByTestId('update-playbook-text').textContent()).toBe(NEWER);
  const again = section.getByRole('checkbox', { name: 'Let my assistant follow these instructions.' });
  await expect(again).not.toBeChecked();
  await section.getByTestId('update-playbook-diff').scrollIntoViewIfNeeded();
  await shot(page, 'playbooks4-update-390');

  // Unticked: the tile is updated, and its instructions are taken out and kept off.
  await updating.getByRole('button', { name: 'Update' }).click();
  await expect(updating.getByTestId('update-done')).toHaveText('Updated to version 2.');
  const sent = runner.received.filter((t) => t.type === 'library-update').at(-1)!;
  expect(sent).toMatchObject({ playbook: null, playbookBase: sha(TEXT) });
  expect(runner.head?.files['playbooks/trip-notes.md']).toBeUndefined();
  await updating.locator('.dialog-foot').getByRole('button', { name: 'Close' }).click();
  await (await tileMenuEntry(page.locator(pinned('trip-notes')), /^What “.+” knows$/)).click();
  await expect(instructions.getByTestId('playbook')).toHaveAttribute('data-state', 'off');
  expect(await instructions.getByTestId('playbook-text').textContent()).toBe(NEWER);
  await expect(instructions.getByTestId('playbook-taken')).toHaveText('From the gallery shared with everyone, reviewed there, version 2. You said no to them, so they stay off until you switch them on.');
});
