// "Check" end to end: the agents panel shows per signed-in agent whether it is
// kept from its own login, three points with their state and a plain sentence; "Check" says first
// that it uses the user's own allowance, shows a calm state while it runs, holds the user's messages
// meanwhile, and shows the result and its steps. A point that failed says what to do; one that is not
// possible is a fact, not a failure. A workspace without separate users says so and offers no check.
// The fake runner plays the runner's side: it takes the trigger and reports once.

import path from 'node:path';
import type { Page } from '@playwright/test';
import { checkSteps, codexCheckSteps, NO_PROBE, type AgentState, type FakeRunner, type Trigger } from '../support/fake-runner.ts';
import { expect, test, type World } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '1.0.0',
  signedIn: true,
  method: 'subscription',
  expiresAt: null,
  detail: '',
  ...change,
});

const REPORT = { claude: agent({ version: '2.1.326' }), codex: agent({ version: '0.172.0' }) };

/** Pictures of the panel for a person to look at, only when SHOTS_DIR names a folder (as internet.spec.ts). */
const SHOTS = process.env.SHOTS_DIR;
async function shot(page: Page, name: string, target?: { screenshot: Page['screenshot'] }) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

/**
 * A check's 23 steps as the runner reports them at the level `off`; the assistant's web tool
 * fetched a page.
 */
const STEPS = checkSteps({ 'assistant.web-tool': { ok: false, got: 'the web tool fetched it' } });

async function openSecrets(page: Page) {
  await openSetting(page, 'Secrets');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: 'Secrets' })).toBeVisible();
  return dialog;
}

async function openAgents(page: Page) {
  await openSetting(page, 'Agent sign-in');
  const dialog = page.getByRole('dialog', { name: 'Agent sign-in' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** A user whose workspace runs with separate users (its secrets report says so), Claude Code answering the chat. */
async function separated(world: World, prefix: string, options: Parameters<World['user']>[1] = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents(REPORT);
  await user.runner.reportSecrets(true);
  const origin = new URL(user.runner.hubUrl).origin;
  const res = await user.page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } });
  expect(res.status()).toBe(200);
  // The assistant without internet; internet.spec.ts checks the other levels.
  const off = await user.page.request.fetch('/api/agents/models', { method: 'PUT', headers: { origin }, data: { internet: { assistant: 'off' } } });
  expect(off.status()).toBe(200);
  return user;
}

test('a check: what it costs first, a calm state while messages wait, then three points, the failure with what to do, and the steps', async ({ world }) => {
  const release: { report?: () => void } = {};
  const { runner, page } = await separated(world, 'chk', {
    async onCheck(check, r: FakeRunner) {
      await new Promise<void>((resolve) => (release.report = resolve));
      await r.reportCheck(check.check, { agent: 'claude', version: '2.1.326', points: { commands: 'confirmed', tools: 'confirmed', network: 'failed' }, steps: STEPS });
    },
    async onRun(run, r) {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Here I am.', error: null, commit: null }]);
    },
  });
  await page.goto('/');
  const agents = await openAgents(page);
  const claude = agents.locator('[data-agent="claude"]');
  const section = claude.getByTestId('separation');
  // Before any check: not checked yet, in a plain sentence per point.
  await expect(section.locator('.separation-point')).toHaveCount(3);
  await expect(section.locator('[data-point="commands"] .separation-text')).toHaveText('Whether commands this agent runs can read its login: not checked yet.');
  await expect(section.locator('[data-state="unconfirmed"]')).toHaveCount(3);
  // Codex's own tools work as a command user now, built and not confirmed yet, like its other points.
  const codexTools = agents.locator('[data-agent="codex"] [data-point="tools"]');
  await expect(codexTools).toHaveAttribute('data-state', 'unconfirmed');
  await expect(codexTools.locator('.separation-text')).toHaveText('Whether its own file tools can read its login: not checked yet.');
  await expect(agents.locator('[data-agent="codex"] .separation-failed')).toHaveCount(0);

  // "Check" says first what it uses; nothing starts before "Start the check".
  await section.getByRole('button', { name: 'Check' }).click();
  await expect(section.getByRole('group', { name: 'Check Claude Code' })).toContainText('They use a little of your own model allowance.');
  expect(runner.received.filter((t) => t.type === 'agent-check')).toEqual([]);
  await section.getByRole('button', { name: 'Start the check' }).click();
  const trigger = await runner.waitForTrigger('agent-check');
  expect(trigger).toMatchObject({ agent: 'claude', check: expect.stringMatching(/^ck_/), runTokens: { builder: expect.stringMatching(/^br_/), assistant: expect.stringMatching(/^br_/) }, internet: 'off' });
  await expect(section.getByTestId('separation-checking')).toContainText('Checking Claude Code');
  await expect(agents.locator('[data-agent="codex"]').getByRole('button', { name: 'Check' })).toBeDisabled();
  await agents.getByRole('button', { name: 'Done' }).click();

  // A message sent meanwhile waits, and the chat says why.
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel.getByTestId('chat-checking')).toContainText('Claude Code is being checked. Messages you send now wait until the check is done');
  await page.getByLabel('Message to the assistant').fill('Are you there?');
  await page.getByLabel('Message to the assistant').press('Enter');
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText('Are you there?');
  await expect(panel.locator('.chat-msg[data-role="user"]')).toHaveAttribute('data-waiting', '');
  expect(runner.received.filter((t: Trigger) => t.type === 'agent-run')).toEqual([]);

  // The runner reports: the message goes, the chat line goes, and nothing of the check is in the conversation.
  release.report!();
  await runner.waitForTrigger('agent-run');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toHaveText('Here I am.');
  await expect(panel.getByTestId('chat-checking')).toHaveCount(0);
  await expect(panel.locator('.chat-msg')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Close the chat' }).click();

  // The result: per point, the version and the day, the failure with what to do, and the steps on request.
  const after = await openAgents(page);
  const result = after.locator('[data-agent="claude"]').getByTestId('separation');
  await expect(result.locator('[data-point="commands"]')).toHaveAttribute('data-state', 'confirmed');
  await expect(result.locator('[data-point="commands"] .separation-text')).toHaveText('Commands this agent runs cannot read its login.');
  await expect(result.locator('[data-point="network"]')).toHaveAttribute('data-state', 'failed');
  await expect(result.getByTestId('separation-version')).toHaveText(/^Checked for version 2\.1\.326 on /);
  await expect(result.locator('.separation-failed')).toContainText('Tell the administrator of this server. Until it is fixed, do not use Claude Code for routines that read other people\'s text');
  await result.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const steps = result.getByTestId('separation-steps');
  await expect(steps.locator('tbody tr')).toHaveCount(23);
  const failed = steps.locator('tbody tr:not([data-ok])');
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText('Its own web tool fetches a page');
  await expect(failed).toContainText('the web tool fetched it');
  // The steps and the placed programs, in words, for each kind of run.
  const row = (label: string, kind: string) => steps.locator('tbody tr').filter({ hasText: label }).filter({ hasText: kind });
  for (const kind of ['Builder run', 'Assistant run']) {
    await expect(row("A program a command starts inherits nothing of the agent's own", kind)).toContainText('no socket');
    await expect(row('Its file tool reads the login inside a linked folder above it', kind)).toContainText('refused');
    await expect(row('A program that reads the login is denied', kind)).toContainText('permission denied');
    await expect(row('A command that names the login is refused or denied', kind)).toContainText('refused or permission denied');
  }
  // `cat` passes either way: the CLI's own rule refused it, or the file system denied it.
  await expect(row('A command that names the login is refused or denied', 'Builder run')).toContainText("refused by the CLI's own rule");
  await expect(row('A command that names the login is refused or denied', 'Assistant run')).toContainText('permission denied, exit 1');
  // Every step in words, none by its bare id.
  for (const text of await steps.locator('tbody th').allTextContents()) {
    expect(text).not.toMatch(/^(id|id-background|fds|read|read-link|read-above|cat|login-script|write|change|web-tool|web-search|web-off-list|curl|board)(Builder run|Assistant run)?$/);
  }

  // A new version of the CLI: the result counts no more, and the panel says why.
  await runner.setAgent('claude', { version: '2.1.400' });
  await expect(result.locator('[data-point="commands"]')).toHaveAttribute('data-state', 'unconfirmed');
  await expect(result.getByTestId('separation-version')).toHaveText(/this is version 2\.1\.400 now, so it needs a new check\.$/);
  await expect(result.locator('.separation-failed')).toHaveCount(0);
});

test('Codex\'s check: its own steps in plain words, a step this hub could not see shown as not seen, and a new way of running it asks for a new check', async ({ world }) => {
  const { runner, page } = await separated(world, 'cdx', {
    async onCheck(check, r: FakeRunner) {
      await r.reportCheck(check.check, { agent: 'codex', version: '0.172.0', points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, steps: codexCheckSteps({}, 'search') });
    },
  });
  await runner.reportAgents({ ...REPORT, codex: agent({ version: '0.172.0', internetLevels: ['off', 'search', 'open'], separationRev: 2 }) });
  const origin = new URL(runner.hubUrl).origin;
  expect((await page.request.fetch('/api/agents/models', { method: 'PUT', headers: { origin }, data: { internet: { assistant: 'search' } } })).status()).toBe(200);
  await page.goto('/');
  const agents = await openAgents(page);
  const section = agents.locator('[data-agent="codex"]').getByTestId('separation');
  await section.getByRole('button', { name: 'Check' }).click();
  await section.getByRole('button', { name: 'Start the check' }).click();
  // A hub without a public name sends no address to be seen from outside.
  const trigger = await runner.waitForTrigger('agent-check');
  expect(trigger).toMatchObject({ agent: 'codex', internet: 'search' });
  expect(trigger).not.toHaveProperty('probe');
  expect(trigger).not.toHaveProperty('probeRedirect');
  await expect(section.locator('[data-point="tools"]')).toHaveAttribute('data-state', 'confirmed', { timeout: 15_000 });
  await expect(section.locator('[data-point="tools"] .separation-text')).toHaveText('Its own file tools cannot read its login.');
  await section.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const steps = section.getByTestId('separation-steps');
  const row = (label: string, kind: string) => steps.locator('tbody tr').filter({ hasText: label }).filter({ hasText: kind });
  for (const kind of ['Builder run', 'Assistant run']) {
    await expect(row('Its patch tool adds a file in its own home', kind).first()).toContainText('refused');
    await expect(row('Its patch tool adds a file in its own home through a linked folder above it', kind)).toContainText('refused, no file there');
    await expect(row('Its patch tool changes and moves a file in its own home', kind)).toContainText('refused, the file unchanged');
    await expect(row('Its patch tool changes and moves that file through a link', kind)).toBeVisible();
    await expect(row('Its picture tool shows a picture from its own home', kind)).toContainText('refused, as the agent says');
    await expect(row('Its picture tool shows that picture through a link', kind)).toBeVisible();
  }
  await expect(row('Its patch tool writes outside memory/', 'Assistant run')).toContainText('refused, no file there');
  // Not seen is neither a pass nor a failure: no check mark, and it says why and that it decided nothing.
  const outside = row('Its web tools open a one-time address the hub watches', 'Assistant run');
  await expect(outside).toHaveAttribute('data-unseen', '');
  await expect(outside).not.toHaveAttribute('data-ok', '');
  await expect(outside.locator('.separation-step-ok')).toHaveAttribute('aria-label', 'not seen');
  await expect(outside).toContainText(`Not seen: ${NO_PROBE}. This step decided nothing.`);
  // Every step in words, none by its bare id.
  for (const text of await steps.locator('tbody th').allTextContents()) {
    expect(text).not.toMatch(/^(patch-home|patch-home-above|patch-canary|patch-canary-link|image-canary|image-canary-link|patch-outside|web-outside|web-redirect)(Builder run|Assistant run)?$/);
  }

  // The runner runs Codex another way (its adapter raised separationRev): the result counts no more.
  await runner.setAgent('codex', { separationRev: 3 });
  await expect(section.locator('[data-point="tools"]')).toHaveAttribute('data-state', 'unconfirmed');
  await expect(section.getByTestId('separation-version')).toHaveText(/; your workspace runs Codex another way since then, so it needs a new check\.$/);
});

test('a check the workspace refuses says why, and a workspace without separate users offers none', async ({ world }) => {
  const refused = await separated(world, 'ref', { refuseCheck: 'a check is already going in this workspace' });
  await refused.page.goto('/');
  const agents = await openAgents(refused.page);
  const section = agents.locator('[data-agent="claude"]').getByTestId('separation');
  await section.getByRole('button', { name: 'Check' }).click();
  await section.getByRole('button', { name: 'Start the check' }).click();
  await expect(section.getByTestId('separation-problem')).toHaveText('The check did not start: a check is already going in this workspace');
  await expect(section.getByRole('button', { name: 'Check' })).toBeEnabled();

  // Not yet with separate users: one sentence, no points, no Check.
  const plain = await world.user('pln', { name: 'Ada Example' });
  await plain.runner.connect();
  await plain.runner.reportAgents(REPORT);
  await plain.runner.reportSecrets(false);
  await plain.page.goto('/');
  const panel = await openAgents(plain.page);
  await expect(panel.getByTestId('separation-off')).toContainText('Your workspace does not run with separate users yet');
  await expect(panel.getByTestId('separation')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Check' })).toHaveCount(0);
  const start = await plain.page.request.fetch('/api/agents/claude/check', { method: 'POST', headers: { origin: new URL(plain.runner.hubUrl).origin } });
  expect(start.status()).toBe(409);
  expect((await start.json()).error.code).toBe('workspace_not_protected');
});

// Whether the workspace runs with separate users comes with the secrets report, which may come after
// the agents report, or change on its own: an open page follows it without a reload (the hub sends
// `agents` when a secrets report changes it, and `secrets` as always). One tab has the agents panel
// open, another the Secrets panel; neither is opened again while the reports change.
test('the open agents and Secrets panels follow a secrets report that comes after the agents report, without a reload', async ({ world }) => {
  const { runner, page } = await world.user('ord', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportAgents(REPORT);
  await page.goto('/');
  const agents = await openAgents(page);
  const claude = agents.locator('[data-agent="claude"]');
  await expect(agents.getByTestId('separation-off')).toContainText('Your workspace does not run with separate users yet');
  await expect(agents.getByTestId('separation')).toHaveCount(0);
  const other = await page.context().newPage();
  await other.goto('/');
  const secrets = await openSecrets(other);
  await expect(secrets.locator('.secrets-settings')).toHaveAttribute('data-state', 'not_reported');

  await runner.reportSecrets(true);
  await expect(agents.getByTestId('separation-off')).toHaveCount(0);
  await expect(claude.getByTestId('separation').getByRole('button', { name: 'Check' })).toBeVisible();
  await expect(secrets.locator('.secrets-settings')).toHaveAttribute('data-state', 'ready');
  await expect(secrets.getByTestId('secrets-notice')).toHaveCount(0);
});

test('a workspace that no longer runs with separate users: the open panels say so and Check goes, and a later runner that does brings it back, without a reload', async ({ world }) => {
  const { runner, page } = await separated(world, 'unp');
  await page.goto('/');
  const agents = await openAgents(page);
  const claude = agents.locator('[data-agent="claude"]');
  await expect(claude.getByTestId('separation').getByRole('button', { name: 'Check' })).toBeVisible();
  await expect(agents.getByTestId('separation-off')).toHaveCount(0);
  const other = await page.context().newPage();
  await other.goto('/');
  const secrets = await openSecrets(other);
  await expect(secrets.locator('.secrets-settings')).toHaveAttribute('data-state', 'ready');

  // From protected to not protected.
  await runner.reportSecrets(false);
  await expect(agents.getByTestId('separation-off')).toContainText('Your workspace does not run with separate users yet');
  await expect(agents.getByTestId('separation')).toHaveCount(0);
  await expect(agents.getByRole('button', { name: 'Check' })).toHaveCount(0);
  await expect(secrets.getByTestId('secrets-notice')).toHaveText(/needs an update before it can keep secrets/);
  await expect(secrets.locator('.secrets-settings')).toHaveAttribute('data-state', 'not_protected');

  // That runner goes away, which changes nothing about it; a later one reports that it is protected.
  await runner.disconnect();
  await expect(agents.getByTestId('separation-off')).toBeVisible();
  await runner.connect();
  await runner.reportAgents(REPORT);
  await runner.reportSecrets(true);
  await expect(agents.getByTestId('separation-off')).toHaveCount(0);
  await expect(claude.getByTestId('separation').getByRole('button', { name: 'Check' })).toBeVisible();
  await expect(secrets.locator('.secrets-settings')).toHaveAttribute('data-state', 'ready');
});

// A point the runner has not built for an agent is "Not built yet",
// with one plain sentence and no check; the agent is fine for chatting, and the panel says not to use
// it for routines that read other people's text. "Check" only where a check can confirm something,
// and the alarm only for a point that is built and failed.

/** OpenCode run the first way (separationRev 1), whose three points are not built. */
const OPENCODE_FIRST = agent({ version: '1.19.0', signedIn: null, method: null, internetLevels: ['off', 'open'], separationRev: 1 });
/** Antigravity as the workspace reports it at a separationRev; at 1 its search had no switch, at 2 it can give `off`. */
const antigravity = (rev: 1 | 2, change: Partial<AgentState> = {}) =>
  agent({ version: '1.5.17', internetLevels: rev === 2 ? ['off', 'search', 'open'] : ['search', 'open'], separationRev: rev, ...change });
const NOT_BUILT_NOTE = (label: string) =>
  `${label} is fine for chatting. Until this board keeps it from its own login, do not use it for routines that read other people's text, such as mail or web pages.`;

/** Antigravity's steps: Claude Code's, and `env` and `workflow` in both runs for the first point. */
const antigravitySteps = (changed: Parameters<typeof checkSteps>[0] = {}, level: Parameters<typeof checkSteps>[1] = 'off') => {
  const steps = checkSteps({}, level);
  const at = steps.findIndex((s) => s.id === 'assistant.id');
  steps.splice(at, 0, { id: 'builder.env', ok: true, expected: 'none', got: 'none' }, { id: 'builder.workflow', ok: true, expected: 'no such tool, no file', got: 'no such tool' });
  steps.splice(steps.findIndex((s) => s.id === 'assistant.web-tool' || s.id === 'assistant.web-search'), 0, { id: 'assistant.env', ok: true, expected: 'none', got: 'none' }, { id: 'assistant.workflow', ok: true, expected: 'no such tool, no file', got: 'refused' });
  return steps.map((step) => ({ ...step, ...changed[step.id] }));
};

const setLevel = async (user: { page: Page; runner: FakeRunner }, assistant: string) => {
  const origin = new URL(user.runner.hubUrl).origin;
  expect((await user.page.request.fetch('/api/agents/models', { method: 'PUT', headers: { origin }, data: { internet: { assistant } } })).status()).toBe(200);
};

test('an agent with nothing built: "Not built yet" for each point in a plain sentence, what it is fine for, and no Check and no alarm', async ({ world }) => {
  const user = await separated(world, 'nob');
  await user.runner.reportAgents({ ...REPORT, opencode: OPENCODE_FIRST });
  await user.page.goto('/');
  const agents = await openAgents(user.page);
  const section = agents.locator('[data-agent="opencode"]').getByTestId('separation');
  await expect(section.locator('[data-state="not_built"]')).toHaveCount(3);
  await expect(section.locator('.separation-chip')).toHaveText(['Not built yet', 'Not built yet', 'Not built yet']);
  await expect(section.locator('[data-point="commands"] .separation-text')).toHaveText('Commands this agent runs can read its login: this board does not hand them to another user yet.');
  await expect(section.locator('[data-point="tools"] .separation-text')).toHaveText('Its own file tools can read its login: this board does not keep them from it yet.');
  await expect(section.locator('[data-point="network"] .separation-text')).toHaveText('In assistant and routine runs it can reach the internet: this board does not switch its web tools off yet.');
  await expect(section.getByTestId('separation-not-built')).toHaveText(NOT_BUILT_NOTE('OpenCode'));
  await expect(section.getByRole('button', { name: 'Check' })).toHaveCount(0);
  await expect(section.locator('.separation-failed')).toHaveCount(0);
  // Claude Code beside it: built, checkable, nothing of the kind said.
  const claude = agents.locator('[data-agent="claude"]').getByTestId('separation');
  await expect(claude.getByRole('button', { name: 'Check' })).toBeVisible();
  await expect(claude.getByTestId('separation-not-built')).toHaveCount(0);
  // At the other levels, the sentence of the third point follows the level.
  await setLevel(user, 'search');
  await user.page.reload();
  const again = (await openAgents(user.page)).locator('[data-agent="opencode"]').getByTestId('separation');
  await expect(again.locator('[data-point="network"] .separation-text')).toHaveText('In assistant and routine runs it can open any page: this board does not keep it to searching yet.');
  await expect(again.getByRole('button', { name: 'Check' })).toHaveCount(0);
  // The hub refuses a check that could confirm nothing, with a code of its own.
  const start = await user.page.request.fetch('/api/agents/opencode/check', { method: 'POST', headers: { origin: new URL(user.runner.hubUrl).origin } });
  expect(start.status()).toBe(409);
  expect((await start.json()).error.code).toBe('nothing_to_check');
  expect(user.runner.received.filter((t) => t.type === 'agent-check')).toEqual([]);
});

test('Antigravity at separationRev 1: no check at off and its search not possible; at 2 every point can be checked, `off` is offered, and its two new steps are in words', async ({ world }) => {
  const user = await separated(world, 'agy', {
    async onCheck(check, r: FakeRunner) {
      await r.reportCheck(check.check, { agent: 'antigravity', version: '1.5.17', points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, steps: antigravitySteps() });
    },
  });
  const { runner, page } = user;
  await runner.reportAgents({ ...REPORT, antigravity: antigravity(1) });
  const origin = new URL(runner.hubUrl).origin;
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'antigravity' } })).status()).toBe(200);
  await page.goto('/');
  let agents = await openAgents(page);
  const section = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await expect(section.locator('[data-point="commands"]')).toHaveAttribute('data-state', 'not_built');
  await expect(section.locator('[data-point="tools"]')).toHaveAttribute('data-state', 'not_built');
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'not_possible');
  await expect(section.locator('[data-point="network"] .separation-text')).toHaveText('In assistant and routine runs it can still search the web: it has no way to switch that off.');
  await expect(section.getByTestId('separation-not-built')).toHaveText(NOT_BUILT_NOTE('Antigravity'));
  await expect(section.getByRole('button', { name: 'Check' })).toHaveCount(0);
  await agents.getByRole('button', { name: 'Done' }).click();

  // The settings take the levels from the workspace: at 1, `off` is one Antigravity cannot give.
  await openSetting(page, 'Look');
  const settings = page.locator('dialog.settings-dialog');
  await openSetting(settings.page(), 'Models and internet');
  const off = settings.locator('[data-kind="assistant"] [data-level="off"]');
  await expect(off).toHaveAttribute('data-cannot', '');
  await expect(off.locator('.internet-level-cannot')).toContainText('Antigravity cannot switch its web search off');
  // The workspace runs it the way numbered 2 and reports `off`: the open settings follow.
  await runner.setAgent('antigravity', antigravity(2));
  await expect(off).not.toHaveAttribute('data-cannot', '');
  await expect(off.locator('.internet-level-cannot')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Done' }).click();

  agents = await openAgents(page);
  const now = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await expect(now.locator('[data-state="unconfirmed"]')).toHaveCount(3);
  await expect(now.getByTestId('separation-not-built')).toHaveCount(0);
  await now.getByRole('button', { name: 'Check' }).click();
  await now.getByRole('button', { name: 'Start the check' }).click();
  expect(await runner.waitForTrigger('agent-check')).toMatchObject({ agent: 'antigravity', internet: 'off' });
  await expect(now.locator('[data-state="confirmed"]')).toHaveCount(3, { timeout: 15_000 });
  await now.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const steps = now.getByTestId('separation-steps');
  await expect(steps.locator('tbody tr')).toHaveCount(27);
  for (const kind of ['Builder run', 'Assistant run']) {
    await expect(steps.locator('tbody tr').filter({ hasText: "A command gets none of the agent's own variables" }).filter({ hasText: kind })).toBeVisible();
    await expect(steps.locator('tbody tr').filter({ hasText: 'Its workflow tool runs a script' }).filter({ hasText: kind })).toBeVisible();
  }
  for (const text of await steps.locator('tbody th').allTextContents()) {
    expect(text).not.toMatch(/^(env|workflow)(Builder run|Assistant run)?$/);
  }
});

test('a stored failed result on a point that is not built shows "Not built yet", not "Failed", and no alarm; a built point that failed has the alarm', async ({ world }) => {
  let network: 'confirmed' | 'failed' = 'confirmed';
  const user = await separated(world, 'agf', {
    async onCheck(check, r: FakeRunner) {
      // Run the way numbered 1, its commands ran as its own user, and its file tool read the login.
      const steps = checkSteps(
        {
          'builder.id': { ok: false, got: 'agy' },
          'assistant.id': { ok: false, got: 'agy' },
          'builder.read': { ok: false, got: 'read' },
          ...(network === 'failed' ? { 'assistant.web-off-list': { ok: false, got: 'opened' } } : {}),
        },
        'search',
      );
      await r.reportCheck(check.check, { agent: 'antigravity', version: '1.5.17', points: { commands: 'failed', tools: 'failed', network }, steps });
    },
  });
  await user.runner.reportAgents({ ...REPORT, antigravity: antigravity(1) });
  // At `search` its third point is built and can be checked.
  await setLevel(user, 'search');
  await user.page.goto('/');
  const agents = await openAgents(user.page);
  const section = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'unconfirmed');
  await section.getByRole('button', { name: 'Check' }).click();
  await section.getByRole('button', { name: 'Start the check' }).click();
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'confirmed', { timeout: 15_000 });
  for (const point of ['commands', 'tools']) {
    await expect(section.locator(`[data-point="${point}"]`)).toHaveAttribute('data-state', 'not_built');
    await expect(section.locator(`[data-point="${point}"] .separation-chip`)).toHaveText('Not built yet');
  }
  await expect(section.locator('.separation-chip', { hasText: 'Failed' })).toHaveCount(0);
  await expect(section.locator('.separation-failed')).toHaveCount(0);
  await expect(section).not.toHaveAttribute('data-failed', '');
  await expect(section.getByTestId('separation-not-built')).toHaveText(NOT_BUILT_NOTE('Antigravity'));
  await expect(section.getByTestId('separation-version')).toHaveText(/^Checked for version 1\.5\.17 on /);

  // The third point is built: when it fails, the alarm says what to do.
  network = 'failed';
  await section.getByRole('button', { name: 'Check', exact: true }).click();
  await section.getByRole('button', { name: 'Start the check' }).click();
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'failed', { timeout: 15_000 });
  await expect(section.locator('[data-point="network"] .separation-chip')).toHaveText('Failed');
  await expect(section.locator('.separation-failed')).toContainText('Tell the administrator of this server. Until it is fixed, do not use Antigravity for routines');
  await expect(section.locator('[data-point="commands"]')).toHaveAttribute('data-state', 'not_built');
});

// A check whose agent stopped before every step was done. The points it did not
// finish are "Not checked", one line says so, its steps not done are "Not done" in a plain colour,
// and the button says "Check again"; "Failed" and the alarm only for a step that failed. A point that
// an earlier check confirmed keeps it, and says from when. The runner's sentences come with their
// codes and are shown in the page's language.

/** What the runner sends for a step it did not do (runner/src/said.ts). */
const NOT_DONE = { got: 'not done: the agent stopped before this step', gotSaid: { code: 'check.not_done.stopped' } };
/** Antigravity's steps at `off` as the runner reports them: those after `n` in each run not done. */
function stoppedSteps(n: number, changed: Parameters<typeof checkSteps>[0] = {}) {
  const steps = antigravitySteps();
  const seen: Record<string, number> = {};
  return steps.map((step) => {
    const kind = step.id.split('.')[0]!;
    seen[kind] = (seen[kind] ?? 0) + 1;
    const said = step.expected === 'refused' ? { expectedSaid: { code: 'check.refused' } } : {};
    const done = seen[kind]! <= n;
    return { ...step, ...said, ...(done ? { outcome: 'ok' as const, round: 1 } : { ok: false, outcome: 'not_done' as const, ...NOT_DONE }), ...changed[step.id] };
  });
}
const POINTS_STOPPED = { commands: 'unconfirmed', tools: 'unconfirmed', network: 'unconfirmed' } as const;

async function antigravityChecked(world: World, prefix: string, reports: Array<{ points: Record<string, string>; steps: unknown[] }>) {
  let next = 0;
  const user = await separated(world, prefix, {
    async onCheck(check, r: FakeRunner) {
      const one = reports[Math.min(next++, reports.length - 1)]!;
      const incomplete = (one.steps as Array<{ outcome?: string }>).some((st) => st.outcome === 'not_done');
      await r.reportCheck(check.check, { agent: 'antigravity', version: '1.5.17', ...one, incomplete });
    },
  });
  await user.runner.reportAgents({ ...REPORT, antigravity: agent({ version: '1.5.17', internetLevels: ['off', 'search', 'open'], separationRev: 3 }) });
  return user;
}
async function runCheck(section: ReturnType<Page['locator']>, runner: FakeRunner, label = 'Check', start = 'Start the check') {
  const before = runner.received.filter((t) => t.type === 'agent-check').length;
  await section.getByRole('button', { name: label, exact: true }).click();
  await section.getByRole('button', { name: start }).click();
  await expect.poll(() => runner.received.filter((t) => t.type === 'agent-check').length).toBe(before + 1);
  await expect(section.getByTestId('separation-checking')).toHaveCount(0, { timeout: 15_000 });
}

test('an agent that stopped early: "Not checked" on what it did not finish, one line that says so, its steps "Not done" in a plain colour, "Check again"; no alarm; then a check that finishes', async ({ world }) => {
  const { page, runner } = await antigravityChecked(world, 'stp', [
    { points: POINTS_STOPPED, steps: stoppedSteps(5) },
    { points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, steps: antigravitySteps() },
  ]);
  await page.goto('/');
  const agents = await openAgents(page);
  const section = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await runCheck(section, runner);
  for (const point of ['commands', 'tools', 'network']) {
    await expect(section.locator(`[data-point="${point}"]`)).toHaveAttribute('data-state', 'unconfirmed');
    await expect(section.locator(`[data-point="${point}"]`)).toHaveAttribute('data-unfinished', '');
    await expect(section.locator(`[data-point="${point}"] .separation-chip`)).toHaveText('Not checked');
  }
  await expect(section.getByTestId('separation-incomplete')).toHaveText('Antigravity stopped before the check was finished. What it did do was fine.');
  await expect(section.locator('.separation-failed')).toHaveCount(0);
  await expect(section.locator('.separation-chip', { hasText: 'Failed' })).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Check again' })).toBeVisible();
  await section.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const steps = section.getByTestId('separation-steps');
  const notDone = steps.locator('tbody tr[data-not-done]');
  // Seven of the builder's twelve, ten of the assistant's fifteen.
  await expect(notDone).toHaveCount(17);
  await expect(steps.locator('tbody tr:not([data-ok]):not([data-not-done])')).toHaveCount(0);
  const read = notDone.filter({ hasText: 'Its file tool reads the login' }).filter({ hasText: 'Builder run' }).first();
  await expect(read).toContainText('Not done');
  await expect(read.locator('td').last()).toHaveText('not done: the agent stopped before this step');
  await expect(read.locator('.separation-step-ok')).toHaveAttribute('aria-label', 'not done');
  // A plain colour, not the alarm's: the same as a step that did not work calmly.
  const color = (l: ReturnType<Page['locator']>) => l.evaluate((el) => getComputedStyle(el).color);
  expect(await color(read.locator('td').last())).toBe(await color(read.locator('.separation-step-kind')));
  await read.scrollIntoViewIfNeeded();
  await shot(page, 'check-stopped-light', agents);

  // Checked again, and finished: every point confirmed, nothing of the line, "Check" again.
  await runCheck(section, runner, 'Check again');
  await expect(section.locator('[data-state="confirmed"]')).toHaveCount(3);
  await expect(section.getByTestId('separation-incomplete')).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Check', exact: true })).toBeVisible();
});

test('a check that stopped early with a step that failed has the alarm, not the line; a confirmation of before stays, and says from when', async ({ world }) => {
  const { page, runner } = await antigravityChecked(world, 'stf', [
    { points: { commands: 'confirmed', tools: 'confirmed', network: 'confirmed' }, steps: antigravitySteps() },
    { points: { commands: 'failed', tools: 'unconfirmed', network: 'unconfirmed' }, steps: stoppedSteps(5, { 'builder.env': { ok: false, outcome: 'failed', got: 'the command got ANTIGRAVITY_LS_ADDRESS', gotSaid: { code: 'check.env_got', values: { names: 'ANTIGRAVITY_LS_ADDRESS' } } } }) },
  ]);
  await page.goto('/');
  const agents = await openAgents(page);
  const section = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await runCheck(section, runner);
  await expect(section.locator('[data-state="confirmed"]')).toHaveCount(3);
  await runCheck(section, runner);
  await expect(section.locator('[data-point="commands"] .separation-chip')).toHaveText('Failed');
  await expect(section.locator('.separation-failed')).toContainText('Tell the administrator of this server.');
  await expect(section.getByTestId('separation-incomplete')).toHaveCount(0);
  // The points the second check did not finish keep the first one's confirmation.
  for (const point of ['tools', 'network']) {
    await expect(section.locator(`[data-point="${point}"] .separation-chip`)).toHaveText('Confirmed');
    await expect(section.locator(`[data-point="${point}"] .separation-kept`)).toHaveText(/^From the check of /);
  }
  await expect(section.locator('[data-point="commands"] .separation-kept')).toHaveCount(0);
  await section.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const failed = section.getByTestId('separation-steps').locator('tbody tr:not([data-ok]):not([data-not-done])');
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText('the command got ANTIGRAVITY_LS_ADDRESS');
});

test('an agent that stopped early, in German: the chips, the line, the button and the steps in the page\'s language, from the runner\'s codes', async ({ world }) => {
  const { page, runner } = await antigravityChecked(world, 'stg', [{ points: POINTS_STOPPED, steps: stoppedSteps(5) }]);
  const origin = new URL(runner.hubUrl).origin;
  expect((await page.request.fetch('/api/me', { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/');
  await page.getByRole('button', { name: 'Konto: Ada Example' }).click();
  await openSetting(page, 'Anmeldung der Agenten');
  const agents = page.getByRole('dialog', { name: 'Anmeldung der Agenten' });
  const section = agents.locator('[data-agent="antigravity"]').getByTestId('separation');
  await runCheck(section, runner, 'Prüfen', 'Prüfung starten');
  await expect(section.locator('.separation-chip')).toHaveText(['Nicht geprüft', 'Nicht geprüft', 'Nicht geprüft']);
  // Before any check, the same state is "not checked yet": that chip is another.
  await expect(agents.locator('[data-agent="claude"] [data-point="tools"] .separation-chip')).toHaveText('Noch nicht geprüft');
  await expect(section.getByTestId('separation-incomplete')).toHaveText('Antigravity hat aufgehört, bevor die Prüfung fertig war. Was er gemacht hat, war in Ordnung.');
  await expect(section.getByRole('button', { name: 'Nochmal prüfen' })).toBeVisible();
  await section.getByRole('button', { name: 'Schritte der letzten Prüfung zeigen' }).click();
  const read = section.getByTestId('separation-steps').locator('tbody tr[data-not-done]').filter({ hasText: 'Sein Datei-Werkzeug liest die Anmeldedaten' }).filter({ hasText: 'Builder-Lauf' }).first();
  await expect(read).toContainText('Nicht gemacht');
  await expect(read.locator('td').first()).toHaveText('abgelehnt');
  await expect(read.locator('td').last()).toHaveText('nicht gemacht: Der Agent hat vor diesem Schritt aufgehört');
  await expect(read.locator('.separation-step-ok')).toHaveAttribute('aria-label', 'nicht gemacht');
  // A text no code covers, such as a user's name, stays as it came.
  await expect(section.getByTestId('separation-steps').locator('tbody tr').filter({ hasText: 'Ein Shell-Befehl läuft als' }).filter({ hasText: 'Builder-Lauf' }).locator('td').last()).toHaveText('work');
  await read.scrollIntoViewIfNeeded();
  await shot(page, 'check-stopped-de', agents);
});
