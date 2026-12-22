// The chats of tiles, end to end: under the assistant's tab a chip for the board's chat and one per
// tile chat; a tile chat is opened from the list of the board's tiles, has its own history, shows
// that it works and that something new came while another chat was shown; it is removed only after
// one question, and opened again it starts afresh.

import type { AgentState, FakeRunner, PinnedEntry, Trigger } from '../support/fake-runner.ts';
import { accountMenu } from '../support/menu.ts';
import { boardFiles, expect, test } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

test('a tile chat: opened from the list, its own history, marks while another chat shows, removed after one question, fresh when opened again', async ({ world }) => {
  const prompts: string[] = [];
  let hold: { wait: Promise<void>; open: () => void } | null = null;
  const { page, runner } = await world.user('tilechat', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      prompts.push(run.prompt ?? '');
      if (hold) await hold.wait;
      const text = `Answer ${prompts.length}`;
      await r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const active = await page.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  });
  expect(active.status()).toBe(200);

  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  const boardChip = chips.getByRole('button', { name: 'Board' });
  await expect(boardChip).toHaveAttribute('aria-pressed', 'true');
  // The heading says whose chat it is.
  const heading = panel.getByRole('heading', { level: 2 });
  await expect(heading).toHaveText('Board');

  // The board's assistant first, so that its history is there to tell apart.
  await page.getByLabel('Message to the assistant').fill('Plan my day');
  await page.getByLabel('Message to the assistant').press('Enter');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 1/);

  // Opening the chat of a tile: the list holds the board's tiles by their titles.
  const add = chips.getByRole('combobox', { name: 'Open a chat for one tile' });
  await expect(add.locator('option')).toHaveText(['+ Tile chat…', 'Echo', 'Version', 'Weather', 'Linker']);
  await add.selectOption({ label: 'Weather' });
  const weatherChip = chips.getByRole('button', { name: 'Weather' });
  await expect(weatherChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Ask about Weather').first()).toBeVisible();
  await expect(heading).toHaveText('Weather');
  await expect(panel.getByText('This chat has its own history and its own notes, and keeps to this tile;')).toBeVisible();
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  await expect(add.locator('option')).toHaveText(['+ Tile chat…', 'Echo', 'Version', 'Linker']);

  // Its own history; its run names the tile.
  hold = gate();
  const input = page.getByLabel('Message in the chat of Weather');
  await input.fill('Will it rain?');
  await input.press('Enter');
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveText(/Will it rain\?/);
  await expect.poll(() => prompts.length).toBe(2);
  expect(prompts[1]).toContain('named "Weather"');
  expect(prompts[1]).toContain('Will it rain?');

  // While it works, its chip says so from the board's chat; its answer leaves a dot there.
  await boardChip.click();
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveText(/Plan my day/);
  await expect(weatherChip.getByLabel('working')).toBeVisible();
  hold.open();
  hold = null;
  await expect(weatherChip.getByLabel('working')).toHaveCount(0);
  await expect(weatherChip.getByLabel('new')).toBeVisible();
  await weatherChip.click();
  await expect(weatherChip.getByLabel('new')).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 2/);

  // Removing is in the menu beside the chips, not a row of its own; it asks first, and says that the
  // notes stay, with the focus on Keep, and Keep keeps it and gives the focus back to the menu's button.
  await expect(panel.getByRole('button', { name: 'Remove this tile chat' })).toHaveCount(0);
  const more = panel.getByRole('button', { name: 'More for the chat of Weather' });
  await more.click();
  await expect(page.getByRole('menu', { name: 'More for the chat of Weather' }).getByRole('menuitem')).toHaveText(['Remove this tile chat']);
  await page.getByRole('menuitem', { name: 'Remove this tile chat' }).click();
  const question = panel.getByRole('group', { name: 'Remove this tile chat?' });
  await expect(question).toContainText('Remove the chat of Weather? Its messages here, its waiting and running answers and its agent session end. What it noted about you stays, and a new chat of this tile finds it.');
  await expect(question.getByRole('button', { name: 'Keep' })).toBeFocused();
  await question.getByRole('button', { name: 'Keep' }).click();
  await expect(question).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(weatherChip).toBeVisible();
  // The menu by the keyboard: Escape closes it and leaves the focus on its button.
  await more.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Remove this tile chat' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'More for the chat of Weather' })).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(panel).toBeVisible();
  await more.click();
  await page.getByRole('menuitem', { name: 'Remove this tile chat' }).click();
  await question.getByRole('button', { name: 'Remove' }).click();
  await expect(weatherChip).toHaveCount(0);
  await expect(boardChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveText(/Answer 1/);

  // Opened again, it starts afresh, and so it is after a reload.
  await add.selectOption({ label: 'Weather' });
  await expect(weatherChip).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Ask about Weather').first()).toBeVisible();
  await expect(panel.locator('.chat-msg')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect(chips.getByRole('button', { name: 'Weather' })).toBeVisible();
});

test('an opened tile\'s sheet has the dock, and its chat is the tile\'s own, started when it has none yet; at the limit the chat says so', async ({ world }) => {
  const { page, runner } = await world.user('fullchat', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  expect((await page.request.fetch('/api/chat/tiles', { method: 'POST', headers: { origin }, data: { widget: 'weather', title: 'Weather' } })).status()).toBeLessThan(300);

  // A tile with a chat of its own: the dock opens that chat.
  await page.goto('/widget/weather');
  const dock = page.getByRole('navigation', { name: 'Board controls' });
  await dock.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  await expect(chips.getByRole('button', { name: 'Weather' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Message in the chat of Weather')).toBeVisible();
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(panel).toHaveCount(0);
  await expect(dock.getByRole('button', { name: 'Chat' })).toBeFocused();

  // A tile without one: it is started, and it is the tile's again after the builder was shown last.
  await page.goto('/widget/version');
  await dock.getByRole('button', { name: 'Chat' }).click();
  await expect(chips.getByRole('button', { name: 'Version' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Message in the chat of Version')).toBeVisible();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Builder');
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await dock.getByRole('button', { name: 'Chat' }).click();
  await expect(panel.getByRole('tab', { name: 'Assistant' })).toHaveAttribute('aria-selected', 'true');
  await expect(chips.getByRole('button', { name: 'Version' })).toHaveAttribute('aria-pressed', 'true');
  // The way back to the board is the sheet's close button.
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Close / }).click();
  await expect(page).toHaveURL(/\/$/);

  // As many as there can be: the board's assistant opens, and the reason stands there.
  await page.route('**/api/chat/tiles', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: { code: 'too_many_tile_chats', message: 'at most 20' } } }) : route.fallback(),
  );
  await page.goto('/widget/echo');
  await dock.getByRole('button', { name: 'Chat' }).click();
  await expect(chips.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toContainText('You have as many tile chats as you can have. Remove one to start another.');
});

for (const size of [
  { width: 1440, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
] as const) {
  test(`at ${size.width}: the tile's menu and a folder's page open the chat about it, the one the list in the chat's head opens; a tile in a folder has none of its own`, async ({ world }) => {
    const { page, runner } = await world.user(`chatabout${size.width}`, {
      name: 'Ada Example',
      viewport: { width: size.width, height: size.height },
      touch: size.touch,
      files: () => {
        const files = boardFiles(1);
        const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
        board.pinned = [
          { widget: 'weather', x: 0, y: 0, w: 4, h: 2 },
          { folder: 'plan', groupTitle: 'Plan', cover: 'echo', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] },
        ];
        return { ...files, 'board.json': JSON.stringify(board) };
      },
    });
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    await page.goto('/');
    await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
    const origin = new URL(page.url()).origin;
    expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
    const press = (target: ReturnType<typeof page.getByRole>) => (size.touch ? target.tap() : target.click());
    const panel = page.getByRole('complementary', { name: 'Chat' });
    const chips = panel.getByRole('group', { name: 'Assistant chats' });
    // On a phone the way back names what lies under the chat: the board, or the folder.
    const close = () => press(size.touch ? panel.getByRole('button', { name: /^Back to / }) : page.getByRole('button', { name: 'Close the chat' }));
    const menuOf = async (widget: string, title: string) => {
      const tile = page.locator(`.zone-pinned .tile[data-widget="${widget}"]`);
      await tile.scrollIntoViewIfNeeded();
      if (!size.touch) await tile.hover();
      await press(tile.getByRole('button', { name: `More for ${title}`, exact: true }));
      const menu = page.getByRole('menu', { name: `More for ${title}` });
      await expect(menu).toBeVisible();
      return menu;
    };

    // A tile on the board: its menu opens its chat, made as the list makes it.
    await press((await menuOf('weather', 'Weather')).getByRole('menuitem', { name: 'Chat about Weather' }));
    await expect(chips.getByRole('button', { name: 'Weather' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Message in the chat of Weather')).toBeVisible();
    await close();
    await expect(panel).toHaveCount(0);
    // Asked for again, it is the same chat, not a second one.
    await press((await menuOf('weather', 'Weather')).getByRole('menuitem', { name: 'Chat about Weather' }));
    await expect(chips.getByRole('button', { name: 'Weather' })).toHaveCount(1);
    await expect(chips.getByRole('button', { name: 'Weather' })).toHaveAttribute('aria-pressed', 'true');
    await close();

    // A folder's cover: the folder's chat.
    await press((await menuOf('echo', 'Plan')).getByRole('menuitem', { name: 'Chat about Plan' }));
    await expect(chips.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Message in the chat of Plan')).toBeVisible();
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Plan');
    await expect(panel.getByText('This chat has its own history and its own notes, and keeps to this folder; the routines of its tiles answer here and read what you write back.')).toBeVisible();
    await close();

    // On the folder's page its tiles have none of their own; the page's menu has the folder's.
    await page.goto('/folder/plan');
    await expect((await menuOf('version', 'Version')).getByRole('menuitem', { name: /^Chat about/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const menu = await accountMenu(page);
    await press(menu.getByRole('menuitem', { name: 'Chat about Plan' }));
    await expect(chips.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.getByRole('button', { name: 'Plan' })).toHaveCount(1);
    await close();
    await expect(panel).toHaveCount(0);
  });
}

for (const language of ['en', 'de'] as const) {
  test(`${language}: on a phone 360 pixels wide a long name stays on one line beside the agent's, and the way back keeps only its arrow where its words would be the heading again`, async ({ world }) => {
    const long = 'Sparziele der Familie Kastanienallee';
    const { page, runner } = await world.user(`chathead${language}`, {
      name: 'Ada Example',
      viewport: { width: 360, height: 740 },
      touch: true,
      files: () => {
        const files = boardFiles(1);
        const manifest = JSON.parse(files['widgets/weather/widget.json']!) as object;
        return { ...files, 'widgets/weather/widget.json': JSON.stringify({ ...manifest, title: long }) };
      },
    });
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    await page.goto('/');
    const chatButton = page.getByRole('button', { name: 'Chat', exact: true });
    await chatButton.waitFor();
    const origin = new URL(page.url()).origin;
    expect((await page.request.fetch('/api/me', { method: 'PUT', headers: { origin }, data: { language } })).status()).toBe(200);
    expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const panel = page.getByRole('complementary', { name: 'Chat' });
    const heading = panel.getByRole('heading', { level: 2 });
    const back = panel.locator('.chat-back');
    /** Everything of the head in the screen, in one row, nothing over another, the ways on 44 pixels tall. */
    const headFits = async () => {
      // Once the panel has slid in: on its way, 44 pixels are measured as 43.999996 now and then.
      await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const head = await panel.locator('.chat-head').evaluate((el) =>
        [...el.querySelectorAll<HTMLElement>('.chat-back, .chat-title, .chat-agent, .chat-head-actions')].map((e) => {
          const { left, right, height } = e.getBoundingClientRect();
          return { left, right, height };
        }),
      );
      expect(head).toHaveLength(4);
      head.forEach((part, i) => {
        expect(part.left).toBeGreaterThanOrEqual(i ? head[i - 1]!.right : 0);
        expect(part.right).toBeLessThanOrEqual(360);
      });
      expect(head[0]!.height).toBeGreaterThanOrEqual(44);
      expect(head[0]!.right - head[0]!.left).toBeGreaterThanOrEqual(44);
      expect(head[1]!.height).toBeLessThan(40);
    };

    await chatButton.tap();
    await expect(heading).toHaveText('Board');
    await expect(back).toHaveText('');
    await expect(back).toHaveAccessibleName(language === 'de' ? 'Zurück zum Board' : 'Back to the board');
    await headFits();
    await panel.getByRole('tab', { name: 'Builder' }).tap();
    await expect(heading).toHaveText('Builder');
    await expect(back).toHaveText('Board');
    await headFits();
    await back.tap();

    // Over the opened tile: its chat has the tile's name, all of it for who listens or points.
    await page.goto('/widget/weather');
    await chatButton.tap();
    await expect(heading).toHaveText(long);
    await expect(heading).toHaveAttribute('title', long);
    await expect(back).toHaveText('');
    await expect(back).toHaveAccessibleName(new RegExp(long));
    await headFits();
    expect((await heading.boundingBox())!.width).toBeGreaterThan(60);
    // The builder over it: the way back has the tile's name.
    await panel.getByRole('tab', { name: 'Builder' }).tap();
    await expect(heading).toHaveText('Builder');
    await expect(back).toHaveText(long);
    await headFits();
    expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  });
}
