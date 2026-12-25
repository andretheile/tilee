// GitHub Copilot CLI, the fifth agent, end to end on a desktop and a phone:
// Connect with its device sign-in (GitHub's device page and the code shown here, nothing pasted
// back), a chat message it answers, a run its organisation's policy refuses, and the sign-out with
// what it does not end. The fake runner plays the workspace (support/fake-runner.ts); GitHub's page
// is played by the test, so nothing leaves the machine.

import type { Page } from '@playwright/test';
import { COPILOT_DEVICE_PAGE, COPILOT_POLICY_DENIED, copilotAgent, copilotSignIn, type AgentState } from '../support/fake-runner.ts';
import { expect, test } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

const agent = (change: Partial<AgentState> = {}): AgentState => ({ installed: true, version: '1.0.0', signedIn: false, method: null, expiresAt: null, detail: '', ...change });

const SIGN_OUT_TEXT =
  'Signing out removes GitHub Copilot CLI\'s login from your workspace. It does not revoke it at GitHub: that is done on GitHub under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”.';
const POLICY_TEXT =
  'The organisation that pays for your subscription has switched GitHub Copilot CLI off for your account, so it cannot answer. Its administrators can allow it again; until then, choose another agent in Settings, Your AI.';

async function noSideScroll(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

for (const [kind, viewport, touch] of [
  ['a desktop', { width: 1280, height: 860 }, false],
  ['a phone', { width: 390, height: 844 }, true],
] as const) {
  test(`on ${kind}: Connect with GitHub's device page, a chat message, a refusal by policy, and the sign-out`, async ({ world }) => {
    let confirm!: () => void;
    const confirmed = new Promise<void>((resolve) => (confirm = resolve));
    const { runner, page } = await world.user(touch ? 'cpp' : 'cpd', {
      name: 'Ada Example',
      viewport,
      touch,
      onLogin: copilotSignIn('WDJB-MJHT', confirmed),
      async onRun(run, r) {
        if (/policy/.test(String(run.prompt))) await r.runEvents(run.run, [COPILOT_POLICY_DENIED]);
        else await r.runEvents(run.run, [{ type: 'text', text: 'Hello' }, { type: 'end', ok: true, text: 'Hello, Ada. GitHub Copilot CLI here.', error: null, commit: null }]);
      },
    });
    await runner.connect();
    await runner.reportAgents({ claude: agent({ version: '2.1.326' }), codex: agent({ version: '0.172.0' }), copilot: copilotAgent() });
    // GitHub's device page, played here: the real one is never asked.
    await page.context().route('https://github.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Device activation</title><p>Enter the code displayed on your device</p>' }),
    );
    await page.goto('/');

    // The agents panel: the fifth agent, last, with its mark, not signed in.
    await openSetting(page, 'Your AI');
    const agents = page.getByRole('dialog', { name: 'Your AI' });
    await expect(agents.locator('.agent-row')).toHaveCount(3);
    expect(await agents.locator('.agent-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-agent')))).toEqual(['claude', 'codex', 'copilot']);
    const copilot = agents.locator('[data-agent="copilot"]');
    await expect(copilot.locator('.agent-name')).toHaveText('GitHub Copilot');
    await expect(copilot.locator('.agent-program')).toHaveText('Runs GitHub Copilot CLI, from GitHub');
    // Its version is behind the page's Details.
    await agents.getByTestId('agents-details').locator('summary').click();
    await expect(agents.locator('[data-checks-agent="copilot"] .agent-version')).toHaveText('1.0.116');
    await expect(copilot.locator('.agent-mark')).toHaveText('Gi');
    await expect(copilot).toContainText('Not signed in');
    await noSideScroll(page, viewport.width);
    await copilot.getByRole('button', { name: 'Connect' }).click();

    // The sign-in: how long it stays signed in, then GitHub's device page and the code.
    const dialog = page.getByRole('dialog', { name: 'Sign in to GitHub Copilot CLI' });
    await dialog.getByRole('button', { name: 'Start sign-in' }).click();
    expect(await runner.waitForTrigger('login-start')).toMatchObject({ agent: 'copilot', login: expect.stringMatching(/^lg_/) });
    await expect(dialog.getByText("Open GitHub's device page")).toBeVisible();
    await expect(dialog.getByTestId('signin-host')).toHaveText('github.com');
    await expect(dialog.locator('.signin-url')).toHaveText(COPILOT_DEVICE_PAGE);
    await expect(dialog.getByText('Enter this code there, then come back')).toBeVisible();
    await expect(dialog.getByLabel('Code to enter')).toHaveText('WDJB-MJHT');
    await expect(dialog.getByTestId('signin-code-note')).toHaveText(
      'Enter it on GitHub and confirm there. Nothing comes back through this page: GitHub Copilot CLI notices by itself when you are done, and this dialog says so.',
    );
    // Nothing is pasted back: no field for a code.
    await expect(dialog.getByLabel(/^Code from/)).toHaveCount(0);
    await expect(dialog.getByRole('status')).toHaveText('Waiting for you to finish on github.com…');
    await noSideScroll(page, viewport.width);
    const link = dialog.getByRole('link', { name: 'Open github.com' });
    await expect(link).toHaveAttribute('href', COPILOT_DEVICE_PAGE);
    await expect(link).toHaveAttribute('rel', /noopener/);
    const popup = page.context().waitForEvent('page');
    await link.click();
    const tab = await popup;
    await tab.waitForURL(COPILOT_DEVICE_PAGE);
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.close();

    // The user entered the code at GitHub and came back: the CLI noticed, the dialog says so.
    confirm();
    await expect(dialog.getByText('Signed in to GitHub Copilot CLI', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    await expect(copilot).toContainText('Signed in with a subscription');
    // The only signed-in agent answers the chat without a click.
    await expect(copilot.getByRole('radio', { name: 'Chat' })).toBeChecked();
    expect(runner.codes).toEqual([]);
    await agents.getByRole('button', { name: 'Close', exact: true }).click();

    // A chat message: GitHub Copilot CLI answers it.
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await expect(panel.locator('.chat-agent')).toHaveText('GitHub Copilot CLI');
    const input = page.getByLabel('Message to the assistant');
    await input.fill('Hello');
    await input.press('Enter');
    await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Hello, Ada. GitHub Copilot CLI here.');
    expect(await runner.waitForTrigger('agent-run')).toMatchObject({ agent: 'copilot', prompt: 'Hello' });

    // A run its organisation's policy refuses: said in plain words, no sign-in asked for.
    await input.fill('Is the policy on?');
    await input.press('Enter');
    await expect(panel.locator('.chat-notice[data-notice="failed"] .chat-notice-text')).toHaveText(POLICY_TEXT);
    await expect(panel.locator('.chat-notice[data-notice="auth"]')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Sign in again' })).toHaveCount(0);
    await noSideScroll(page, viewport.width);

    // Where the levels of internet are explained, one sentence for it: GitHub's search needs its login.
    await page.getByRole('button', { name: touch ? 'Back to the board' : 'Close the chat' }).click();
    await openSetting(page, 'Look');
    const settings = page.locator('dialog.settings-dialog');
    await openSetting(settings.page(), 'Models and internet');
    await expect(settings.getByTestId('internet-agent-note')).toHaveText(
      'GitHub Copilot CLI searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.',
    );
    await noSideScroll(page, viewport.width);
    await settings.getByRole('button', { name: 'Close' }).first().click();
    await expect(settings).toBeHidden();

    // The sign-out, from the chat's agent: what it ends and what it does not, and where that is done.
    await page.getByRole('button', { name: 'Chat' }).click();
    await panel.locator('.chat-agent').click();
    await expect(agents).toBeVisible();
    const signOut = copilot.getByRole('button', { name: 'Sign out now' });
    await expect(signOut).toHaveAttribute('title', SIGN_OUT_TEXT);
    await signOut.click();
    expect(await runner.waitForTrigger('logout')).toMatchObject({ agent: 'copilot' });
    await expect(copilot.getByRole('button', { name: 'Connect' })).toBeVisible();
    await expect(copilot.getByTestId('agent-signed-out')).toHaveText(SIGN_OUT_TEXT);
    await expect(copilot.getByRole('radio', { name: 'Chat' })).toHaveCount(0);
    await noSideScroll(page, viewport.width);
  });
}
