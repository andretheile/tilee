// Finding widgets by meaning, end to end: the real hub with EMBED_URL, the
// real service (embed/server.py with its hash backend, which needs nothing but Python), and the
// fake runner, whose builder run asks POST /api/widgets/search with its run token as
// `bin/board library search` does through the real runner. The page shows the builder's answer.
// An assistant run's token is refused; the service's log holds no text of a widget or a request.

import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { expect, test } from '../support/browser.ts';
import { FakeRunner, type AgentState } from '../support/fake-runner.ts';
import { ROOT, startServerHub } from '../support/hub.ts';
import { skipFirstVisit, boardFiles, PASSWORD } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

let service: ChildProcess | null = null;
let serviceLog = '';

test.afterEach(() => {
  service?.kill('SIGTERM');
  service = null;
});

test('the builder searches the user\'s own widgets by meaning before it builds, and the page shows what it found', async ({ browser }) => {
  test.setTimeout(90_000);
  const port = await freePort();
  service = spawn('python3', ['-I', '-B', '-u', path.join(ROOT, 'embed', 'server.py')], { env: { PATH: process.env.PATH ?? '', EMBED_BACKEND: 'hash', EMBED_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  service.stdout?.on('data', (chunk) => (serviceLog += String(chunk)));
  service.stderr?.on('data', (chunk) => (serviceLog += String(chunk)));
  await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => null))?.status ?? 0, { timeout: 15_000 }).toBe(200);

  const { hub, stop } = await startServerHub({ EMBED_URL: `http://127.0.0.1:${port}` });
  const context = await browser.newContext({ baseURL: hub.url });
  let runner: FakeRunner | null = null;
  try {
    const code = hub.admin('invite').split('/').at(-1);
    expect((await fetch(`${hub.url}/api/invites/${code}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', origin: hub.url }, body: JSON.stringify({ handle: 'wren', name: 'Wren Example', password: PASSWORD }) })).status).toBe(201);
    skipFirstVisit(hub, 'wren');
    const searched: { mode: string; status: number; body: any }[] = [];
    runner = new FakeRunner(hub.url, hub.admin('workspace-token', 'wren'), {
      onRun: async (run, r) => {
        // What `bin/board library search "<words>"` asks, with the run's own token.
        const res = await r.asAgent(run, 'POST', '/api/widgets/search', { q: 'weather forecast rain wind' });
        searched.push({ mode: String(run.mode), ...res });
        const found = res.status === 200 && res.body.matches.length > 0 ? `You have one already: ${res.body.matches[0].title} (${res.body.by}). Shall I change it, or build a new one anyway?` : `Search answered ${res.status}.`;
        await r.runEvents(run.run, [{ type: 'end', ok: true, text: found, error: null, commit: null }]);
      },
    });
    const files = boardFiles(1);
    files['widgets/weather/widget.json'] = JSON.stringify({ version: 1, title: 'Weather', description: 'Weather forecast with rain and wind for today', size: { w: 4, h: 2 } });
    // Short, so that the hash backend's vectors (words only) of request and widget are close.
    files['widgets/weather/index.html'] = '<!doctype html><p>Weather forecast: rain and wind</p>';
    await runner.commit('Initial board', files);
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    expect((await context.request.post('/api/session', { data: { login: 'wren', password: PASSWORD } })).status()).toBe(200);
    expect((await context.request.put('/api/agents/active', { headers: { origin: hub.url }, data: { agent: 'claude' } })).status()).toBe(200);
    // The hub embeds the published widgets by itself, in the background.
    // Asked every 1.5 s: the limit is 30 searches a minute.
    await expect
      .poll(async () => (await (await context.request.post('/api/widgets/search', { headers: { origin: hub.url }, data: { q: 'weather forecast rain wind' } })).json()).by, { timeout: 30_000, intervals: [1500] })
      .toBe('meaning');

    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await panel.getByRole('tab', { name: 'Builder' }).click();
    const input = page.getByLabel('Message to the builder');
    await input.fill('Build me a weather widget with the forecast');
    await input.press('Enter');
    await expect(panel.getByText('You have one already: Weather (meaning)')).toBeVisible({ timeout: 20_000 });
    expect(searched).toEqual([{ mode: 'builder', status: 200, body: { by: 'meaning', matches: [{ kind: 'own', widget: 'weather', title: 'Weather', description: 'Weather forecast with rain and wind for today', score: expect.any(Number) }] } }]);

    // The assistant's token may not search.
    await panel.getByRole('tab', { name: 'Assistant' }).click();
    const ask = page.getByLabel('Message to the assistant');
    await ask.fill('Do I have a weather widget?');
    await ask.press('Enter');
    await expect(panel.getByText('Search answered 403.')).toBeVisible({ timeout: 20_000 });
    expect(searched[1]).toMatchObject({ mode: 'assistant', status: 403, body: { error: { code: 'token_not_allowed' } } });

    // The service logged counts and times, never a text.
    expect(serviceLog).toContain('"event": "embed"');
    for (const word of ['forecast', 'Weather', 'rain', 'Build me']) expect(serviceLog).not.toContain(word);
  } finally {
    await runner?.disconnect();
    await context.close();
    await stop();
  }
});
