// The library and the gallery end to end, step A: the real hub, the fake
// runner of e2e/support (which takes and uploads prepared copies as the real runner does) and a
// browser, through the hub's API, since the page's gallery is step B. A starter is taken into the
// first free name with its tile and its commit, and without data; a prepared copy is offered
// and another account takes it after the script step; a preview document shows the example it is
// given in a frame of the page, at the widget origin, and nothing else.

import { expect, type Page } from '@playwright/test';
import { test } from '../support/server.ts';

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">empty</p><script>board.onData((d) => { document.getElementById("v").textContent = d && d.count !== undefined ? `count ${d.count}` : "empty"; });</script></body></html>\n';
const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count');\nconsole.log(await res.text());\n";

async function api(page: Page, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const origin = new URL(page.url()).origin;
  const res = await page.request.fetch(path, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

test('a starter is taken: the first free name, its tile, its commit, and no data (its example is the preview\'s only)', async ({ world }) => {
  const { runner, page } = await world.user('taker');
  await runner.connect();
  await page.goto('/');
  const taken = await api(page, 'POST', '/api/library/st_weather/take', { version: 1 });
  expect(taken.status).toBe(202);
  const trigger = await runner.waitForTrigger('library-take');
  expect(trigger).toMatchObject({ entry: 'st_weather', name: 'weather', place: true });
  // The board has a widget called weather already: the copy is weather-2.
  await expect.poll(() => runner.answered.find((a) => a.id === trigger.id)?.ok).toBe(true);
  expect(runner.head?.message).toBe('Add widgets/weather-2/ from the library');
  expect(Object.keys(runner.head!.files).filter((p) => p.startsWith('widgets/weather-2/')).sort()).toEqual(['widgets/weather-2/index.html', 'widgets/weather-2/refresh.mjs', 'widgets/weather-2/widget.json']);
  expect((await api(page, 'GET', '/api/data/weather-2')).body?.data ?? null).toBeNull();
  const board = await api(page, 'GET', '/api/board');
  expect(board.body.widgets['weather-2'].manifest.from).toEqual({ entry: 'st_weather', version: 1, by: expect.any(String), hash: expect.stringMatching(/^[0-9a-f]{64}$/), lang: 'en' });
  expect(board.body.board.pinned.map((t: { widget: string }) => t.widget)).toContain('weather-2');
});

test('a prepared copy is offered; another account takes it after seeing its script; its preview shows the example it is given', async ({ world }) => {
  const owner = await world.user('owner');
  await owner.runner.connect();
  await owner.page.goto('/');
  const manifest = JSON.stringify({ version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1, refresh: { command: './refresh.mjs', every: '1h' } });
  expect(await owner.runner.prepareOffer('tally', { 'index.html': PAGE, 'widget.json': manifest, 'example.json': '{ "count": 7 }', 'refresh.mjs': SCRIPT })).toBe(200);
  const shown = await api(owner.page, 'GET', '/api/library/prepared/tally');
  expect(shown.body).toMatchObject({ title: 'Tally', problems: [], contacts: ['api.example.org'], hasScript: true });
  const made = await api(owner.page, 'POST', '/api/library', { widget: 'tally', consent: '1', shown: shown.body.shown });
  expect(made.status).toBe(201);

  const taker = await world.user('taker');
  await taker.runner.connect();
  await taker.page.goto('/');
  const entry = await api(taker.page, 'GET', `/api/library/${made.body.id}`);
  expect(entry.body).toMatchObject({ title: 'Tally', mine: false, hasScript: true, contacts: ['api.example.org'], example: { count: 7 } });
  expect((await api(taker.page, 'POST', `/api/library/${made.body.id}/take`, { version: entry.body.version })).body.error.code).toBe('script_not_seen');
  const took = await api(taker.page, 'POST', `/api/library/${made.body.id}/take`, { script: 'seen', version: entry.body.version });
  expect(took.status).toBe(202);
  await expect.poll(() => taker.runner.head?.message).toBe('Add widgets/tally/ from the library');
  await expect.poll(() => taker.runner.answered.find((a) => a.id === took.body.trigger)?.ok).toBe(true);
  expect((await api(taker.page, 'GET', '/api/data/tally')).body?.data ?? null).toBeNull();

  // The preview: a frame of the page, at the widget origin, given the example as the page will give it.
  const shownText = await taker.page.evaluate(async (url) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.id = 'preview';
    const ready = new Promise<void>((resolve) => {
      window.addEventListener('message', (event) => {
        if (event.source !== frame.contentWindow || (event.data as { type?: string })?.type !== 'board:ready') return;
        frame.contentWindow!.postMessage({ type: 'board:init', name: 'tally', data: { count: 7 }, updatedAt: '1970-01-01T00:00:00.000Z', by: null, byMe: false, theme: {}, readOnly: false }, '*');
        resolve();
      });
    });
    frame.src = url;
    document.body.append(frame);
    await ready;
    return 'sent';
  }, entry.body.preview);
  expect(shownText).toBe('sent');
  await expect(taker.page.frameLocator('#preview').locator('#v')).toHaveText('count 7');
  // Opened as a page of its own, it is refused.
  const alone = await taker.page.context().request.get(entry.body.preview, { headers: { 'sec-fetch-dest': 'document' } });
  expect(alone.status()).toBe(403);

  // Withdrawn: the taker's copy stays, the entry and its preview are gone.
  expect((await api(owner.page, 'DELETE', `/api/library/${made.body.id}`)).status).toBe(200);
  expect((await api(taker.page, 'GET', `/api/library/${made.body.id}`)).status).toBe(404);
  expect((await taker.page.context().request.get(entry.body.preview, { headers: { 'sec-fetch-dest': 'iframe' } })).status()).toBe(404);
  expect(taker.runner.head?.files['widgets/tally/index.html']).toBe(PAGE);
});
