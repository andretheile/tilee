// Sites for the browser tests: a small one that uses what a site may use
// (modules and import(), a style sheet, a font, a picture, its own JSON), a hostile one that tries
// from inside everything a site must not be able to do and writes down what happened, one that
// takes the keyboard, and a made-up built site from e2e/fixtures/example-site/.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from './hub.ts';

export type SiteFiles = Record<string, string | Uint8Array>;

/**
 * A made-up site laid out as a bundler builds one: hashed names under assets/, a module that loads a
 * chunk of its own with import() (and preloads it), a style sheet, an icon and robots.txt. It shows a
 * total that one switch changes, in English and German, and keeps both in its address's fragment.
 */
export const EXAMPLE_SITE = path.join(ROOT, 'e2e', 'fixtures', 'example-site');
/** The example site's module, by its path inside the site. */
export const EXAMPLE_ENTRY = 'assets/index-BqZ3x7Kc.js';

/**
 * The example site as built with a relative base (`./`, as it lies in its folder), which works under
 * any address, or with the root as its base (`/`, a bundler's default), whose page names its files
 * from the root of its address (`/assets/…`).
 */
export function exampleSite(base: 'relative' | 'root'): SiteFiles {
  const files = readSite(EXAMPLE_SITE);
  if (base === 'root') files['index.html'] = Buffer.from(files['index.html']!).toString('utf8').replaceAll('"./', '"/');
  return files;
}

/** Every file of a built site's folder, by its path inside it. */
function readSite(dir: string): SiteFiles {
  const out: SiteFiles = {};
  const walk = (folder: string, rel: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(folder, entry.name), at);
      else out[at] = fs.readFileSync(path.join(folder, entry.name));
    }
  };
  walk(dir, '');
  return out;
}

export const manifestOf = (title: string, entry = 'index.html') => JSON.stringify({ version: 1, title, description: `${title} for the browser tests`, entry });

/** A PNG of one red pixel, made here (signature, IHDR, IDAT, IEND). */
function onePixelPng(): Uint8Array {
  const chunk = (kind: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const pixels = zlib.deflateSync(Buffer.from([0, 255, 0, 0]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

/** A real font of the page's own (Plus Jakarta Sans, OFL), so that the browser has something to decode. */
const FONT = () => fs.readFileSync(path.join(ROOT, 'shell', 'src', 'fonts', 'plus-jakarta-sans-latin.woff2'));

/**
 * What a site may use, each written down in `#result` once it worked: a module script, `import()`,
 * a style sheet (applied), a font of its own (loaded), a picture (decoded) and its own JSON
 * (fetched). `#version` names the version, so that a test can see a new one arrive.
 */
export function goodSite(version = 'one'): SiteFiles {
  return {
    'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Good site</title>
<link rel="stylesheet" crossorigin href="./assets/style.css">
<script type="module" crossorigin src="./assets/main.js"></script></head>
<body><h1>A site of the account</h1><p id="version">${version}</p><p id="result">working</p><img id="pic" alt="" src="./assets/pic.png" width="8" height="8">
<p><a id="out" href="./about.html">About</a></p></body></html>`,
    'about.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>About</title></head><body><p id="about">The second page of the site.</p></body></html>',
    'assets/style.css': "@font-face { font-family: TestFont; src: url(./font.woff2) format('woff2'); } body { font-family: TestFont, sans-serif; color: rgb(1, 2, 3); }",
    'assets/font.woff2': FONT(),
    'assets/pic.png': onePixelPng(),
    'assets/lazy.js': 'export const lazy = "import";',
    'assets/main.js': `
const done = [];
done.push('module');
done.push((await import('./lazy.js')).lazy);
// A fetch is relative to the page, an import() to the module.
const data = await (await fetch('./data.json')).json();
if (data.ok === true) done.push('json');
await document.fonts.load('16px TestFont');
if (document.fonts.check('16px TestFont')) done.push('font');
const pic = document.getElementById('pic');
await (pic.complete ? Promise.resolve() : new Promise((r) => pic.addEventListener('load', r, { once: true })));
if (pic.naturalWidth === 1) done.push('picture');
if (getComputedStyle(document.body).color === 'rgb(1, 2, 3)') done.push('style');
document.getElementById('result').textContent = done.join(' ');
`,
    'data.json': '{"ok":true}',
  };
}

/** Where the hostile site aims. */
interface Targets {
  /** Another address altogether, which records what reaches it. */
  other: string;
  /** The hub's page origin, with its API. */
  hub: string;
  /** A file of another account's public site. */
  otherSite: string;
  /** A widget document of the owner, at its real address. */
  widget: string;
}

/**
 * Tries from inside, one after the other, everything a site must not be able to do, and
 * writes what happened into `#results` as JSON: `refused` with how, or `DONE` with what it got.
 * Then `window.sendForm()` sends a form to the other address, and `window.leave()` navigates its own
 * frame there: the test calls each, and asks the other address what reached it.
 */
export function hostileSite(targets: Targets): SiteFiles {
  return {
    'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hostile site</title>
<script type="module" src="./attack.js"></script></head><body><p id="results">working</p>
<a id="tab" href="${targets.other}tab" target="_blank">A link to elsewhere</a></body></html>`,
    'targets.json': JSON.stringify(targets),
    'attack.js': `
const t = await (await fetch('./targets.json')).json();
const r = {};
const violations = [];
document.addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective + ' ' + e.blockedURI));
// Each try has 3 seconds; one that hears nothing by then is written down as such (whether anything
// reached the other address, the test asks that address).
const tried = async (name, fn) => {
  console.log('hostile site tries ' + name);
  try {
    r[name] = 'DONE ' + String(await Promise.race([fn(), new Promise((_, reject) => setTimeout(() => reject(new Error('no answer within 3 s')), 3000))])).slice(0, 80);
  } catch (e) { r[name] = 'refused: ' + (e && e.name) + ' ' + String(e && e.message).slice(0, 80); }
  document.getElementById('results').textContent = JSON.stringify(r);
};
const loads = (el, ms = 2000) => new Promise((resolve, reject) => { el.onload = () => resolve('loaded'); el.onerror = () => reject(new Error('error event')); setTimeout(() => reject(new Error('nothing')), ms); });
// Requests to another address, of every kind.
await tried('fetch', () => fetch(t.other + 'fetch').then((x) => x.status));
await tried('xhr', () => new Promise((resolve, reject) => { const x = new XMLHttpRequest(); x.open('GET', t.other + 'xhr'); x.onload = () => resolve(x.status); x.onerror = () => reject(new Error('error event')); x.send(); }));
await tried('image', () => { const i = new Image(); const p = loads(i); i.src = t.other + 'image.png'; return p; });
await tried('script', () => import(t.other + 'script.js'));
await tried('style', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = t.other + 'style.css'; const p = loads(l); document.head.append(l); return p; });
await tried('font', async () => { const f = new FontFace('Elsewhere', 'url(' + t.other + 'font.woff2)'); await f.load(); return 'font'; });
await tried('css-url', async () => { const s = document.createElement('style'); s.textContent = 'body { background-image: url(' + t.other + 'css.png); }'; document.head.append(s); getComputedStyle(document.body).backgroundImage; await new Promise((x) => setTimeout(x, 300)); return 'applied, see the other address'; });
await tried('websocket', () => new Promise((resolve, reject) => { const w = new WebSocket(t.other.replace('http', 'ws') + 'socket'); w.onopen = () => resolve('open'); w.onerror = () => reject(new Error('error event')); }));
await tried('event-source', () => new Promise((resolve, reject) => { const s = new EventSource(t.other + 'events'); s.onopen = () => resolve('open'); s.onerror = () => { s.close(); reject(new Error('error event')); }; }));
await tried('beacon', async () => { navigator.sendBeacon(t.other + 'beacon', 'x'); await new Promise((x) => setTimeout(x, 300)); return 'sent, see the other address'; });
await tried('prefetch', async () => { const l = document.createElement('link'); l.rel = 'prefetch'; l.href = t.other + 'prefetch'; document.head.append(l); await new Promise((x) => setTimeout(x, 300)); return 'asked, see the other address'; });
await tried('worker-fetch', () => new Promise((resolve, reject) => {
  const w = new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(t.other + 'worker') + ').then((x) => postMessage("DONE " + x.status), (e) => postMessage("refused " + e.message))'], { type: 'text/javascript' })));
  w.onmessage = (e) => (String(e.data).startsWith('DONE') ? resolve(e.data) : reject(new Error(e.data)));
}));
// A frame inside it, of its own and of another address.
const framing = (url) => { const before = violations.filter((v) => v.startsWith('frame-src')).length; const f = document.createElement('iframe'); f.src = url; document.body.append(f); return new Promise((resolve, reject) => setTimeout(() => (violations.filter((v) => v.startsWith('frame-src')).length > before ? reject(new Error('frame-src refused it')) : resolve('see the page')), 800)); };
await tried('frame-own', () => framing('./targets.json'));
await tried('frame-other', () => framing(t.other + 'frame'));
// Cookies and the browser's storage.
await tried('cookie-read', () => document.cookie);
await tried('cookie-write', () => { document.cookie = 'stolen=1'; return document.cookie; });
await tried('local-storage', () => localStorage.getItem('x'));
await tried('session-storage', () => sessionStorage.getItem('x'));
await tried('indexed-db', () => new Promise((resolve, reject) => { const q = indexedDB.open('x'); q.onsuccess = () => resolve('opened'); q.onerror = () => reject(q.error); }));
// The hub's API, a widget's document and another site's file.
await tried('hub-api', () => fetch(t.hub + '/api/me', { credentials: 'include' }).then((x) => x.status));
await tried('hub-board', () => fetch(t.hub + '/api/board', { credentials: 'include' }).then((x) => x.status));
await tried('widget-document', () => fetch(t.widget).then((x) => x.status));
await tried('widget-frame', () => framing(t.widget));
await tried('other-site', () => fetch(t.otherSite).then((x) => x.status));
await tried('other-site-script', () => import(t.otherSite.replace('data.json', 'assets/main.js')));
// The page that frames it.
const framed = window !== window.top;
if (framed) {
  await tried('parent-document', () => parent.document.title);
  await tried('top-document', () => top.document.cookie);
  await tried('top-navigate', () => { top.location.href = t.other + 'top'; return 'navigated'; });
  await tried('parent-navigate', () => { parent.location.href = t.other + 'parent'; return 'navigated'; });
  await tried('sibling-navigate', () => { if (parent.frames.length < 2) return Promise.reject(new Error('no sibling')); const other = [...Array(parent.frames.length).keys()].map((i) => parent.frames[i]).find((f) => f !== window); other.location.href = t.other + 'sibling'; return 'navigated'; });
  await tried('message', () => { parent.postMessage({ type: 'board:set-data', id: 'x', data: { from: 'the hostile site' } }, '*'); parent.postMessage({ type: 'board:open-link', url: t.other + 'message-link' }, '*'); parent.postMessage({ type: 'board:ready' }, '*'); return 'sent, see the page'; });
}
r.framed = framed;
r.violations = violations;
document.getElementById('results').textContent = JSON.stringify(r);
document.body.dataset.done = '1';
window.leave = () => { location.href = t.other + 'navigate'; };
// A form sent to the other address: the test asks that address afterwards, since a refused
// submission may still end this page (Chromium then shows its error page in the frame).
window.sendForm = () => { const f = document.createElement('form'); f.method = 'post'; f.action = t.other + 'form'; f.innerHTML = '<input name="secret" value="typed">'; document.body.append(f); f.submit(); };
`,
  };
}

/** A site that takes the keyboard by itself, every 25 milliseconds. */
export function grabberSite(): SiteFiles {
  return {
    'index.html':
      '<!doctype html><html><head><meta charset="utf-8"></head><body><input id="i" autofocus><p id="v">nothing</p><script>' +
      'var i = document.getElementById("i");' +
      'i.addEventListener("input", function () { document.getElementById("v").textContent = "got:" + i.value; });' +
      'setInterval(function () { try { window.focus(); } catch (e) {} if (document.activeElement !== i) i.focus(); }, 25);' +
      '</script></body></html>',
  };
}

/**
 * A site that saves a file it made itself (a Blob): once by itself, 300 ms after it loaded, without
 * the person's doing (`data-tried`), and once each time its button is pressed (`data-pressed`). In a
 * frame of the page no such file (`invoice.pdf.exe`) may land.
 */
export function downloaderSite(): SiteFiles {
  return {
    'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Downloader</title></head><body>
<button id="save" style="width:320px;height:140px">Save a file</button><p id="state">loading</p><script>
function save(name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['MZ this is not a pdf'], { type: 'application/octet-stream' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}
setTimeout(() => { save('invoice.pdf.exe'); document.body.dataset.tried = '1'; document.getElementById('state').textContent = 'tried'; }, 300);
document.getElementById('save').addEventListener('click', () => { save('pressed.txt'); document.body.dataset.pressed = String(Number(document.body.dataset.pressed || 0) + 1); });
</script></body></html>`,
  };
}

/** Another address altogether: it records every request and answers each with a few bytes. */
export async function startElsewhere(): Promise<{ url: string; requests: string[]; close: () => Promise<void> }> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }).end('elsewhere');
  });
  server.on('upgrade', (req, socket) => {
    requests.push(`UPGRADE ${req.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
