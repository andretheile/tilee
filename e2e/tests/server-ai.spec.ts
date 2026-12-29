// The AI that a server has of its own, on the page: a new person chooses it at the first visit and signs in nowhere; the
// settings show it beside the AIs that a person connects, without what belongs to a sign-in; an administrator says
// whether everyone may use it, or whom, and connects a computer at home that has it. The fake runner plays the workspace,
// and a few lines here that computer; the hub's own tests hold what a run may ask of the model and how the computer answers
// (crates/model, crates/chat, crates/ai).

import type { Browser } from '@playwright/test';
import { firstStepsKey } from '../../shell/src/entry/first-visit/marks.ts';
import type { AgentState } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { openAgents, openSetting } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { boardFiles, createAccount, expect, serverWorld, test as base, type World } from '../support/server.ts';

const MODEL = 'qwen3.5:32b';

/** OpenCode for the server's model, as a runner reports it: there, and nobody signs in to it. */
const SERVER_AI: AgentState = { installed: true, version: '1.19.6', signedIn: true, method: null, expiresAt: null, detail: '' };
const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A server with a model, on which nothing has to answer: no test here goes so far. */
const test = base.extend<{ world: World }, { server: ServerHub }>({
  server: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const { hub, stop } = await startServerHub({ ADMINS: 'chief', MODEL_URL: 'http://127.0.0.1:9', MODEL_NAME: MODEL });
      await createAccount(hub, 'chief', 'Chief Admin');
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
  world: async ({ browser, server }: { browser: Browser; server: ServerHub }, use, testInfo) => serverWorld(browser, server, use, testInfo),
});

test('a new person chooses the AI of the server, signs in nowhere, and writes to it', async ({ server, world }) => {
  await createAccount(server, 'nora', 'Nora Example', { firstVisit: true });
  const page = await world.page('nora', { width: 390, height: 844 });
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await page.evaluate((key) => window.localStorage.setItem(key, 'hidden'), firstStepsKey('nora'));

  const choices = page.getByRole('radiogroup', { name: 'Which AI do you use?' });
  await expect(choices.locator('.choice-name')).toHaveText(['Claude', 'ChatGPT', 'GitHub Copilot', 'Google AI', 'Grok', 'Server AI']);
  await expect(choices).toContainText(`${MODEL}, an open model of this server. It needs no subscription and no sign-in.`);
  await fitsWidth(page);

  // Whoever has none of them is led back to it.
  await page.getByRole('button', { name: "I don't have any of these" }).click();
  await expect(page.getByText('Server AI needs no subscription: go back to choose it.')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();

  // The workspace is not there yet: the page waits for it, also after a reload, and asks for nothing.
  await choices.getByText('Server AI', { exact: true }).click();
  await page.getByRole('button', { name: 'Use Server AI' }).click();
  await expect(page.getByRole('heading', { name: 'Server AI is almost ready' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Server AI is almost ready' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose another' }).click();
  await expect(choices.getByRole('radio', { name: /^Server AI/ })).toBeChecked();
  await page.getByRole('button', { name: 'Use Server AI' }).click();

  const runner = world.runner('nora');
  await runner.connect();
  await runner.commit('Initial board', boardFiles(1));
  await runner.reportAgents({ server: SERVER_AI });
  await expect(page.getByRole('heading', { name: 'Server AI is connected' })).toBeVisible();
  await page.getByRole('button', { name: 'Go to my board' }).click();
  await expect(page).toHaveURL(`${server.url}/`);

  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const chat = page.getByRole('complementary', { name: 'Chat' });
  const input = chat.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A list of things to do');
  await input.press('Enter');
  const run = await runner.waitForTrigger('agent-run');
  expect(run).toMatchObject({ agent: 'server', servedModel: { name: MODEL } });
  expect(runner.received.filter((trigger) => trigger.type === 'login-start')).toEqual([]);
});

test('the settings show it beside the AIs that a person connects, without what belongs to a sign-in', async ({ world }) => {
  const { runner, page } = await world.user('ada', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportSecrets();
  await runner.reportAgents({ claude: CLAUDE, server: SERVER_AI });
  await page.goto('/');
  const agents = await openAgents(page);
  const [claude, own] = [agents.locator('[data-agent="claude"]'), agents.locator('[data-agent="server"]')];
  await expect(own).toContainText(`${MODEL}, an open model of this server`);
  await expect(own).toContainText('Ready, without a sign-in');
  await expect(own.getByRole('button')).toHaveText(['Pause']);
  await expect(own.getByLabel(/stays signed in/)).toHaveCount(0);
  await expect(claude.getByRole('button', { name: 'Sign out now' })).toBeVisible();
  // The person's own answers, until they choose the other one.
  await expect(claude.getByRole('radio', { name: 'Chat' })).toBeChecked();
  await own.getByRole('radio', { name: 'Chat' }).click();
  await expect(own.getByRole('radio', { name: 'Chat' })).toBeChecked();

  // There is no login that it could be kept from, and no other model to choose.
  await agents.getByTestId('agents-details').locator('summary').click();
  await expect(agents.locator('[data-checks-agent="claude"]').getByTestId('separation')).toBeVisible();
  await expect(agents.locator('[data-checks-agent="server"]').getByTestId('separation')).toHaveCount(0);
  await agents.getByRole('button', { name: 'Model and thinking level' }).click();
  await expect(page.getByTestId('server-model')).toHaveText(`Server AI has one model, ${MODEL}. Whoever runs this server chose it.`);
  await page.getByRole('combobox', { name: 'For', exact: true }).selectOption('claude');
  await expect(page.getByRole('list', { name: 'Models of Claude' })).toBeVisible();
});

test('an administrator lets everyone use it, or only the accounts that they choose', async ({ world }) => {
  const people = await Promise.all(['ben', 'cleo'].map((prefix) => world.user(prefix)));
  for (const { runner, page } of people) {
    await runner.connect();
    await runner.reportAgents({ server: SERVER_AI });
    await page.goto('/');
    await expect((await openAgents(page)).locator('[data-agent="server"]')).toBeVisible();
  }
  const [ben, cleo] = people.map(({ page }) => page.locator('[data-agent="server"]')) as [ReturnType<typeof people[0]['page']['locator']>, ReturnType<typeof people[0]['page']['locator']>];

  const admin = await world.page('chief');
  await admin.goto('/');
  await openSetting(admin, 'Accounts', { exact: true });
  const everyone = admin.getByRole('switch', { name: `Everyone here may use ${MODEL}` });
  const row = admin.locator(`[data-handle="${people[0]!.handle}"]`);
  await expect(everyone).toBeChecked();
  await row.locator('.account-details > summary').click();
  const given = admin.getByRole('switch', { name: `Server AI for @${people[0]!.handle}` });
  await expect(given).toHaveCount(0);

  // Switched off, it is gone for all of them at once, and given to one it is there again for that one.
  await everyone.click();
  await expect(everyone).not.toBeChecked();
  await expect(ben).toHaveCount(0);
  await expect(cleo).toHaveCount(0);
  await given.click();
  await expect(given).toBeChecked();
  await expect(ben).toBeVisible();
  await expect(cleo).toHaveCount(0);

  await everyone.click();
  await expect(cleo).toBeVisible();
});

/** What `tilee-ai` does on a computer at home, as far as the page sees it: it comes with a code and then says what it does. */
async function computer(server: ServerHub, code: string, name: string) {
  const asks = async (path: string, body: object, token = '', signal?: AbortSignal) => {
    const answer = await fetch(`${server.url}/api/model/computer${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ ...body, speaks: 1 }),
      signal,
    });
    return { status: answer.status, body: (await answer.json()) as { token: string } };
  };
  const came = await asks('', { secret: code.split('/computer/')[1], name });
  expect(came.status).toBe(200);
  let line = new AbortController();
  return {
    /** Holds a line that says this until it says something else. */
    does(does: object) {
      line.abort();
      line = new AbortController();
      const { signal } = line;
      void (async () => {
        while (!signal.aborted) if ((await asks('/line', { does, answers: [] }, came.body.token, signal)).status !== 200) return;
      })().catch(() => undefined);
    },
    /** What the server says to it now. */
    line: () => asks('/line', { does: { is: 'starting', model: MODEL }, answers: [] }, came.body.token),
    off: () => line.abort(),
  };
}

test('an administrator connects a computer at home that has the AI, and sees how far it is', async ({ browser }, testInfo) => {
  const { hub: server, stop } = await startServerHub({ ADMINS: 'chief' });
  try {
    await createAccount(server, 'chief', 'Chief Admin');
    await serverWorld(
      browser,
      server,
      async (world) => {
        const page = await world.page('chief', { width: 390, height: 844 });
        await page.goto('/');
        await openSetting(page, 'Accounts', { exact: true });
        const own = page.getByTestId('server-model-for');
        await own.getByRole('button', { name: 'Connect a computer' }).click();
        const line = own.getByRole('textbox', { name: 'The line for that computer' });
        await own.getByText('Windows', { exact: true }).click();
        await expect(line).toHaveValue(/^cmd \/c ".* curl -fLo tilee-ai\.exe https:\/\/\S+\/tilee-ai-Windows-x86_64\.exe && \.\\tilee-ai\.exe http\S+\/computer\/[\w-]{43}"$/);
        await own.getByText('Mac or Linux').click();
        await expect(line).toHaveValue(/^cd && curl -fLo tilee-ai https:\/\/\S+\/tilee-ai-\$\(uname -s\)-\$\(uname -m\) && chmod \+x tilee-ai && \.\/tilee-ai http\S+\/computer\/[\w-]{43}$/);
        await fitsWidth(page);

        // The steps go as soon as somebody followed them, and what the computer does is there instead.
        const code = (await line.inputValue()).split(' ').at(-1)!;
        const home = await computer(server, code, 'Chief’s PC');
        await expect(line).toHaveCount(0);
        await expect(own.getByTestId('model-computer')).toContainText('Chief’s PC');
        await expect(own).toContainText('It has connected and gets ready.');
        home.does({ is: 'fetching', model: MODEL, percent: 42 });
        await expect(own).toContainText(`It fetches the model ${MODEL}: 42 %.`);
        await expect(own.getByRole('switch')).toHaveCount(0);

        // At first whoever connected it may use it, and nobody else.
        home.does({ is: 'serving', model: MODEL, context: 65_536 });
        await expect(own).toContainText(`It is there and answers with ${MODEL}.`);
        await expect(own.getByRole('switch', { name: `Everyone here may use ${MODEL}` })).not.toBeChecked();
        await page.locator('[data-handle="chief"] .account-details > summary').click();
        await expect(page.getByRole('switch', { name: 'Server AI for @chief' })).toBeChecked();
        await fitsWidth(page);

        home.off();
        await expect(own).toContainText('It is switched off, asleep or not connected.', { timeout: 30_000 });

        await own.getByRole('button', { name: 'Disconnect' }).click();
        await own.getByRole('alertdialog', { name: 'Disconnect Chief’s PC?' }).getByRole('button', { name: 'Disconnect' }).click();
        await expect(own.getByRole('button', { name: 'Connect a computer' })).toBeVisible();
        await expect(own.getByRole('switch')).toHaveCount(0);
        expect((await home.line()).status).toBe(401);
      },
      testInfo,
    );
  } finally {
    await stop();
  }
});
