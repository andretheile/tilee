// The AI that a server has of its own, on the page: it is a new person's without a question and without a sign-in; the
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
/** OpenCode for a person's own keys, of which there is none yet. */
const OPENCODE: AgentState = { installed: true, version: '1.19.6', signedIn: false, method: null, expiresAt: null, detail: 'OpenCode has no key of a provider yet.', detailSaid: { code: 'agent.opencode.no_key' } };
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

/** Whose computer answers, wherever somebody meets the server's AI. */
const READS = 'Whoever runs this server provides the computer that answers, and could read what you write to it.';

test('a new person is asked nothing about an AI: the one of the server is theirs, and they write to it', async ({ server, world }, testInfo) => {
  await createAccount(server, 'nora', 'Nora Example', { firstVisit: true });
  const page = await world.page('nora', { width: 390, height: 844 });
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await page.evaluate((key) => window.localStorage.setItem(key, 'hidden'), firstStepsKey('nora'));

  // The workspace is not there yet: the page waits for it, also after a reload, and asks for nothing.
  await expect(page.getByRole('heading', { name: 'Server AI is almost ready' })).toBeVisible();
  await expect(page.getByText(`It is ${MODEL}, an open model that needs no subscription and no sign-in.`)).toBeVisible();
  await expect(page.getByText(READS)).toBeVisible();
  await expect(page.getByText('You can connect another AI at any time, in Settings, Your AI.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await fitsWidth(page);
  await page.screenshot({ path: testInfo.outputPath('welcome-server-ai.png'), fullPage: true });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Server AI is almost ready' })).toBeVisible();

  const runner = world.runner('nora');
  await runner.connect();
  await runner.commit('Initial board', boardFiles(1));
  await runner.reportAgents({ server: SERVER_AI });
  await expect(page.getByRole('heading', { name: 'Server AI is ready' })).toBeVisible();
  await expect(page.getByText(READS)).toBeVisible();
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

test('who may not use it is asked, and connects OpenCode with the key of a provider', async ({ server, world }, testInfo) => {
  const admin = await world.page('chief');
  await admin.goto('/');
  await openSetting(admin, 'Accounts', { exact: true });
  const everyone = admin.getByRole('switch', { name: `Everyone here may use ${MODEL}` });
  await everyone.click();
  await expect(everyone).not.toBeChecked();

  await createAccount(server, 'omar', 'Omar Example', { firstVisit: true });
  const runner = world.runner('omar', {
    onLogin: ({ id }, itself) => itself.askForCode(id),
    onCode: async (line, { id }, itself) => {
      if (line !== 'mistral made-up-key-1234') return false;
      await itself.loginStep(id, { step: 'done', ok: true, message: 'Signed in to OpenCode.' });
      await itself.reportAgents({ opencode: { ...OPENCODE, signedIn: true, method: 'api-key' } });
      return true;
    },
  });
  await runner.connect();
  await runner.commit('Initial board', boardFiles(1));
  await runner.reportAgents({ opencode: OPENCODE });
  const page = await world.page('omar', { width: 390, height: 844 });
  await page.goto('/');
  const choices = page.getByRole('radiogroup', { name: 'Which AI do you use?' });
  // Only what is in the workspace, and never the server's.
  await expect(choices.locator('.choice-name')).toHaveText(['OpenCode']);
  await expect(choices).toContainText('With your own key from OpenRouter, Mistral or another provider.');
  await choices.getByText('OpenCode', { exact: true }).click();
  await page.getByRole('button', { name: 'Connect OpenCode' }).click();
  await expect(page.getByText('OpenCode works with a key that you make at a provider, such as OpenRouter.')).toBeVisible();
  await page.getByRole('button', { name: 'Start sign-in' }).click();

  const provider = page.getByRole('combobox', { name: 'Provider' });
  const key = page.getByRole('textbox', { name: 'Key' });
  await expect(provider).toHaveValue('openrouter');
  await expect(page.getByRole('link', { name: 'Make a key at openrouter.ai' })).toHaveAttribute('href', 'https://openrouter.ai/keys');
  await provider.selectOption('Another provider');
  await key.fill('made-up');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Its name at OpenCode' }).fill('deepseek');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
  await provider.selectOption('Mistral');
  await fitsWidth(page);
  await page.screenshot({ path: testInfo.outputPath('welcome-key.png'), fullPage: true });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(key).toHaveValue('');
  await key.fill(' made-up-key-1234 ');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'OpenCode is connected' })).toBeVisible();

  await everyone.click();
  await expect(everyone).toBeChecked();
});

test('OpenCode without a key stands in the settings from the start, with the same button as the others', async ({ world }) => {
  const { runner, page } = await world.user('ivy', { name: 'Ivy Example' });
  await runner.connect();
  await runner.reportAgents({ claude: CLAUDE, opencode: OPENCODE });
  await page.goto('/');
  const own = (await openAgents(page)).locator('[data-agent="opencode"]');
  await expect(own.locator('.agent-state')).toHaveText('Not signed in');
  await own.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('dialog', { name: 'Connect OpenCode' })).toBeVisible();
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
  await expect(own).toContainText(READS);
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
        // Who may use it can be said while it comes. At first it is whoever connected it, and nobody else.
        await expect(own.getByRole('switch', { name: `Everyone here may use ${MODEL}` })).not.toBeChecked();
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
