// A preview of someone else's widget, the document side: it comes from the widget origin at a sealed
// address for one signed-in viewer and their session, checked again on every request, with a widget
// document's policy and sandbox and the viewer's theme, and it carries nothing of the viewer: no
// widget's name of theirs, no data, no token. The page's side (it answers board:ready with the
// example, keeps a write in its memory, refuses a query and ignores a link) is preview.test.ts.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PREVIEW_PURPOSE } from '../src/library-api.ts';
import { widgetCsp, WIDGET_PERMISSIONS_POLICY } from '../src/widget-server.ts';
import { themeTokenSet } from '../src/shared/theme.ts';
import { validateTheme } from '../src/validate.ts';
import { LIBRARY_CONSENT_VERSION, type LibraryEntry, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);

async function setUp(): Promise<World> {
  world = await createWorld({ routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Tally preview</p></body></html>\n';
const FILES = [
  { path: 'index.html', content: PAGE },
  { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 }) },
  { path: 'example.json', content: '{ "count": 3 }' },
];

/** The widget origin's answer to a preview's address, as a frame of the page asks for it. */
async function load(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const { pathname } = new URL(url);
  return world.hub.widgetApp.request(`${world.hub.config.widgetOrigin}${pathname}`, { headers: { 'sec-fetch-dest': 'iframe', ...headers } });
}

async function offerTally(): Promise<{ id: string; preview: string }> {
  await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files: FILES, hash: 'f'.repeat(64) } });
  const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status).toBe(201);
  const seen = await world.api<LibraryEntryFull>('GET', `/api/library/${made.body.id}`, { as: 'bob' });
  return { id: made.body.id, preview: seen.body.preview! };
}

describe('a preview document', () => {
  it('is the widget with the SDK, under a widget document\'s policy and sandbox, with the viewer\'s theme and nothing of the viewer', async () => {
    await setUp();
    // Bob's look is dark; alice's is light.
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: 'abc1234', files: { 'board.json': '{"version":1}', 'theme.json': '{"version":1,"mode":"dark","accent":"#ff0066"}' } } });
    const { preview } = await offerTally();
    expect(preview).toMatch(new RegExp(`^${world.hub.config.widgetOrigin}/l/[A-Za-z0-9_-]+/$`));
    const res = await load(preview);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(widgetCsp(world.hub.config.publicOrigin, world.hub.config.widgetOrigin));
    expect(res.headers.get('permissions-policy')).toBe(WIDGET_PERMISSIONS_POLICY);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await res.text();
    expect(html).toContain('Tally preview');
    expect(html).toContain('data-board-sdk');
    expect(html).toContain('"name":"tally"');
    // Bob's own theme: it names no style, so it is the standard look's contrast, which keeps
    // his accent at AAA in a shade of its own; the document carries that shade.
    const bobs = themeTokenSet(validateTheme({ version: 1, mode: 'dark', accent: '#ff0066' }, []));
    expect(bobs.dark.accent).not.toBe(themeTokenSet(validateTheme({ version: 1 }, [])).dark.accent);
    expect(html.toLowerCase()).toContain(`"accent":"${bobs.dark.accent}"`);
    // Nothing of the viewer: not their handle, not a token, not a cookie's value.
    expect(html).not.toMatch(/\bbob\b|br_|bw_|board_session/);
    // Never a page of its own.
    expect((await load(preview, { 'sec-fetch-dest': 'document' })).status).toBe(403);
  });

  it('works for the viewer\'s session only while it lasts, and only while the entry is as it was', async () => {
    await setUp();
    const { id, preview } = await offerTally();
    expect((await load(preview)).status).toBe(200);
    // A new version: the address of the old one shows nothing.
    await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1235', files: [...FILES.slice(0, 2), { path: 'example.json', content: '{ "count": 4 }' }], hash: '0'.repeat(64) } });
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
    expect((await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } })).status).toBe(201);
    expect((await load(preview)).status).toBe(404);
    const fresh = (await world.api<LibraryEntryFull>('GET', `/api/library/${id}`, { as: 'bob' })).body.preview!;
    expect((await load(fresh)).status).toBe(200);
    // Withdrawn: gone at once.
    expect((await world.api('DELETE', `/api/library/${id}`, { as: 'alice' })).status).toBe(200);
    expect((await load(fresh)).status).toBe(404);
    // A starter's, until its viewer signs out.
    const starters = await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' });
    const weather = starters.body.entries.find((e) => e.id === 'st_weather')!.preview!;
    expect((await load(weather)).status).toBe(200);
    expect((await world.api('DELETE', '/api/session', { as: 'bob' })).status).toBe(200);
    expect((await load(weather)).status).toBe(403);
  });

  it('of a prepared copy: its owner\'s, only while the copy is the one it was made for', async () => {
    await setUp();
    await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files: FILES, hash: 'f'.repeat(64) } });
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
    expect((await load(shown.body.preview)).status).toBe(200);
    await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1235', files: [{ ...FILES[0]!, content: PAGE.replace('Tally', 'Tallies') }, ...FILES.slice(1)], hash: '1'.repeat(64) } });
    expect((await load(shown.body.preview)).status).toBe(404);
    // Bob has no prepared copy of that name: an address made for him shows nothing of alice's.
    world.session('bob');
    const server = world.hub.context.server!;
    const session = [...(server.db.prepare(`SELECT hash FROM sessions WHERE user_id = '${idFor('bob')}'`).all() as { hash: string }[])][0]?.hash;
    if (session) {
      const forBob = `${world.hub.config.widgetOrigin}/l/${server.sealer.seal(PREVIEW_PURPOSE, { u: idFor('bob'), s: session, k: 'p', i: 'tally', v: shown.body.shown, l: 'en' })}/`;
      expect((await load(forBob)).status).toBe(404);
    }
  });

  it('an address that is tampered with, made for another purpose or malformed shows nothing', async () => {
    await setUp();
    const { preview } = await offerTally();
    const sealed = new URL(preview).pathname.split('/')[2]!;
    const flipped = sealed.slice(0, 20) + (sealed[20] === 'A' ? 'B' : 'A') + sealed.slice(21);
    expect((await load(`${world.hub.config.widgetOrigin}/l/${flipped}/`)).status).toBe(403);
    const shared = world.hub.context.server!.sealer.seal('shared', { o: idFor('alice'), w: 'tally', u: idFor('bob') });
    expect((await load(`${world.hub.config.widgetOrigin}/l/${shared}/`)).status).toBe(403);
    expect((await load(`${world.hub.config.widgetOrigin}/l/not-sealed/`)).status).toBe(403);
    // A preview's address is no address of another kind either.
    expect((await load(`${world.hub.config.widgetOrigin}/s/${sealed}/`)).status).toBe(403);
  });
});
