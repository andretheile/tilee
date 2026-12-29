// The program of an AI that the server does not have: the person has it put in their own workspace, at the AI settings or
// at the first visit, signs in then, and can have it taken out again. The fake runner plays the workspace and says how far
// it is; that the program is really fetched and checked is the runner's (crates/runner/src/agents/programs.rs).

import type { AgentState } from '../support/fake-runner.ts';
import { openAgents, readHint } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { createAccount, expect, signIn, test, uniqueHandle } from '../support/server.ts';

type Program = NonNullable<AgentState['program']>;

const program = (change: Partial<Program> = {}): Program => ({ stands: 'absent', percent: null, downloadMegabytes: 172, diskMegabytes: 372, ...change });

const missing = (change: Partial<Program> = {}): AgentState => ({ installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '', program: program(change) });

const there = (signedIn: boolean): AgentState => ({
  installed: true, version: '2.1.326', signedIn, method: signedIn ? 'subscription' : null, expiresAt: null, detail: '', program: program({ stands: 'here' }),
});

const NEVER: AgentState = { installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '' };

/** A workspace that leaves two to the person, and has no way to two more. */
const TWO = { claude: missing(), codex: missing({ downloadMegabytes: 175, diskMegabytes: 450 }), grok: NEVER, copilot: NEVER };
/** What a workspace of the published image says: all but OpenCode are left to the person. */
const ALL = { ...TWO, grok: missing(), antigravity: missing(), copilot: missing() };

test('an AI that the server does not have: installed at the settings, signed in, and taken out again', async ({ world }) => {
  const { runner, page } = await world.user('ina', {
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true', userCode: null });
    },
  });
  await runner.connect();
  await runner.reportAgents(ALL);
  await page.goto('/');
  const agents = await openAgents(page);
  await expect(agents.locator('.agent-name')).toHaveText(['Claude', 'ChatGPT', 'Grok', 'Google AI', 'GitHub Copilot']);
  const claude = agents.locator('[data-agent="claude"]');
  await expect(claude).toContainText('Not installed');
  await claude.getByRole('button', { name: 'Install', exact: true }).click();

  // Whose program it is, whose terms apply and where they are stand there before anything is fetched.
  const dialog = page.getByRole('dialog', { name: 'Connect Claude' });
  await expect(dialog).toContainText('Claude works through Claude Code, a program from Anthropic that is not here yet.');
  await expect(dialog).toContainText("Anthropic's terms apply, and you sign in with your own account.");
  const terms = dialog.getByRole('link', { name: 'Terms of Anthropic' });
  await expect(terms).toHaveAttribute('href', /^https:\/\/code\.claude\.com\//);
  await expect(terms).toHaveAttribute('rel', /noopener/);
  expect(await readHint(dialog, 'Claude Code')).toContain('172 MB to download, 372 MB on this server.');
  expect(runner.received.filter((trigger) => trigger.type.startsWith('program-'))).toEqual([]);

  await dialog.getByRole('button', { name: 'Install Claude Code' }).click();
  expect(await runner.waitForTrigger('program-install')).toMatchObject({ agent: 'claude' });
  await runner.setAgent('claude', { program: program({ stands: 'comes', percent: 40 }) });
  await expect(dialog.getByRole('status')).toContainText('Installing Claude Code…');
  await expect(dialog.getByRole('progressbar', { name: 'Installing Claude Code…' })).toHaveAttribute('aria-valuenow', '40');

  // It goes on without the dialog, and the list shows how far it is.
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(claude).toContainText('Installing, 40%');
  await claude.getByRole('button', { name: 'Show' }).click();

  // Something went wrong: the reason, and the same button once more.
  await runner.setAgent('claude', { detail: 'What came from registry.npmjs.org is not the program that this server knows, so it was not installed.', program: program({ stands: 'failed' }) });
  await expect(dialog.getByRole('alert')).toContainText('is not the program that this server knows');
  await dialog.getByRole('button', { name: 'Install Claude Code' }).click();
  await expect.poll(() => runner.received.filter((trigger) => trigger.type === 'program-install').length).toBe(2);
  await runner.setAgent('claude', { detail: '', program: program({ stands: 'comes', percent: 99 }) });
  await runner.setAgent('claude', there(false));

  // It is there: the sign-in goes on in the same dialog, as with every other.
  await expect(dialog.getByRole('radiogroup', { name: 'Stay signed in' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai');
  const start = await runner.waitForTrigger('login-start');
  await runner.loginStep(start.login!, { step: 'done', ok: true, message: 'Signed in to Claude.' });
  await runner.setAgent('claude', there(true));
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(claude).toContainText('Signed in with a subscription');
  await expect(claude.getByRole('radio', { name: 'Chat' })).toBeChecked();

  // After an update of the server it comes again by itself: the person stays signed in, and nothing asks for a sign-in.
  await runner.setAgent('claude', { ...missing({ stands: 'comes', percent: 10 }), installed: true, detail: 'It is being installed again after an update of this server.' });
  await expect(claude).toContainText('It is being installed again after an update of this server.');
  await expect(claude).toContainText('Signed in with a subscription');
  await expect(claude.getByRole('radio', { name: 'Chat' })).toBeChecked();
  await runner.setAgent('claude', there(true));

  // Among the details it can go again.
  await agents.getByText('Details', { exact: true }).click();
  await agents.getByRole('button', { name: 'Sign out and remove Claude Code' }).click();
  expect(await runner.waitForTrigger('program-remove')).toMatchObject({ agent: 'claude' });
  await runner.setAgent('claude', missing());
  await expect(claude).toContainText('Not installed');
});

test('each AI that a person can have installed says whose it is and links to its terms', async ({ world }) => {
  const { runner, page } = await world.user('ilse');
  await runner.connect();
  await runner.reportAgents(ALL);
  await page.goto('/');
  const agents = await openAgents(page);
  for (const [name, service, words, terms] of [
    ['codex', 'ChatGPT', 'ChatGPT works through Codex, a program from OpenAI', 'openai.com'],
    ['grok', 'Grok', 'Grok works through Grok Build, a program from SpaceXSI', 'x.ai'],
    ['antigravity', 'Google AI', 'Google AI works through Antigravity, a program from Google', 'antigravity.google'],
    ['copilot', 'GitHub Copilot', 'GitHub Copilot works through GitHub Copilot CLI, a program from GitHub', 'github.com'],
  ] as const) {
    await agents.locator(`[data-agent="${name}"]`).getByRole('button', { name: 'Install', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Connect ${service}` });
    await expect(dialog).toContainText(words);
    const href = await dialog.getByRole('link', { name: /^Terms of / }).getAttribute('href');
    expect(new URL(href!).host).toBe(terms);
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
  }
});

test('at the first visit: only what this server has or lets a person have, on a phone and in German', async ({ browser, server, world }) => {
  const handle = uniqueHandle('ida');
  await createAccount(server, handle, 'Ida Example', { firstVisit: true });
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 360, height: 740 }, locale: 'de-DE' });
  try {
    await signIn(context, server, handle);
    const page = await context.newPage();
    const runner = world.runner(handle);
    await runner.connect();
    await runner.reportAgents(TWO);
    await page.goto('/');
    await expect(page).toHaveURL(`${server.url}/welcome`);
    await expect(page.locator('.choice-name')).toHaveText(['Claude', 'ChatGPT']);
    await page.locator('.choice').filter({ hasText: 'ChatGPT' }).click();
    await page.getByRole('button', { name: 'ChatGPT verbinden' }).click();
    await expect(page.getByText('ChatGPT arbeitet über Codex, ein Programm von OpenAI, das noch nicht hier ist.')).toBeVisible();
    await fitsWidth(page);
    await page.getByRole('button', { name: 'Codex installieren' }).click();
    expect(await runner.waitForTrigger('program-install')).toMatchObject({ agent: 'codex' });
    await runner.setAgent('codex', { program: program({ stands: 'comes', percent: 70 }) });
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70');
    await runner.setAgent('codex', there(false));
    await expect(page.getByRole('radiogroup')).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
