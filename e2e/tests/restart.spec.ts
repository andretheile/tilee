// The hub is replaced while a chat message is being sent (meanwhile the proxy in front of it may
// answer "404" for a few seconds, which the chat must not show). One message
// reaches the hub but its answer is lost; another is sent while the hub is gone. After the restart
// each arrives exactly once, the page shows a calm line and a banner meanwhile, and never a status
// code.

import { expect, test } from '../support/browser.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { skipFirstVisit, boardFiles, PASSWORD } from '../support/server.ts';
import { startRestartableHub } from '../support/hub.ts';

const agent = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription' as const, expiresAt: null, detail: '' };

test('a chat message sent while the hub restarts arrives exactly once, and no status code is shown', async ({ browser }) => {
  test.setTimeout(60_000);
  const hub = await startRestartableHub();
  const runners: FakeRunner[] = [];
  const context = await browser.newContext({ baseURL: hub.url });
  try {
    // An account, a workspace and Claude Code signed in, as in the other tests.
    const code = hub.admin('invite').split('/').at(-1);
    const accept = await fetch(`${hub.url}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: hub.url },
      body: JSON.stringify({ handle: 'rhea', name: 'Rhea Example', password: PASSWORD }),
    });
    expect(accept.status).toBe(201);
    // An account without a first visit ahead: its board at once.
    skipFirstVisit(hub, 'rhea');
    const token = hub.admin('workspace-token', 'rhea');
    const makeRunner = () => {
      const runner = new FakeRunner(hub.direct, token, {
        onRun: async (run, r) => r.runEvents(run.run, [{ type: 'end', ok: true, text: `Answered: ${run.prompt}`, error: null, commit: null }]),
      });
      runners.push(runner);
      return runner;
    };
    const runner = makeRunner();
    await runner.commit('Initial board', boardFiles(1));
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    expect((await context.request.post('/api/session', { data: { login: 'rhea', password: PASSWORD } })).status()).toBe(200);
    expect((await context.request.put('/api/agents/active', { headers: { origin: hub.url }, data: { agent: 'claude' } })).status()).toBe(200);

    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await expect(panel).toBeVisible();
    const noStatusCode = async () => expect(await page.locator('body').innerText()).not.toMatch(/\b(404|502|503|504)\b/);

    // 1. The message reaches the hub, and its answer is lost: from then on the proxy's route to the
    //    hub is gone (it answers 404 with text), as while a container is replaced.
    const lost = hub.loseNextChatAnswer();
    const assistant = page.getByLabel('Message to the assistant');
    await assistant.fill('Will it rain tomorrow?');
    await assistant.press('Enter');
    await lost;
    await expect(panel.getByText('The server is restarting. Your message was not sent yet; it goes as soon as the server is back.')).toBeVisible();
    await expect(page.locator('.reach-banner')).toHaveText('The server is not reachable right now. Waiting for it to come back…');
    // What the user wrote stays.
    await expect(assistant).toHaveValue('Will it rain tomorrow?');
    await noStatusCode();

    // 2. Another message, in the other conversation, while the hub is gone and the proxy answers 404.
    await panel.getByRole('tab', { name: 'Builder' }).click();
    const builder = page.getByLabel('Message to the builder');
    await builder.fill('Add a clock');
    await builder.press('Enter');
    await expect(panel.getByText('The server is restarting. Your message was not sent yet; it goes as soon as the server is back.')).toBeVisible();
    await expect(builder).toHaveValue('Add a clock');
    await noStatusCode();
    // Reading goes on quietly: the board stays as it was.
    await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');

    // The old hub stops, a new one starts on the same data, and its route and the workspace come back.
    await hub.kill();
    await noStatusCode();
    await hub.restart();
    hub.up();
    await runner.disconnect();
    await runner.connect();
    await expect(page.locator('.reach-banner')).toHaveCount(0, { timeout: 20_000 });

    // Each message went once, by itself: the builder's now, the assistant's was there already.
    await expect(builder).toHaveValue('', { timeout: 20_000 });
    await expect(panel.locator('.chat-msg[data-role="user"]').filter({ hasText: 'Add a clock' })).toHaveCount(1);
    await panel.getByRole('tab', { name: 'Assistant' }).click();
    await expect(assistant).toHaveValue('', { timeout: 20_000 });
    await expect(panel.locator('.chat-msg[data-role="user"]').filter({ hasText: 'Will it rain tomorrow?' })).toHaveCount(1);
    await noStatusCode();
    const count = async (conversation: string, text: string) => {
      const chat = (await (await context.request.get(`/api/chat?conversation=${conversation}`)).json()) as { messages: { role: string; text: string }[] };
      return chat.messages.filter((m) => m.role === 'user' && m.text === text).length;
    };
    expect(await count('assistant', 'Will it rain tomorrow?')).toBe(1);
    expect(await count('builder', 'Add a clock')).toBe(1);
    // The builder's message ran once, after the restart.
    await expect.poll(() => runner.received.filter((t) => t.type === 'agent-run' && t.prompt === 'Add a clock').length).toBe(1);
  } finally {
    await context.close();
    for (const runner of runners) await runner.disconnect();
    await hub.stop();
  }
});
