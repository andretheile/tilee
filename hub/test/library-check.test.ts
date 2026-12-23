// What the hub refuses in an offer, each fault with its file and its
// line, and what it reads of a copy: title, description, the hosts its scripts contact, the secrets
// it wants, and the hash the offer dialog shows. Every starter of the gallery and every widget of the
// workspace template passes, so that the patterns do not refuse ordinary widgets.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listStarters, LANGUAGES, takeStarter, starterExample } from '../../gallery/render.mjs';
import { contactsOf, dataStrings, judgeCopy, lineAt, PROBLEMS_KEPT, runnerProblemsOf, shownHash } from '../src/library-check.ts';
import type { LibraryFile } from '../src/shared/types.ts';

const PAGE = `<!doctype html>
<html>
<head><meta charset="utf-8">
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC" crossorigin="anonymous"></script>
</head>
<body>
<img alt="logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==">
<p id="v">–</p>
<script>
  board.onData((data) => { document.getElementById('v').textContent = data?.value ?? '–'; });
</script>
</body>
</html>
`;
const MANIFEST = { version: 1, title: 'Counter', description: 'A number that goes up', size: { w: 3, h: 2 }, dataVersion: 1 };

function copy(overrides: Record<string, string | null> = {}): LibraryFile[] {
  const files: Record<string, string | null> = {
    'index.html': PAGE,
    'widget.json': `${JSON.stringify(MANIFEST, null, 2)}\n`,
    'example.json': '{ "value": 42 }\n',
    ...overrides,
  };
  return Object.entries(files)
    .filter((e): e is [string, string] => e[1] !== null)
    .map(([p, content]) => ({ path: p, content }));
}

const faults = (files: LibraryFile[], data: unknown = null, runner: unknown[] = []) =>
  judgeCopy(files, runnerProblemsOf(runner), data, 'counter').problems.map((p) => ({ file: p.file, line: p.line, reason: p.reason }));

describe('a clean copy', () => {
  it('has no fault, and the hub reads its title, description, hash and size', () => {
    const judged = judgeCopy(copy(), [], { value: 7 }, 'counter');
    expect(judged.problems).toEqual([]);
    expect(judged).toMatchObject({ title: 'Counter', description: 'A number that goes up', contacts: [], wantsSecrets: [], hasScript: false, example: { value: 42 } });
    expect(judged.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'example.json']);
    expect(judged.shown).toMatch(/^[0-9a-f]{64}$/);
    expect(judged.size).toBe(judged.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0));
    // The hash covers every byte of every file, and nothing else (not the order they came in).
    expect(judgeCopy([...copy()].reverse(), [], null, 'counter').shown).toBe(judged.shown);
    expect(judgeCopy(copy({ 'example.json': '{ "value": 43 }\n' }), [], null, 'counter').shown).not.toBe(judged.shown);
  });

  it('every starter of the gallery, with the example of each language, and the template\'s reference tiles pass', () => {
    for (const name of listStarters()) {
      const taken = takeStarter(name).files.map((f) => ({ path: f.path, content: f.content }));
      for (const lang of LANGUAGES) {
        const files = [...taken, { path: 'example.json', content: JSON.stringify(starterExample(name, lang, { today: '2026-11-28' }), null, 2) }];
        expect(faults(files), `${name} ${lang}`).toEqual([]);
      }
    }
    const template = path.resolve(import.meta.dirname, '..', '..', 'workspace-template', 'examples');
    for (const name of ['todo', 'weather']) {
      const files = fs.readdirSync(path.join(template, name)).filter((f) => /^(index\.html|widget\.json|refresh\.mjs)$/.test(f)).map((f) => ({ path: f, content: fs.readFileSync(path.join(template, name, f), 'utf8') }));
      files.push({ path: 'example.json', content: 'null' });
      expect(faults(files), name).toEqual([]);
    }
  });
});

describe('every refusal of an offer, with its file and line', () => {
  it('what a tile takes from a file that would print as something else; one line that shows what it is passes', () => {
    const takes = (line: string) => faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, takes: line }) }));
    expect(takes('A photo of a meter, or the reading as a number')).toEqual([]);
    expect(takes('A photo \u202eretem a fo')).toEqual([{ file: 'widget.json', line: null, reason: 'widget_json' }]);
  });

  it('a string value of 12 or more characters of the owner\'s stored data, verbatim or as JSON writes it', () => {
    const data = { name: 'Grandma Ilse', city: 'Berlin', notes: ['call on Sunday "after lunch"'], nested: { deep: [{ secretPlace: 'Kastanienallee 12' }] } };
    const page = PAGE.replace('<p id="v">–</p>', '<p id="v">–</p>\n<p>Grandma Ilse</p>');
    const example = '{\n  "value": 1,\n  "where": "Kastanienallee 12",\n  "note": "call on Sunday \\"after lunch\\""\n}\n';
    expect(faults(copy({ 'index.html': page, 'example.json': example }), data)).toEqual([
      { file: 'index.html', line: lineAt(page, page.indexOf('Grandma Ilse')), reason: 'owner_data' },
      { file: 'example.json', line: 3, reason: 'owner_data' },
      { file: 'example.json', line: 4, reason: 'owner_data' },
    ]);
    // Shorter strings are not looked for: "Berlin" is everyone's.
    expect(faults(copy({ 'example.json': '{ "city": "Berlin" }' }), data)).toEqual([]);
    expect(dataStrings(data).sort()).toEqual(['Grandma Ilse', 'Kastanienallee 12', 'call on Sunday "after lunch"']);
  });

  it('the owner\'s data is looked for quickly, also when it is large', () => {
    const data = { items: Array.from({ length: 20_000 }, (_, i) => `item number ${i} of the list`) };
    const big = `${PAGE}\n<!-- ${'x'.repeat(200_000)} -->\n<p>item number 19999 of the list</p>\n`;
    const started = Date.now();
    const found = faults(copy({ 'index.html': big }), data);
    expect(found).toEqual([{ file: 'index.html', line: big.split('\n').length - 1, reason: 'owner_data' }]);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('an email address', () => {
    const page = PAGE.replace('<p id="v">–</p>', '<p id="v">–</p>\n<a href="mailto:anna@example.org">Write</a>');
    expect(faults(copy({ 'index.html': page }))).toEqual([{ file: 'index.html', line: lineAt(page, page.indexOf('anna@')), reason: 'email' }]);
    expect(faults(copy({ 'example.json': '{\n  "from": "Ben <ben.miller+news@mail.example.co.uk>"\n}' }))).toEqual([{ file: 'example.json', line: 2, reason: 'email' }]);
    // A package's version on a CDN is no address.
    expect(faults(copy({ 'index.html': PAGE.replace('chart.js@4.4.1', 'chart.js@4.4.1-beta.ab') }))).toEqual([]);
  });

  it('the value of a secret, as the runner found it (the hub never knows one)', () => {
    const runner = [{ file: 'refresh.mjs', line: 3, reason: 'secret_value', secret: 'WEATHER_API_KEY' }];
    const script = '#!/usr/bin/env node\nconst A = 1;\nconst KEY = "[secret WEATHER_API_KEY]";\n';
    const manifest = JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h', secrets: ['WEATHER_API_KEY'] } });
    const judged = judgeCopy(copy({ 'widget.json': manifest, 'refresh.mjs': script }), runnerProblemsOf(runner), null, 'counter');
    expect(judged.problems.map((p) => ({ file: p.file, line: p.line, reason: p.reason, message: p.message }))).toEqual([
      { file: 'refresh.mjs', line: 3, reason: 'secret_value', message: 'The value of your secret WEATHER_API_KEY is in this file.' },
    ]);
    expect(judged.problems[0]?.messageSaid).toEqual({ code: 'library.problem.secret_value', values: { secret: 'WEATHER_API_KEY' } });
    // A secret's name is not a fault: a widget says which secrets its script wants.
    expect(judged.wantsSecrets).toEqual(['WEATHER_API_KEY']);
    // A runner's word is taken for its own faults only.
    expect(runnerProblemsOf([{ file: 'a', line: 1, reason: 'email' }, { file: 'b', line: -3, reason: 'link' }, { file: 7, reason: 'link' }, null, { file: 'c', reason: 'secret_value', secret: 'not a name' }])).toEqual([
      { file: 'b', line: null, reason: 'link' },
      { file: 'c', line: null, reason: 'secret_value' },
    ]);
  });

  it('anything that looks like a key or a token: the hub\'s own patterns and the well-known shapes', () => {
    // Made at run time from parts, so that the tree holds nothing a host's scan of keys would stop.
    const tokens = [
      'sk-ant-' + 'api03-abcdefghijklmnop',
      'sk_live' + '_51HabcdefghijklmnOP',
      'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789',
      'xoxb' + '-12345678901-abcdefghij',
      'AKIA' + 'IOSFODNN7EXAMPLE',
      'AIza' + 'SyA1234567890abcdefghijklmnopqrstuv',
      'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig',
      'Bearer abcdef0123456789abcdef0123',
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
      '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    ];
    for (const token of tokens) {
      const script = `#!/usr/bin/env node\n// fetches the forecast\nconst x = '${token}';\n`;
      const manifest = JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } });
      expect(faults(copy({ 'widget.json': manifest, 'refresh.mjs': script })), token).toEqual([{ file: 'refresh.mjs', line: 3, reason: 'looks_like_key' }]);
    }
    // A picture as a data: address and a script's integrity hash are no keys (the clean PAGE has both).
    expect(faults(copy())).toEqual([]);
  });

  it('files that may not be in a copy, a file over 256 KB, all over 512 KB, and the runner\'s faults of what it left out', () => {
    expect(faults(copy({ 'notes.txt': 'hello', 'refresh.sh.bak': 'x', 'jobs.py': 'x' }))).toEqual([
      { file: 'jobs.py', line: null, reason: 'not_allowed' },
      { file: 'notes.txt', line: null, reason: 'not_allowed' },
      { file: 'refresh.sh.bak', line: null, reason: 'not_allowed' },
    ]);
    expect(faults(copy({ 'example.json': `{"v":"${'x'.repeat(256 * 1024)}"}` }))).toEqual([{ file: 'example.json', line: null, reason: 'too_large' }]);
    const half = `<!-- ${'y'.repeat(200 * 1024)} -->`;
    const both = `${JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect' } })}`;
    expect(faults(copy({ 'index.html': `${PAGE}${half}`, 'widget.json': both, 'refresh.mjs': half, 'connect.mjs': half }))).toContainEqual({ file: '.', line: null, reason: 'too_large_total' });
    expect(
      faults(copy({ 'index.html': null }), null, [
        { file: 'index.html', line: null, reason: 'link' },
        { file: 'pictures/', line: null, reason: 'not_allowed' },
        { file: 'refresh.mjs', line: null, reason: 'not_text' },
      ]),
    ).toEqual([
      { file: 'index.html', line: null, reason: 'link' },
      { file: 'pictures/', line: null, reason: 'not_allowed' },
      { file: 'refresh.mjs', line: null, reason: 'not_text' },
    ]);
  });

  it('a widget.json the hub\'s own check refuses or warns about, an embed, jobs, a script it names that is missing', () => {
    expect(faults(copy({ 'widget.json': '{\n  "title": "x",\n  oops\n}' }))).toEqual([{ file: 'widget.json', line: 3, reason: 'invalid_json' }]);
    expect(faults(copy({ 'widget.json': JSON.stringify({ title: '' }) }))).toEqual([{ file: 'widget.json', line: null, reason: 'widget_json' }]);
    expect(faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, colour: 'red' }) }))).toEqual([{ file: 'widget.json', line: null, reason: 'widget_json' }]);
    expect(faults(copy({ 'widget.json': JSON.stringify({ title: 'Site', kind: 'embed', embed: { url: 'https://example.org/' } }) }))).toEqual([{ file: 'widget.json', line: null, reason: 'embed' }]);
    expect(faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, jobs: { sync: { command: './refresh.mjs --all', title: 'Sync' } } }), 'refresh.mjs': '#!/usr/bin/env node\n' }))).toContainEqual({
      file: 'widget.json',
      line: null,
      reason: 'jobs',
    });
    expect(faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } }) }))).toEqual([{ file: 'widget.json', line: null, reason: 'script_missing' }]);
    expect(faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, connect: { command: '../../bin/evil', title: 'Connect' } }) }))).toEqual([{ file: 'widget.json', line: null, reason: 'script_missing' }]);
    // `from` (where a taken tile came from) is a field the check knows; a copy of a copy keeps its own.
    expect(faults(copy({ 'widget.json': JSON.stringify({ ...MANIFEST, from: { entry: 'st_todo', version: 1, by: 'Tilee' } }) }))).toEqual([]);
  });

  it('index.html, widget.json or example.json missing, and an example that is not JSON', () => {
    expect(faults(copy({ 'index.html': null, 'widget.json': null, 'example.json': null }))).toEqual([
      { file: 'index.html', line: null, reason: 'missing' },
      { file: 'widget.json', line: null, reason: 'missing' },
      { file: 'example.json', line: null, reason: 'missing' },
    ]);
    expect(faults(copy({ 'example.json': '{\n  "value": 4,\n}\n' }))).toEqual([{ file: 'example.json', line: 3, reason: 'invalid_json' }]);
  });

  it('an example is the preview\'s only, so a key "setup" in it is data like any other', () => {
    const steps = JSON.stringify({ ...MANIFEST, connect: { command: './connect.mjs', title: 'Connect' }, setup: [{ id: 'signin', title: 'Sign in', does: 'connect' }] });
    expect(faults(copy({ 'example.json': '{\n  "value": 42,\n  "setup": { "signin": true }\n}\n' }))).toEqual([]);
    expect(faults(copy({ 'widget.json': steps, 'connect.mjs': '#!/usr/bin/env node\n', 'example.json': '{ "value": 42, "setup": {} }' }))).toEqual([]);
  });

  it('instructions for the assistant (playbook.md): kept last, judged by the form of a playbook, searched as every file', () => {
    const playbook = '# Counter\n\nThe tile shows one number. Answer with it.\n';
    const judged = judgeCopy(copy({ 'playbook.md': playbook }), [], { value: 'Ann Example at the river' }, 'counter');
    expect(judged.problems).toEqual([]);
    expect(judged.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'example.json', 'playbook.md']);
    expect(judged.shown).not.toBe(judgeCopy(copy(), [], null, 'counter').shown);
    // Its form: a tab, HTML and a link are each a fault of their line.
    expect(faults(copy({ 'playbook.md': '# Counter\n\n\tindented\n<b>bold</b>\n[see](there)\n' }))).toEqual([
      { file: 'playbook.md', line: 3, reason: 'playbook' },
      { file: 'playbook.md', line: 4, reason: 'playbook' },
      { file: 'playbook.md', line: 5, reason: 'playbook' },
    ]);
    expect(faults(copy({ 'playbook.md': `${'a'.repeat(12_001)}\n` }))).toEqual([{ file: 'playbook.md', line: null, reason: 'playbook' }]);
    expect(judgeCopy(copy({ 'playbook.md': 'no newline' }), [], null, 'counter').problems[0]).toMatchObject({ reason: 'playbook', messageSaid: { code: 'library.problem.playbook' } });
    // The owner's data and a mail address, as in every file.
    expect(faults(copy({ 'playbook.md': '# Counter\n\nAnn Example at the river counts.\n' }), { value: 'Ann Example at the river' })).toEqual([{ file: 'playbook.md', line: 3, reason: 'owner_data' }]);
    expect(faults(copy({ 'playbook.md': '# Counter\n\nWrite to ann@example.org.\n' }))).toContainEqual({ file: 'playbook.md', line: 3, reason: 'email' });
  });

  it('keeps at most 100 faults of one copy', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `<p>person${i}@example.org</p>`).join('\n');
    expect(judgeCopy(copy({ 'index.html': `${PAGE}${lines}` }), [], null, 'counter').problems).toHaveLength(PROBLEMS_KEPT);
  });
});

describe('what the scripts contact, and the hash', () => {
  it('names every host an address of a script names, lower-case, once', () => {
    expect(contactsOf(["fetch('https://API.open-meteo.com/v1/forecast?x=1')", 'const u = `https://user:pw@example.org:8443/x`; ws://live.example.net/socket', 'http://[::1]:9/'])).toEqual([
      '[::1]',
      'api.open-meteo.com',
      'example.org',
      'live.example.net',
    ]);
    const manifest = JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect', secrets: ['A_TOKEN'] } });
    const judged = judgeCopy(copy({ 'widget.json': manifest, 'refresh.mjs': "fetch('https://a.example.org/')", 'connect.mjs': "open('https://b.example.org/auth')" }), [], null, 'counter');
    expect(judged).toMatchObject({ contacts: ['a.example.org', 'b.example.org'], hasScript: true, wantsSecrets: ['A_TOKEN'], problems: [] });
    // The page is not a script: what it names is not contacted (a widget page loads scripts from two CDNs only).
    expect(judgeCopy(copy(), [], null, 'counter').contacts).toEqual([]);
  });

  it('the hash is of the files and what the hub read of them', () => {
    const base = { files: [{ path: 'index.html', content: 'a' }], title: 't', description: 'd', contacts: [], wantsSecrets: [], hasScript: false };
    expect(shownHash(base)).toBe(shownHash({ ...base }));
    expect(shownHash({ ...base, title: 'u' })).not.toBe(shownHash(base));
    expect(shownHash({ ...base, files: [{ path: 'index.html', content: 'b' }] })).not.toBe(shownHash(base));
  });
});
