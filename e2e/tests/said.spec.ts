// What the hub and the runner say to a person, in German:
// the chat's notices and what a run is doing, a run that fails, the greeting of the first visit and
// its suggestions, the agents panel with a sign-in that fails, an agent's state and a check that
// ended without a result, a routine that was skipped, a refresh that did not run, the problems
// panel, a restore that failed, and a widget's restore. A switch of the language
// changes what is on the screen at once.
//
// The German comes from the catalog itself (shell/src/i18n/de.ts), so that these tests go on
// passing when the owner corrects the German. The fake runner sends the codes the real runner sends.

import type { Page } from '@playwright/test';
import { EVENT_RUNS_DEFAULT, type Routine } from '../../shell/src/shared/types.ts';
import { de } from '../../shell/src/i18n/de.ts';
import type { AgentState, Said } from '../support/fake-runner.ts';
import { boardFiles, expect, markPage, isSamePage, PASSWORD, pinned, test, uniqueHandle } from '../support/server.ts';
import { agentChecks, boardHistory, noticeOf, openNotices, openSetting, tileMenuEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';

const catalog: Record<string, string> = de;

const agent = (change: Partial<AgentState> = {}): AgentState => ({ installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '', ...change });

/** A request of the page itself, with its session. */
async function api(page: Page, method: string, url: string, body?: unknown): Promise<number> {
  return page.evaluate(
    async ({ method, url, body }) => (await fetch(url, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).status,
    { method, url, body },
  );
}

/** Puts the account into `language` and loads the board again. */
async function speak(page: Page, language: 'de' | 'en'): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^(Account|Konto): / })).toBeVisible();
  expect(await api(page, 'PUT', '/api/me', { language })).toBe(200);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

const exit3: Said = { code: 'run.cli_exit_output', values: { agent: 'Claude Code', code: '3', output: 'fatal: no network' } };
const reduced: Said = { code: 'internet.reduced.search.off', values: { agent: 'Claude Code' } };
const REDUCED = 'Claude Code cannot search without also opening pages; this run has no web access.';

test('the chat in German: notices of the hub and the runner, what a run is doing, a run that fails; the switch changes them at once', async ({ world }) => {
  const hold: { go?: () => void } = {};
  const { runner, page } = await world.user('kanal', {
    name: 'Greta Beispiel',
    giveInternet: () => ({ given: 'off', note: REDUCED, noteSaid: reduced }),
    async onRun(run, r) {
      if (run.prompt?.includes('Fail')) {
        await r.runEvents(run.run, [{ type: 'activity', label: 'Reading widgets/todo/widget.json', labelSaid: { code: 'activity.reading', values: { what: 'widgets/todo/widget.json' } } }]);
        await new Promise<void>((resolve) => (hold.go = resolve));
        await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'crash', message: 'Claude Code exited with code 3: fatal: no network', messageSaid: exit3 }, commit: null }]);
      } else if (run.prompt?.includes('Expire')) {
        await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Not logged in' }, commit: null }]);
      } else {
        await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Erledigt.', error: null, commit: null }]);
      }
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent() });
  await speak(page, 'de');
  expect(await api(page, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);

  await page.getByRole('button', { name: G('Chat') }).click();
  const chat = page.getByRole('complementary', { name: G('Chat') });
  const input = chat.getByRole('textbox', { name: G('Message to the assistant') });
  await input.fill('Fail now');
  await input.press('Enter');
  // What the run is doing, in German, while it goes.
  await expect(chat.locator('.chat-activity')).toContainText(G('Reading {what}', { what: 'widgets/todo/widget.json' }));
  hold.go?.();
  const failed = chat.locator('[data-notice="failed"]');
  await expect(failed.locator('.chat-notice-text')).toHaveText(G('{agent} exited with code {code}: {output}', { agent: 'Claude Code', code: '3', output: 'fatal: no network' }));
  // Less internet than asked: the runner's reason in German, inside the hub's sentence.
  const lead = (text: string) => text.replace(/[.;\s]+$/, '').replace(/^./, (c) => c.toUpperCase());
  const internet = chat.locator('[data-notice="internet"]');
  await expect(internet).toHaveText(G('{reason}; this run had no internet.', { reason: lead(G('{agent} cannot search without also opening pages; this run has no web access.', { agent: 'Claude Code' })) }));
  await expect(internet).toHaveAttribute('data-tone', 'muted');

  // The hub's answers to its own commands.
  await input.fill('/help');
  await input.press('Enter');
  const help = chat.locator('[data-notice="command"]').last();
  await expect(help).toContainText(G('Commands:'));
  await expect(help).toContainText(G('Lists these commands').replace(/^./, (c) => c.toLowerCase()));
  await input.fill('/model');
  await input.press('Enter');
  await expect(chat.locator('[data-notice="command"]').last()).toContainText(
    `${G('The assistant uses “{model}” (the default).', { model: 'opus' })} ${G('Choices: {choices}; your account may offer other names too.', { choices: 'opus, sonnet, haiku, fable' })}`,
  );

  // An expired login: the hub's notice, with "sign in again".
  await chat.getByRole('tab', { name: G('Builder') }).click();
  const builderInput = chat.getByRole('textbox', { name: G('Message to the builder') });
  await builderInput.fill('Expire');
  await builderInput.press('Enter');
  const auth = chat.locator('[data-notice="auth"]');
  await expect(auth).toContainText(G('Your sign-in to {agent} has ended. Sign in again, then send your message again.', { agent: 'Claude Code' }));

  // The switch in the settings: everything on the screen in English at once, the stored notices too.
  await markPage(page);
  await openSetting(page, G('Language'));
  const settings = page.getByRole('dialog', { name: G('Language') });
  await settings.getByRole('radiogroup', { name: G('Language') }).getByText('English').click();
  await expect(page.getByRole('dialog', { name: 'Language' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(auth).toContainText('Your sign-in to Claude Code has ended. Sign in again, then send your message again.');
  await chat.getByRole('tab', { name: 'Assistant' }).click();
  await expect(failed.locator('.chat-notice-text')).toHaveText('Claude Code exited with code 3: fatal: no network');
  await expect(internet).toHaveText(`${lead(REDUCED)}; this run had no internet.`);
  expect(await isSamePage(page), 'the page was not loaded again').toBe(true);
});

test('the first visit in German: the greeting and its three suggestions, which go into the input in German', async ({ browser, server, world }) => {
  const handle = uniqueHandle('gruss');
  const link = server.admin('invite');
  // A browser in German: the invitation page is in German, and so the new account.
  const context = await browser.newContext({ baseURL: server.url, locale: 'de-DE' });
  try {
    const page = await context.newPage();
    await page.goto(link);
    await page.getByLabel(G('Your name')).fill('Gerda Beispiel');
    await page.getByRole('textbox', { name: new RegExp(`^${G('Your handle')}`) }).fill(handle);
    await page.getByLabel(G('Password')).fill(PASSWORD);
    await page.getByRole('button', { name: G('Create my board') }).click();
    await expect(page).toHaveURL(`${server.url}/welcome`);
    const runner = world.runner(handle, {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'WXYZ-1234' });
        await r.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in to Codex.', messageSaid: { code: 'login.signed_in', values: { agent: 'Codex' } } });
      },
    });
    await runner.connect();
    await page.getByText('Codex').first().click();
    await page.getByRole('button', { name: G('Continue with {agent}', { agent: 'ChatGPT' }) }).click();
    await page.getByRole('button', { name: G('Start sign-in') }).click();
    await expect(page.getByRole('heading', { name: G('{agent} is connected', { agent: 'Codex' }) })).toBeVisible();
    await page.getByRole('button', { name: G('Go to my board') }).click();

    // The First steps come first; the chat, opened, has the greeting.
    await expect(page.getByRole('region', { name: G('First steps') })).toBeVisible();
    await page.getByRole('button', { name: G('Chat'), exact: true }).click();
    const chat = page.getByRole('complementary', { name: G('Chat') });
    await expect(chat.locator('[data-notice="welcome"]')).toContainText(G("{agent} is connected and builds your board here. Tell it what you'd like to see, in your own words.", { agent: 'Codex' }));
    const suggestions = chat.getByRole('group', { name: G('Suggestions: put one into your message') }).getByRole('button');
    await expect(suggestions).toHaveText([G('Show the weather where I live'), G('A list of things to do this week'), G('Make the colours warmer')]);
    await runner.setAgent('codex', { signedIn: true, method: 'subscription' });
    const input = chat.getByRole('textbox', { name: G('Message to the builder') });
    await expect(input).toBeEnabled();
    await suggestions.filter({ hasText: G('Make the colours warmer') }).click();
    await expect(input).toHaveValue(G('Make the colours warmer'));
  } finally {
    await context.close();
  }
});

test('the agents panel in German: an agent’s state, a sign-in that fails, a check that did not start', async ({ world }) => {
  const { runner, page } = await world.user('agenten', {
    name: 'Ada Beispiel',
    refuseCheck: 'Claude Code is paused until you resume it, so the run was not started.',
    refuseCheckSaid: { code: 'access.paused_resume', values: { agent: 'Claude Code' } },
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' });
      const said: Said = {
        code: 'sentences',
        values: { a: { code: 'login.cli_exit', values: { agent: 'Codex', code: '1' } }, b: { code: 'login.hint.codex' } },
      };
      await r.loginStep(login.id, {
        step: 'done',
        ok: false,
        message: 'The sign-in did not finish: Codex exited with code 1. Device code sign-in has to be turned on in your ChatGPT security settings first.',
        messageSaid: said,
      });
    },
  });
  await runner.connect();
  await runner.reportSecrets(true);
  await runner.reportAgents({
    claude: agent({ detail: 'The login may have ended; sign in again.', detailSaid: { code: 'agent.login_may_have_ended' } }),
    codex: agent({ version: '0.172.0', signedIn: false, method: null, detail: 'Not signed in.', detailSaid: { code: 'agent.not_signed_in' } }),
  });
  await speak(page, 'de');
  expect(await api(page, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  expect(await api(page, 'PUT', '/api/agents/models', { internet: { assistant: 'off' } })).toBe(200);

  await openSetting(page, G('Your AI'));
  const agents = page.getByRole('dialog', { name: G('Your AI') });
  const claude = agents.locator('[data-agent="claude"]');
  await expect(claude.getByTestId('agent-detail')).toHaveText(G('The login may have ended; sign in again.'));

  // "Check", refused by the workspace with its reason: the hub's sentence around the runner's, in German.
  const section = await agentChecks(agents, 'claude');
  await section.getByRole('button', { name: G('Check') }).click();
  await section.getByRole('button', { name: G('Start the check') }).click();
  await expect(section.getByTestId('separation-problem')).toHaveText(
    G('The check did not start: {reason}', { reason: G('{agent} is paused until you resume it, so the run was not started.', { agent: 'Claude Code' }) }),
  );

  // A sign-in of Codex that does not finish: the runner's sentence and its hint, in German.
  const codex = agents.locator('[data-agent="codex"]');
  await codex.getByRole('button', { name: G('Connect') }).click();
  const dialog = page.getByRole('dialog', { name: G('Sign in to {agent}', { agent: 'Codex' }) });
  await dialog.getByRole('button', { name: G('Start sign-in') }).click();
  await expect(dialog.getByText(G('The sign-in did not finish'))).toBeVisible();
  await expect(dialog.locator('.signin-outcome-text').first()).toHaveText(
    `${G('The sign-in did not finish: {agent} exited with code {code}.', { agent: 'Codex', code: '1' })} ${G('Device code sign-in has to be turned on in your ChatGPT security settings first.')}`,
  );
});

test('the board in German: a refresh that did not run, the problems in the notices, a routine that was skipped, a restore that failed', async ({ world }) => {
  const files = boardFiles(1);
  // A tile for a widget that is not there, and one whose document is missing: problems of the board.
  const board = JSON.parse(files['board.json']!) as { pinned: object[] };
  board.pinned.push({ widget: 'ghost', x: 6, y: 2, w: 2, h: 2 }, { widget: 'broken', x: 8, y: 2, w: 2, h: 2 });
  const { runner, page } = await world.user('brett', {
    name: 'Bert Beispiel',
    files: () => ({ ...files, 'board.json': JSON.stringify(board), 'widgets/broken/widget.json': JSON.stringify({ version: 1, title: 'Broken', size: { w: 2, h: 2 } }) }),
    async onRefresh() {
      return { ok: false, message: 'Not started: The workspace is restarting; the run did not start.', messageSaid: { code: 'refresh.not_started', values: { reason: { code: 'run.restarting' } } } };
    },
    async onRestore(sha) {
      return { ok: false, message: `commit ${sha} does not exist in the workspace repository`, messageSaid: { code: 'restore.no_commit', values: { sha } } };
    },
  });
  await runner.connect();
  await speak(page, 'de');

  // A refresh the owner asked for that did not run.
  const tile = page.locator(pinned('weather'));
  await (await tileMenuEntry(tile, G('Run the refresh script now'))).click();
  // One strip in the page's words; Details opens the notices, which say why in the runner's words.
  await expect(tile.locator('.tile-refresh-error')).toHaveText(`${G('The refresh did not run.')}${G('Details')}`);
  await tile.getByRole('button', { name: G('Details') }).click();
  const why = noticeOf(page.getByTestId('notices-panel'), 'refresh');
  await expect(why.locator('.notice-sentence')).toHaveText(G('Not started: {reason}', { reason: G('The workspace is restarting; the run did not start.') }));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notices-panel')).toBeHidden();

  // The tile of a widget without its document, and the problems in the notices.
  await expect(page.locator(pinned('broken'))).toContainText(G('file not found'));
  const problems = await openNotices(page);
  await expect(problems.getByRole('heading', { name: G('Notices') })).toBeVisible();
  await expect(noticeOf(problems, 'problem').locator('.notice-sentence')).toContainText([G('{where}.widget: unknown widget "{name}" (no widgets/{name}/ directory)', { where: 'pinned[4]', name: 'ghost' })]);
  await page.keyboard.press('Escape');

  // A routine whose last run was skipped: the hub's reason, kept with its code. Every field the hub
  // sends for a routine is there.
  await page.route('**/api/routines', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { routines: Routine[] };
    const at = new Date(Date.now() - 60_000).toISOString();
    body.routines = [
      {
        id: 'r_skipped1',
        title: 'Morgens',
        prompt: 'Schau nach dem Wetter.',
        schedule: { kind: 'daily', times: ['07:00'] },
        enabled: true,
        quiet: false,
        nextRun: new Date(Date.now() + 3_600_000).toISOString(),
        lastRun: { at, ok: false, run: null, skipped: 'offline', message: 'Skipped: the workspace was offline.', messageSaid: { code: 'routine.skipped.offline' } },
        widget: null,
        writes: [],
        wantsWrites: [],
        orphaned: false,
        approved: true,
        proposedRun: null,
        lastAllowed: null,
        internet: null,
        onEvent: false,
        wantsOnEvent: false,
        maxEventRuns: EVENT_RUNS_DEFAULT,
        eventRunsToday: 0,
        recentRuns: [],
        waitingSince: null,
        tell: [],
        wantsTell: [],
        arranges: false, tidies: false,
      } satisfies Routine,
    ];
    await route.fulfill({ response: res, json: body });
  });
  await openSetting(page, G('Routines'));
  const routines = page.getByRole('dialog', { name: G('Routines') });
  await expect(routines).toContainText(G('Skipped: the workspace was offline.'));
  await page.keyboard.press('Escape');
  await page.unroute('**/api/routines');

  // A restore the workspace refused, with its reason in German.
  const first = runner.commits.at(-1)!;
  await runner.commit('Change the title', { ...files, 'board.json': JSON.stringify({ ...board, title: 'Zweite Fassung' }), 'widgets/broken/widget.json': JSON.stringify({ version: 1, title: 'Broken', size: { w: 2, h: 2 } }) });
  const history = await boardHistory(page, G('Board history'));
  const row = history.locator(`[data-sha="${first.sha}"]`);
  await row.hover();
  await row.getByRole('button', { name: G('Restore') }).click();
  await row.getByRole('button', { name: G('Restore this version') }).click();
  await expect(history).toContainText(G('commit {sha} does not exist in the workspace repository', { sha: first.sha }));
});

test('a widget’s restore in German: why it was refused, and a widget brought back without its tile', async ({ world }) => {
  const answer: { tile?: { title: string; when: string; sha: string } } = {};
  const { runner, page } = await world.user('widgetzeit', {
    // The codes the real runner sends (runner/src/restore.ts): the version refused, then a widget
    // brought back whose tile could not be placed.
    async onWidgetRestore(trigger, r) {
      const short = trigger.sha!.slice(0, 7);
      if (trigger.widget === 'version') {
        return { ok: false, message: `commit ${short} did not change widgets/version/`, messageSaid: { code: 'restore.widget.not_changed', values: { sha: short, name: 'version' } } };
      }
      const result = await r.restoreWidget(trigger.widget!, trigger.sha!);
      const [, title = '', when = '', sha = ''] = /^Restore (.+) from (.+) \(([0-9a-f]{7})\)$/.exec(result.message ?? '') ?? [];
      answer.tile = { title, when, sha };
      return {
        ok: true,
        message: `${result.message}. Its tile could not be placed: board.json is not a board to add to.`,
        messageSaid: { code: 'restore.widget.unplaced', values: answer.tile },
      };
    },
  });
  runner.commits = [];
  const first = await runner.commit('Initial board', boardFiles(1), new Date(Date.now() - 72 * 3600_000).toISOString(), 'Board setup');
  const second = await runner.commit('Show version 2', boardFiles(2));
  const without = Object.fromEntries(Object.entries(second.files).filter(([p]) => !p.startsWith('widgets/weather/')));
  await runner.commit('Remove the weather', without);
  await runner.connect();
  await speak(page, 'de');

  // The tile's History: a restore the runner refused, with its reason in German.
  await (await tileMenuEntry(page.locator(pinned('version')), G('History'))).click();
  const dialog = page.getByRole('dialog', { name: G('History of “{title}”', { title: 'Version' }) });
  const oldest = dialog.locator(`[data-sha="${first.sha}"]`);
  await oldest.hover();
  await oldest.getByRole('button', { name: /^Die Version vom .+ wiederherstellen$/ }).click();
  await oldest.getByRole('button', { name: G('Restore this version') }).click();
  const refused = dialog.getByRole('alert');
  const reason = G('commit {sha} did not change widgets/{name}/', { sha: first.sha.slice(0, 7), name: 'version' });
  await expect(refused).toContainText(reason);
  const [prefix] = catalog['Could not restore the version from {time}: {reason}']!.split('{time}');
  await expect(refused).toHaveText(new RegExp(`^${prefix!.replace(/[.*+?^$()[\]\\|]/g, '\\$&')}`));
  await dialog.getByRole('button', { name: G('Close'), exact: true }).click();

  // "Bring back": the folder is back, its tile could not be placed, said in German, not "is back on your board".
  const panel = await boardHistory(page, G('Board history'));
  await panel.getByRole('button', { name: G('Bring back “{title}”', { title: 'Weather' }) }).click();
  await expect.poll(() => answer.tile).toBeTruthy();
  const tile = answer.tile!;
  const back = panel.getByRole('status').filter({ hasText: 'board.json' });
  await expect(back).toHaveText(G('Restore {title} from {when} ({sha}). Its tile could not be placed: board.json is not a board to add to.', tile));
  await expect(panel.getByText(G('“{title}” is back on your board.', { title: 'Weather' }))).toHaveCount(0);
});
