// A site of an account: the runner's upload and its refusals, the owner's address and the public one
// with their policy and headers, the host name of its own, and that a site is shown to others on the
// page only. Written from the attacker's side too: an address that is not valid, another account's,
// an old state of the site, a path that climbs out, a site whose tile has left the page.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { siteCsp, SITE_FRAME_SANDBOX, SITE_PAGE_SANDBOX } from '../src/site-server.ts';
import { SITE_TYPES, sitePathProblem, SITE_FILE_MAX_BYTES, SITE_MAX_FILES, SITES_MAX } from '@tilee/rules/sites';
import { siteUploadBody } from '../src/sites.ts';
import { widgetErrorLog } from '../src/widget-server.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const WIDGETS = 'http://localhost:4401';
const SHELL = 'http://localhost:4400';

let world: World;

const MANIFEST = JSON.stringify({ version: 1, title: 'Budget', description: 'The simulator', entry: 'index.html' });

/** A small site: a page, a module script, a style sheet, a font, a picture and JSON. */
function siteFiles(version = 'v1'): Record<string, Uint8Array> {
  const text = (s: string) => new TextEncoder().encode(s);
  return {
    'index.html': text(`<!doctype html><meta charset="utf-8"><title>${version}</title><link rel="stylesheet" href="./assets/style.css"><script type="module" src="./assets/main.js"></script><p id="v">${version}</p>`),
    'assets/main.js': text(`const r = await fetch('./data.json'); document.body.dataset.ok = (await r.json()).ok;`),
    'assets/style.css': text('@font-face { font-family: X; src: url(./font.woff2); } body { font-family: X; }'),
    'assets/font.woff2': new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 2, 3, 255, 254]),
    'assets/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]),
    'data.json': text('{"ok":true}'),
  };
}

function body(files: Record<string, Uint8Array>, manifest: string | null = MANIFEST, hash = 'a'.repeat(64)): Buffer {
  return siteUploadBody({ commit: 'abc1234', hash, manifestText: manifest ?? '', files: Object.entries(files).map(([path, bytes]) => ({ path, bytes })) });
}

async function putSite(handle: string, view: 'draft' | 'published', name: string, raw: Buffer, init: { token?: string; as?: string } = { token: handle }) {
  return world.api('PUT', `/api/workspace/sites/${view}/${name}`, { ...init, raw, headers: { 'content-type': 'application/octet-stream' } });
}

const siteWidget = (site = 'budget') => JSON.stringify({ version: 1, title: 'Budget simulator', kind: 'site', site, size: { w: 12, h: 8 } });

function aliceBoard(extra: Record<string, string> = {}): Record<string, string> {
  return boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Alice', pinned: [{ widget: 'budget', x: 0, y: 0, w: 12, h: 8 }, { widget: 'todo', x: 0, y: 8, w: 4, h: 3 }] }),
    'widgets/budget/widget.json': siteWidget(),
    ...extra,
  });
}

async function upload(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

const widget = (path: string, headers: Record<string, string> = {}) => world.hub.widgetApp.request(`${WIDGETS}${path}`, { headers });

async function ownUrl(handle: string, view: 'draft' | 'published' = 'draft'): Promise<string> {
  const board = await world.api('GET', `/api/board?view=${view}`, { as: handle });
  return board.body.widgets.budget.url as string;
}

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  await upload('alice', aliceBoard());
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

describe('the upload', () => {
  it('takes a whole site for each view, keeps its bytes as they came, and lists it for the runner', async () => {
    for (const view of ['draft', 'published'] as const) expect((await putSite('alice', view, 'budget', body(siteFiles()))).status).toBe(200);
    expect((await world.api('GET', '/api/workspace/sites', { token: 'alice' })).body).toEqual({ draft: { budget: 'a'.repeat(64) }, published: { budget: 'a'.repeat(64) } });
    const url = await ownUrl('alice');
    const font = await world.hub.widgetApp.request(`${url}assets/font.woff2`);
    expect(new Uint8Array(await font.arrayBuffer())).toEqual(siteFiles()['assets/font.woff2']);
    expect((await world.api('DELETE', '/api/workspace/sites/draft/budget', { token: 'alice' })).status).toBe(200);
    expect((await world.api('GET', '/api/workspace/sites', { token: 'alice' })).body.draft).toEqual({});
  });

  it('refuses a site whole for each thing a site may not hold, with the reason', async () => {
    const cases: [string, Buffer, number, string][] = [
      ['a kind of file a site may not have', body({ ...siteFiles(), 'tool.exe': new Uint8Array([1]) }), 400, 'invalid_kind'],
      ['a script for the shell', body({ ...siteFiles(), 'build.sh': new Uint8Array([1]) }), 400, 'invalid_kind'],
      ['a name with a dot', body({ ...siteFiles(), '.env.json': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a folder with a dot', body({ ...siteFiles(), '.git/config.json': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a path that climbs out', body({ ...siteFiles(), '../widgets/x/index.html': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['an absolute path', body({ ...siteFiles(), '/etc/passwd.txt': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a backslash', body({ ...siteFiles(), 'a\\b.js': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a file that is also a folder', body({ ...siteFiles(), 'data.json/x.json': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a page in a folder index.html', body({ ...siteFiles(), 'index.html/a/b.html': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a folder site.json', body({ ...siteFiles(), 'site.json/x.html': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a file over 1 MB', body({ ...siteFiles(), 'big.js': new Uint8Array(SITE_FILE_MAX_BYTES + 1) }), 413, 'file_too_large'],
      ['no site.json', body(siteFiles(), null), 400, 'invalid_site'],
      ['site.json without a title', body(siteFiles(), JSON.stringify({ version: 1 })), 400, 'invalid_site'],
      ['an entry that is not there', body(siteFiles(), JSON.stringify({ title: 'X', entry: 'start.html' })), 400, 'invalid_site'],
    ];
    for (const [what, raw, status, code] of cases) {
      const res = await putSite('alice', 'draft', 'budget', raw);
      expect(res.status, what).toBe(status);
      expect(res.body.error.code, what).toBe(code);
    }
    // A name is a file or a folder, not both: the refusal names the two paths.
    const clash = await putSite('alice', 'draft', 'budget', body({ ...siteFiles(), 'data.json/x.json': new Uint8Array([1]) }));
    expect(clash.body.error.message).toBe('"data.json/x.json" lies in a folder "data.json", which is a file of the site too; a name is a file or a folder, not both');
    const manifestFolder = await putSite('alice', 'draft', 'budget', body({ ...siteFiles(), 'site.json/x.html': new Uint8Array([1]) }));
    expect(manifestFolder.body.error.message).toBe(`"site.json/x.html" lies in a folder site.json, which is the site's manifest beside its files`);
    // More than 500 files, and more than 16 MB in all.
    const many: Record<string, Uint8Array> = { 'index.html': new Uint8Array([60]) };
    for (let i = 0; i < SITE_MAX_FILES; i++) many[`f${i}.txt`] = new Uint8Array([1]);
    expect((await putSite('alice', 'draft', 'budget', body(many))).body.error.code).toBe('too_many_files');
    const large: Record<string, Uint8Array> = { 'index.html': new Uint8Array([60]) };
    for (let i = 0; i < 17; i++) large[`f${i}.js`] = new Uint8Array(SITE_FILE_MAX_BYTES);
    expect((await putSite('alice', 'draft', 'budget', body(large))).status).toBe(413);
    // Sizes that do not add up to the bytes that follow.
    const raw = body(siteFiles());
    expect((await putSite('alice', 'draft', 'budget', raw.subarray(0, raw.length - 1))).body.error.code).toBe('invalid_body');
    expect((await world.api('GET', '/api/workspace/sites', { token: 'alice' })).body.draft).toEqual({});
  });

  it('keeps at most five sites a view, and only the workspace token reaches the paths', async () => {
    for (let i = 0; i < SITES_MAX; i++) expect((await putSite('alice', 'draft', `s${i}`, body(siteFiles()))).status).toBe(200);
    expect((await putSite('alice', 'draft', 'sixth', body(siteFiles()))).body.error.code).toBe('too_many_sites');
    // Replacing one of the five is fine.
    expect((await putSite('alice', 'draft', 's0', body(siteFiles('v2')))).status).toBe(200);
    expect((await putSite('alice', 'draft', 'budget', body(siteFiles()), { as: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/sites', { as: 'alice' })).status).toBe(403);
    expect((await putSite('alice', 'draft', 'Bad_Name', body(siteFiles()))).status).toBe(400);
  });

  it("takes an account's sites at most 30 times an hour in all, and says when to come back", async () => {
    for (let i = 0; i < 30; i++) {
      const res = await putSite('alice', i % 2 ? 'published' : 'draft', `s${i % 5}`, body(siteFiles(`v${i}`)));
      expect(res.status, `upload ${i}`).toBe(200);
    }
    const refused = await world.request('PUT', '/api/workspace/sites/draft/s0', { token: 'alice', raw: body(siteFiles('late'), MANIFEST, 'b'.repeat(64)), headers: { 'content-type': 'application/octet-stream' } });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('too_many_uploads');
    // Until the first of the 30 leaves the hour.
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(3500);
    expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(3600);
    // Nothing of it was taken: the hub still has the version before.
    expect((await world.api('GET', '/api/workspace/sites', { token: 'alice' })).body.draft.s0).toBe('a'.repeat(64));
    // Another account is not held back, and removing a site counts for nothing.
    expect((await putSite('bob', 'draft', 'budget', body(siteFiles()))).status).toBe(200);
    expect((await world.api('DELETE', '/api/workspace/sites/draft/s1', { token: 'alice' })).status).toBe(200);
    expect((await putSite('alice', 'draft', 'budget', body(siteFiles()))).status).toBe(429);
  });

  it('says on the board what has not reached the hub, and nothing once it has', async () => {
    const before = await world.api('GET', '/api/check', { token: 'alice' });
    expect(before.body.ok).toBe(false);
    expect(before.body.problems).toContainEqual(expect.objectContaining({ file: 'widgets/budget/widget.json', messageSaid: { code: 'problem.site_missing', values: { name: 'budget' } } }));
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.budget).toMatchObject({ url: '', site: { name: 'budget', public: null } });
    await putSite('alice', 'draft', 'budget', body(siteFiles()));
    const after = await world.api('GET', '/api/check', { token: 'alice' });
    expect(after.body.problems.filter((p: { file: string }) => p.file.startsWith('widgets/budget'))).toEqual([]);
  });
});

describe("the owner's address", () => {
  beforeEach(async () => {
    for (const view of ['draft', 'published'] as const) await putSite('alice', view, 'budget', body(siteFiles(view)));
  });

  it('serves each file with its own type and the policy that lets it load its own files and nothing else', async () => {
    const url = await ownUrl('alice');
    expect(url).toMatch(new RegExp(`^http://localhost:4401/site/${idFor('alice')}/budget/draft/[0-9a-f]{16}\\.\\d+\\.[A-Za-z0-9_-]{43}/$`));
    const page = await world.hub.widgetApp.request(url, { headers: { 'sec-fetch-dest': 'iframe' } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<p id="v">draft</p>');
    expect(page.headers.get('content-security-policy')).toBe(siteCsp(url, SHELL, false));
    expect(page.headers.get('content-security-policy')).toContain(`sandbox ${SITE_FRAME_SANDBOX}`);
    for (const sandbox of [SITE_FRAME_SANDBOX, SITE_PAGE_SANDBOX]) {
      expect(sandbox).not.toContain('allow-same-origin');
      expect(sandbox).not.toContain('allow-top-navigation');
    }
    expect(SITE_FRAME_SANDBOX).not.toContain('allow-downloads');
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    expect(page.headers.get('access-control-allow-credentials')).toBeNull();
    expect(page.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(page.headers.get('cache-control')).toBe('private, max-age=604800, immutable');
    for (const [rel, type] of [['assets/main.js', SITE_TYPES.js], ['assets/style.css', SITE_TYPES.css], ['assets/font.woff2', 'font/woff2'], ['assets/logo.png', 'image/png'], ['data.json', SITE_TYPES.json]] as const) {
      const res = await world.hub.widgetApp.request(`${url}${rel}`);
      expect(res.status, rel).toBe(200);
      expect(res.headers.get('content-type'), rel).toBe(type);
      expect(res.headers.get('content-security-policy'), rel).toBe(siteCsp(url, SHELL, false));
    }
    // A frame only, so no download: a file would land on the person's machine without their asking.
    // A page of its own may (below).
    expect(page.headers.get('content-security-policy')).toMatch(/; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox$/);
    // Revalidation: the tag of a file answers 304.
    const tag = (await world.hub.widgetApp.request(`${url}data.json`)).headers.get('etag') ?? '';
    expect((await world.hub.widgetApp.request(`${url}data.json`, { headers: { 'if-none-match': tag } })).status).toBe(304);
    // Each view has its own address and its own files.
    expect(await (await world.hub.widgetApp.request(await ownUrl('alice', 'published'))).text()).toContain('<p id="v">published</p>');
  });

  it('is a frame, never a page of its own, and answers nothing that is not its own file', async () => {
    const url = await ownUrl('alice');
    expect((await world.hub.widgetApp.request(url, { headers: { 'sec-fetch-dest': 'document' } })).status).toBe(403);
    // A dot segment, written plainly or encoded, is resolved as a browser resolves it: inside the
    // site it is the site's own file; above the site it is no site's path at all.
    expect((await world.hub.widgetApp.request(`${url}assets/%2e%2e/data.json`)).status).toBe(200);
    // Above it, the path is the widget origin's own: a widget document wants its own token.
    expect((await world.hub.widgetApp.request(`${url}%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/w/${idFor('alice')}/todo/`)).status).toBe(403);
    for (const rel of ['site.json', 'assets/', 'assets', 'missing.js', '..%2F..%2Fwidgets%2Ftodo%2Findex.html', '.hidden.js', 'assets%2Fmain.js']) {
      const res = await world.hub.widgetApp.request(`${url}${rel}`);
      expect(res.status, rel).toBe(404);
      expect(res.headers.get('content-security-policy'), rel).toContain('sandbox');
    }
    // Without the trailing slash, to the address with it.
    const bare = await world.hub.widgetApp.request(url.slice(0, -1));
    expect(bare.status).toBe(308);
  });

  it('refuses an address that is tampered with, made for another account, view or site, or for an older state', async () => {
    const url = await ownUrl('alice');
    const token = url.split('/').at(-2)!;
    const [version, expires, mac] = token.split('.');
    const cases = [
      url.replace(`${mac}`, `${mac!.slice(0, -1)}${mac!.endsWith('A') ? 'B' : 'A'}`),
      url.replace(`${expires}`, String(Number(expires) + 86_400)),
      url.replace(`/site/${idFor('alice')}/`, `/site/${idFor('bob')}/`),
      url.replace('/draft/', '/published/'),
      url.replace('/budget/', '/other/'),
      url.replace(`${version}.`, `${'0'.repeat(16)}.`),
    ];
    for (const bad of cases) expect([403, 404], bad).toContain((await world.hub.widgetApp.request(bad)).status);
    for (const bad of cases.slice(0, 4)) expect((await world.hub.widgetApp.request(bad)).status, bad).toBe(403);
    // A new state of the site: the old address shows nothing, the board has the new one.
    await putSite('alice', 'draft', 'budget', body(siteFiles('v2')));
    expect((await world.hub.widgetApp.request(url)).status).toBe(404);
    const fresh = await ownUrl('alice');
    expect(fresh).not.toBe(url);
    expect(await (await world.hub.widgetApp.request(fresh)).text()).toContain('v2');
  });

  it('changes the tile when the site changes, and tells the board', async () => {
    const before = (await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.budget.revision;
    const events = await world.shell('alice');
    await putSite('alice', 'draft', 'budget', body(siteFiles('v3')));
    await events.waitFor((e) => e.event === 'board' && (e.data as { view?: string }).view === 'draft');
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.budget.revision).not.toBe(before);
  });
});

describe('the public address', () => {
  const PUBLIC = '/sites/alice/budget/';
  const share = (audience: { lists?: string[]; instance?: false | 'view' | 'edit'; page?: boolean }) =>
    world.api('PUT', '/api/shares/budget', { as: 'alice', body: { lists: (audience.lists ?? []).map((id) => ({ id, access: 'view' })), instance: audience.instance ?? false, ...(audience.page === undefined ? {} : { page: audience.page }) } });

  beforeEach(async () => {
    for (const view of ['draft', 'published'] as const) await putSite('alice', view, 'budget', body(siteFiles(view)));
  });

  it('has none until the account shows the tile on its page, and none the moment it leaves', async () => {
    expect((await widget(PUBLIC)).status).toBe(404);
    expect((await share({ page: true })).status).toBe(200);
    // The page is still off.
    expect((await widget(PUBLIC)).status).toBe(404);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    const open = await widget(PUBLIC, { 'sec-fetch-dest': 'document' });
    expect(open.status).toBe(200);
    expect(await open.text()).toContain('<p id="v">published</p>');
    expect(open.headers.get('content-security-policy')).toBe(siteCsp(`${WIDGETS}${PUBLIC}`, SHELL, true));
    expect(open.headers.get('cache-control')).toBe('no-cache');
    expect(open.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    // A page of its own may save a file it made; a frame of it cannot, by the frame's own sandbox.
    expect(open.headers.get('content-security-policy')).toMatch(/; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads$/);
    expect((await widget('/sites/alice/budget')).status).toBe(308);
    expect((await widget(`${PUBLIC}assets/main.js`)).headers.get('content-type')).toBe(SITE_TYPES.js);
    // The board and the page know the address.
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.budget.site.public).toBe(`${WIDGETS}${PUBLIC}`);
    const page = await world.api('GET', '/api/pages/alice');
    expect(page.body.widgets.budget).toMatchObject({ url: `${WIDGETS}${PUBLIC}`, site: { name: 'budget', public: `${WIDGETS}${PUBLIC}` } });
    // The tile leaves the page: gone at once, files too.
    expect((await share({ page: false })).status).toBe(200);
    expect((await widget(PUBLIC)).status).toBe(404);
    expect((await widget(`${PUBLIC}data.json`)).status).toBe(404);
    expect((await world.api('GET', '/api/pages/alice')).body.widgets.budget).toBeUndefined();
  });

  it('is gone when the page goes off, and is indexed only as the page says', async () => {
    await share({ page: true });
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true, indexing: true } });
    const indexed = await widget(PUBLIC);
    expect(indexed.status).toBe(200);
    expect(indexed.headers.get('x-robots-tag')).toBeNull();
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: false } });
    expect((await widget(PUBLIC)).status).toBe(404);
  });

  it('is shown to others on the page only: no list, no everyone, no public link', async () => {
    const family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
    expect((await share({ lists: [family] })).body.error.code).toBe('site_page_only');
    expect((await share({ instance: 'view' })).body.error.code).toBe('site_page_only');
    expect((await world.api('POST', '/api/shares/budget/public-link', { as: 'alice' })).body.error.code).toBe('site_page_only');
    // Put on Bob's board from Alice's page, it shows the public address while it has one.
    await share({ page: true });
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
    await upload('bob', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: '@alice/budget', x: 0, y: 0, w: 12, h: 8 }] }) }));
    expect((await world.api('GET', '/api/board', { as: 'bob' })).body.widgets['@alice/budget']).toMatchObject({ url: `${WIDGETS}${PUBLIC}`, site: { name: 'budget' } });
    await share({ page: false });
    expect((await world.api('GET', '/api/board', { as: 'bob' })).body.widgets['@alice/budget']).toBeUndefined();
  });
});

describe('a host name of its own', () => {
  const admin = (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runAdmin(['site-host', ...args], world.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
    return { code, out, err };
  };

  it('answers that host with the site and nothing else, while the site is public', async () => {
    for (const view of ['draft', 'published'] as const) await putSite('alice', view, 'budget', body(siteFiles(view)));
    expect(admin('alice', 'budget', 'Notes.Example.org').code).toBe(0);
    expect(admin().out).toEqual([expect.stringMatching(/^notes\.example\.org {2}alice\/budget {2}since /)]);
    const at = (path: string, headers: Record<string, string> = {}) => world.hub.widgetApp.request(`http://notes.example.org${path}`, { headers: { host: 'notes.example.org', ...headers } });
    // Not public yet.
    expect((await at('/')).status).toBe(404);
    await world.api('PUT', '/api/shares/budget', { as: 'alice', body: { lists: [], instance: false, page: true } });
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
    const page = await at('/', { 'sec-fetch-dest': 'document' });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<p id="v">published</p>');
    expect(page.headers.get('content-security-policy')).toBe(siteCsp('http://notes.example.org/', SHELL, true));
    expect((await at('/assets/style.css')).headers.get('content-type')).toBe(SITE_TYPES.css);
    // Nothing of the widget origin is there: no widget, no other site, no other path.
    expect((await at(`/w/${idFor('alice')}/todo/`)).status).toBe(404);
    expect((await at('/sites/alice/budget/')).status).toBe(404);
    expect((await at('/probe/x')).status).toBe(404);
    expect((await at('/', { 'content-type': 'text/plain' })).status).toBe(200);
    expect((await world.hub.widgetApp.request('http://notes.example.org/', { method: 'POST', headers: { host: 'notes.example.org' } })).status).toBe(405);
    // Another host is still unknown to the widget origin.
    expect((await world.hub.widgetApp.request('http://other.example.org/', { headers: { host: 'other.example.org' } })).status).toBe(421);
    // Refused: no account, the hub's own host, not a host.
    expect(admin('nobody', 'budget', 'x.example.org').code).toBe(1);
    expect(admin('alice', 'budget', 'localhost:4401').code).toBe(1);
    expect(admin('alice', 'budget', 'not a host').code).toBe(1);
    expect(admin('alice', 'budget').code).toBe(2);
    // Taken back: the host is unknown again (the hub looks at most once a second).
    expect(admin('--remove', 'notes.example.org').code).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect((await at('/')).status).toBe(421);
  });
});

describe('a refusal names nothing of the request', () => {
  /** The one policy of every refusal on a site's paths, exactly as served. */
  const REFUSAL = `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${SHELL}; sandbox`;
  /** A ";" decoded from the path would add directives before the real sandbox. */
  const INJECTED = "x%20'unsafe-eval'%3B%20sandbox%20allow-same-origin%20allow-scripts%3B%20script-src%20*";
  const MARK = 'X-Injected';
  /** Things a path can hold that a header cannot, or that no decoder takes. */
  const MALFORMED = [`a%0d%0a${MARK}:%201`, `a%0a${MARK}`, 'a%00b', '%E0%A4%A', '%', '%%41', 'a%2Fb', '%C0%AF', `${'a'.repeat(3000)}`, INJECTED];

  beforeEach(async () => {
    for (const view of ['draft', 'published'] as const) await putSite('alice', view, 'budget', body(siteFiles(view)));
    await world.api('PUT', '/api/shares/budget', { as: 'alice', body: { lists: [], instance: false, page: true } });
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
  });

  it('answers every refusal of a site path with one fixed policy, whatever its parts hold', async () => {
    const url = await ownUrl('alice');
    const own = new URL(url).pathname;
    const token = own.split('/').at(-2)!;
    const paths = [
      `/site/${INJECTED}/budget/draft/${token}/`,
      `/site/alice/${INJECTED}/draft/${token}/`,
      `/site/alice/budget/${INJECTED}/${token}/`,
      `/site/alice/budget/draft/${INJECTED}/`,
      `/site/bob/budget/draft/${token}/`,
      `${own}missing.js`,
      `${own}${INJECTED}.js`,
      `${own}site.json`,
      `/sites/${INJECTED}/budget/`,
      `/sites/alice/${INJECTED}/`,
      '/sites/alice/budget/missing.js',
      `/sites/alice/budget/${INJECTED}`,
      `/site/${INJECTED}`,
      `/sites/${INJECTED}`,
    ];
    for (const p of paths) {
      const res = await widget(p);
      expect(res.status, p).toBeGreaterThanOrEqual(400);
      expect(res.headers.get('content-security-policy'), p).toBe(REFUSAL);
      expect(res.headers.get('x-content-type-options'), p).toBe('nosniff');
      expect(res.headers.get('cache-control'), p).toBe('no-store');
      for (const [name, value] of res.headers) expect(`${name}: ${value}`, p).not.toMatch(/unsafe-eval|allow-same-origin|X-Injected/i);
    }
    // An address of an older state of the site, and a host name's refusals: the same policy.
    await putSite('alice', 'draft', 'budget', body(siteFiles('v2')));
    expect((await widget(own)).status).toBe(404);
    expect((await widget(own)).headers.get('content-security-policy')).toBe(REFUSAL);
    expect(runAdmin(['site-host', 'alice', 'budget', 'notes.example.org'], world.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    // The hub reads the administrator's file again at most once a second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const at = (path: string, method = 'GET') => world.hub.widgetApp.request(`http://notes.example.org${path}`, { method, headers: { host: 'notes.example.org' } });
    for (const [path, method, status] of [['/missing.js', 'GET', 404], [`/${INJECTED}`, 'GET', 404], ['/', 'POST', 405]] as const) {
      const res = await at(path, method);
      expect(res.status, path).toBe(status);
      expect(res.headers.get('content-security-policy'), path).toBe(REFUSAL);
    }
    // A host the widget origin does not know, on a site's path: 421 with the same policy.
    const unknown = await world.hub.widgetApp.request(`http://other.example.org/sites/alice/budget/`, { headers: { host: 'other.example.org' } });
    expect(unknown.status).toBe(421);
    expect(unknown.headers.get('content-security-policy')).toBe(REFUSAL);
  });

  it('answers a malformed address on every path of the widget origin without an error, and writes nothing of it to the log', async () => {
    const own = new URL(await ownUrl('alice')).pathname;
    const [, , user, name, view, token] = own.split('/');
    const paths: string[] = [];
    for (const bad of MALFORMED) {
      paths.push(
        `/site/${bad}/${name}/${view}/${token}/`,
        `/site/${user}/${bad}/${view}/${token}/`,
        `/site/${user}/${name}/${bad}/${token}/`,
        `/site/${user}/${name}/${view}/${bad}/`,
        `/site/${user}/${name}/${view}/${bad}`,
        `${own}${bad}`,
        `${own}assets/${bad}.js`,
        `/sites/${bad}/budget/`,
        `/sites/alice/${bad}/`,
        `/sites/alice/${bad}`,
        `/sites/alice/budget/${bad}`,
        `/site/${bad}`,
        `/sites/${bad}`,
        `/w/${bad}/todo/?v=draft&t=x`,
        `/w/${idFor('alice')}/${bad}`,
        `/w/${idFor('alice')}/todo/?v=${bad}&t=${bad}`,
        `/s/${bad}/`,
        `/s/${bad}`,
        `/p/${bad}/`,
        `/v/${bad}/`,
        `/l/${bad}/`,
        `/a/${bad}/background?v=${bad}&t=${bad}`,
        `/a/alice/background?v=${bad}&t=${bad}`,
        `/probe/${bad}`,
        `/${bad}`,
      );
    }
    const logged: string[] = [];
    const spies = (['error', 'warn', 'log', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(`${level} ${args.map((a) => (a instanceof Error ? `${a.stack}` : String(a))).join(' ')}`)),
    );
    const statuses = new Map<number, number>();
    try {
      for (const p of paths) {
        const res = await widget(p);
        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        expect(res.status, p).toBeLessThan(500);
        if (p.startsWith('/site')) expect(res.headers.get('content-security-policy'), p).toBe(REFUSAL);
      }
      // And at a host name of the site's own.
      runAdmin(['site-host', 'alice', 'budget', 'notes.example.org'], world.hub.config, { out: () => {}, err: () => {} });
      await new Promise((resolve) => setTimeout(resolve, 1100));
      for (const bad of MALFORMED) {
        const res = await world.hub.widgetApp.request(`http://notes.example.org/${bad}`, { headers: { host: 'notes.example.org' } });
        expect(res.status, bad).toBeLessThan(500);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(logged).toEqual([]);
    expect([...statuses.keys()].every((s) => s < 500)).toBe(true);
  });

  it('logs an error the widget origin did not expect by its kind and place only, at most 10 lines a minute', () => {
    const lines: string[] = [];
    let now = 0;
    const log = widgetErrorLog((line) => lines.push(line), () => now);
    const error = new TypeError(`Headers.set: "a\r\n${MARK}: 1" is an invalid header value.`);
    for (let i = 0; i < 25; i++) log(error);
    expect(lines).toHaveLength(10);
    expect(lines[0]).toMatch(/^widget\.error TypeError at /);
    expect(lines.join('\n')).not.toMatch(/X-Injected|invalid header|\r/);
    now = 60_000;
    log(error);
    expect(lines.slice(10, 12)).toEqual(['widget.errors-not-logged count=15', expect.stringMatching(/^widget\.error TypeError /)]);
  });

  it("limits the owner's addresses per client address, as the public ones are limited", async () => {
    const own = new URL(await ownUrl('alice')).pathname;
    const wrong = own.replace(/\.[A-Za-z0-9_-]{43}\/$/, `.${'A'.repeat(43)}/`);
    for (let i = 0; i < 1200; i++) {
      const res = await widget(wrong);
      if (res.status !== 403) throw new Error(`request ${i} answered ${res.status}`);
    }
    for (const p of [wrong, own, `${own}data.json`]) {
      const res = await widget(p);
      expect(res.status, p).toBe(429);
      expect(res.headers.get('retry-after'), p).toBe('60');
      expect(res.headers.get('content-security-policy'), p).toBe(REFUSAL);
    }
    // The public addresses keep a table of their own.
    expect((await widget('/sites/alice/budget/')).status).toBe(200);
  });
});

describe('the paths of a site (rules/sites.ts, which the runner applies too)', () => {
  it('are files of a kind a site may have, in plain folders, never a dot, the manifest or a climb', () => {
    const expected: Record<string, 'path' | 'dot' | 'kind' | null> = {
      'index.html': null, 'a/b/c.js': null, 'assets/x-Y1__BW9A.js': null, 'font.WOFF2': null, 'robots.txt': null, 'm.webmanifest': null, 'data/site.json': null,
      [`${'a/'.repeat(10)}x.js`]: null,
      'site.json': 'path', 'a//b.js': 'path', '/a.js': 'path', 'a b.js': 'path', 'a%20b.js': 'path', 'ü.js': 'path', [`${'a/'.repeat(11)}x.js`]: 'path',
      [`${'a'.repeat(101)}.js`]: 'path', 'a\\b.js': 'path',
      '.env': 'dot', 'a/.git/x.js': 'dot', '../x.js': 'dot',
      'x.exe': 'kind', x: 'kind', 'x.': 'kind', 'x.wasm': 'kind', 'x.tar.gz': 'kind',
    };
    for (const [p, problem] of Object.entries(expected)) expect(sitePathProblem(p), p).toBe(problem);
  });
});

describe('a suspended account', () => {
  it('its own sealed address of a site answers as if there were none, and again after unsuspend', async () => {
    expect((await putSite('alice', 'draft', 'budget', body(siteFiles()))).status).toBe(200);
    const url = await ownUrl('alice');
    expect((await world.hub.widgetApp.request(url, { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(200);
    const io = { out: () => {}, err: () => {} };
    expect(runAdmin(['suspend', 'alice'], world.hub.config, io)).toBe(0);
    expect((await world.hub.widgetApp.request(url, { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(404);
    expect(runAdmin(['unsuspend', 'alice'], world.hub.config, io)).toBe(0);
    expect((await world.hub.widgetApp.request(url, { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(200);
  });
});
