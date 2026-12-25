// gallery/render.mjs: what rendering replaces and what it refuses,
// the dates of an example, the widget.json and the files of a take (the same for every taker, its
// page holding both languages), the command line, and every real starter rendered in both languages.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { manifestConnect, manifestStep, manifestTitle } from '../../hub/src/shared/types.ts';
import { validateManifest } from '../../hub/src/validate.ts';
import {
  checkIdeas,
  checkStarterJson,
  GalleryError,
  LANGUAGES,
  listStarters,
  loadIdeas,
  loadStarter,
  renderPage,
  renderTolerant,
  renderStarter,
  resolveDates,
  shiftDate,
  starterExample,
  starterWidgetJson,
  takeStarter,
} from '../render.mjs';

const RENDER = fileURLToPath(new URL('../render.mjs', import.meta.url));
const strings = (en, de = en) => ({ en, de });
const fault = (code, pattern) => (error) => {
  assert.ok(error instanceof GalleryError, `not a GalleryError: ${error}`);
  assert.equal(error.code, code, error.message);
  if (pattern) assert.match(error.message, pattern);
  return true;
};

describe('renderPage', () => {
  it('puts in each string escaped for HTML, in text and in attributes', () => {
    const html = '<p title="{{t.tip}}">{{t.hello}}</p><b>{{t.hello}}</b>';
    const out = renderPage(html, strings({ hello: 'Tom & "Jerry" <3', tip: "it's" }, { hello: 'Grüße', tip: 'ja' }), 'en');
    assert.equal(out, '<p title="it&#39;s">Tom &amp; &quot;Jerry&quot; &lt;3</p><b>Tom &amp; &quot;Jerry&quot; &lt;3</b>');
    assert.equal(renderPage(html, strings({ hello: 'x', tip: 'y' }, { hello: 'Grüße', tip: 'ja' }), 'de'), '<p title="ja">Grüße</p><b>Grüße</b>');
  });

  it('puts in all strings of the language as an object that cannot end its script', () => {
    const html = '<script>const T = /*STRINGS*/{}; run(T);</script>';
    const out = renderPage(html, strings({ a: '</script><b>', b: 'x\u2028y & z' }, { a: 'eins', b: 'zwei' }), 'en');
    assert.equal(out, '<script>const T = {"a":"\\u003c/script\\u003e\\u003cb\\u003e","b":"x\\u2028y \\u0026 z"}; run(T);</script>');
    const T = JSON.parse(out.slice('<script>const T = '.length, out.indexOf('; run')));
    assert.deepEqual(T, { a: '</script><b>', b: 'x\u2028y & z' });
  });

  it('replaces nothing else', () => {
    const html = '<p>{{ t.a }} {{x.a}} {t.a} /*STRING*/{} ${a}</p><script>const s = "{{";</script>';
    assert.equal(renderPage(html, strings({ a: 'A' }), 'de'), html);
  });

  it('refuses a key that has no string', () => {
    assert.throws(() => renderPage('<p>\n{{t.missing}}</p>', strings({ a: 'A' }), 'en'), fault('unknown_key', /index\.html:2: \{\{t\.missing\}\} has no string/));
  });

  it('refuses a key that has a string in one language only, whichever is rendered', () => {
    for (const lang of LANGUAGES) {
      assert.throws(() => renderPage('<p>{{t.a}}</p>', { en: { a: 'A', b: 'B' }, de: { a: 'A' } }, lang), fault('missing_string', /"b" has a string in en but none in de/));
      assert.throws(() => renderPage('<p>{{t.a}}</p>', { en: { a: 'A' }, de: { a: 'A', c: 'C' } }, lang), fault('missing_string', /"c" has a string in de but none in en/));
    }
  });

  it('refuses a key of the wrong form, in the page and in strings.json', () => {
    for (const bad of ['Foo', 'foo-bar', '1x', 'a_b', '']) {
      assert.throws(() => renderPage(`<p>{{t.${bad}}}</p>`, strings({ a: 'A' }), 'en'), fault('invalid_key'));
    }
    assert.throws(() => renderPage('<p></p>', strings({ 'Bad-key': 'x' }), 'en'), fault('invalid_key', /"Bad-key"/));
  });

  it('refuses a placeholder in a script or a style, where escaping for HTML would be wrong', () => {
    assert.throws(() => renderPage('<script>\nconst a = "{{t.a}}";</script>', strings({ a: 'A' }), 'en'), fault('placeholder_in_script', /index\.html:2.*<script>.*\/\*STRINGS\*\//));
    assert.throws(() => renderPage('<style>p::after { content: "{{t.a}}" }</style>', strings({ a: 'A' }), 'en'), fault('placeholder_in_script', /<style>/));
  });

  it('refuses a place that would stay in the page', () => {
    assert.throws(() => renderPage('<p>{{t.a</p>', strings({ a: 'A' }), 'en'), fault('unreplaced', /not closed/));
    assert.throws(() => renderPage('<p>{{t.a {{t.b}}</p>', strings({ a: 'A', b: 'B' }), 'en'), fault('unreplaced'));
    assert.throws(() => renderPage('<script>const T = /*STRINGS*/ {};</script>', strings({ a: 'A' }), 'en'), fault('unreplaced', /followed directly by \{\}/));
    assert.throws(() => renderPage('<p>/*STRINGS*/{}</p>', strings({ a: 'A' }), 'en'), fault('unreplaced', /inside a <script>/));
    assert.throws(() => renderPage('<script>/*STRINGS*/{}; /*STRINGS*/{}</script>', strings({ a: 'A' }), 'en'), fault('strings_twice'));
    assert.throws(() => renderPage('<p>{{t.a}}</p>', strings({ a: 'say {{t.b}}' }), 'en'), fault('invalid_strings'));
  });

  it('refuses a language it does not keep, and strings that are not strings', () => {
    assert.throws(() => renderPage('<p></p>', strings({ a: 'A' }), 'fr'), fault('invalid_language'));
    assert.throws(() => renderPage('<p></p>', { en: { a: 'A' }, de: { a: 'A' }, fr: { a: 'A' } }, 'en'), fault('invalid_strings', /"fr"/));
    assert.throws(() => renderPage('<p></p>', strings({ a: 3 }), 'en'), fault('invalid_strings', /must be a string/));
    assert.throws(() => renderPage('<p></p>', { en: { a: 'A' } }, 'en'), fault('invalid_strings', /no object for "de"/));
  });
});


describe('renderTolerant', () => {
  const block = (value) => `<script type="application/json" data-board-strings>${JSON.stringify(value)}</script>`;

  it('fills a page that holds both languages for one, and takes its block out', () => {
    const html = `<h1 title="{{t.tip}}">{{t.hi}}</h1>\n<script>const T = /*STRINGS*/{};</script>\n${block({ en: { hi: 'Hi & bye', tip: 'tip' }, de: { hi: 'Hallo', tip: 'Tipp' } })}\n`;
    assert.deepEqual(renderTolerant(html, 'de'), { html: '<h1 title="Tipp">Hallo</h1>\n<script>const T = {"hi":"Hallo","tip":"Tipp"};</script>\n\n', problems: [] });
    assert.equal(renderTolerant(html, 'en').html.split('\n')[0], '<h1 title="tip">Hi &amp; bye</h1>');
  });

  it('gives a page without a block back as it is, places and all', () => {
    const html = '<p>{{t.a}} {{t.b</p><script>/*STRINGS*/{}</script>';
    assert.deepEqual(renderTolerant(html, 'de'), { html, problems: [] });
  });

  it('leaves what it cannot fill and tells it, with its line, instead of throwing', () => {
    const html = `<p>{{t.hi}}</p>\n<p>{{t.gone}}</p>\n<p>{{t.broken</p>\n<style>p::after { content: "{{t.hi}}" }</style>\n${block({ en: { hi: 'Hi' }, de: { hi: 'Hallo' } })}`;
    const { html: out, problems } = renderTolerant(html, 'de');
    assert.equal(out, '<p>Hallo</p>\n<p>{{t.gone}}</p>\n<p>{{t.broken</p>\n<style>p::after { content: "{{t.hi}}" }</style>\n');
    assert.deepEqual(problems.map((p) => [p.code, p.line]), [['unreplaced', 3], ['placeholder_in_script', 4], ['unknown_key', 2]]);
    assert.match(problems[2].message, /^line 2: \{\{t\.gone\}\} has no string in de/);
  });

  it('uses what it can of a block that is not right, and says so; a second block is not read', () => {
    const lopsided = `<p>{{t.a}}{{t.b}}</p>${block({ en: { a: 'A', b: 'B' }, de: { a: 'Ä' } })}`;
    const de = renderTolerant(lopsided, 'de');
    assert.equal(de.html, '<p>Ä{{t.b}}</p>');
    assert.deepEqual(de.problems.map((p) => p.code), ['missing_string', 'unknown_key']);
    assert.equal(renderTolerant(lopsided, 'en').html, '<p>AB</p>');
    const broken = renderTolerant('<p>{{t.a}}</p><script type="application/json" data-board-strings>{nope</script>', 'en');
    assert.equal(broken.html, '<p>{{t.a}}</p>');
    assert.deepEqual(broken.problems.map((p) => p.code), ['invalid_strings', 'unknown_key']);
    const twice = renderTolerant(`<p>{{t.a}}</p>${block({ en: { a: 'A' }, de: { a: 'A' } })}${block({ en: { a: 'B' }, de: { a: 'B' } })}`, 'en');
    assert.equal(twice.html, '<p>A</p>');
    assert.deepEqual(twice.problems.map((p) => p.code), ['strings_twice']);
  });

  it('fills a page up to a length, and leaves the places after it as they are', () => {
    const long = 'x'.repeat(1_500_000);
    const { html, problems } = renderTolerant(`<p>{{t.a}}</p>\n<p>{{t.a}}</p>\n<p>{{t.a}}{{t.a}}</p>${block({ en: { a: long }, de: { a: long } })}`, 'en');
    assert.equal(html, `<p>${long}</p>\n<p>${long}</p>\n<p>{{t.a}}{{t.a}}</p>`);
    assert.deepEqual(problems.map((p) => [p.code, p.line]), [['too_large', 3]]);
  });

  it('refuses a language it does not keep', () => {
    assert.throws(() => renderTolerant('<p></p>', 'fr'), fault('invalid_language'));
  });
});
describe('dates in an example', () => {
  const at = (today) => ({ today, now: new Date(`${today}T09:30:00Z`) });

  it('turns tokens into dates relative to today', () => {
    const value = { a: '@today', b: '@today+3d', c: '@today-1w', d: '@today+1m', e: '@today-85y+6d', f: '@week', g: '@month', h: '@year', i: '@month-1m+14d', j: ['@today+10d', { k: '@hour+5h' }], l: '@hour', m: '@hour-2h' };
    assert.deepEqual(resolveDates(value, at('2026-11-27')), {
      a: '2026-11-27', b: '2026-11-30', c: '2026-11-20', d: '2026-12-27', e: '1941-12-03', f: '2026-11-23', g: '2026-11-01', h: '2026-01-01', i: '2026-10-15',
      j: ['2026-12-07', { k: '2026-11-27T14:00:00Z' }], l: '2026-11-27T09:00:00Z', m: '2026-11-27T07:00:00Z',
    });
  });

  it('takes a month\'s last day when the day does not exist, in leap years too', () => {
    assert.equal(resolveDates('@today+1m', at('2026-01-31')), '2026-02-28');
    assert.equal(resolveDates('@today+1m', at('2028-01-31')), '2028-02-29');
    assert.equal(resolveDates('@today+1y', at('2028-02-29')), '2029-02-28');
    assert.equal(resolveDates('@today-1m', at('2026-03-31')), '2026-02-28');
    assert.equal(shiftDate('2026-12-31', 1, 'd'), '2027-01-01');
    assert.equal(shiftDate('2026-03-29', 1, 'd'), '2026-03-30'); // the night the clocks go forward in Europe
  });

  it('starts the week on Monday, also on a Sunday', () => {
    assert.equal(resolveDates('@week', at('2026-11-29')), '2026-11-23');
    assert.equal(resolveDates('@week', at('2026-11-30')), '2026-11-30');
  });

  it('leaves every other string, number and key alone', () => {
    const value = { '@today': 'x', a: '@alex/shopping', b: 'today', c: 3, d: null, e: true, f: 'on @today' };
    assert.deepEqual(resolveDates(value, at('2026-11-27')), value);
  });

  it('takes today in a time zone when it is not given', () => {
    const now = new Date('2026-11-27T23:30:00Z');
    assert.equal(resolveDates('@today', { now, timeZone: 'Europe/Berlin' }), '2026-11-28');
    assert.equal(resolveDates('@today', { now, timeZone: 'UTC' }), '2026-11-27');
  });

  it('refuses an example with something that looks like a token and is not one', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    writeStarter(dir, 'x', { example: { due: '@today+2q' } });
    assert.throws(() => loadStarter('x', { dir }), fault('invalid_example', /example\.en\.json: \$\.due is "@today\+2q"/));
  });
});

const MANIFEST = { version: 3, size: { w: 4, h: 3 }, dataVersion: 2, tags: ['money'], en: { title: 'Budget', description: 'Money left this month' }, de: { title: 'Budget', description: 'Was diesen Monat übrig ist' } };

function writeStarter(dir, name, { manifest = MANIFEST, html = '<p>{{t.a}}</p><script>const T = /*STRINGS*/{};</script>', str = strings({ a: 'A' }, { a: 'Ä' }), example = { n: 1 }, script, connect } = {}) {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'starter.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(folder, 'index.html'), html);
  fs.writeFileSync(path.join(folder, 'strings.json'), JSON.stringify(str));
  for (const lang of LANGUAGES) fs.writeFileSync(path.join(folder, `example.${lang}.json`), JSON.stringify(example));
  if (script) fs.writeFileSync(path.join(folder, 'refresh.mjs'), script);
  if (connect) fs.writeFileSync(path.join(folder, 'connect.mjs'), connect);
  return folder;
}

describe('a starter\'s files', () => {
  it('makes the widget.json a taker gets, with the words of both languages, which the hub reads without a problem ("from" is a known field)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-'));
    try {
      writeStarter(dir, 'budget', { manifest: { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } }, script: '#!/usr/bin/env node\n' });
      const json = starterWidgetJson('budget', { dir, appName: 'Example' });
      assert.deepEqual(json, {
        version: 1,
        title: 'Budget',
        description: 'Money left this month',
        size: { w: 4, h: 3 },
        dataVersion: 2,
        refresh: { command: './refresh.mjs', every: '1h' },
        en: { title: 'Budget', description: 'Money left this month' },
        de: { title: 'Budget', description: 'Was diesen Monat übrig ist' },
        from: { entry: 'st_budget', version: 3, by: 'Example' },
      });
      const problems = [];
      const read = validateManifest(json, 'widgets/budget/widget.json', problems);
      assert.ok(read);
      assert.deepEqual(problems.map((p) => `${p.level}: ${p.message}`), []);
      assert.deepEqual(read.from, { entry: 'st_budget', version: 3, by: 'Example' });
      assert.deepEqual(read.de, { title: 'Budget', description: 'Was diesen Monat übrig ist' });

      const take = takeStarter('budget', { dir });
      assert.deepEqual(take.files.map((f) => [f.path, f.executable]), [['index.html', false], ['widget.json', false], ['refresh.mjs', true]]);
      // The page holds both languages in its strings block; served, it is filled in the viewer's.
      const page = take.files[0].content;
      assert.equal(page, '<p>{{t.a}}</p><script>const T = /*STRINGS*/{};</script>\n<script type="application/json" data-board-strings>\n{\n  "en": {\n    "a": "A"\n  },\n  "de": {\n    "a": "Ä"\n  }\n}\n</script>\n');
      assert.deepEqual(renderTolerant(page, 'de'), { html: '<p>Ä</p><script>const T = {"a":"Ä"};</script>\n\n', problems: [] });
      assert.equal(renderStarter('budget', 'en', { dir }), '<p>A</p><script>const T = {"a":"A"};</script>\n\n');
      assert.equal(take.files[1].content, `${JSON.stringify(json, null, 2).replace('"Example"', '"Tilee"')}\n`);
      assert.deepEqual(Object.keys(take), ['files'], 'a take writes no data: the example is for the preview only');
      // Before </body> where the page has one; a "<" in a string cannot end the block.
      writeStarter(dir, 'body', { html: '<body><p>{{t.a}}</p></body>', str: strings({ a: '</script>' }, { a: 'B' }) });
      const withBody = takeStarter('body', { dir }).files[0].content;
      assert.match(withBody, /^<body><p>\{\{t\.a\}\}<\/p><script type="application\/json" data-board-strings>\n[^<]*\n<\/script>\n<\/body>$/);
      assert.equal(renderTolerant(withBody, 'en').html, '<body><p>&lt;/script&gt;</p>\n</body>');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('carries a script\'s secrets, its connect command and set-up steps into the widget.json, in both languages, and the scripts as they are', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-'));
    try {
      const manifest = {
        ...MANIFEST,
        refresh: { command: './refresh.mjs', every: '30m', secrets: ['FEED_ADDRESS'] },
        connect: { command: './connect.mjs' },
        setup: [{ id: 'add', does: 'connect' }],
        en: { ...MANIFEST.en, connect: 'Add a feed', steps: { add: 'Add your feed' } },
        de: { ...MANIFEST.de, connect: 'Feed hinzufügen', steps: { add: 'Deinen Feed hinzufügen' } },
      };
      const script = "#!/usr/bin/env node\nconst LANG = process.env.BOARD_LANGUAGE === 'de' ? 'de' : 'en';\n";
      writeStarter(dir, 'budget', { manifest, script, connect: "#!/usr/bin/env node\nimport './refresh.mjs';\n" });
      const json = starterWidgetJson('budget', { dir, appName: 'Example' });
      assert.deepEqual(json.refresh, { command: './refresh.mjs', every: '30m', secrets: ['FEED_ADDRESS'] });
      assert.deepEqual(json.connect, { command: './connect.mjs', title: 'Add a feed' });
      assert.deepEqual(json.setup, [{ id: 'add', title: 'Add your feed', does: 'connect' }]);
      assert.deepEqual(json.en, { ...MANIFEST.en, connect: 'Add a feed', steps: { add: 'Add your feed' } });
      assert.deepEqual(json.de, { ...MANIFEST.de, connect: 'Feed hinzufügen', steps: { add: 'Deinen Feed hinzufügen' } });
      const problems = [];
      const read = validateManifest(json, 'widgets/budget/widget.json', problems);
      assert.ok(read);
      assert.deepEqual(problems.map((p) => `${p.level}: ${p.message}`), []);
      assert.equal(manifestConnect(read, 'de'), 'Feed hinzufügen');
      assert.equal(manifestStep(read, read.setup[0], 'de'), 'Deinen Feed hinzufügen');

      const take = takeStarter('budget', { dir });
      assert.deepEqual(take.files.map((f) => [f.path, f.executable]), [['index.html', false], ['widget.json', false], ['refresh.mjs', true], ['connect.mjs', true]]);
      assert.equal(take.files[2].content, script);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a starter.json with a wrong value or an unknown field', () => {
    const bad = (change, pattern) => assert.throws(() => checkStarterJson({ ...MANIFEST, ...change }), fault('invalid_starter', pattern));
    bad({ version: 0 }, /version/);
    bad({ size: { w: 13, h: 3 } }, /size/);
    bad({ tags: [] }, /tags/);
    bad({ tags: ['Money!'] }, /tags/);
    bad({ refresh: { command: 'refresh.mjs', every: '1h' } }, /refresh/);
    bad({ refresh: { command: './refresh.mjs', every: '0m' } }, /refresh/);
    bad({ en: { title: '', description: 'x' } }, /"en"\.title/);
    bad({ de: { title: 'x'.repeat(81), description: 'x' } }, /"de"\.title/);
    bad({ colour: 'red' }, /unknown field "colour"/);
    const refresh = { command: './refresh.mjs', every: '1h' };
    bad({ refresh: { ...refresh, secrets: ['lower'] } }, /refresh/);
    bad({ refresh: { ...refresh, command: './calendar.mjs' } }, /refresh\.<ext>/);
    bad({ connect: { command: './refresh.mjs' }, en: { ...MANIFEST.en, connect: 'Add' }, de: { ...MANIFEST.de, connect: 'Add' } }, /connect\.<ext>/);
    bad({ refresh, connect: { command: './connect.mjs' } }, /"en" must be/);
    bad({ refresh, setup: [{ id: 'key', does: 'secret:KEY' }], en: { ...MANIFEST.en, steps: { key: 'Key' } }, de: { ...MANIFEST.de, steps: { key: 'Key' } } }, /declared secret/);
    bad({ refresh: { ...refresh, secrets: ['KEY'] }, setup: [{ id: 'key', does: 'secret:KEY' }], en: { ...MANIFEST.en, steps: { key: 'Key' } }, de: { ...MANIFEST.de, steps: {} } }, /steps/);
    // A project's settings: a starter names no project.
    bad({ refresh, setup: [{ id: 'choose', does: 'settings' }], en: { ...MANIFEST.en, steps: { choose: 'Choose' } }, de: { ...MANIFEST.de, steps: { choose: 'Wählen' } } }, /a starter names no project/);
  });

  it('says plainly which starter or file is missing', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    assert.throws(() => loadStarter('nothing', { dir }), fault('unknown_starter', /no starter "nothing"/));
    assert.throws(() => loadStarter('../x', { dir }), fault('unknown_starter'));
    const folder = writeStarter(dir, 'a', { manifest: { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } } });
    assert.throws(() => loadStarter('a', { dir }), fault('missing_file', /refresh\.mjs, which is missing/));
    fs.writeFileSync(path.join(folder, 'refresh.mjs'), '');
    fs.rmSync(path.join(folder, 'example.de.json'));
    assert.throws(() => loadStarter('a', { dir }), fault('missing_file', /example\.de\.json/));
  });
});

describe('the command line', () => {
  it('prints a page, a widget.json and an example, and says what is wrong', () => {
    const page = execFileSync(process.execPath, [RENDER, 'todo', 'de'], { encoding: 'utf8' });
    assert.match(page, /aria-label="Neue Aufgabe"/);
    assert.doesNotMatch(page, /\{\{t\.|\/\*STRINGS\*\//);
    const json = JSON.parse(execFileSync(process.execPath, [RENDER, 'todo', '--widget-json', '--app-name', 'Example'], { encoding: 'utf8' }));
    assert.deepEqual(json.from, { entry: 'st_todo', version: 1, by: 'Example' });
    assert.equal(json.de.title, 'Aufgaben');
    const taken = execFileSync(process.execPath, [RENDER, 'todo', '--page'], { encoding: 'utf8' });
    assert.match(taken, /\{\{t\.newTask\}\}/);
    assert.match(taken, /<script type="application\/json" data-board-strings>/);
    const example = JSON.parse(execFileSync(process.execPath, [RENDER, 'weather', 'en', '--example', '--today', '2026-11-27'], { encoding: 'utf8' }));
    assert.equal(example.daily[1].date, '2026-11-28');
    const wrong = spawnSync(process.execPath, [RENDER, 'todo', 'fr'], { encoding: 'utf8' });
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /the language must be en or de/);
    const unknown = spawnSync(process.execPath, [RENDER, 'no-such-starter', 'en'], { encoding: 'utf8' });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /there is no starter "no-such-starter"/);
    assert.equal(spawnSync(process.execPath, [RENDER], { encoding: 'utf8' }).status, 2);
    const check = spawnSync(process.execPath, [RENDER, '--check'], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
  });
});

describe('the starters', () => {
  const names = listStarters();

  it('are at least 12', () => {
    assert.ok(names.length >= 12, `${names.length} starters: ${names.join(', ')}`);
  });

  for (const name of names) {
    it(`${name}: renders in both languages, uses every string, and has an example for each`, () => {
      const starter = loadStarter(name);
      for (const lang of LANGUAGES) {
        const page = renderStarter(name, lang, { starter });
        assert.doesNotMatch(page, /\{\{t\.|\/\*STRINGS\*\/|data-board-strings/);
        const example = starterExample(name, lang, { starter, today: '2026-11-27' });
        assert.doesNotMatch(JSON.stringify(example), /"@(today|week|month|year|hour)/);
        assert.ok(JSON.stringify(example).length < 200_000, 'an example is small');
      }
      const json = starterWidgetJson(name, { starter });
      const problems = [];
      const read = validateManifest(json, `widgets/${name}/widget.json`, problems);
      assert.ok(read, JSON.stringify(problems));
      assert.deepEqual(problems.filter((p) => !/^from is not a known field/.test(p.message)), []);
      for (const lang of LANGUAGES) assert.equal(manifestTitle(read, lang), starter.manifest[lang].title);
      // Numbers and dates follow the page's locale; the scripts say their words in the account's language.
      assert.doesNotMatch(starter.html, /T\.locale|\/\*LANGUAGE\*\//);
      assert.ok(!('locale' in starter.strings.en), 'strings.json has no locale');
      for (const script of starter.scripts) assert.doesNotMatch(script.text, /\/\*LANGUAGE\*\//);
      // A string the page never uses is a sign of a word that is shown nowhere or of a typo.
      const code = starter.html;
      const dynamic = [...code.matchAll(/T\[`([a-zA-Z0-9]+)\$\{/g)].map((m) => m[1]);
      const unused = Object.keys(starter.strings.en).filter(
        (key) => !code.includes(`{{t.${key}}}`) && !new RegExp(`\\bT\\.${key}\\b`).test(code) && !dynamic.some((prefix) => key.startsWith(prefix)),
      );
      assert.deepEqual(unused, [], 'strings no page uses');
    });
  }
});

describe('the ideas in words', () => {
  it('come out in one language for the page', () => {
    const de = loadIdeas({ lang: 'de' });
    assert.deepEqual(Object.keys(de[0]).sort(), ['ask', 'id', 'needs', 'text', 'title']);
    assert.equal(de.length, loadIdeas().length);
  });

  it('are refused with a clear message when they break the rules', (t) => {
    const good = { id: 'x', en: { title: 'T', text: 'S.', ask: 'A', needs: null }, de: { title: 'T', text: 'S.', ask: 'A', needs: null } };
    const fault = (ideas, pattern) => assert.throws(() => checkIdeas(ideas), (e) => e instanceof GalleryError && e.code === 'invalid_ideas' && pattern.test(e.message));
    fault([good, good], /twice/);
    fault([{ ...good, en: { ...good.en, title: 'x'.repeat(61) } }], /en\.title must be 1 to 60/);
    fault([{ ...good, de: { ...good.de, ask: 'x'.repeat(301) } }], /de\.ask must be 1 to 300/);
    fault([{ ...good, de: { ...good.de, needs: 'Ein Konto' } }], /set in both languages or in neither/);
    fault([{ ...good, en: { title: 'T', text: 'S.', ask: 'A' } }], /exactly title, text, ask and needs/);
    fault([{ ...good, id: 'Not An Id' }], /"id" must match/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ideas-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'ideas.json'), '[{');
    assert.throws(() => loadIdeas({ file: path.join(dir, 'ideas.json') }), (e) => e.code === 'invalid_json');
  });
});
