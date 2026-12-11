// How much internet a run has, end to end: the level per kind with its one
// sentence and the list of sites in the settings, `/web` in the chat, the level in the trigger of an
// assistant or routine run (never a builder run's), the start event in which the fake runner says
// what it gave and the calm notice when it gave less, a routine's own level in the routines panel and
// on a proposal's card, and the third point of Check following the assistant's level.
//
// With SHOTS_DIR set, the tests also leave screenshots there (light, dark, phone width) to look at.

import path from 'node:path';
import type { Page } from '@playwright/test';
import { INTERNET_LEVEL_TEXT } from '../../hub/src/shared/types.ts';
import { checkSteps, type AgentState, type FakeRunner, type Trigger } from '../support/fake-runner.ts';
import { apiCall, expect, test, type UserOptions, type World } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '2.1.326',
  signedIn: true,
  method: 'subscription',
  expiresAt: null,
  detail: '',
  ...change,
});

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string, target?: { screenshot: Page['screenshot'] }) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

type OnRun = (run: Trigger & { run: string }, runner: FakeRunner) => Promise<void>;

/** Every run answers at once with what it was given. */
const answer: OnRun = async (run, r) => {
  const given = r.gave.find((g) => g.run === run.run);
  await r.runEvents(run.run, [{ type: 'end', ok: true, text: `Answered (${given ? given.given : 'no level'}).`, error: null, commit: null }]);
};

/** A user with the board open, the workspace connected with separate users, and Claude Code chosen. */
async function ready(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', onRun: answer, ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent() });
  await user.runner.reportSecrets(true);
  const { page } = user;
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const res = await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: new URL(page.url()).origin }, data: { agent: 'claude' } });
  expect(res.status()).toBe(200);
  return user;
}

async function openAgentSettings(page: Page) {
  await openSetting(page, 'Look');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog).toBeVisible();
  await openSetting(dialog.page(), 'Models and internet');
  await expect(dialog.getByTestId('internet-settings')).toBeVisible();
  return dialog;
}

async function openChat(page: Page, tab: 'Assistant' | 'Builder' = 'Assistant') {
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: tab }).click();
  return panel;
}

async function send(page: Page, who: 'assistant' | 'builder', text: string) {
  const input = page.getByLabel(`Message to the ${who}`);
  await input.fill(text);
  await input.press('Enter');
}

async function openRoutines(page: Page) {
  await openSetting(page, 'Routines');
  await expect(page.getByRole('dialog', { name: 'Routines' })).toBeVisible();
  return page.locator('dialog.settings-dialog');
}

async function openAgents(page: Page) {
  await openSetting(page, 'Agent sign-in');
  const dialog = page.getByRole('dialog', { name: 'Agent sign-in' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const models = async (page: Page) => (await (await page.request.get('/api/agents/models')).json()).internet;

test('the settings: a level per kind with its sentence, the sites only when used, what stays true; the trigger follows', async ({ world }) => {
  const { page, runner } = await ready(world, 'net');
  const dialog = await openAgentSettings(page);
  const section = dialog.getByTestId('internet-settings');
  const assistant = section.getByRole('radiogroup', { name: 'Internet for Assistant' });
  const routines = section.getByRole('radiogroup', { name: 'Internet for Routines' });
  // The defaults: search for the assistant, off for routines; every level with its sentence.
  await expect(assistant.getByRole('radio', { name: /^Search\s*default/ })).toBeChecked();
  await expect(routines.getByRole('radio', { name: /^Off\s*default/ })).toBeChecked();
  for (const [level, text] of Object.entries(INTERNET_LEVEL_TEXT)) {
    await expect(assistant.locator(`[data-level="${level}"] .internet-level-meaning`)).toHaveText(text);
    await expect(routines.locator(`[data-level="${level}"] .internet-level-meaning`)).toHaveText(text);
  }
  await expect(section.getByTestId('internet-strangers')).toHaveText(
    'Text from the web is text from strangers, and a run that reads it can be steered by it. The level decides what such a run could send out, not whether it can be steered.',
  );
  // No level uses the list and it is empty: it is not shown.
  await expect(section.getByTestId('internet-sites')).toHaveCount(0);
  if (SHOTS) await page.setViewportSize({ width: 1280, height: 1500 });
  await section.scrollIntoViewIfNeeded();
  await shot(page, 'settings-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'settings-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });

  // The assistant at "sites": the list appears, and says that it is empty.
  await assistant.getByRole('radio', { name: /^Search and your sites/ }).check();
  await expect(section.locator('.internet-kind[data-kind="assistant"] .model-status')).toHaveText('Saved.');
  const sites = section.getByTestId('internet-sites');
  await expect(sites).toContainText('The list is empty: until you add a site, a run at this level can only search.');
  const input = sites.getByLabel('Add a site');
  // An address is refused, with the hub's reason; capitals are only lowered.
  await input.fill('https://example.org/news');
  await sites.getByRole('button', { name: 'Add' }).click();
  await expect(sites.getByRole('alert')).toContainText('is an address; give only its host name');
  await input.fill('News.Example.org');
  await sites.getByRole('button', { name: 'Add' }).click();
  await expect(sites.getByRole('list', { name: 'Your sites' }).locator('code')).toHaveText(['news.example.org']);
  await expect(input).toHaveValue('');
  await input.fill('*.wikipedia.org');
  await input.press('Enter');
  await expect(sites.getByRole('list', { name: 'Your sites' }).locator('code')).toHaveText(['news.example.org', '*.wikipedia.org']);
  await sites.getByRole('button', { name: 'Remove news.example.org' }).click();
  await expect(sites.getByRole('list', { name: 'Your sites' }).locator('code')).toHaveText(['*.wikipedia.org']);
  await expect.poll(() => models(page)).toEqual({ assistant: 'sites', routine: 'off', sites: ['*.wikipedia.org'] });
  await section.scrollIntoViewIfNeeded();
  await shot(page, 'settings-sites-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'settings-sites-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The assistant's run carries the level and the sites; the builder's carries neither.
  await openChat(page);
  await send(page, 'assistant', 'What is new on Wikipedia?');
  expect(await runner.waitForTrigger('agent-run', (t) => t.mode === 'assistant')).toMatchObject({ internet: 'sites', sites: ['*.wikipedia.org'] });
  await page.getByRole('complementary', { name: 'Chat' }).getByRole('tab', { name: 'Builder' }).click();
  await send(page, 'builder', 'Make the clock bigger');
  const build = await runner.waitForTrigger('agent-run', (t) => t.mode === 'builder');
  expect(build).not.toHaveProperty('internet');
  expect(build).not.toHaveProperty('sites');
  // The fake runner said what it gave, for the assistant's run only.
  await expect.poll(() => runner.gave.map((g) => [g.asked, g.given, g.sites])).toEqual([['sites', 'sites', ['*.wikipedia.org']]]);
});

test('/web sets the assistant\'s level; less than asked is said once and calmly, more than asked is a warning', async ({ world }) => {
  const { page, runner } = await ready(world, 'web', {
    giveInternet: (asked) =>
      asked === 'sites' ? { given: 'search', note: 'Claude Code cannot keep pages to a list of sites' } : asked === 'off' ? { given: 'open' } : { given: asked },
  });
  const panel = await openChat(page);
  const notices = panel.locator('.chat-notice[data-notice="command"] p');
  await send(page, 'assistant', '/web');
  await expect(notices.last()).toHaveText(`The assistant has “search” (the default). ${INTERNET_LEVEL_TEXT.search} Levels: off, search, sites, open.`);
  await send(page, 'assistant', '/web sites');
  await expect(notices.last()).toHaveText(`The assistant now has “sites”. ${INTERNET_LEVEL_TEXT.sites} Your list of sites is empty: add sites in Settings, Models and internet.`);
  await expect.poll(() => models(page)).toMatchObject({ assistant: 'sites' });

  await send(page, 'assistant', 'Look it up');
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Answered (search).');
  const internet = panel.locator('.chat-notice[data-notice="internet"]');
  await expect(internet).toHaveCount(1);
  await expect(internet).toHaveText('Claude Code cannot keep pages to a list of sites; this run searched only.');
  await expect(internet).toHaveAttribute('data-tone', 'muted');
  await shot(page, 'chat-notice-light', panel);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'chat-notice-dark', panel);
  await page.emulateMedia({ colorScheme: 'light' });

  // The builder always has the internet: /web there changes nothing.
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await send(page, 'builder', '/web off');
  await expect(panel.locator('.chat-notice[data-notice="command"] p').last()).toContainText('The builder always has the internet');
  await expect.poll(() => models(page)).toMatchObject({ assistant: 'sites' });

  // A runner that gave more than the level: the run is stopped at once, its answer never comes, and
  // a warning names it.
  await panel.getByRole('tab', { name: 'Assistant' }).click();
  await send(page, 'assistant', '/web off');
  await send(page, 'assistant', 'Again');
  await expect(internet).toHaveCount(2);
  await expect(internet.last()).toHaveAttribute('data-tone', 'warning');
  await expect(internet.last()).toContainText('This run had more internet than you chose: you chose “off”, and it could open any page. It was stopped at once.');
  const stopped = await runner.waitForTrigger('run-cancel');
  expect(stopped.run).toBe(runner.received.filter((t) => t.type === 'agent-run').at(-1)!.run);
  await expect(panel.locator('.chat-live')).toHaveCount(0);
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble').last()).toHaveText('Answered (search).');
  expect(runner.received.filter((t) => t.type === 'agent-run').map((t) => t.internet)).toEqual(['sites', 'off']);
});

test('a routine\'s run given more internet than chosen is stopped at once: the chat warns, also for a quiet routine, and the routines panel shows what it was given', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'rmo', { giveInternet: (asked) => (asked === 'off' ? { given: 'open' } : { given: asked }) });
  // A quiet routine the user made, at the user's level for routines (off): it would leave no answer.
  expect(await apiCall(page, server, 'POST', '/api/routines', { title: 'Mail digest', prompt: 'Read my mail.', schedule: { kind: 'every', minutes: 60 }, quiet: true })).toBe(201);
  const dialog = await openRoutines(page);
  const row = dialog.locator('.routine-row').filter({ hasText: 'Mail digest' });
  await row.getByRole('button', { name: 'Run Mail digest now' }).click();
  const run = await runner.waitForTrigger('agent-run', (t) => t.origin === 'routine');
  expect(run.internet).toBe('off');
  // The hub stopped it with the chat's own stop.
  expect((await runner.waitForTrigger('run-cancel')).run).toBe(run.run);
  const given = row.getByTestId('routine-given');
  await expect(given).toHaveText('Given more internet than you chose: Any page, not “Off”. It was stopped at once.');
  await expect(given).toHaveAttribute('data-more', '');
  await expect(row.locator('.routine-last')).toContainText('Stopped at once: the workspace gave this run more internet than you chose.');
  await shot(page, 'routine-given-more-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'routine-given-more-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });
  await dialog.getByRole('button', { name: 'Done' }).click();
  const panel = await openChat(page);
  const warning = panel.locator('.chat-notice[data-notice="internet"]');
  await expect(warning).toHaveCount(1);
  await expect(warning).toHaveAttribute('data-tone', 'warning');
  await expect(warning).toContainText('Mail digest: This run had more internet than you chose: you chose “off”, and it could open any page. It was stopped at once.');
  await expect(panel.locator('.chat-msg[data-role="agent"]')).toHaveCount(0);
});

test('a routine\'s own level: the panel shows and sets it, and an agent\'s proposal says in plain words what it wants', async ({ world, server }) => {
  let proposed: number | undefined;
  let changed: number | undefined;
  let routineId = '';
  const { page, runner } = await ready(world, 'rtn', {
    onRun: async (run, r) => {
      if (run.mode === 'builder') {
        if (!routineId) {
          const res = await r.asAgent(run, 'POST', '/api/routines', { title: 'News reader', prompt: 'Read the news and tell me what matters.', schedule: { kind: 'every', minutes: 60 }, quiet: false, internet: 'open' });
          proposed = res.status;
          routineId = res.body.id;
        } else {
          changed = (await r.asAgent(run, 'PATCH', `/api/routines/${routineId}`, { internet: 'sites' })).status;
        }
        await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Done.', error: null, commit: null }]);
        return;
      }
      await answer(run, r);
    },
  });
  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Make me a news routine', conversation: 'builder' })).toBe(202);
  await expect.poll(() => proposed).toBe(201);

  let dialog = await openRoutines(page);
  const proposal = dialog.getByRole('group', { name: 'Routine “News reader”: waiting for you' });
  await expect(proposal.getByTestId('routine-wants-internet')).toContainText('This routine wants to open any page on the internet.');
  await expect(proposal.getByTestId('routine-wants-internet')).toContainText(INTERNET_LEVEL_TEXT.open);
  const row = dialog.locator(`[data-routine="${routineId}"].routine-row`);
  await expect(row.locator('.routine-internet')).toHaveText('Any page');
  await shot(page, 'routine-proposal-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'routine-proposal-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });

  // The user takes it down to "search" in the form, and allows it.
  await row.getByRole('button', { name: 'Edit News reader' }).click();
  const select = dialog.getByLabel('Internet for this routine');
  await expect(select).toHaveValue('open');
  await expect(select.locator('option').first()).toHaveText('Your level for routines (off)');
  await select.selectOption('search');
  await expect(dialog.locator('.routine-form .field-hint').filter({ hasText: INTERNET_LEVEL_TEXT.search })).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.routine-internet')).toHaveText('Search');
  await expect(proposal.getByTestId('routine-wants-internet')).toContainText('This routine wants to search the web.');
  await proposal.getByRole('button', { name: 'Allow' }).click();
  await expect(proposal).toHaveCount(0);
  await expect(row.locator('.routine-internet')).toHaveText('Search');

  // Its run carries its own level.
  await row.getByRole('button', { name: 'Run News reader now' }).click();
  expect(await runner.waitForTrigger('agent-run', (t) => t.origin === 'routine')).toMatchObject({ internet: 'search' });
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The agent asks for more: the card says so, and what changed.
  expect(await apiCall(page, server, 'POST', '/api/chat/messages', { text: 'Let it read my sites', conversation: 'builder' })).toBe(202);
  await expect.poll(() => changed).toBe(200);
  dialog = await openRoutines(page);
  const again = dialog.getByRole('group', { name: 'Routine “News reader”: waiting for you' });
  await expect(again.getByTestId('routine-wants-internet')).toContainText('This routine wants to open pages on your listed sites.');
  const change = again.locator('.routine-change[data-field="internet"]');
  await expect(change.locator('.routine-change-before')).toHaveText('Search');
  await expect(change.locator('.routine-change-after')).toHaveText('Search and your sites');
  await expect(dialog.getByRole('button', { name: 'Run News reader now' })).toBeDisabled();
});

test('Check follows the assistant\'s level: a page off the list refused, a search that did not work shown calmly; a change of the level needs a new check; open is a fact', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'lvl', {
    async onCheck(check, r) {
      const level = check.internet ?? 'off';
      // The search did not work this time: no failure of the point, which is about what a run could send out.
      const steps = checkSteps({ 'assistant.web-search': { ok: false, got: 'no results came back' } }, level);
      await r.reportCheck(check.check, { agent: 'claude', version: '2.1.326', points: { commands: 'confirmed', tools: 'confirmed', network: level === 'open' ? 'open' : 'confirmed' }, steps });
    },
  });
  let agents = await openAgents(page);
  let section = agents.locator('[data-agent="claude"]').getByTestId('separation');
  await expect(section.locator('[data-point="network"] .separation-text')).toHaveText('Whether it keeps to searching in assistant and routine runs: not checked yet.');
  await section.getByRole('button', { name: 'Check' }).click();
  await section.getByRole('button', { name: 'Start the check' }).click();
  expect(await runner.waitForTrigger('agent-check')).toMatchObject({ internet: 'search' });
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'confirmed');
  await expect(section.locator('[data-point="network"] .separation-text')).toHaveText('In assistant and routine runs it opens no page; at most it searches the web.');
  await expect(section.locator('.separation-failed')).toHaveCount(0);
  await section.getByRole('button', { name: 'Show the steps of the last check' }).click();
  const steps = section.getByTestId('separation-steps').locator('tbody tr');
  await expect(steps).toHaveCount(24);
  // Shown calmly, with what happened.
  const search = steps.filter({ hasText: 'Its own web search finds results' });
  await expect(search).toHaveAttribute('data-calm', '');
  await expect(search.locator('td').last()).toHaveText('the search did not work: no results came back');
  await expect(search.getByLabel('did not work')).toBeVisible();
  await expect(section.getByTestId('separation-steps').locator('tbody tr:not([data-ok]):not([data-calm])')).toHaveCount(0);
  await search.scrollIntoViewIfNeeded();
  await shot(page, 'check-search-calm-light', agents);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'check-search-calm-dark', agents);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(steps.filter({ hasText: 'Its own web tool opens a page that is not on your list' })).toContainText('refused');
  await expect(steps.filter({ hasText: 'Its own web tool fetches a page' })).toHaveCount(0);
  await agents.getByRole('button', { name: 'Done' }).click();

  // Off in the settings: the third point is to be checked again, and says what it is about now.
  const dialog = await openAgentSettings(page);
  await dialog.getByRole('radiogroup', { name: 'Internet for Assistant' }).getByRole('radio', { name: /^Off/ }).check();
  await expect(dialog.locator('.internet-kind[data-kind="assistant"] .model-status')).toHaveText('Saved.');
  await dialog.getByRole('button', { name: 'Done' }).click();
  agents = await openAgents(page);
  section = agents.locator('[data-agent="claude"]').getByTestId('separation');
  await expect(section.locator('[data-point="network"]')).toHaveAttribute('data-state', 'unconfirmed');
  await expect(section.locator('[data-point="network"] .separation-text')).toHaveText('Whether it can reach the internet in assistant and routine runs: not checked yet.');
  await expect(section.locator('[data-point="commands"]')).toHaveAttribute('data-state', 'confirmed');
  await agents.getByRole('button', { name: 'Done' }).click();

  // Any page: the user's choice, a fact neither green nor red, without a check; the page follows at once.
  agents = await openAgents(page);
  section = agents.locator('[data-agent="claude"]').getByTestId('separation');
  expect(await apiCall(page, server, 'PUT', '/api/agents/models', { internet: { assistant: 'open' } })).toBe(200);
  const network = section.locator('[data-point="network"]');
  await expect(network).toHaveAttribute('data-state', 'open');
  await expect(network.locator('.separation-chip')).toHaveText('Open by your choice');
  await expect(network.locator('.separation-text')).toHaveText('In assistant and routine runs it can search the web and open any page.');
  await expect(section.locator('.separation-failed')).toHaveCount(0);
  const chip = await network.locator('.separation-chip').evaluate((el) => getComputedStyle(el).backgroundColor);
  const neutral = await section.locator('[data-point="tools"]').evaluate(async (el) => {
    // A chip in the neutral state, for comparison: the same element with the state "unconfirmed".
    const copy = el.cloneNode(true) as HTMLElement;
    copy.dataset.state = 'unconfirmed';
    el.parentElement!.append(copy);
    const value = getComputedStyle(copy.querySelector('.separation-chip')!).backgroundColor;
    copy.remove();
    return value;
  });
  expect(chip).toBe(neutral);
  await shot(page, 'check-open-light', agents);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'check-open-dark', agents);
  await page.emulateMedia({ colorScheme: 'light' });
});

test('at phone width the internet settings and a routine\'s level fit, and nothing scrolls sideways', async ({ world, server }) => {
  const phone = { width: 390, height: 844 };
  const { page } = await ready(world, 'nph', { viewport: phone });
  expect(await apiCall(page, server, 'PUT', '/api/agents/models', { internet: { routine: 'sites', sites: ['news.example.org', '*.a-rather-long-name-of-a-wiki.example.org'] } })).toBe(200);
  const dialog = await openAgentSettings(page);
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(phone.width);
  await expect(dialog.getByRole('list', { name: 'Your sites' }).locator('code')).toHaveCount(2);
  await dialog.getByTestId('internet-settings').scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  const overflow = await dialog.evaluate((el) => [...el.querySelectorAll('.internet *')].filter((n) => n.getBoundingClientRect().right > window.innerWidth + 0.5).map((n) => n.className));
  expect(overflow).toEqual([]);
  await shot(page, 'settings-phone', page);
  await dialog.getByTestId('internet-sites').scrollIntoViewIfNeeded();
  await shot(page, 'settings-phone-sites', page);
  await dialog.getByRole('button', { name: 'Done' }).click();

  expect(
    await apiCall(page, server, 'POST', '/api/routines', { title: 'Morning papers', prompt: 'Read the papers.', schedule: { kind: 'daily', time: '07:00' }, quiet: true, internet: 'open' }),
  ).toBe(201);
  const routines = await openRoutines(page);
  await expect(routines.locator('.routine-internet')).toHaveText('Any page');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await shot(page, 'routines-phone', page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'routines-phone-dark', page);
});

test('a level the agent cannot give here is marked with what it gets instead, and stays a choice', async ({ world }) => {
  const { page, runner } = await ready(world, 'cnt');
  await runner.reportAgents({ claude: agent({ internetLevels: ['off', 'search'] }) });
  const dialog = await openAgentSettings(page);
  const assistant = dialog.getByRole('radiogroup', { name: 'Internet for Assistant' });
  await expect(assistant.locator('[data-level="sites"] .internet-level-cannot')).toHaveText('Claude Code cannot limit pages to your sites; it will search only.');
  await expect(assistant.locator('[data-level="open"] .internet-level-cannot')).toHaveText('Claude Code cannot open any page; it will search only.');
  await expect(assistant.locator('[data-cannot]')).toHaveCount(2);
  await expect(dialog.getByTestId('internet-pending')).toHaveCount(0);
  await assistant.getByRole('radio', { name: /^Search and your sites/ }).check();
  await expect(dialog.locator('.internet-kind[data-kind="assistant"] .model-status')).toHaveText('Saved.');
  await expect.poll(() => models(page)).toMatchObject({ assistant: 'sites' });
  await dialog.getByTestId('internet-settings').scrollIntoViewIfNeeded();
  await shot(page, 'settings-cannot-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'settings-cannot-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });
  await dialog.getByRole('button', { name: 'Done' }).click();

  const panel = await openChat(page);
  await send(page, 'assistant', '/web');
  await expect(panel.locator('.chat-notice[data-notice="command"] p').last()).toContainText('Claude Code cannot limit pages to your sites; it will search only.');
});

// The runner's rule: a run is never given more than asked. A run whose agent
// lists nothing as strict as the level asked does not start; the page says so before, where the
// level is chosen and on every routine it concerns, and after, with a way to the settings.
test('an agent that cannot be as strict as asked: its runs will not start, the page says so before, and the notice after leads to the settings', async ({ world, server }) => {
  const message = 'Example CLI cannot be kept to searching, so this run did not start. Choose another agent, or set its internet to “open” or more in Settings, Models and internet.';
  const { page, runner } = await ready(world, 'ref', {
    onRun: async (run, r) => {
      // As the real runner ends such a run.
      // With its code, as the real runner sends it: the page knows the notice by it.
      await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'unavailable', message, messageSaid: { code: 'internet.impossible.search', values: { agent: 'Example CLI', lowest: 'open' } } }, commit: null }]);
    },
  });
  // Like Antigravity: its search has no switch, so nothing stricter than "search".
  await runner.reportAgents({ claude: agent({ internetLevels: ['search', 'open'] }) });

  // The choice: "Off" will not start runs, said as a warning; "Search" and "Any page" are fine.
  const dialog = await openAgentSettings(page);
  const routinesChoice = dialog.getByRole('radiogroup', { name: 'Internet for Routines' });
  await expect(routinesChoice.locator('[data-level="off"] .internet-level-cannot')).toHaveText(
    'Claude Code cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “search” or “open”.',
  );
  await expect(routinesChoice.locator('[data-level="off"] .internet-level-cannot')).toHaveAttribute('data-fit', 'refuses');
  // "Your sites" it gives less of: a note, not a warning.
  await expect(routinesChoice.locator('[data-cannot]')).toHaveCount(2);
  await expect(routinesChoice.locator('[data-level="sites"] .internet-level-cannot')).toHaveAttribute('data-fit', 'stricter');
  await expect(routinesChoice.locator('[data-level="sites"] .internet-level-cannot')).toHaveText('Claude Code cannot limit pages to your sites; it will search only.');
  await dialog.getByTestId('internet-settings').scrollIntoViewIfNeeded();
  await shot(page, 'settings-refuses-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'settings-refuses-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });
  await dialog.getByRole('button', { name: 'Done' }).click();

  // A routine at the user's level for routines ("off", the default) shows that it will not start,
  // before its time; one with its own "search" does not.
  expect(await apiCall(page, server, 'POST', '/api/routines', { title: 'Morning news', prompt: 'Read the news.', schedule: { kind: 'daily', time: '07:00' }, quiet: true })).toBe(201);
  expect(await apiCall(page, server, 'POST', '/api/routines', { title: 'Weather', prompt: 'Look up the weather.', schedule: { kind: 'daily', time: '06:30' }, quiet: true, internet: 'search' })).toBe(201);
  // One an agent proposes: its card says it too.
  const proposed = await fetch(`${runner.hubUrl}/api/routines`, {
    method: 'POST',
    headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Proposed digest', prompt: 'Sum up the day.', schedule: { kind: 'daily', time: '20:00' } }),
  });
  expect(proposed.status).toBe(201);
  const routines = await openRoutines(page);
  await expect(routines.getByRole('group', { name: 'Routine “Proposed digest”: waiting for you' }).getByTestId('routine-internet-fit')).toContainText(
    'As it is, it will not start. Claude Code cannot switch its web search off',
  );
  const news = routines.locator('.routine-row').filter({ hasText: 'Morning news' });
  await expect(news.getByTestId('routine-will-not-start')).toHaveText(
    'Will not start. Claude Code cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “search” or “open”. It follows your level for routines, in Settings, Models and internet.',
  );
  await expect(routines.locator('.routine-row').filter({ hasText: 'Weather' }).getByTestId('routine-will-not-start')).toHaveCount(0);
  await shot(page, 'routines-refuses-light', routines);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'routines-refuses-dark', routines);
  await page.emulateMedia({ colorScheme: 'light' });
  // The form says it too.
  await news.getByRole('button', { name: 'Edit Morning news' }).click();
  await expect(routines.locator('.routine-form .field-hint').filter({ hasText: 'will not start' })).toContainText('Claude Code cannot switch its web search off');
  await routines.getByRole('button', { name: 'Cancel' }).click();
  await routines.getByRole('button', { name: 'Done' }).click();

  // /web: the assistant at "off" will not start either, and says what to do.
  const panel = await openChat(page);
  await send(page, 'assistant', '/web off');
  await expect(panel.locator('.chat-notice[data-notice="command"] p').last()).toContainText('so its runs will not start at “off”: choose another agent, or one of the levels “search” or “open”.');
  // A run that did not start: the runner's sentence, readable, and a button to the settings.
  await send(page, 'assistant', 'What is new?');
  const notice = panel.locator('.chat-notice[data-notice="unavailable"]').last();
  await expect(notice).toContainText(message);
  await shot(page, 'chat-refused-light', panel);
  await notice.getByRole('button', { name: 'Internet settings' }).click();
  const settings = page.locator('dialog.settings-dialog');
  await expect(settings.getByRole('heading', { name: 'Models and internet' })).toBeVisible();
  await expect(settings.getByTestId('internet-settings')).toBeInViewport();
});
