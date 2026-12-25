// Limiting how long an agent is available, end to end: the sign-in dialog
// asks "Stay signed in" first and says where the login is kept; the agents panel shows the
// time left with "Extend", "Pause", "Resume" and "Sign out now"; the chat and the routines panel say
// when the agent is paused or its time is up, and what to do. The fake runner takes note of the
// triggers; the end of the time is played by moving the hub's stored end into the past.

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { AccountFiles } from '../../hub/src/account-files.ts';
import { AccountRecords } from '../../hub/src/account-records.ts';
import { AGENT_ACCESS } from '../../hub/src/agent-access.ts';
import type { AgentName } from '../../hub/src/shared/types.ts';
import type { AgentState, FakeRunner } from '../support/fake-runner.ts';
import type { ServerHub } from '../support/hub.ts';
import { apiCall, expect, test, type World } from '../support/server.ts';
import { openAgents, openHint, openSetting } from '../support/menu.ts';

const HOUR = 60 * 60 * 1000;
const NOTE = 'Your login is stored in your workspace. A time limit removes it when the time is up.';

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  installed: true,
  version: '1.0.0',
  signedIn: false,
  method: null,
  expiresAt: null,
  detail: '',
  ...change,
});

const REPORT = { claude: agent({ version: '2.1.326' }), codex: agent({ version: '0.172.0' }) };

/**
 * A user whose runner is online and signs Claude Code in when asked, over a link and nothing else.
 * The sign-in ends when the test calls `linkSeen`: the dialog shows the link's host only until then.
 */
async function connected(world: World, prefix: string) {
  let linkSeen = () => {};
  const seen = new Promise<void>((resolve) => (linkSeen = resolve));
  const user = await world.user(prefix, {
    name: 'Ada Example',
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true', userCode: null });
      await seen;
      await r.loginStep(login.id, { step: 'done', ok: true, message: 'Signed in.' });
      await r.setAgent(login.agent, { signedIn: true, method: 'subscription' });
    },
  });
  await user.runner.connect();
  await user.runner.reportAgents(REPORT);
  return { ...user, linkSeen };
}

/** Moves the end of an agent's time into the past, as if the hours had gone by. */
async function timeIsUp(server: ServerHub, handle: string, agent: AgentName, at: number): Promise<void> {
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'), { readOnly: true });
  const { id } = db.prepare('SELECT id FROM users WHERE handle = ?').get(handle) as { id: string };
  db.close();
  const files = new AccountFiles(server.dataDir);
  try {
    const own = await new AccountRecords(files).of(id);
    own.put(AGENT_ACCESS, { ...own.get(AGENT_ACCESS, agent)!, signedInUntil: new Date(at).toISOString() });
    await own.saved();
  } finally {
    await files.close();
  }
}

const accessSets = (runner: FakeRunner) => runner.received.filter((t) => t.type === 'access-set' && t.signedInUntil);

test('signed in for 4 hours: the dialog asks first, the panel counts down, Extend and Pause work, and the chat says what to do', async ({ world, server }) => {
  const { handle, runner, page, linkSeen } = await connected(world, 'lim');
  await page.goto('/');
  const agents = await openAgents(page);
  const row = agents.locator('[data-agent="claude"]');
  await row.getByRole('button', { name: 'Connect' }).click();

  // The first question: how long, with the default for a new user, and where the login is kept.
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code' });
  const choices = dialog.getByRole('radiogroup', { name: 'Stay signed in' });
  await expect(choices.getByRole('radio')).toHaveCount(5);
  await expect(choices.getByRole('radio', { name: 'Always', exact: true })).toBeChecked();
  await expect(await openHint(dialog, 'Stay signed in')).toHaveText(NOTE);
  await page.keyboard.press('Escape');
  await expect(page.locator('.hint')).toHaveCount(0);
  expect(runner.received.filter((t) => t.type === 'login-start')).toEqual([]);
  await choices.getByRole('radio', { name: '4 hours', exact: true }).check();
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(dialog.getByTestId('signin-host')).toHaveText('claude.ai');
  linkSeen();
  await expect(dialog.getByText('Signed in to Claude Code', { exact: true })).toBeVisible();
  const started = Date.now();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The runner is told the choice at once, and when to sign it out: four hours from the end of the sign-in.
  expect(runner.received.filter((t) => t.type === 'access-set').map((t) => [t.staySignedIn, t.signedInUntil])).toContainEqual([4, null]);
  await expect.poll(() => accessSets(runner).length).toBe(1);
  expect(accessSets(runner)[0]!.staySignedIn).toBe(4);
  const until = Date.parse(accessSets(runner)[0]!.signedInUntil!);
  expect(Math.abs(until - (started + 4 * HOUR))).toBeLessThan(60_000);
  // The same in what the runner reads when it connects.
  const view = await (await fetch(`${server.url}/api/workspace/agent-access`, { headers: { authorization: `Bearer ${runner.token}` } })).json();
  expect(view.agents.claude).toEqual({ staySignedIn: 4, signedInUntil: accessSets(runner)[0]!.signedInUntil, paused: false, pausedUntil: null });
  await expect(row).toHaveAttribute('data-availability', 'ready');
  await expect(row.getByTestId('agent-access')).toHaveText(/^(3 h 5\d min|4 h) left: your workspace signs Claude Code out (tomorrow )?at \d{1,2}:\d\d( [AP]M)?\.$/);
  await expect(row.getByRole('combobox', { name: 'How long Claude Code stays signed in' })).toHaveValue('4');
  await expect(row.getByRole('button', { name: 'Sign out now' })).toBeVisible();

  // Extend counts the four hours from now again.
  await row.getByRole('button', { name: 'Extend' }).click();
  await expect.poll(() => accessSets(runner).length).toBe(2);

  // Pause for an hour: the runner is told, and the panel says until when and what still runs.
  await row.getByRole('button', { name: 'Pause' }).click();
  await row.getByRole('group', { name: 'Pause Claude Code' }).getByRole('button', { name: '1 hour' }).click();
  const pause = await runner.waitForTrigger('pause');
  expect(Math.abs(Date.parse(pause.until!) - (Date.now() + HOUR))).toBeLessThan(60_000);
  await expect(row).toHaveAttribute('data-availability', 'paused');
  await expect(row.getByTestId('agent-access')).toHaveText(/^Paused until (tomorrow at )?\d{1,2}:\d\d( [AP]M)?\. The chat and routines wait; refresh scripts keep running\.$/);
  await expect(row.getByRole('button', { name: 'Extend' })).toHaveCount(0);
  await agents.getByRole('button', { name: 'Close', exact: true }).click();

  // The chat says so, offers Resume, and sends nothing meanwhile; the hub refuses too.
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const paused = panel.getByTestId('chat-paused');
  // A state the user chose: told calmly, not in the red of a failure.
  await expect(paused).toHaveAttribute('data-tone', 'calm');
  await expect(paused).toContainText(/Claude Code is paused until (tomorrow at )?\d{1,2}:\d\d( [AP]M)?\. The chat and routines wait; refresh scripts keep running\./);
  await expect(page.getByLabel('Message to the assistant')).toBeDisabled();
  const refused = await page.request.fetch('/api/chat/messages', { method: 'POST', headers: { origin: server.url }, data: { text: 'hello' } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toEqual({
    code: 'agent_unavailable',
    message: 'Claude Code is paused. Resume it in Settings, Your AI, to use it again.',
    // The sentence's code beside it.
    messageSaid: { code: 'access.paused', values: { agent: 'Claude Code' } },
  });
  await paused.getByRole('button', { name: 'Resume' }).click();
  await runner.waitForTrigger('resume');
  await expect(paused).toHaveCount(0);
  await expect(page.getByLabel('Message to the assistant')).toBeEnabled();

  // The time is up while the runner has not signed it out yet: the chat says so and leads to the sign-in.
  await timeIsUp(server, handle, 'claude', Date.now() - 60_000);
  await runner.setAgent('claude', { detail: 'checked again' });
  const timeUp = panel.getByTestId('chat-time-up');
  await expect(timeUp).toHaveAttribute('data-tone', 'calm');
  await expect(timeUp).toContainText(/The time you chose for Claude Code was up (yesterday )?at \d{1,2}:\d\d( [AP]M)?, so your workspace signs it out\. Sign in again to go on\./);
  await expect(page.getByLabel('Message to the assistant')).toBeDisabled();
  const late = await page.request.fetch('/api/chat/messages', { method: 'POST', headers: { origin: server.url }, data: { text: 'hello' } });
  expect((await late.json()).error).toEqual({
    code: 'agent_unavailable',
    message: 'The time you chose for Claude Code is up. Sign in again in Settings, Your AI, to use it.',
    messageSaid: { code: 'access.time_up', values: { agent: 'Claude Code' } },
  });

  // The runner signs it out: the chat and the panel say when and why, and Connect asks again with the last choice.
  const told = runner.received.filter((t) => t.type === 'access-set').length;
  await runner.setAgent('claude', { signedIn: false, method: null });
  // The runner hears the choice and no end: never the end that passed, never "always".
  await expect.poll(() => runner.received.filter((t) => t.type === 'access-set').length).toBe(told + 1);
  expect(runner.received.filter((t) => t.type === 'access-set').at(-1)).toMatchObject({ staySignedIn: 4, signedInUntil: null });
  const signedOut = panel.getByTestId('chat-signed-out');
  await expect(signedOut).toHaveAttribute('data-tone', 'calm');
  await expect(signedOut).toContainText(/Claude Code was signed out (yesterday )?at \d{1,2}:\d\d( [AP]M)?, when the time you chose was up\./);
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  const again = await openAgents(page);
  const ended = again.locator('[data-agent="claude"]');
  await expect(ended).toHaveAttribute('data-availability', 'ended');
  await expect(ended.locator('.agent-state')).toHaveText(/^Signed out (yesterday )?at \d{1,2}:\d\d( [AP]M)?: the time you chose was up$/);
  await expect(ended.getByTestId('agent-access')).toHaveText('Connect to use it again.');
  await ended.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in to Claude Code' }).getByRole('radio', { name: '4 hours', exact: true })).toBeChecked();
});

test('while paused, routines are skipped and the panel says why; "Sign out now" signs out', async ({ world, server }) => {
  const { runner, page } = await connected(world, 'rou');
  await runner.setAgent('claude', { signedIn: true, method: 'subscription' });
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  const created = await page.request.post('/api/routines', {
    headers: { origin: server.url },
    data: { title: 'Morning', prompt: 'Look at the weather', schedule: { kind: 'daily', times: ['07:00'] } },
  });
  const routine = (await created.json()) as { id: string };
  expect(await apiCall(page, server, 'POST', '/api/agents/claude/pause', { hours: null })).toBe(200);
  await runner.waitForTrigger('pause', (t) => t.until === null);

  await page.goto('/');
  await openSetting(page, 'Routines');
  const routines = page.getByRole('dialog', { name: 'Routines' });
  await expect(routines).toBeVisible();
  await expect(routines.getByTestId('routines-unavailable')).toHaveText('Claude Code is paused until you resume it: routines that come due are skipped. Resume it in Settings, Your AI.');
  const run = await page.request.fetch(`/api/routines/${routine.id}/run`, { method: 'POST', headers: { origin: server.url } });
  expect(run.status()).toBe(409);
  expect((await run.json()).error.code).toBe('agent_unavailable');
  await routines.getByRole('button', { name: 'Close', exact: true }).click();
  expect(runner.received.filter((t) => t.type === 'agent-run')).toEqual([]);

  // Resumed in the panel; then signed out at once.
  const agents = await openAgents(page);
  const row = agents.locator('[data-agent="claude"]');
  await expect(row.getByTestId('agent-access')).toHaveText('Paused until you resume it. The chat and routines wait; refresh scripts keep running.');
  await row.getByRole('button', { name: 'Resume' }).click();
  await runner.waitForTrigger('resume');
  // Without an end there is nothing to say about it.
  await expect(row.getByTestId('agent-access')).toHaveCount(0);
  await expect(row).toHaveAttribute('data-availability', 'ready');
  await row.getByRole('button', { name: 'Sign out now' }).click();
  expect(await runner.waitForTrigger('logout')).toMatchObject({ agent: 'claude' });
  await expect(row).toContainText('Not signed in');
});

test('a run the workspace stops because the agent was paused is a calm notice with what to do, and the panel says what the workspace reports', async ({ world, server }) => {
  const user = await world.user('stp', {
    name: 'Ada Example',
    async onRun(run, r) {
      await r.runEvents(run.run, [{ type: 'activity', label: 'Reading the calendar' }]);
      // As the real runner does on `pause`: it stops the run itself and says why.
      await r.waitForTrigger('pause', () => true, 20_000);
      await r.runEvents(run.run, [{ type: 'end', ok: false, text: '', error: { kind: 'unavailable', message: 'Stopped because Claude Code was paused.' }, commit: null }]);
    },
  });
  const { runner, page } = user;
  await runner.connect();
  await runner.reportAgents({ ...REPORT, claude: agent({ version: '2.1.326', signedIn: true, method: 'subscription' }) });
  expect(await apiCall(page, server, 'PUT', '/api/agents/active', { agent: 'claude' })).toBe(200);
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await page.getByLabel('Message to the assistant').fill('What is on today?');
  await page.getByLabel('Message to the assistant').press('Enter');
  await expect(panel.locator('.chat-live .chat-activity li')).toHaveText(['Reading the calendar']);
  expect(await apiCall(page, server, 'POST', '/api/agents/claude/pause', { hours: null })).toBe(200);
  const notice = panel.locator('.chat-notice[data-notice="unavailable"]');
  await expect(notice).toContainText('Stopped because Claude Code was paused.');
  await expect(notice).toHaveAttribute('data-tone', 'warning');
  await notice.getByRole('button', { name: 'Resume' }).click();
  await runner.waitForTrigger('resume');
  // Once it is available again, the old notice no longer asks for that; the request can go again.
  await expect(notice.getByRole('button', { name: 'Resume' })).toHaveCount(0);
  await expect(notice.getByRole('button')).toHaveText(['Send again']);
  await expect(page.getByLabel('Message to the assistant')).toBeEnabled();

  // A sign-out that did not work, as the runner reports it in `detail`, shows plainly with the agent.
  await runner.setAgent('claude', { detail: 'The sign-out did not work; trying again in 10 minutes. Runs stay refused.' });
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  const agents = await openAgents(page);
  await expect(agents.locator('[data-agent="claude"]').getByTestId('agent-detail')).toHaveText('The sign-out did not work; trying again in 10 minutes. Runs stay refused.');
});
