// Undo for what is in a tile, in the browser: the line under an answer that says what its run changed,
// with "Undo", then "Put back"; what the line says once the tile changed again, with the way to its
// history; "Contents" in that history, where one puts earlier contents back or deletes them, also
// without a workspace; "Undo that" said to the assistant; a tile somebody shares; German; and a phone.
// The suite's stand-in plays the agent. With SHOTS_DIR set, pictures, light and dark.

import path from 'node:path';
import type { Page } from '@playwright/test';
import type { AgentState, FakeRunner, FakeRunnerOptions, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { readHint, tapArea, tileMenuEntry } from '../support/menu.ts';
import { api, fitsWidth, openChat } from '../support/page.ts';
import { boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const SHOTS = process.env.SHOTS_DIR;

const LIST = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body{margin:0;padding:10px 14px;font:15px/1.6 var(--board-font);color:var(--board-fg)}ul{margin:0;padding-left:18px}</style></head>
<body><ul id="list"></ul><script>board.onData((data) => {
  document.getElementById('list').replaceChildren(...((data && data.items) || []).map((item) => Object.assign(document.createElement('li'), { textContent: item.text })));
});</script></body></html>`;
const files = (dataVersion = 1) => ({
  ...boardFiles(1),
  'widgets/echo/index.html': LIST,
  'widgets/echo/widget.json': JSON.stringify({ version: 1, title: 'Shopping list', size: { w: 4, h: 2 }, dataVersion }),
});
const items = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text })) });

/** The page alone, or its dialog on top of it, light and dark, sharp enough to look at. */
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

/** The stand-in agent: "set a, b" writes the list, "undo" asks for the undo, and it says what came of it. */
async function answer(run: Trigger & { run: string }, r: FakeRunner): Promise<void> {
  const words = (run.prompt ?? '').split('\n').at(-1) ?? '';
  const [, at, list] = /set (\S+) to (.*)$/.exec(words) ?? [];
  let text = 'Done.';
  if (at !== undefined && list !== undefined) {
    const ref = /^@([^/]+)\/(.+)$/.exec(at);
    const res = await r.asAgent(run, 'PUT', ref ? `/api/shared/${ref[1]}/${ref[2]}/data` : `/api/data/${at}`, items(...list.split(', ')));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    text = 'I changed your list.';
  } else if (words.includes('undo that')) {
    const res = await r.asAgent(run, 'POST', `/api/workspace/runs/${run.run}/undo`, { widget: 'echo' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    text = 'It is as it was before.';
  }
  await r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: null }]);
}

async function person(world: World, prefix: string, options: FakeRunnerOptions & { name?: string; viewport?: { width: number; height: number }; touch?: boolean } = {}) {
  const user = await world.user(prefix, { viewport: { width: 1440, height: 1000 }, onRun: answer, ...options, files: () => files() });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  const call = (method: string, at: string, data?: unknown) => api(page, runner.hubUrl, method, at, data);
  expect((await call('PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
  const put = async (...names: string[]) => expect((await call('PUT', '/api/data/echo', items(...names))).status).toBe(200);
  await put('Flour', 'Eggs');
  const list = frame(page, 'echo').locator('#list li');
  const say = async (text: string, label = 'Message to the assistant') => {
    const input = page.getByRole('textbox', { name: label });
    await input.fill(text);
    await input.press('Enter');
  };
  return { ...user, call, put, list, say };
}

test('an answer says what it changed in a tile, and undoes it; once the tile changed again it leads to its history', async ({ world }) => {
  const { page, put, list, say } = await person(world, 'undo');
  await page.goto('/');
  const chat = await openChat(page);
  await page.getByRole('tab', { name: 'Assistant' }).click();
  await say('Please set echo to Eggs, Milk, Bread');
  const lines = chat.getByTestId('contents-changed');
  const line = lines.last();
  await expect(line).toContainText('Shopping list: added Milk and Bread, removed Flour');
  await expect(list).toHaveText(['Eggs', 'Milk', 'Bread']);
  const undo = line.getByRole('button', { name: 'Undo: Shopping list' });
  await shot(page, 'answer');
  // With the keyboard, and the focus is not lost with the button.
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(line.getByRole('status')).toHaveText('Put back');
  await expect(undo).toHaveCount(0);
  await expect(list).toHaveText(['Flour', 'Eggs']);
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  await shot(page, 'answer-put-back');
  // It says so after a reload too.
  await page.reload();
  await openChat(page);
  await expect(line).toContainText('Put back');
  await expect(line.getByRole('button')).toHaveCount(0);

  // Undone in words, as on a phone where no button is; that answer can be undone too.
  await say('Please set echo to Tea');
  await expect(lines).toHaveCount(2);
  await say('Please undo that');
  await expect(lines).toHaveCount(3);
  await expect(line).toContainText('Shopping list: added Flour and Eggs, removed Tea');
  await expect(list).toHaveText(['Flour', 'Eggs']);

  // The person changed it since: nothing is taken from them, and the history is one press away.
  await put('Flour', 'Eggs', 'Salt');
  await line.getByRole('button', { name: 'Undo: Shopping list' }).click();
  await expect(line.getByRole('status')).toHaveText('Changed again since then. Look in its history.');
  await expect(list).toHaveText(['Flour', 'Eggs', 'Salt']);
  await shot(page, 'answer-changed-since');
  await line.getByRole('button', { name: 'History' }).click();
  const dialog = page.getByRole('dialog', { name: 'History of “Shopping list”' });
  const contents = dialog.getByRole('region', { name: 'Contents' });
  await expect(contents.locator('.commit-message')).toHaveText([
    'Added Salt',
    /^Back to what was there on /,
    'Added Tea, removed Flour and Eggs',
    /^Back to what was there on /,
    'Added Milk and Bread, removed Flour',
  ]);
  await expect(contents.locator('.commit-meta')).toContainText(['you', 'your assistant', 'your assistant', 'you', 'your assistant']);
  await contents.getByRole('button', { name: 'Show 1 more' }).click();
  await expect(contents.locator('.commit')).toHaveCount(6);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(line.getByRole('button', { name: 'History' })).toBeFocused();
});

test('Contents in a tile’s history puts back and deletes, without a workspace, and asks where it must', async ({ world }) => {
  const { page, put, list, runner, call } = await person(world, 'undoh');
  await put('Flour', 'Eggs', 'Milk');
  // Another person's change would be one of its own; the same person's within minutes are one.
  await runner.putData('echo', items('Milk'));
  await runner.disconnect();
  await page.goto('/');
  await expect(list).toHaveText(['Milk']);
  await (await tileMenuEntry(page.locator(pinned('echo')), 'History')).click();
  const dialog = page.getByRole('dialog', { name: 'History of “Shopping list”' });
  const contents = dialog.getByRole('region', { name: 'Contents' });
  // What was there first, and then how it is built, which waits for the workspace.
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['Contents', 'How it is built']);
  await expect(contents.locator('.commit')).toHaveCount(2);
  await expect(contents.locator('[data-current]')).toContainText('Removed Flour and Eggs');
  await expect(contents.locator('[data-current]')).toContainText('its script');
  expect(await readHint(contents, 'Contents')).toBe(
    'What was in this tile before. Putting something back is a change of its own, which you can undo here too.\n\nKept for 30 days, at most 20 changes. What is in your workspace’s database is not part of this.',
  );
  await shot(page, 'history');
  const back = contents.getByRole('button', { name: /^Put this back: / });
  await back.focus();
  await page.keyboard.press('Enter');
  await expect(contents.getByRole('status')).toHaveText(/^Put back what was there on /);
  await expect(contents.locator('.commit')).toHaveCount(3);
  await expect(list).toHaveText(['Flour', 'Eggs', 'Milk']);
  await expect(back.last()).toBeFocused();

  // Written for an older form of the tile: a second yes, and Cancel gives the focus back.
  await runner.connect();
  await runner.commit('Read the list in another form', files(2));
  await expect.poll(async () => (await call('GET', '/api/widgets/echo/contents')).body.dataVersion).toBe(2);
  await page.keyboard.press('Escape');
  await (await tileMenuEntry(page.locator(pinned('echo')), 'History')).click();
  await back.first().click();
  const question = contents.getByRole('group', { name: 'Put this back' });
  await expect(question).toContainText('What was there before has another form than the tile reads now. It may not show it correctly.');
  await shot(page, 'history-other-form');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(back.first()).toBeFocused();
  await back.first().click();
  await question.getByRole('button', { name: 'Put it back all the same' }).click();
  await expect(list).toHaveText(['Milk']);

  // Deleting asks first, on the answer that deletes nothing.
  await contents.getByRole('button', { name: 'Delete earlier contents' }).click();
  const sure = contents.getByRole('group', { name: 'Delete earlier contents' });
  await expect(sure).toContainText('What is in the tile now stays. This cannot be undone.');
  await expect(sure.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shot(page, 'history-delete');
  await sure.getByRole('button', { name: 'Delete earlier contents' }).click();
  await expect(contents.getByRole('status')).toHaveText('The earlier contents are deleted.');
  await expect(contents.locator('.commit')).toHaveCount(0);
  await expect(contents).toContainText('Nothing earlier is kept.');
  await expect(list).toHaveText(['Milk']);
  expect((await call('GET', '/api/widgets/echo/contents')).body.earlier).toEqual([]);
});

test('a tile somebody shares: the person undoes what their own assistant did there, and finds no history of it', async ({ world }) => {
  const ada = await person(world, 'undoa', { name: 'Ada Example' });
  const ben = await person(world, 'undob', { name: 'Ben Example' });
  const list = (await ada.call('POST', '/api/lists', { name: 'Family' })).body.id as string;
  expect((await ada.call('PUT', `/api/lists/${list}/members/${ben.handle}`)).status).toBe(200);
  expect((await ada.call('PUT', '/api/shares/echo', { lists: [{ id: list, access: 'edit' }], instance: false })).status).toBe(200);
  await ben.page.goto('/');
  const chat = await openChat(ben.page);
  await ben.page.getByRole('tab', { name: 'Assistant' }).click();
  const ref = `@${ada.handle}/echo`;
  await ben.say(`Please set ${ref} to Eggs`);
  const line = chat.getByTestId('contents-changed').last();
  await expect(line).toContainText('removed Flour');
  await line.getByRole('button', { name: /^Undo: / }).click();
  await expect(line.getByRole('status')).toHaveText('Put back');
  await ben.say(`Please set ${ref} to Rice`);
  await expect(line).toContainText('added Rice');
  await ada.put('Beans');
  await line.getByRole('button', { name: /^Undo: / }).click();
  await expect(line.getByRole('status')).toHaveText('Changed again since then, so it can no longer be undone here.');
  await expect(line.getByRole('button')).toHaveCount(0);
});

test('on a phone, in German: the line and the history fit, and their buttons take a finger', async ({ world }) => {
  const { page, call, say, list } = await person(world, 'undop', { viewport: { width: 390, height: 844 }, touch: true });
  expect((await call('PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat' }).tap();
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await page.getByRole('tab', { name: G('Assistant') }).tap();
  await say('Please set echo to Eggs, Milk', G('Message to the assistant'));
  const line = chat.getByTestId('contents-changed').last();
  await expect(line).toContainText('Shopping list: Milk hinzugefügt, Flour entfernt');
  await shot(page, 'answer-de');
  const undo = line.getByRole('button');
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await fitsWidth(page);
  await undo.tap();
  await expect(line.getByRole('status')).toHaveText('Zurückgeholt');
  // An open chat comes back with a reload, over the whole screen here: the way to the tiles first.
  await page.reload();
  await page.getByRole('button', { name: G('Back to the board'), exact: true }).tap();
  await expect(chat).toHaveCount(0);
  await expect(list).toHaveText(['Flour', 'Eggs']);
  await (await tileMenuEntry(page.locator(pinned('echo')), G('History'))).tap();
  const contents = page.getByRole('dialog').getByRole('region', { name: 'Inhalt' });
  await expect(contents.locator('.commit')).toHaveCount(3);
  await expect(contents.locator('.commit-message').nth(1)).toHaveText('Milk hinzugefügt, Flour entfernt');
  await expect(contents.locator('.commit-meta').nth(1)).toContainText('dein Assistent');
  await shot(page, 'history-de');
  // Once its opening has ended: a dialog opens from scale(0.99) (styles.css, dialog-in), so a button
  // measured before that is a fraction smaller than it is.
  await page.getByRole('dialog').evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)).map((a) => a.finished)),
  );
  for (const button of await contents.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect((await tapArea(button)).height, await button.innerText()).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(390.5);
  }
  await fitsWidth(page);
});
