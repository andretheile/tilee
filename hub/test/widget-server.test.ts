import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { injectSdk } from '../src/sdk.ts';
import { copyFixture, removeTempDirs, tempDir, testConfig } from './helpers.ts';

const WIDGETS = 'http://localhost:4401';
// A widget's policy: it may show a picture from the widget origin's own path of given files (`/f/`)
// and from nowhere else of it; its scripts come from the widget origin's three paths of the code
// hosts' mirror, and from no code host.
const CSP =
  "default-src 'none'; script-src 'unsafe-inline' http://localhost:4401/npm/ http://localhost:4401/gh/ http://localhost:4401/ajax/libs/; " +
  "style-src 'unsafe-inline'; img-src data: blob: http://localhost:4401/f/; media-src data: blob:; font-src data:; connect-src 'none'; " +
  "form-action 'none'; base-uri 'none'; frame-ancestors http://localhost:4400; sandbox allow-scripts allow-forms";

let hub: Hub;
let workspace: string;

beforeAll(async () => {
  workspace = await copyFixture();
  hub = createHub(testConfig(workspace, await tempDir('hub-data-')));
});
afterAll(async () => {
  await hub.context.accountFiles.close();
  await removeTempDirs();
});

const get = (urlPath: string) => hub.widgetApp.request(`${WIDGETS}${urlPath}`);

describe('widget documents', () => {
  it('serves index.html with the SDK first and the required headers', async () => {
    const res = await get('/w/local/todo/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{24}"$/);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    // The browser's powerful features are off for a widget.
    expect(res.headers.get('permissions-policy')).toBe(
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), display-capture=()',
    );
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-site');

    const html = await res.text();
    const sdk = html.indexOf('<script data-board-sdk>');
    expect(sdk).toBeGreaterThan(html.indexOf('<head>'));
    expect(sdk).toBeLessThan(html.indexOf('<script>window.firstScript'));
    expect(html).toContain('"name":"todo"');
    expect(html).toContain('"shellOrigin":"http://localhost:4400"');
    expect(html).not.toContain('__BOARD_SDK_CONFIG__');
  });

  it('redirects the address without a trailing slash', async () => {
    const res = await get('/w/local/todo');
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/w/local/todo/');
  });

  it('serves a widget whose manifest is broken, since its document exists', async () => {
    expect((await get('/w/local/broken/')).status).toBe(200);
  });

  it('answers 404 for unknown users, unknown widgets and traversal attempts', async () => {
    for (const p of [
      '/w/someone/todo/',
      '/w/local/ghost/',
      '/w/local/..%2F..%2Fboard.json/',
      '/w/local/%2E%2E/',
      '/w/..%2Flocal/todo/',
      '/w/local/todo/widget.json',
      '/board.json',
    ]) {
      const res = await get(p);
      expect(res.status, p).toBe(404);
      expect(res.headers.get('content-security-policy'), p).toBe(CSP);
      expect(res.headers.get('permissions-policy'), p).toContain('microphone=()');
    }
  });

  it('serves the current file on every request', async () => {
    await fs.writeFile(path.join(workspace, 'widgets/notes/index.html'), '<p id="v2">second version</p>');
    expect(await (await get('/w/local/notes/')).text()).toContain('second version');
  });

  it('refuses unknown Host headers', async () => {
    const res = await hub.widgetApp.request('http://rebound.example/w/local/todo/');
    expect(res.status).toBe(421);
  });
});

describe("the page's language", () => {
  /** The SDK's config in a served document. */
  const configOf = (html: string) => JSON.parse(/\}\)\((\{.*\})\);\s*<\/script>/.exec(html)![1]!) as Record<string, unknown>;
  const STRINGS = '<script type="application/json" data-board-strings>{"en":{"hello":"Hello","n":"one & two"},"de":{"hello":"Hallo","n":"eins & zwei"}}</script>';
  const BILINGUAL = `<!doctype html><html><head></head><body><h1 title="{{t.n}}">{{t.hello}}</h1><p>{{t.missing}}</p><script>const T = /*STRINGS*/{};</script>${STRINGS}</body></html>`;

  it("tells the SDK the language of the frame's address and nothing of its region, English for anything else, and nothing without one", async () => {
    const at = await (await get('/w/local/todo/?locale=de-AT')).text();
    expect(configOf(at)).toMatchObject({ lang: 'de' });
    expect(configOf(at)).not.toHaveProperty('locale');
    // A region changes nothing of the document.
    expect(await (await get('/w/local/todo/?locale=de-CH')).text()).toBe(at);
    expect(configOf(await (await get('/w/local/todo/?locale=en-gb')).text())).toMatchObject({ lang: 'en' });
    for (const odd of ['fr', 'de_DE', 'de-', 'x', '<b>', 'de-AT-1-2-3-4']) expect(configOf(await (await get(`/w/local/todo/?locale=${encodeURIComponent(odd)}`)).text()), odd).toMatchObject({ lang: 'en' });
    expect(configOf(await (await get('/w/local/todo/')).text())).not.toHaveProperty('lang');
  });

  it("fills a page's strings in the viewer's language and takes its block out; an unknown key stays", async () => {
    await fs.writeFile(path.join(workspace, 'widgets/notes/index.html'), BILINGUAL);
    const de = await (await get('/w/local/notes/?locale=de-CH')).text();
    expect(de).toContain('<h1 title="eins &amp; zwei">Hallo</h1>');
    expect(de).toContain('const T = {"hello":"Hallo","n":"eins \\u0026 zwei"};');
    expect(de).toContain('<p>{{t.missing}}</p>');
    expect(de).not.toContain('data-board-strings');
    const en = await (await get('/w/local/notes/?locale=en')).text();
    expect(en).toContain('<h1 title="one &amp; two">Hello</h1>');
    // Without a language in the address: English.
    expect(await (await get('/w/local/notes/')).text()).toContain('>Hello</h1>');
  });

  it('serves a page without a strings block as it is, apart from the config', async () => {
    const page = '<!doctype html><html><head></head><body><p>{{t.hello}} /*STRINGS*/{}</p></body></html>';
    await fs.writeFile(path.join(workspace, 'widgets/notes/index.html'), page);
    const served = await (await get('/w/local/notes/?locale=de')).text();
    expect(served.replace(/<script data-board-sdk>[\s\S]*?<\/script>/, '')).toBe(page);
  });
});

describe('injectSdk', () => {
  const tag = '<script data-board-sdk></script>';

  it('goes right after <head>', () => {
    expect(injectSdk('<!doctype html><html lang="en"><head><meta charset="utf-8"><script>x</script>', tag)).toBe(
      `<!doctype html><html lang="en"><head>${tag}<meta charset="utf-8"><script>x</script>`,
    );
  });

  it('handles uppercase tags and attributes on <head>', () => {
    expect(injectSdk('<!DOCTYPE html>\n<HTML>\n<HEAD profile="x">\n<SCRIPT>x</SCRIPT>', tag)).toBe(
      `<!DOCTYPE html>\n<HTML>\n<HEAD profile="x">${tag}\n<SCRIPT>x</SCRIPT>`,
    );
  });

  it('goes before the first element when there is no <head>', () => {
    expect(injectSdk('<!doctype html>\n<script>x</script><p>hi</p>', tag)).toBe(`<!doctype html>\n${tag}<script>x</script><p>hi</p>`);
    expect(injectSdk('<html><body><script>x</script>', tag)).toBe(`<html>${tag}<body><script>x</script>`);
    expect(injectSdk('<p>hi</p>', tag)).toBe(`${tag}<p>hi</p>`);
    expect(injectSdk('', tag)).toBe(tag);
  });

  it('is not fooled by comments or look-alike tags', () => {
    expect(injectSdk('<!doctype html><!-- <script>old</script> --><header>x</header>', tag)).toBe(
      `<!doctype html><!-- <script>old</script> -->${tag}<header>x</header>`,
    );
    expect(injectSdk('<html><!-- c --><head><script>x</script>', tag)).toBe(`<html><!-- c --><head>${tag}<script>x</script>`);
  });
});
