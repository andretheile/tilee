// A tile's document at the tiles' address: its headers and policy, the SDK that goes into it, and the
// page's language. On a server without accounts, whose board is a folder.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalWorld } from '../support/local-world.ts';
import type { World } from '../support/world.ts';

let world: World;
let workspace: string;
let policy: string;

beforeAll(async () => {
  ({ world, workspace } = await createLocalWorld());
  // A tile may show a picture from the tiles' address's own path of given files (`/f/`) and from nowhere
  // else of it; its scripts come from that address's three paths of the code hosts' mirror, and from no
  // code host.
  const tiles = world.widgetOrigin;
  policy =
    `default-src 'none'; script-src 'unsafe-inline' ${tiles}/npm/ ${tiles}/gh/ ${tiles}/ajax/libs/; ` +
    `style-src 'unsafe-inline'; img-src data: blob: ${tiles}/f/; media-src data: blob:; font-src data:; connect-src 'none'; ` +
    `form-action 'none'; base-uri 'none'; frame-ancestors ${world.origin}; sandbox allow-scripts allow-forms`;
});
afterAll(() => world.close());

const get = (address: string) => world.widget(address);
/** What the server puts into every page. */
const SDK = /<script data-board-sdk>[\s\S]*?<\/script>/;
/** The tile `notes` with this page, as it is served; `address` may name a language. */
async function served(page: string, address = '/w/local/notes/'): Promise<string> {
  await fs.writeFile(path.join(workspace, 'widgets/notes/index.html'), page);
  return (await get(address)).text();
}

describe('widget documents', () => {
  it('serves index.html with the SDK first and the required headers', async () => {
    const res = await get('/w/local/todo/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(policy);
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
    expect(html).toContain(`"shellOrigin":"${world.origin}"`);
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
      expect(res.headers.get('content-security-policy'), p).toBe(policy);
      expect(res.headers.get('permissions-policy'), p).toContain('microphone=()');
    }
  });

  it('serves the current file on every request', async () => {
    expect(await served('<p>first version</p>')).toContain('first version');
    expect(await served('<p>second version</p>')).toContain('second version');
  });

  it('refuses unknown Host headers', async () => {
    const res = await get('http://rebound.example/w/local/todo/');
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
    for (const odd of ['fr', 'DE', 'de_DE', 'de-', 'x', '"><b>', 'de-AT-1-2-3-4', 'de-toolongtag']) expect(configOf(await (await get(`/w/local/todo/?locale=${encodeURIComponent(odd)}`)).text()), odd).toMatchObject({ lang: 'en' });
    expect(configOf(await (await get('/w/local/todo/')).text())).not.toHaveProperty('lang');
  });

  it("fills a page's strings in the viewer's language and takes its block out; an unknown key stays", async () => {
    const de = await served(BILINGUAL, '/w/local/notes/?locale=de-CH');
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
    expect((await served(page, '/w/local/notes/?locale=de')).replace(SDK, '')).toBe(page);
  });
});

describe('the place of the SDK in a page', () => {
  const tag = '<sdk>';
  const placed = async (page: string) => (await served(page)).replace(SDK, tag);

  it('goes right after <head>', async () => {
    expect(await placed('<!doctype html><html lang="en"><head><meta charset="utf-8"><script>x</script>')).toBe(
      `<!doctype html><html lang="en"><head>${tag}<meta charset="utf-8"><script>x</script>`,
    );
  });

  it('handles uppercase tags and attributes on <head>', async () => {
    expect(await placed('<!DOCTYPE html>\n<HTML>\n<HEAD profile="x">\n<SCRIPT>x</SCRIPT>')).toBe(
      `<!DOCTYPE html>\n<HTML>\n<HEAD profile="x">${tag}\n<SCRIPT>x</SCRIPT>`,
    );
  });

  it('goes before the first element when there is no <head>', async () => {
    expect(await placed('<!doctype html>\n<script>x</script><p>hi</p>')).toBe(`<!doctype html>\n${tag}<script>x</script><p>hi</p>`);
    expect(await placed('<html><body><script>x</script>')).toBe(`<html>${tag}<body><script>x</script>`);
    expect(await placed('<p>hi</p>')).toBe(`${tag}<p>hi</p>`);
    expect(await placed('')).toBe(tag);
  });

  it('is not fooled by comments or look-alike tags', async () => {
    expect(await placed('<!doctype html><!-- <script>old</script> --><header>x</header>')).toBe(
      `<!doctype html><!-- <script>old</script> -->${tag}<header>x</header>`,
    );
    expect(await placed('<html><!-- c --><head><script>x</script>')).toBe(`<html><!-- c --><head>${tag}<script>x</script>`);
  });
});
