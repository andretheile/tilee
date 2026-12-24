// Agents, the guided sign-in and the chat end to end. The fake runner
// (support/fake-runner.ts) plays the workspace: it reports its agents, posts the steps of a
// sign-in, decrypts a pasted code with node:crypto, and streams runs.

import type { Page } from '@playwright/test';
import { ANTIGRAVITY_LINK, type AgentState, type FakeRunner, type Trigger } from '../support/fake-runner.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';
import { breakableStreams } from '../support/stream.ts';
import { noticeOf, openAgents, openNotices, openSetting } from '../support/menu.ts';

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '1.0.0',
  signedIn: false,
  method: null,
  expiresAt: null,
  detail: '',
  ...change,
});

const REPORT = {
  claude: agent({ version: '2.1.326' }),
  codex: agent({ version: '0.172.0' }),
  grok: agent({ installed: false, version: null, signedIn: null }),
};

/** A deferred step for a fake runner's script, released by the test. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/**
 * The sign-in dialog asks first how long the agent stays signed in; the
 * user's last choice is preselected. Starts the sign-in with it.
 */
async function startSignIn(page: Page, label: string) {
  const dialog = page.getByRole('dialog', { name: `Sign in to ${label}` });
  await expect(dialog.getByRole('radiogroup', { name: 'Stay signed in' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  return dialog;
}

/** A user with a runner that is online and has reported its agents. */
async function connected(world: World, prefix: string, options: Parameters<World['user']>[1] = {}, report: Record<string, AgentState> = REPORT) {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents(report);
  return user;
}

test('a device-code sign-in shows the host and the code, and opens the link without an opener', async ({ world }) => {
  const { runner, page } = await connected(world, 'dev', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'WXYZ-1234' });
    },
  });
  await page.context().route('https://auth.openai.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Device sign-in</title><p>enter the code</p>' }),
  );
  await page.goto('/');
  const agents = await openAgents(page);
  const codex = agents.locator('[data-agent="codex"]');
  await expect(codex).toContainText('Not signed in');
  await expect(agents.locator('[data-agent="grok"]')).toHaveCount(0);
  await expect(agents).toContainText('Not installed in your workspace: Grok Build.');
  await codex.getByRole('button', { name: 'Connect' }).click();

  const dialog = await startSignIn(page, 'Codex');
  await expect(dialog).toBeVisible();
  // The host is on screen before the link is opened, and the code to enter there.
  await expect(dialog.getByTestId('signin-host')).toHaveText('auth.openai.com');
  await expect(dialog.getByLabel('Code to enter')).toHaveText('WXYZ-1234');
  await expect(dialog.getByText('Nothing comes back through this page')).toBeVisible();
  await expect(dialog.getByLabel(/^Code from/)).toHaveCount(0);
  const link = dialog.getByRole('link', { name: 'Open auth.openai.com' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  const popup = page.context().waitForEvent('page');
  await link.click();
  const tab = await popup;
  await tab.waitForURL('https://auth.openai.com/codex/device');
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await tab.close();

  // The user enters the code on the vendor's site; the CLI notices and the runner reports.
  const start = await runner.waitForTrigger('login-start');
  expect(start).toMatchObject({ agent: 'codex', login: expect.stringMatching(/^lg_/) });
  await runner.loginStep(start.login!, { step: 'done', ok: true, message: 'Signed in to Codex.' });
  await runner.setAgent('codex', { signedIn: true, method: 'subscription' });
  await expect(dialog.getByText('Signed in to Codex', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  await expect(codex).toContainText('Signed in with a subscription');
  // The first agent signed in answers the chat.
  await expect(codex.getByRole('radio', { name: 'Chat' })).toBeChecked();
  expect(runner.codes).toEqual([]);
});

test('Grok Build signs in through a link on cursor.com without a code, and then answers the chat', async ({ world }) => {
  // The link's query is made up: the runner shows the link on cursor.com/api/auth/login the CLI prints.
  const link = `https://cursor.com/api/auth/login?redirect_uri=${encodeURIComponent('/loginDeepControl?challenge=made-up&uuid=made-up&mode=login&redirectTarget=cli')}&force_login=true`;
  const { runner, page } = await connected(
    world,
    'grk',
    {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'link', url: link, userCode: null });
      },
    },
    { claude: agent({ signedIn: false, method: null }), grok: agent({ version: '2.0.15', signedIn: false, method: null, internetLevels: ['off', 'search', 'open'] }) },
  );
  await page.goto('/');
  const agents = await openAgents(page);
  const grok = agents.locator('[data-agent="grok"]');
  await expect(grok).toContainText('Grok Build');
  await expect(grok).toContainText('Not signed in');
  await grok.getByRole('button', { name: 'Connect' }).click();
  const dialog = await startSignIn(page, 'Grok Build');
  await expect(dialog.getByTestId('signin-host')).toHaveText('cursor.com');
  await expect(dialog.getByRole('link', { name: 'Open cursor.com' })).toHaveAttribute('href', link);
  await expect(dialog.getByTestId('signin-open-note')).toHaveText("The sign-in page is on cursor.com and may say Cursor, as Grok Build's sign-in goes through it; choose your Grok account there.");
  // No code to enter, no field for one, and no sentence about a code.
  await expect(dialog.getByLabel('Code to enter')).toHaveCount(0);
  await expect(dialog.getByLabel(/^Code from/)).toHaveCount(0);
  await expect(dialog.getByTestId('signin-code-note')).toHaveCount(0);
  await expect(dialog).not.toContainText(/\bcode\b/i);
  await expect(dialog.getByRole('status')).toHaveText('Waiting for you to finish on cursor.com…');
  const start = await runner.waitForTrigger('login-start');
  expect(start).toMatchObject({ agent: 'grok' });
  await runner.loginStep(start.login!, { step: 'done', ok: true, message: 'Signed in to Grok Build.' });
  await runner.setAgent('grok', { signedIn: true, method: 'subscription' });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(grok).toContainText('Signed in with a subscription');
  await expect(grok.getByRole('radio', { name: 'Chat' })).toBeChecked();
  expect(runner.codes).toEqual([]);
});

test('a pasted-code sign-in: the page encrypts the code, and the runner decrypts what was typed', async ({ world, server }) => {
  let attempts = 0;
  const { runner, page } = await connected(world, 'pat', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
    // The "CLI" refuses the first code, as it would a mistyped one, and takes the second.
    onCode: async () => ++attempts > 1,
  });
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/agents\/logins\/[^/]+\/code$/.test(request.url())) sent.push(request.postData() ?? '');
  });
  await page.goto('/');
  const agents = await openAgents(page);
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();

  const dialog = await startSignIn(page, 'Claude Code');
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai');
  const field = dialog.getByLabel('Code from claude.ai');
  await expect(field).toBeEnabled();
  // One sentence says where the code goes.
  await expect(dialog.locator('.signin-where')).toHaveText(/encrypted here in your browser so that only your workspace can read it/);

  await field.fill('first-made-up-code#state');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The sign-in did not accept that code. Paste it again.');
  // The runner asked again with a fresh key: the field is ready for the next try.
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue('');
  await field.fill('  second-made-up-code#state-2c7f \n');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible();

  // What the runner decrypted is what was typed (without the spaces around it).
  expect(runner.codes).toEqual(['first-made-up-code#state', 'second-made-up-code#state-2c7f']);
  // What left the page was encrypted: no code in the requests, and a fresh key each time.
  expect(sent).toHaveLength(2);
  for (const body of sent) {
    expect(body).not.toMatch(/made-up-code/);
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(['ciphertext', 'ephemeralKey', 'iv']);
  }
  const relayed = runner.received.filter((t): t is Trigger & { ephemeralKey: { x: string } } => t.type === 'login-code');
  expect(relayed).toHaveLength(2);
  expect(relayed[0]!.ephemeralKey.x).not.toBe(relayed[1]!.ephemeralKey.x);
  expect(JSON.stringify(runner.received)).not.toMatch(/made-up-code/);

  // The hub kept nothing of it: not in the agents answer, not in any file of its data folder.
  const answer = await (await page.request.get('/api/agents')).text();
  expect(answer).not.toContain(relayed[0]!.ciphertext!);
  expect(server.output()).not.toContain(relayed[1]!.ciphertext!);
  expect(server.output()).toMatch(/sign-in lg_[A-Za-z0-9_-]+: started by @pat\d+ for claude/);
});

// Seen in the container test on the test machine: Chromium failed the page's first stream with
// ERR_NETWORK_CHANGED (Docker had added a network interface), and the sign-in's link and its question
// for the code came before the next stream was open. The page never loaded them, and the dialog
// stayed at "Starting…". Here every stream fails until the runner has sent both.
test('a sign-in whose steps came while the page had no stream yet shows the link and the field once it has one', async ({ world }) => {
  const sent = gate();
  const { page } = await connected(world, 'nst', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
      sent.open();
    },
  });
  let cut = true;
  await page.route('**/api/events', (route) => (cut ? route.abort('internetdisconnected') : route.continue()));
  await page.goto('/');
  const agents = await openAgents(page);
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = await startSignIn(page, 'Claude Code');
  await sent.wait;
  await expect(page.locator('.conn')).not.toHaveAttribute('data-connection', 'live');
  cut = false;
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai', { timeout: 15_000 });
  await expect(dialog.getByLabel('Code from claude.ai')).toBeEnabled();
});

// The same cut at the other end: a phone that changes its network just then.
test('a sign-in that ended while the page had no stream shows its end once it has one', async ({ world, server }) => {
  const before = server.output().length;
  let streams!: Awaited<ReturnType<typeof breakableStreams>>;
  const { page } = await connected(world, 'end', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
    async onCode() {
      await streams.cut();
      return true;
    },
  });
  streams = await breakableStreams(page.context());
  await page.goto('/');
  const agents = await openAgents(page);
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = await startSignIn(page, 'Claude Code');
  await dialog.getByLabel('Code from claude.ai').fill('made-up-code#state');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect.poll(() => server.output().slice(before)).toMatch(/sign-in lg_[A-Za-z0-9_-]+: ended, signed in/);
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toHaveCount(0);
  await streams.mend();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible({ timeout: 15_000 });
});

// The only signed-in agent answers the chat without being chosen. A new user's
// first guided sign-in is enough: the agents panel shows it as the chat's at once, the chat's state
// follows without a reload, and the first message needs no click on "Chat".
test('after the first sign-in the only signed-in agent answers the chat: no "Chat" to click first', async ({ world }) => {
  const { runner, page } = await connected(world, 'fst', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
    async onRun(run, r) {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Hello, Ada.', error: null, commit: null }]);
    },
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel.locator('.chat-state')).toContainText("The chat works with your own AI, and you haven't connected one yet.");

  const agents = await openAgents(page);
  const claude = agents.locator('[data-agent="claude"]');
  // Signed out, it can answer nothing, and there is no choice to press.
  await expect(claude.getByRole('button', { name: 'Connect' })).toBeVisible();
  await expect(agents.getByRole('radio', { name: 'Chat' })).toHaveCount(0);
  await claude.getByRole('button', { name: 'Connect' }).click();
  const dialog = await startSignIn(page, 'Claude Code');
  await dialog.getByLabel('Code from claude.ai').fill('made-up-code#state');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible();
  // Chosen by the hub, without a click, and the open panel shows it.
  await expect(claude.getByRole('radio', { name: 'Chat' })).toBeChecked();
  await expect(agents.getByRole('radio', { name: 'Chat' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await agents.getByRole('button', { name: 'Close', exact: true }).click();

  // The chat followed without a reload: the first message goes to Claude Code.
  await expect(panel.locator('.chat-state')).toHaveCount(0);
  const input = page.getByLabel('Message to the assistant');
  await input.fill('Hello');
  await input.press('Enter');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Hello, Ada.');
  expect(await runner.waitForTrigger('agent-run')).toMatchObject({ agent: 'claude' });
  expect(runner.received.filter((t) => t.type === 'agent-run')).toHaveLength(1);
});

test('an agent whose CLI cannot say whether it is signed in is not chosen at the end of its guided sign-in', async ({ world }) => {
  const { page } = await connected(
    world,
    'agy',
    {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in.' });
      },
    },
    { claude: agent({ version: '2.1.326' }), antigravity: agent({ version: '1.11.0', signedIn: null }) },
  );
  await page.goto('/');
  const agents = await openAgents(page);
  const antigravity = agents.locator('[data-agent="antigravity"]');
  await antigravity.getByRole('button', { name: 'Sign in' }).click();
  const dialog = await startSignIn(page, 'Antigravity');
  await expect(dialog.getByText('Signed in to Antigravity', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  // Neither the hub nor the page chose it by rule: the user chooses it by hand.
  await page.waitForTimeout(500);
  await expect(antigravity.getByRole('radio', { name: 'Chat' })).not.toBeChecked();
  const listed = (await (await page.request.fetch('/api/agents')).json()) as { active: string | null; activeChosenBy: string | null };
  expect(listed).toMatchObject({ active: null, activeChosenBy: null });
  await antigravity.getByRole('radio', { name: 'Chat' }).check();
  await expect.poll(async () => ((await (await page.request.fetch('/api/agents')).json()) as { activeChosenBy: string | null }).activeChosenBy).toBe('user');
});

test('after a takeover the chat says so and offers the choice; routines wait until the user chooses', async ({ world }) => {
  const signedIn = { signedIn: true, method: 'subscription' as const };
  const { runner, page } = await connected(world, 'tko', {}, { ...REPORT, claude: agent({ version: '2.1.326', ...signedIn }), codex: agent({ version: '0.172.0', ...signedIn }) });
  await page.goto('/');
  const chosen = await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: new URL(page.url()).origin }, data: { agent: 'claude' } });
  expect(chosen.status()).toBe(200);
  // Claude Code is signed out (its time was up): Codex takes over the chat by itself.
  await runner.reportAgents({ ...REPORT, claude: agent({ version: '2.1.326' }), codex: agent({ version: '0.172.0', ...signedIn }) });
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const notice = panel.locator('.chat-notice[data-notice="agent"]');
  await expect(notice).toContainText('Codex answers the chat now, because Claude Code was signed out. Routines do not run with Codex until you choose it.');
  await expect(notice.getByRole('button', { name: 'Choose Codex' })).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Another agent…' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  // The routines panel says why routines wait, and offers the same choice.
  await openSetting(page, 'Routines');
  const routines = page.locator('dialog.settings-dialog');
  await expect(routines.getByTestId('routines-took-over')).toContainText('Codex took over the chat by itself when the agent you chose was signed out. Routines that come due are skipped until you choose the agent for them.');
  await routines.getByRole('button', { name: 'Close', exact: true }).click();
  // The user chooses Codex in the chat: the choice is the user's now, and routines go on with it.
  await page.getByRole('button', { name: 'Chat' }).click();
  await notice.getByRole('button', { name: 'Choose Codex' }).click();
  await expect(notice.getByRole('button', { name: 'Choose Codex' })).toHaveCount(0);
  await expect.poll(async () => ((await (await page.request.fetch('/api/agents')).json()) as { active: string; activeChosenBy: string }).activeChosenBy).toBe('user');
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  await openSetting(page, 'Routines');
  await expect(routines.getByTestId('routines-took-over')).toHaveCount(0);
});

test('the agent settings show the agent that answers the chat, follow it, and keep what the user picked or typed', async ({ world }) => {
  const signedIn = { signedIn: true, method: 'subscription' as const };
  const { page, runner } = await connected(world, 'pik', {}, { ...REPORT, claude: agent({ version: '2.1.326', ...signedIn }), codex: agent({ version: '0.172.0', ...signedIn, models: ['made-up-model-1'] }) });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const choose = async (name: string) => {
    const response = await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: new URL(page.url()).origin }, data: { agent: name } });
    expect(response.status()).toBe(200);
  };
  // Codex answers the chat, though Claude Code is the first installed agent.
  await choose('codex');
  await openSetting(page, 'Look');
  const dialog = page.locator('dialog.settings-dialog');
  await openSetting(dialog.page(), 'Models and internet');
  const picker = dialog.getByRole('combobox', { name: 'For', exact: true });
  await expect(picker).toHaveValue('codex');
  await expect(dialog.getByRole('list', { name: 'Models of Codex' })).toBeVisible();
  // The models the workspace's CLI listed for the account are the suggestions, and follow its report.
  const suggestions = () => dialog.locator('datalist#models-codex option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
  await expect.poll(suggestions).toEqual(['made-up-model-1']);
  await runner.reportAgents({ ...REPORT, claude: agent({ version: '2.1.326', ...signedIn }), codex: agent({ version: '0.172.0', ...signedIn, models: ['made-up-model-2', 'made-up-model-1'] }) });
  await expect.poll(suggestions).toEqual(['made-up-model-2', 'made-up-model-1']);

  // The agent that answers the chat changes elsewhere: the form follows.
  await choose('claude');
  await expect(picker).toHaveValue('claude');
  await expect(dialog.getByRole('list', { name: 'Models of Claude Code' })).toBeVisible();

  // A name typed and not stored keeps the form where it is; once stored, the form follows again.
  const builderModel = dialog.getByLabel('Model for Builder');
  await builderModel.fill('sonnet');
  await choose('codex');
  await page.waitForTimeout(300);
  await expect(picker).toHaveValue('claude');
  await expect(builderModel).toHaveValue('sonnet');
  await builderModel.press('Enter');
  await expect
    .poll(async () => (await (await page.request.get('/api/agents/models')).json()).settings.claude.builder.model)
    .toBe('sonnet');
  await expect(picker).toHaveValue('codex');

  // Picked by hand, the agent stays the user's choice while the settings are open.
  await picker.selectOption('claude');
  await expect(dialog.getByRole('list', { name: 'Models of Claude Code' })).toBeVisible();
  await choose('claude');
  await choose('codex');
  await page.waitForTimeout(300);
  await expect(picker).toHaveValue('claude');
  await expect(dialog.getByRole('list', { name: 'Models of Claude Code' })).toBeVisible();
});

for (const [size, viewport, touch] of [
  ['a desktop page', { width: 1280, height: 860 }, false],
  ['a phone', { width: 390, height: 844 }, true],
] as const) {
  test(`"Connect" for Antigravity on ${size}: Google's sign-in, the code from Antigravity's page, one code per link, then signed in and out`, async ({ world }) => {
    const links: string[] = [];
    const { runner, page } = await connected(
      world,
      touch ? 'agp' : 'agd',
      {
        viewport,
        touch,
        async onLogin(login, r) {
          links.push(login.id);
          await r.loginStep(login.id, { step: 'link', url: ANTIGRAVITY_LINK, userCode: null });
          await r.askForCode(login.id);
        },
        async onCode(code) {
          return code === 'right-code-from-antigravity';
        },
      },
      { claude: agent({ version: '2.1.326' }), antigravity: agent({ version: '1.5.17' }) },
    );
    await page.goto('/');
    const agents = await openAgents(page);
    const row = agents.locator('[data-agent="antigravity"]');
    await expect(row).toContainText('Not signed in');
    await row.getByRole('button', { name: 'Connect' }).click();
    const dialog = await startSignIn(page, 'Antigravity');
    await expect(dialog.locator('.dialog-lead')).toHaveText(
      "You sign in with your Google account on Google's own site, in a new tab. Antigravity's own page then shows a code, which you paste here. This board never sees your password, and Antigravity keeps its login in your workspace.",
    );
    // The link goes to Google, and the dialog says so before it is opened; the code comes from Antigravity's own page.
    await expect(dialog.getByTestId('signin-host')).toHaveText('accounts.google.com');
    await expect(dialog.getByText("Open Google's sign-in page")).toBeVisible();
    await expect(dialog.getByTestId('signin-open-note')).toHaveText(
      "The link goes to Google. Sign in there with the Google account you use for Antigravity; afterwards Google sends you on to Antigravity's own page, antigravity.google, which shows a code.",
    );
    await expect(dialog.getByRole('link', { name: 'Open accounts.google.com' })).toHaveAttribute('href', ANTIGRAVITY_LINK);
    await expect(dialog.getByRole('link', { name: 'Open accounts.google.com' })).toHaveAttribute('rel', /noopener/);
    await expect(dialog.getByText("Paste the code Antigravity's page shows")).toBeVisible();
    await expect(dialog.getByTestId('signin-code-note')).toHaveText('Each link takes one code. If the code is not accepted, start again for a new link.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    // A code that is not accepted ends this attempt: the dialog says why and offers to start again.
    const field = dialog.getByLabel('Code from antigravity.google');
    await field.fill('a wrong code');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByText('The sign-in did not finish')).toBeVisible();
    await expect(dialog.getByTestId('signin-failed-note')).toHaveText('Each link takes one code: start again for a new link and a new code.');
    expect(runner.codes).toEqual(['a wrong code']);
    await dialog.getByRole('button', { name: 'Try again' }).click();
    const again = await startSignIn(page, 'Antigravity');
    await expect(again.getByTestId('signin-host')).toHaveText('accounts.google.com');
    await again.getByLabel('Code from antigravity.google').fill('right-code-from-antigravity');
    await again.getByRole('button', { name: 'Continue' }).click();
    await expect(again.getByText('Signed in to Antigravity', { exact: true })).toBeVisible();
    expect(links).toHaveLength(2);
    await again.getByRole('button', { name: 'Done' }).click();

    // Signed in like the others: the only signed-in agent answers the chat, and it can be signed out.
    await expect(row).toHaveAttribute('data-signed-in', 'true');
    await expect(row.getByRole('radio', { name: 'Chat' })).toBeChecked();
    await expect(row).not.toContainText('Sign-in state unknown');
    const signOut = row.getByRole('button', { name: 'Sign out now' });
    await expect(signOut).toHaveAttribute('title', "Signing out removes Antigravity's login from your workspace. It does not end your session at Google: sign out there too if you want that.");
    await signOut.click();
    await expect(row).toHaveAttribute('data-signed-in', 'false');
    await expect(row.getByTestId('agent-signed-out')).toHaveText("Signing out removes Antigravity's login from your workspace. It does not end your session at Google: sign out there too if you want that.");
    expect(runner.received.filter((t: Trigger) => t.type === 'logout').map((t) => t.agent)).toEqual(['antigravity']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  });
}

test('a cancelled sign-in stops in the workspace, and a new one can start', async ({ world }) => {
  const { runner, page } = await connected(world, 'cal', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true', userCode: null });
    },
  });
  await page.goto('/');
  const agents = await openAgents(page);
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = await startSignIn(page, 'Claude Code');
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai');
  await dialog.locator('.dialog-foot').getByRole('button', { name: 'Cancel sign-in' }).click();
  await expect(dialog).toBeHidden();

  const start = await runner.waitForTrigger('login-start');
  const cancel = await runner.waitForTrigger('login-cancel');
  expect(cancel.login).toBe(start.login);
  await expect(agents.locator('[data-agent="claude"]')).toContainText('Not signed in');
  // No sign-in is left running: a new one starts at once.
  await agents.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  await startSignIn(page, 'Claude Code');
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai');
  expect(runner.received.filter((t) => t.type === 'login-start')).toHaveLength(2);
  // Escape cancels too.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect.poll(() => runner.received.filter((t) => t.type === 'login-cancel').length).toBe(2);
});

/**
 * A user whose Claude Code is signed in and answers the chat, with the builder's tab open: these
 * tests are about the builder's chat. The assistant's are in assistant.spec.ts.
 */
async function chatting(world: World, prefix: string, onRun: NonNullable<Parameters<World['user']>[1]>['onRun'], viewport?: { width: number; height: number }) {
  const user = await connected(world, prefix, { onRun, viewport }, { ...REPORT, claude: agent({ version: '2.1.326', signedIn: true, method: 'subscription' }) });
  await user.page.goto('/');
  await user.page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  expect((await user.page.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(user.page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  })).status()).toBe(200);
  await user.page.getByRole('button', { name: 'Chat' }).click();
  const panel = user.page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('.chat-agent')).toHaveText('Claude Code');
  await panel.getByRole('tab', { name: 'Builder' }).click();
  return { ...user, panel };
}

async function send(page: Page, text: string) {
  const input = page.getByLabel('Message to the builder');
  await input.fill(text);
  await input.press('Enter');
}

test('a chat message streams the answer with activity lines, and the board follows', async ({ world }) => {
  const middle = gate();
  const { runner, page, panel } = await chatting(world, 'chu', async (run, r: FakeRunner) => {
    await r.runEvents(run.run, [{ type: 'activity', label: 'Reading board.json' }]);
    await r.runEvents(run.run, [{ type: 'text', text: 'Changing the version widget…' }, { type: 'activity', label: 'Editing widgets/version/index.html' }]);
    await middle.wait;
    await r.edit(boardFiles(2));
    await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Done: the version widget now shows `version 2`.', error: null, commit: null }]);
  });
  await expect(panel.getByText('Ask the builder for something')).toBeVisible();
  await send(page, 'Show version 2 on the board');

  // The message, then the run as it goes: activity lines and the answer as it is written.
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveText('Show version 2 on the board');
  const live = panel.locator('.chat-live');
  await expect(live.locator('.chat-activity li')).toHaveText(['Reading board.json', 'Editing widgets/version/index.html']);
  await expect(live.locator('.chat-activity li[data-current]')).toHaveText('Editing widgets/version/index.html');
  await expect(live.locator('.chat-bubble')).toHaveText('Changing the version widget…');
  // The dock is not there while the chat is open: the tab says that the agent works.
  await expect(panel.getByRole('tab', { name: 'Builder' }).locator('.chat-tab-running')).toBeVisible();
  const trigger = await runner.waitForTrigger('agent-run');
  expect(trigger).toMatchObject({ agent: 'claude', prompt: 'Show version 2 on the board', newConversation: true, conversation: expect.stringMatching(/^cv_/) });

  middle.open();
  await expect(live).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Done: the version widget now shows version 2.');
  await expect(panel.locator('.chat-msg[data-role="agent"] code')).toHaveText('version 2');
  await expect(page.frameLocator('[data-zone="pinned"][data-widget="version"] iframe').locator('#version')).toHaveText('version 2');
  await expect(panel.locator('.chat-tab-running')).toHaveCount(0);

  // A reload shows the chat, still open, with the conversation again.
  await page.reload();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(panel.locator('.chat-msg .chat-bubble')).toHaveText(['Show version 2 on the board', 'Done: the version widget now shows version 2.']);

  // A new conversation: a divider, and the next run starts fresh.
  await panel.getByRole('button', { name: 'New conversation' }).click();
  await expect(panel.locator('.chat-divider')).toHaveText('New conversation');
});

test('stopping a run stops it in the workspace', async ({ world }) => {
  const { runner, page, panel } = await chatting(world, 'sto', async (run, r) => {
    await r.runEvents(run.run, [{ type: 'activity', label: 'Thinking about the layout' }]);
    await r.waitForTrigger('run-cancel', (t) => t.run === run.run, 20_000);
    await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'cancelled', message: 'The run was stopped.' }, commit: null }]);
  });
  await send(page, 'Rearrange everything');
  const live = panel.locator('.chat-live');
  await expect(live.locator('.chat-activity li')).toHaveText(['Thinking about the layout']);
  await live.getByRole('button', { name: 'Stop' }).click();
  const cancel = await runner.waitForTrigger('run-cancel');
  expect(cancel.run).toBe((await runner.waitForTrigger('agent-run')).run);
  await expect(live).toHaveCount(0);
  await expect(panel.locator('.chat-notice[data-notice="cancelled"]')).toHaveText('The run was stopped.');
  await expect(page.getByLabel('Message to the builder')).toBeEnabled();
});

test('an expired login leads from the chat to the sign-in dialog', async ({ world }) => {
  const { runner, page, panel } = await chatting(world, 'aut', async (run, r) => {
    await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Not logged in · Please run /login' }, commit: null }]);
  });
  await runner.setAgent('claude', { signedIn: true });
  await send(page, 'Hello?');
  const notice = panel.locator('.chat-notice[data-notice="auth"]');
  await expect(notice).toContainText('Your sign-in to Claude Code has ended. Sign in again');
  await expect(panel.locator('.chat-state')).toContainText('Your sign-in to Claude Code has expired.');
  // A login that ended by itself is a failure, unlike a time the user chose: it stays red.
  await expect(panel.getByTestId('chat-signed-out')).toHaveAttribute('data-tone', 'danger');
  await notice.getByRole('button', { name: 'Sign in again' }).click();
  await startSignIn(page, 'Claude Code');
  expect(await runner.waitForTrigger('login-start')).toMatchObject({ agent: 'claude' });
});

test('the chat is a sheet at phone width, and says when nobody can answer', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const user = await world.user('pho', { name: 'Ada Example', viewport: phone });
  await user.page.goto('/');
  await user.page.getByRole('button', { name: 'Chat' }).click();
  const panel = user.page.getByRole('complementary', { name: 'Chat' });
  // No runner yet: the workspace is offline.
  await expect(panel.locator('.chat-state')).toContainText('Your workspace is offline');
  await expect(user.page.getByLabel('Message to the assistant')).toBeDisabled();
  await user.runner.connect();
  await user.runner.reportAgents(REPORT);
  await expect(panel.locator('.chat-state')).toContainText("The chat works with your own AI, and you haven't connected one yet.");
  await panel.getByRole('button', { name: 'Connect your AI' }).click();
  await expect(user.page.getByRole('dialog', { name: 'Your AI' })).toBeVisible();
  await user.page.getByRole('dialog', { name: 'Your AI' }).getByRole('button', { name: 'Close', exact: true }).click();
  const box = await panel.boundingBox();
  expect(box?.width).toBe(phone.width);
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(phone.height);
  expect(await user.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
});

test('a login that ends within three days waits in the notices, and leads to the sign-in', async ({ world }) => {
  const day = 24 * 3600_000;
  const { runner, page } = await connected(world, 'exp', {}, {
    ...REPORT,
    claude: agent({ signedIn: true, method: 'subscription', expiresAt: new Date(Date.now() + 4 * day).toISOString() }),
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Account: Ada Example' })).toBeVisible();
  await expect(noticeOf(await openNotices(page), 'signin')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await runner.setAgent('claude', { expiresAt: new Date(Date.now() + 2 * day).toISOString() });
  const bell = page.getByTestId('notices-button');
  await expect(bell).toHaveAccessibleName('Notices: 1 thing waits for you', { timeout: 10_000 });
  const notice = noticeOf(await openNotices(page), 'signin');
  await expect(notice.locator('.notice-title')).toHaveText('Your sign-in to Claude Code ends soon');
  await expect(notice.locator('.notice-sentence')).toHaveText(/^Sign in again before .+, so that the chat keeps working\.$/);
  await notice.getByRole('button', { name: 'Sign in again' }).click();
  await startSignIn(page, 'Claude Code');
  expect(await runner.waitForTrigger('login-start')).toMatchObject({ agent: 'claude' });
});
