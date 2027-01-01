// The plain chat at /chat, a page of its own beside the board: a person talks there with the model of the server, in
// conversations that only they see. The answer comes word by word on each of their devices; the board leads there and the
// chat has nothing of the board. A new account learns of both at the first visit.

import type { Browser, Page } from '@playwright/test';
import { KEY, ModelStandIn } from '../api/support/model-stand-in.ts';
import { G } from '../support/german.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { menuEntry, openSetting } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { createAccount, expect, PASSWORD, serverWorld, signIn, test as base, type World } from '../support/server.ts';

const PHONE = { width: 390, height: 844 };

const test = base.extend<{ world: World; model: ModelStandIn }, { server: ServerHub; ownModel: ModelStandIn }>({
  ownModel: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const model = await ModelStandIn.start();
      await use(model);
      await model.close();
    },
    { scope: 'worker' },
  ],
  server: [
    async ({ ownModel }, use) => {
      const { hub, stop } = await startServerHub({ ADMINS: 'chief', ...ownModel.env });
      await createAccount(hub, 'chief', 'Chief Admin');
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
  // As it answers unless a test says otherwise.
  model: async ({ ownModel }, use) => {
    Object.assign(ownModel, { answers: (question: string) => `You said: ${question}`, title: 'A little talk', pauseMs: 0, isAway: false, cost: 0.25 });
    await use(ownModel);
  },
  world: async ({ browser, server }: { browser: Browser; server: ServerHub }, use, testInfo) => serverWorld(browser, server, use, testInfo),
});

const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const list = (page: Page) => page.getByRole('navigation', { name: 'Conversations' });
const answers = (page: Page) => page.locator('.talk-line[data-role="answer"]');

async function asks(page: Page, question: string): Promise<void> {
  await field(page).fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test('a person asks, sees the answer as it is written on each device, and finds the conversation again', async ({ world, server, model }) => {
  await createAccount(server, 'nora', 'Nora Example');
  const page = await world.page('nora');
  const boards: string[] = [];
  page.on('request', (request) => boards.push(new URL(request.url()).pathname));
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: 'Hello Nora, what is it about?' })).toBeVisible();
  await expect(page.getByText('it sees nothing of your board')).toBeVisible();
  await expect(page.getByText('Glimmer 30B answers')).toBeVisible();
  // There is one, and nothing to choose.
  await expect(page.getByRole('button', { name: /^Model:/ })).toHaveCount(0);

  Object.assign(model, { title: 'Paint for a door', pauseMs: 60, answers: () => `Take **chalk paint**. ${'It dries fast and hides a lot. '.repeat(6)}\n\n- Sand it first.\n- Then two coats.` });
  await asks(page, 'Which paint fits an old door?');
  await expect(page).toHaveURL(/\/chat\/[\w-]{8,40}$/);
  const writes = page.locator('[data-writes]');
  await expect(writes.locator('strong')).toHaveText('chalk paint');
  await expect(writes).not.toContainText('two coats');

  // A phone of theirs that comes meanwhile has what is there, and the rest as it is written.
  const phone = await world.page('nora', PHONE);
  await phone.goto(page.url());
  await expect(phone.locator('[data-writes]')).toContainText('Take chalk paint.');
  for (const one of [page, phone]) {
    await expect(answers(one).locator('li')).toHaveText(['Sand it first.', 'Then two coats.']);
    await expect(one.locator('[data-writes]')).toHaveCount(0);
    await expect(one.getByRole('heading', { level: 1 })).toHaveText('Paint for a door');
  }
  await fitsWidth(phone);

  // It is the first of the list, also after another one, and goes for good.
  model.pauseMs = 0;
  model.title = 'Baking a cake';
  await page.getByRole('button', { name: 'New conversation' }).first().click();
  await asks(page, 'How long does a cake bake?');
  await expect(answers(page)).toHaveText(/You said|Take/);
  await expect(list(page).getByRole('link', { name: 'Baking a cake' })).toBeVisible();
  await list(page).getByRole('link', { name: 'Paint for a door' }).click();
  await expect(page.getByText('Which paint fits an old door?')).toBeVisible();
  await list(page).getByRole('button', { name: 'More about “Paint for a door”' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Name of the conversation' }).fill('The old door');
  await page.keyboard.press('Enter');
  await expect(phone.getByRole('heading', { level: 1 })).toHaveText('The old door');
  await list(page).getByRole('button', { name: 'More about “The old door”' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('dialog', { name: 'Delete this conversation?' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(`${server.url}/chat`);
  await expect(list(page).getByRole('link')).toHaveText(['Baking a cake', 'To the board']);

  // The page asked the server for the chat and who is signed in, and for nothing of the board.
  expect([...new Set(boards.filter((path) => path.startsWith('/api/')).map((path) => path.split('/')[2]))].sort()).toEqual(['me', 'signin', 'talks']);
  // Nor does the model hear who asks.
  expect(JSON.stringify(model.asked)).not.toMatch(/nora/i);
});

test('an answer is stopped, asked for again, and asked for once more when the model was away', async ({ world, server, model }) => {
  await createAccount(server, 'otto', 'Otto Example');
  const page = await world.page('otto');
  await page.goto('/chat');
  Object.assign(model, { pauseMs: 100, answers: () => 'On and on. '.repeat(400) });
  await asks(page, 'Tell me everything');
  await expect(page.locator('[data-writes]')).toContainText('On and on.');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Stopped here.')).toBeVisible();

  Object.assign(model, { pauseMs: 0, answers: () => 'In short: yes.' });
  await page.getByRole('button', { name: 'Answer again' }).click();
  await expect(answers(page)).toHaveText(/^In short: yes\./);

  model.isAway = true;
  await asks(page, 'Still there?');
  const failed = page.getByRole('alert');
  await expect(failed).toBeVisible();
  model.isAway = false;
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(answers(page)).toHaveCount(2);
  await expect(failed).toHaveCount(0);
});

test('nobody opens the conversation of somebody else, and a link to it asks for a sign-in first', async ({ browser, world, server, model }) => {
  await Promise.all([createAccount(server, 'paul', 'Paul Example'), createAccount(server, 'quin', 'Quin Example')]);
  const pauls = await world.page('paul');
  await pauls.goto('/chat');
  await asks(pauls, 'A secret of mine');
  await expect(answers(pauls)).toHaveText(/You said: A secret of mine/);
  expect(model.asked.length).toBeGreaterThan(0);
  const link = pauls.url();

  const quins = await world.page('quin');
  await quins.goto(link);
  await expect(quins.getByText('There is no such conversation.')).toBeVisible();
  await expect(quins.getByText('A secret of mine')).toHaveCount(0);

  const context = await browser.newContext({ baseURL: server.url });
  const page = await context.newPage();
  await page.goto(link);
  await expect(page.getByText('to your chat')).toBeVisible();
  await page.getByLabel('Handle', { exact: true }).fill('paul');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(link);
  await expect(answers(page)).toHaveText(/You said: A secret of mine/);
  // Signed out there, the chat is where they are asked to sign in again.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('to your chat')).toBeVisible();
  await context.close();
});

test('a new account learns of both links, and the board leads to the chat while the account may use the model', async ({ world, server }) => {
  await createAccount(server, 'rosa', 'Rosa Example', { firstVisit: true });
  const phone = await world.page('rosa', PHONE);
  await phone.goto('/');
  const links = phone.getByTestId('two-links');
  await expect(links.locator('.two-links-address')).toHaveText([new URL(server.url).host, `${new URL(server.url).host}/chat`]);
  await fitsWidth(phone);
  const opened = phone.waitForEvent('popup');
  await links.getByRole('link').last().click();
  await expect((await opened).getByRole('heading', { name: 'Hello Rosa, what is it about?' })).toBeVisible();

  const { page } = await world.user('sina', { name: 'Sina Example' });
  await page.goto('/');
  await expect(await menuEntry(page, 'Plain chat')).toHaveAttribute('href', '/chat');
  await page.keyboard.press('Escape');

  // An administrator keeps the model to others: the way there goes from the open page, and the chat says why.
  const chief = await world.page('chief');
  await chief.goto('/');
  await openSetting(chief, 'Server AI', { exact: true });
  await chief.locator('[data-model="org/glimmer:30b"] summary').click();
  const who = chief.getByRole('radiogroup', { name: 'Who may use Glimmer 30B' });
  await who.getByText('People you choose').click();
  await expect(async () => {
    const entry = await menuEntry(page, 'Plain chat');
    await expect(entry).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: 'There is no AI for you here' })).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  await who.getByText('Everyone here').click();
  await expect(field(page)).toBeVisible();
});

test('who may use several models chooses one for each conversation, and goes on with another when the money for it is used up', async ({ browser, model }, testInfo) => {
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', ...model.env, ...model.paidEnv });
  try {
    await createAccount(hub, 'chief', 'Chief Admin');
    await serverWorld(
      browser,
      hub,
      async (world) => {
        const page = await world.page('chief', PHONE);
        await page.goto('/chat');
        await expect(field(page)).toBeVisible();
        const asks200 = async (method: string, path: string, data: object) => expect((await page.request.fetch(path, { method, data, headers: { origin: hub.url } })).status()).toBe(200);
        await asks200('POST', '/api/admin/models/paid', { model: 'acme/large-5', dollars: 1, key: KEY });
        // Whoever added it is one of those who may use it only once they say so.
        await expect(page.getByRole('button', { name: /^Model:/ })).toHaveCount(0);
        await asks200('PUT', '/api/admin/models/2/people/chief', {});

        const picker = page.getByRole('button', { name: /^Model:/ });
        await expect(picker).toHaveText('Glimmer 30B');
        await expect(page.getByText('Glimmer 30B answers, on a computer of whoever runs this server.')).toBeVisible();
        await picker.click();
        const [own, paid] = [page.getByRole('menuitemradio', { name: /^Glimmer 30B/ }), page.getByRole('menuitemradio', { name: /^Large 5/ })];
        await expect(own).toBeChecked();
        await expect(paid).toContainText('By Acme, through OpenRouter');
        await fitsWidth(page);
        await page.screenshot({ path: testInfo.outputPath('choose.png') });
        await paid.click();
        await expect(picker).toHaveText('Large 5');
        await expect(page.getByText('What you write goes to OpenRouter and to Acme.')).toBeVisible();

        model.cost = 0.999;
        await asks(page, 'How do I begin a speech?');
        await expect(answers(page)).toHaveText(/You said: How do I begin/);
        expect(model.asked.at(-1)).toMatchObject({ model: 'acme/large-5' });

        // The dollar for this month is used up: nobody else answers until they say so.
        const status = page.locator('.talk-composer').getByRole('status');
        await expect(status).toContainText(/^You have used up your \$1 for \w+\. Large 5 answers again from /);
        await fitsWidth(page);
        await page.screenshot({ path: testInfo.outputPath('used-up.png') });
        await status.getByRole('button', { name: 'Go on with Glimmer 30B' }).click();
        await expect(status).toHaveCount(0);
        await asks(page, 'And how does it end?');
        await expect(answers(page)).toHaveCount(2);
        await expect(answers(page).last()).toHaveText(/You said: And how does it end/);
        expect(model.asked.at(-1)).toMatchObject({ model: 'org/glimmer:30b' });

        // The conversation stays with that one, also where it is opened again.
        await page.reload();
        await expect(picker).toHaveText('Glimmer 30B');
        await picker.click();
        await expect(paid).toBeDisabled();
        await expect(paid).toContainText('Used up until');
      },
      testInfo,
    );
  } finally {
    await stop();
  }
});

test('it is an app of its own for a home screen, and speaks German', async ({ browser, server, model }) => {
  await createAccount(server, 'tim', 'Tim Beispiel');
  const context = await browser.newContext({ baseURL: server.url, locale: 'de-DE', viewport: PHONE, hasTouch: true });
  await signIn(context, server, 'tim');
  const page = await context.newPage();
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: G('Hello {name}, what is it about?', { name: 'Tim' }) })).toBeVisible();
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href)).json() as Promise<{ name: string; start_url: string; icons: { src: string }[] }>);
  expect(manifest).toMatchObject({ name: 'Tilee Chat', start_url: '/chat' });
  for (const { src } of manifest.icons) expect((await page.request.get(src)).headers()['content-type']).toBe('image/png');

  model.answers = () => 'Hallo!';
  await page.getByRole('textbox', { name: G('Message') }).fill('Hallo?');
  await page.getByRole('button', { name: G('Send'), exact: true }).click();
  await expect(answers(page)).toHaveText(/Hallo!/);
  await page.getByRole('button', { name: G('Conversations'), exact: true }).click();
  await expect(page.getByRole('navigation', { name: G('Conversations') }).getByRole('link', { name: 'A little talk' })).toBeVisible();
  await fitsWidth(page);
  await context.close();
});

test('whoever waits for the model sees how many people are before them, in the chat of the board too', async ({ world, server, model }, testInfo) => {
  await Promise.all([createAccount(server, 'uma', 'Uma Example'), createAccount(server, 'vera', 'Vera Example')]);
  const [umas, veras] = [await world.page('uma'), await world.page('vera', PHONE)];
  await Promise.all([umas.goto('/chat'), veras.goto('/chat')]);
  Object.assign(model, { pauseMs: 100, answers: (question: string) => (question === 'Count' ? 'One more. '.repeat(400) : `You said: ${question}`) });
  await asks(umas, 'Count');
  await expect(umas.locator('[data-writes]')).toContainText('One more.');
  await asks(veras, 'Am I next?');
  await expect(veras.locator('[data-writes]')).toHaveText('One moment, 1 person is before you.');

  // A build asks the model as well, as the agent in a workspace does.
  const { runner, page } = await world.user('will', { name: 'Will Example' });
  await runner.reportAgents({ server: { installed: true, version: '2.6.7', signedIn: true, method: null, expiresAt: null, detail: '' } });
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const chat = page.getByRole('complementary', { name: 'Chat' });
  await chat.getByRole('textbox', { name: 'Message to the builder' }).fill('A list of things to do');
  await page.keyboard.press('Enter');
  const run = await runner.waitForTrigger('agent-run');
  const builds = page.request.post('/api/model/v1/chat/completions', {
    headers: { authorization: `Bearer ${(run.servedModel as { key: string }).key}` },
    data: { model: 'org/glimmer:30b', stream: true, messages: [{ role: 'user', content: 'Build it' }] },
  });
  const live = chat.locator('.chat-working');
  await expect(live).toHaveText('One moment, 2 people are before you.');
  await fitsWidth(veras);
  await veras.screenshot({ path: testInfo.outputPath('waits-phone.png') });
  await page.screenshot({ path: testInfo.outputPath('waits-board.png') });
  // Also where the page is opened only now.
  await page.reload();
  await expect(live).toHaveText('One moment, 2 people are before you.');

  await umas.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(answers(veras)).toHaveText(/You said: Am I next/);
  await expect(live).toHaveText('Server AI is starting…');
  expect(await (await builds).text()).toContain('Build');
});
