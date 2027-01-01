// Folders in the browser against the server-mode hub, as the board's layout holds them: a frame that
// belongs to one tile in an open folder, the page that follows a board with a folder, and arranging
// inside an open folder.

import type { Page } from '@playwright/test';
import type { PinnedEntry } from '../support/fake-runner.ts';
import { boardFiles, expect, test } from '../support/server.ts';
import { chooseInMenu } from '../support/menu.ts';

const STYLE = '<style>html,body{margin:0}body{padding:8px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';

// One document for two widgets: it shows its data and, on a click, stores it with "+" added, as a
// widget that keeps the data it was given writes it back.
const TWIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p>text: <span id="text">none</span></p>
<button id="add" type="button">Add</button>
<script>
  var current = null;
  board.onData(function (data) {
    current = data;
    document.getElementById('text').textContent = data && data.text != null ? String(data.text) : 'none';
  });
  document.getElementById('add').addEventListener('click', function () {
    board.setData({ text: (current && current.text ? current.text : '') + '+' });
  });
</script>
</body></html>`;

const manifest = (title: string) => JSON.stringify({ version: 1, title, size: { w: 4, h: 2 } });

async function storedText(page: Page, widget: string): Promise<unknown> {
  const res = await page.request.get(`/api/data/${widget}`);
  return ((await res.json()) as { data: { text?: string } | null }).data?.text;
}

test('in an open folder, two widgets with one document each have their own frame, address, data and writes', async ({ world }) => {
  const { page, runner } = await world.user('twins', {
    files: () => ({
      'board.json': JSON.stringify({
        version: 1,
        title: 'Twins',
        pinned: [{ folder: 'twins', groupTitle: 'Twins', x: 0, y: 0, w: 6, h: 3, subTiles: [{ widget: 'twin-a', x: 0, y: 0, w: 6, h: 3 }, { widget: 'twin-b', x: 6, y: 0, w: 6, h: 3 }] }],
      }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/twin-a/index.html': TWIN_HTML,
      'widgets/twin-a/widget.json': manifest('Twin A'),
      'widgets/twin-b/index.html': TWIN_HTML,
      'widgets/twin-b/widget.json': manifest('Twin B'),
    }),
  });
  await runner.connect();
  await runner.putData('twin-a', { text: 'A' });
  await runner.putData('twin-b', { text: 'B' });
  await page.goto('/folder/twins');
  const tileA = page.locator('.tile[data-widget="twin-a"]');
  const tileB = page.locator('.tile[data-widget="twin-b"]');
  const frameA = page.frameLocator('.tile[data-widget="twin-a"] iframe');
  const frameB = page.frameLocator('.tile[data-widget="twin-b"] iframe');
  await expect(frameA.locator('#text')).toHaveText('A');
  await expect(frameB.locator('#text')).toHaveText('B');
  const srcA = await tileA.locator('iframe').getAttribute('src');
  const srcB = await tileB.locator('iframe').getAttribute('src');
  expect(srcA).toContain('/twin-a/');
  expect(srcB).toContain('/twin-b/');

  // A click in Twin B writes twin-b's data, from twin-b's own; Twin A keeps its own.
  await frameB.locator('#add').click();
  await expect.poll(() => storedText(page, 'twin-b')).toBe('B+');
  await expect(frameB.locator('#text')).toHaveText('B+');
  expect(await storedText(page, 'twin-a')).toBe('A');
  await expect(frameA.locator('#text')).toHaveText('A');
});

test('arranging the page that follows a board with a folder: tiles of their own, where the folder is, and the edit goes through', async ({ world, server }) => {
  const { page, runner } = await world.user('pagefolder', {
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { title: string; pinned: PinnedEntry[] };
      // The folder holds Echo and Version; Weather and Linker stay where they are.
      board.pinned = [
        { folder: 'plan', groupTitle: 'Plan', x: 0, y: 0, w: 4, h: 2, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] },
        ...board.pinned.filter((e) => e.widget === 'weather' || e.widget === 'linker'),
      ];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  const put = async (path: string, data: unknown) => {
    const res = await page.request.fetch(`${server.url}${path}`, { method: 'PUT', headers: { origin: server.url, 'content-type': 'application/json' }, data: JSON.stringify(data) });
    expect(res.status()).toBe(200);
  };
  await put('/api/me/page', { enabled: true });
  for (const widget of ['echo', 'version']) await put(`/api/shares/${widget}`, { lists: [], instance: false, page: true });
  await page.goto('/?arrange=page');
  await expect(page.getByRole('region', { name: 'Arranging the page' })).toBeVisible();
  // The page's tiles: Echo, then Version right after it, each a tile of its own; no folder.
  await expect(page.locator('.arrange-layer')).toHaveCount(2);
  await expect(page.locator('.cell[data-folder]')).toHaveCount(0);
  const version = page.locator('.arrange-layer[data-widget="version"]');
  await version.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'Done' }).click();
  const edit = await runner.waitForTrigger('board-edit', (t) => t.page !== undefined);
  expect(edit.page?.pinned).toEqual([
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 1, y: 2, w: 4, h: 2 },
  ]);
  await expect.poll(() => runner.head?.message).toBe('Rearrange the page');
  await expect(page.locator('.edit-notice')).toHaveCount(0);
});

test("arranging in an open folder: its tiles have no gaps, and the folder keeps its key, name and cover", async ({ world }) => {
  const { page, runner } = await world.user('gapfolder', {
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { title: string; pinned: PinnedEntry[] };
      // Version, below a gap in the folder; Weather at its top.
      board.pinned = [
        { folder: 'plan', groupTitle: 'Plan', cover: 'version', x: 0, y: 0, w: 4, h: 2, subTiles: [{ widget: 'version', x: 0, y: 3, w: 4, h: 2 }, { widget: 'weather', x: 4, y: 0, w: 4, h: 2 }] },
        ...board.pinned.filter((e) => e.widget === 'linker' || e.widget === 'echo').map((e) => (e.widget === 'echo' ? { ...e, x: 4 } : e)),
      ];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  await page.goto('/');
  await page.locator('.cell[data-folder="plan"]').getByRole('button', { name: 'Open Plan', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await expect(page.locator('.board-title')).toHaveText('Plan');
  await chooseInMenu(page, 'Arrange');
  await expect(page.locator('.arrange-bar')).toContainText('Arranging the folder “Plan”');
  // Only the folder's tiles are arranged here.
  await expect(page.locator('.arrange-layer')).toHaveCount(2);
  const version = page.locator('.arrange-layer[data-widget="version"]');
  expect(await version.evaluate((layer) => layer.closest<HTMLElement>('.cell')!.style.getPropertyValue('--y'))).toBe('1');
  await version.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.arrange-bar p[aria-live]')).toHaveText('Version: column 5, row 1, 4 wide and 2 high.');
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.subTiles?.some((s) => s.widget === 'version' && s.y === 0))));
  expect(edit.layout?.pinned.find((e) => e.folder === 'plan')).toEqual({
    folder: 'plan',
    groupTitle: 'Plan',
    cover: 'version',
    x: 0,
    y: 0,
    w: 4,
    h: 2,
    subTiles: [
      { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
      { widget: 'weather', x: 0, y: 0, w: 4, h: 2 },
    ],
  });
  expect(edit.layout?.pinned.find((e) => e.widget === 'linker')).toEqual({ widget: 'linker', x: 0, y: 2, w: 6, h: 2 });
  expect(edit.layout?.pinned.find((e) => e.widget === 'echo')).toEqual({ widget: 'echo', x: 4, y: 0, w: 4, h: 2 });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
});

test("while arranging, a tile dragged onto a folder's cover goes into it, another account's tile too, and the cover says it takes it; a folder dragged onto a folder is refused", async ({ world }) => {
  const alice = await world.user('intoalice-', { name: 'Alice' });
  await alice.runner.connect();
  await alice.page.goto('/');
  const shared = await alice.page.request.fetch('/api/shares/echo', {
    method: 'PUT',
    headers: { origin: new URL(alice.page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ lists: [], instance: 'view' }),
  });
  expect(shared.status()).toBe(200);
  const ref = `@${alice.handle}/echo`;
  const { page, runner } = await world.user('intobob-', {
    name: 'Bob',
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
      board.pinned = [
        { widget: ref, x: 0, y: 0, w: 4, h: 2 },
        { folder: 'plan', groupTitle: 'Plan', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'weather', x: 0, y: 0, w: 4, h: 2 }] },
        { folder: 'misc', groupTitle: 'Misc', x: 8, y: 0, w: 4, h: 3, subTiles: [{ widget: 'linker', x: 0, y: 0, w: 6, h: 2 }] },
        { widget: 'version', x: 0, y: 3, w: 4, h: 2 },
      ];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  await page.goto('/');
  await chooseInMenu(page, 'Arrange');
  const cell = (key: string) => page.locator(`.cell[data-folder="${key}"]`);
  const drag = async (from: string, to: string) => {
    const a = (await page.locator(`.arrange-layer${from}`).boundingBox())!;
    const b = (await cell(to).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  };

  // Another account's tile onto "Plan": the cover says it takes it, nothing makes room, and it goes in.
  await drag(`[data-widget="${ref}"]`, 'plan');
  await expect(cell('plan')).toHaveAttribute('data-drop', 'takes');
  await expect(page.locator('.arrange-over')).toHaveText('Into “Plan”');
  await expect(page.locator('.arrange-target')).toBeHidden();
  await page.mouse.up();
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.find((e) => e.folder === 'plan')?.subTiles?.some((s) => s.widget === ref)));
  expect(edit.layout?.pinned.find((e) => e.folder === 'plan')?.subTiles).toEqual([
    { widget: 'weather', x: 0, y: 0, w: 4, h: 2 },
    { widget: ref, x: 4, y: 0, w: 4, h: 2 },
  ]);
  expect(edit.layout?.pinned.some((e) => e.widget === ref)).toBe(false);
  await expect(cell('plan')).not.toHaveAttribute('data-drop');

  // A folder onto a folder: refused while it is over it, and said when it is let go; nothing is sent.
  const before = runner.received.length;
  await drag('[data-folder="misc"]', 'plan');
  await expect(cell('plan')).toHaveAttribute('data-drop', 'refuses');
  await expect(page.locator('.arrange-over')).toHaveText('You can’t put a folder inside another folder.');
  await page.mouse.up();
  await expect(page.locator('.arrange-bar p[aria-live], .board-page [aria-live]').filter({ hasText: 'You can’t put a folder inside another folder.' }).first()).toBeAttached();
  await page.waitForTimeout(800);
  expect(runner.received.slice(before).filter((t) => t.type === 'board-edit' && t.layout?.pinned.some((e) => e.folder === 'plan' && e.subTiles?.some((s) => s.widget === 'linker')))).toEqual([]);
  await page.getByRole('button', { name: 'Done' }).click();
});
