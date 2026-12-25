// The library: what a copy of a tile must not hold before others get it, each fault with its file and its
// line: the owner's own data, addresses, keys, files and words of widget.json that are not for others. The
// builder's check says it, and so does the page before the offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LANGUAGES, listStarters, starterExample, takeStarter } from '../../../gallery/render.mjs';
import { Agents, type AgentRun } from '../support/agents.ts';
import { publish } from '../support/board.ts';
import { asRun, Library, REFRESHES, tally, TALLY_PAGE, type CopyFile } from '../support/library.ts';
import type { PreparedOffer } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
const JUDGED_IN_A_MINUTE = 20;
const TILE = 'tally';

let world: World;
let library: Library;
let agents: Agents;
let builder: AgentRun;
let judged = 0;
let data: unknown = null;
beforeAll(async () => {
  world = await createWorld({ at: '2026-12-10T10:00:00.000Z' });
  await world.addUsers('alice');
  library = new Library(world);
  agents = await Agents.of(world, 'alice');
  await publish(world, 'alice', { 'board.json': '{"version":1}', 'widgets/tally/widget.json': '{"title":"Tally"}', 'widgets/tally/index.html': '<p>' });
  builder = await agents.chat('alice', 'builder');
});
afterAll(() => world.close());

/** Only so many copies are judged in a minute. */
async function mayJudge(): Promise<void> {
  if (judged++ % JUDGED_IN_A_MINUTE === JUDGED_IN_A_MINUTE - 1) await world.pass(MINUTE);
}

/** The tile has these data from now on: what its owner keeps in it. */
async function owns(kept: unknown): Promise<void> {
  if (JSON.stringify(kept) === JSON.stringify(data)) return;
  const put = await world.api('PUT', `/api/data/${TILE}`, { as: 'alice', body: JSON.stringify(kept) });
  if (put.status !== 200) throw new Error(put.text);
  data = kept;
}

/** The faults of a copy whose owner keeps these data in the tile, as the builder's check says them. */
async function faults(files: CopyFile[], kept: unknown = null): Promise<{ file: string; line: number | null; reason: string }[]> {
  await owns(kept);
  await mayJudge();
  const { status, body, text } = await asRun(world, builder)('POST', '/api/library/check', { body: { widget: TILE, files } });
  if (status !== 200) throw new Error(text);
  return body.problems.map(({ file, line, reason }: { file: string; line: number | null; reason: string }) => ({ file, line, reason }));
}

/** The reasons alone, of a copy with this page. */
const page = async (html: string, kept: unknown = null): Promise<string[]> => (await faults(tally({ 'index.html': html }), kept)).map(({ reason }) => reason);
/** Those of a copy with this script. */
const script = (text: string) => faults(tally({ 'refresh.mjs': `#!/usr/bin/env node\nconsole.log(1);\n${text}\n` }, REFRESHES));

/** The copy as its owner looks at it before the offer. */
async function shown(files: CopyFile[], problems: unknown[] = []): Promise<PreparedOffer> {
  await owns(null);
  await mayJudge();
  await library.upload('alice', TILE, files, { problems });
  return library.prepared('alice', TILE);
}

// Made of parts when the test runs, so that nothing here looks like a key to who scans the repository.
const KEY = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';

describe('a copy without a fault', () => {
  it('is known by a hash of all its files, whatever their order, and says whom its scripts ask and what they need', async () => {
    const files = tally({ 'refresh.mjs': "fetch('https://A.example.org/x'); fetch('http://[::1]:9/'); new WebSocket('wss://b.example.org:8443/')", 'connect.mjs': "open('https://a.example.org/auth')" }, { ...REFRESHES, connect: { command: './connect.mjs', title: 'Connect', secrets: ['A_TOKEN'] } });
    const first = await shown(files);
    expect(first).toMatchObject({ title: 'Tally', description: 'Counts what you tap', problems: [], hasScript: true, contacts: ['[::1]', 'a.example.org', 'b.example.org'], wantsSecrets: ['A_TOKEN'], shown: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await shown([...files].reverse())).shown).toBe(first.shown);
    expect((await shown(files.map((file) => (file.path === 'example.json' ? { ...file, content: '{ "count": 4 }\n' } : file)))).shown).not.toBe(first.shown);
    // What the page names is no host of a script: it may load from two places only.
    expect((await shown(tally({ 'index.html': `${TALLY_PAGE}<!-- https://c.example.org/ -->` }))).contacts).toEqual([]);
  });

  it('is every starter with its example in each language, and the tiles that a new workspace has as examples', async () => {
    for (const name of listStarters()) {
      const files = takeStarter(name).files.map(({ path: file, content }: CopyFile) => ({ path: file, content }));
      for (const language of LANGUAGES) expect(await faults([...files, { path: 'example.json', content: JSON.stringify(starterExample(name, language, { today: '2026-11-28' })) }]), `${name} ${language}`).toEqual([]);
    }
    const examples = path.resolve(import.meta.dirname, '../../../workspace-template/examples');
    for (const name of ['todo', 'weather']) {
      const files = fs.readdirSync(path.join(examples, name)).filter((file) => /^(index\.html|widget\.json|refresh\.mjs)$/.test(file)).map((file) => ({ path: file, content: fs.readFileSync(path.join(examples, name, file), 'utf8') }));
      expect(await faults([...files, { path: 'example.json', content: 'null' }]), name).toEqual([]);
    }
  });

  it('may load a script by its integrity value and hold a picture; the value counts as such only there, on one line', async () => {
    const sri = '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1-beta.ab/dist/chart.umd.min.js" integrity="sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC" crossorigin="anonymous"></script>';
    const picture = '<img alt="logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==">';
    const loads = (tag: string) => TALLY_PAGE.replace('</head>', `${tag}</head>`).replace('<p id="v">', `${picture}<p id="v">`);
    expect(await page(loads(sri))).toEqual([]);
    expect(await page(loads(sri.replace(' integrity=', '\nintegrity=')))).toContain('looks_like_key');
    expect(await page(TALLY_PAGE.replace('<p id="v">', `<p data-x='integrity="'>${KEY}<p id="v">`))).toContain('looks_like_key');
    expect((await script(`// integrity="\nconst token = \`${KEY}\`;\n// "`)).map(({ reason }) => reason)).toEqual(['looks_like_key']);
  });
});

describe('the owner’s own data', () => {
  const DATA = { note: "Tom & Jerry's flat, 3rd floor", name: 'Annabelle Schmidt-Rossi', street: 'Hauptstraße 12, 10115 Berlin', family: 'Familie\u00a0Schmidt-Rossi' };

  it('are found where a text of twelve characters or more of theirs stands, however deep in the data, on its line', async () => {
    const kept = { name: 'Grandma Ilse', city: 'Berlin', notes: ['call on Sunday "after lunch"'], nested: { deep: [{ secretPlace: 'Kastanienallee 12' }] } };
    const files = tally({ 'index.html': '<p>one</p>\n<p>two</p>\n<p>Grandma Ilse</p>\n', 'example.json': '{\n  "count": 1,\n  "where": "Kastanienallee 12",\n  "note": "call on Sunday \\"after lunch\\""\n}\n' });
    expect(await faults(files, kept)).toEqual([
      { file: 'index.html', line: 3, reason: 'owner_data' },
      { file: 'example.json', line: 3, reason: 'owner_data' },
      { file: 'example.json', line: 4, reason: 'owner_data' },
    ]);
    // "Berlin" is everybody's.
    expect(await faults(tally({ 'example.json': '{ "city": "Berlin" }' }), kept)).toEqual([]);
  });

  it.each([
    ['with entities', '<p>Tom &amp; Jerry&#39;s flat, 3rd floor</p>'],
    ['with an entity for the space', '<p>Familie&nbsp;Schmidt-Rossi</p>'],
    ['with an entity without its semicolon', '<p>Annabelle&#32Schmidt-Rossi</p>'],
    ['in capitals', '<p>ANNABELLE SCHMIDT-ROSSI</p>'],
    ['with an escape of JavaScript', '<script>const s = "Hauptstra\\u00dfe 12, 10115 Berlin";</script>'],
    ['with a short escape', '<script>const s = "Hauptstra\\xdfe 12, 10115 Berlin";</script>'],
    ['with an entity behind an escape', '<script>x.innerHTML = "Tom \\u0026amp; Jerry\\u0026#39;s flat, 3rd floor";</script>'],
  ])('are found written %s', async (_how, html) => {
    expect(await faults(tally({ 'index.html': `<p>one</p>\n${html}\n` }), DATA)).toEqual([{ file: 'index.html', line: 2, reason: 'owner_data' }]);
  });

  it('are found as they are, though they hold what reads as an escape or an entity', async () => {
    const kept = { path: 'C:\\Users\\anna.schmidt\\Documents', link: 'https://shop.example/?a=1&amp;b=2' };
    for (const html of [`<p>${kept.path}</p>`, `<script>const p = ${JSON.stringify(kept.path)};</script>`, `<p>${kept.link}</p>`]) expect(await page(html, kept), html).toContain('owner_data');
    // Put together from pieces they are out of reach.
    expect(await page('<script>const s = "Annabelle " + "Schmidt-Rossi";</script>', DATA)).toEqual([]);
  });

  it('are looked for in the largest copy, also in one that is made to take long', async () => {
    // Characters whose numbers are all multiples of 2^14, which must not make the search slow.
    const next = numbers(7);
    const clustered = (chars: number) => Array.from({ length: chars }, () => ['\u4000', '\u8000', '\uC000'][next() % 3]).join('');
    const kept = { list: Array.from({ length: 5_000 }, () => clustered(12)) };
    expect((await faults(tally({ 'index.html': clustered(85_000), 'refresh.mjs': clustered(84_000) }, REFRESHES), kept)).map(({ reason }) => reason)).not.toContain('too_costly');
    // Every piece of twelve characters of every text stands in the file 20,000 times, and no text is whole there.
    const block = 'abcdefghijkl';
    const turn = (by: number) => block.slice(by) + block.slice(0, by);
    const turns = Array.from({ length: 12 }, (_, i) => i);
    const list = turns.flatMap((a) => turns.flatMap((b) => turns.flatMap((c) => (a === b || b === c ? [] : [turn(a) + turn(b) + turn(c)]))));
    // A server that would take too long for it says so, and offers nothing that it did not look through.
    expect([[], ['too_costly']]).toContainEqual((await faults(tally({ 'index.html': block.repeat(20_000) }), { list })).map(({ reason }) => reason));
  }, 30_000);
});

describe('an address of mail', () => {
  it('is a fault of its line; at most a hundred of them are said', async () => {
    expect(await faults(tally({ 'index.html': '<p>one</p>\n<a href="mailto:anna@example.org">Write</a>', 'example.json': '{\n  "from": "Ben <ben.miller+news@mail.example.co.uk>"\n}' }))).toEqual([
      { file: 'index.html', line: 2, reason: 'email' },
      { file: 'example.json', line: 2, reason: 'email' },
    ]);
    expect(await page(Array.from({ length: 300 }, (_, i) => `<p>person${i}@example.org</p>`).join('\n'))).toHaveLength(100);
  });

  it.each([
    '<p>ANNA.SCHMIDT@EXAMPLE.ORG</p>',
    '<p>anna.schmidt&#64;example.org</p>',
    '<p>anna.schmidt&#0064;example.org</p>',
    '<p>anna.schmidt&#64example.org</p>',
    '<p>anna.schmidt&#x40mail.example.org</p>',
    '<p>anna.schmidt&commat;example.org</p>',
    '<p>anna.schmidt&amp;#64;example.org</p>',
    '<p>anna.schmidt＠example.org</p>',
    '<script>const a = "anna.schmidt\\u0040example.org";</script>',
    '<script>document.body.innerHTML = "anna.schmidt\\u0026#64;example.org";</script>',
    '<script>document.body.innerHTML = "anna.schmidt\\x26#x40;example.org";</script>',
    '<script>document.body.innerHTML = "anna.schmidt\\u0026commat;example.org";</script>',
    '<style>p::after{content:"anna.schmidt\\40 example.org"}</style>',
    '<style>p::after{content:"anna.schmidt\\000040example.org"}</style>',
  ])('is found in %s', async (html) => {
    expect(await faults(tally({ 'index.html': `<p>one</p>\n<p>two</p>\n${html}\n` }))).toEqual([{ file: 'index.html', line: 3, reason: 'email' }]);
  });
});

describe('a key', () => {
  it.each([
    ['of Anthropic', 'sk-ant-' + 'api03-abcdefghijklmnop'],
    ['of Stripe', 'sk_live' + '_51HabcdefghijklmnOP'],
    ['of GitHub', KEY],
    ['of Slack', 'xoxb' + '-12345678901-abcdefghij'],
    ['of Amazon', 'AKIA' + 'IOSFODNN7EXAMPLE'],
    ['of Google', 'AIza' + 'SyA1234567890abcdefghijklmnopqrstuv'],
    ['that is a signed token', 'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'],
    ['after the word Bearer', 'Bearer abcdef0123456789abcdef0123'],
    ['that is a long number', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8'],
    ['in a block of its own', '-----BEGIN RSA ' + 'PRIVATE KEY-----'],
    ['written with short escapes', [...KEY].map((c) => `\\x${c.charCodeAt(0).toString(16)}`).join('')],
    ['written with long escapes', [...KEY].map((c) => `\\u00${c.charCodeAt(0).toString(16)}`).join('')],
  ])('%s is found on its line', async (_whose, key) => {
    expect(await script(`const k = '${key}';`)).toEqual([{ file: 'refresh.mjs', line: 3, reason: 'looks_like_key' }]);
  });

  it('is found in a page that writes it with entities', async () => {
    expect(await page(`<p>${[...KEY].map((c) => `&#${c.charCodeAt(0)};`).join('')}</p>`)).toContain('looks_like_key');
  });

  it('that is the person’s own secret is found by their runner, which alone knows it, and is named by its name', async () => {
    const files = tally({ 'refresh.mjs': '#!/usr/bin/env node\nconst A = 1;\nconst KEY = "[secret WEATHER_API_KEY]";\n' }, { refresh: { ...REFRESHES.refresh, secrets: ['WEATHER_API_KEY'] } });
    const { problems, wantsSecrets } = await shown(files, [{ file: 'refresh.mjs', line: 3, reason: 'secret_value', secret: 'WEATHER_API_KEY' }, { file: 'index.html', reason: 'secret_value', secret: 'not a name' }, { file: 7, reason: 'link' }, null]);
    expect(problems).toMatchObject([{ file: 'index.html', line: null, reason: 'secret_value' }, { file: 'refresh.mjs', line: 3, reason: 'secret_value', messageSaid: { code: 'library.problem.secret_value', values: { secret: 'WEATHER_API_KEY' } } }]);
    expect(wantsSecrets).toEqual(['WEATHER_API_KEY']);
  });
});

describe('the files', () => {
  it('are a tile’s, each with its size, and the ones that a copy needs', async () => {
    const none = (file: string, reason: string) => ({ file, line: null, reason });
    expect(await faults(tally({ 'notes.txt': 'hello', 'refresh.sh.bak': 'x', 'jobs.py': 'x' }))).toEqual([none('jobs.py', 'not_allowed'), none('notes.txt', 'not_allowed'), none('refresh.sh.bak', 'not_allowed')]);
    expect(await faults(tally({ 'index.html': null, 'widget.json': null, 'example.json': null }))).toEqual([none('index.html', 'missing'), none('widget.json', 'missing'), none('example.json', 'missing')]);
    expect(await faults(tally({ 'example.json': `{"v":"${'x '.repeat(128 * 1024)}"}` }))).toEqual([none('example.json', 'too_large')]);
    const large = `<!-- ${'y '.repeat(100 * 1024)} -->`;
    expect(await faults(tally({ 'index.html': large, 'refresh.mjs': large, 'connect.mjs': large }, { ...REFRESHES, connect: { command: './connect.mjs', title: 'Connect' } }))).toContainEqual(none('.', 'too_large_total'));
  });

  it('hold only the scripts that widget.json names, one that refreshes and one that connects', async () => {
    const node = '#!/usr/bin/env node\n';
    expect(await faults(tally({ 'refresh.mjs': node }, REFRESHES))).toEqual([]);
    expect(await faults(tally({ 'refresh.mjs': node, 'refresh.py': 'print(1)\n' }, REFRESHES))).toMatchObject([{ file: 'refresh.py', reason: 'not_allowed' }]);
    expect(await faults(tally({ 'connect.mjs': node }))).toMatchObject([{ file: 'connect.mjs', reason: 'not_allowed' }]);
    const missing = { file: 'widget.json', line: null, reason: 'script_missing' };
    expect(await faults(tally({ 'connect.mjs': node }, { refresh: { command: './connect.mjs', every: '1h' } }))).toContainEqual(missing);
    expect(await faults(tally({}, REFRESHES))).toEqual([missing]);
    expect(await faults(tally({}, { connect: { command: '../../bin/evil', title: 'Connect' } }))).toEqual([missing]);
  });

  it('are JSON where they are to be, or it is said on which line not', async () => {
    expect(await faults(tally({ 'widget.json': '{\n  "title": "x",\n  oops\n}' }))).toEqual([{ file: 'widget.json', line: 3, reason: 'invalid_json' }]);
    expect(await faults(tally({ 'example.json': '{\n  "value": 4,\n}\n' }))).toEqual([{ file: 'example.json', line: 3, reason: 'invalid_json' }]);
  });
});

describe('the words of widget.json', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['no title', { title: '' }, 'widget_json'],
    ['a word that is not known', { colour: 'red' }, 'widget_json'],
    ['what it takes from a file, in a line that prints as another one', { takes: 'A photo \u202eretem a fo' }, 'widget_json'],
    ['a site in a frame', { kind: 'embed', embed: { url: 'https://example.org/' } }, 'embed'],
    ['jobs', { jobs: { sync: { command: './refresh.mjs --all', title: 'Sync' } } }, 'jobs'],
    ['questions to the database', { queries: { words: { sql: 'select word, nentry from ts_stat($1)', params: ['text'] } } }, 'queries'],
    ['a title that a terminal reads as orders', { title: 'Tally\u001b[2K\r  le_hidden' }, 'control_characters'],
    ['a title that turns the direction', { title: 'Tally\u202eylla\u202c' }, 'control_characters'],
    ['a description with a character that is not seen', { description: 'Counts\u0085 what you tap' }, 'control_characters'],
    ['a description that sets its text apart', { description: 'Counts\u2066 what you tap' }, 'control_characters'],
    ['a description of two lines', { description: 'Counts\nwhat you tap' }, 'control_characters'],
    ['people that are switched on', { people: 'on' }, 'widget_json'],
    ['people with a switch of its own', { people: { on: true } }, 'widget_json'],
    ['who looks at it', { viewer: 'name' }, 'widget_json'],
  ])('are no copy’s: %s', async (_what, words, reason) => {
    expect(await faults(tally({}, words))).toContainEqual({ file: 'widget.json', line: null, reason });
  });

  it.each<[string, Record<string, unknown>]>([
    ['what it takes from a file', { takes: 'A photo of a meter, or the reading as a number' }],
    ['where it was taken from itself', { from: { entry: 'st_todo', version: 1, by: 'Tilee' } }],
    ['that it knows who looks at it', { people: true }],
  ])('may be: %s', async (_what, words) => {
    expect(await faults(tally({}, words))).toEqual([]);
  });

  it('and an example is the preview’s only: a key "setup" in it is data like any other', async () => {
    const steps = { connect: { command: './connect.mjs', title: 'Connect' }, setup: [{ id: 'signin', title: 'Sign in', does: 'connect' }] };
    expect(await faults(tally({ 'connect.mjs': '#!/usr/bin/env node\n', 'example.json': '{ "value": 42, "setup": { "signin": true } }' }, steps))).toEqual([]);
  });
});

describe('the instructions for an assistant', () => {
  const PLAYBOOK = '# Counter\n\nThe tile shows one number. Answer with it.\n';

  it('are one of the files: they change its hash, and they are searched like the others', async () => {
    const [plain, instructed] = [await shown(tally()), await shown(tally({ 'playbook.md': PLAYBOOK }))];
    expect([instructed.problems, instructed.files.at(-1)!.path, instructed.shown === plain.shown]).toEqual([[], 'playbook.md', false]);
    expect(await faults(tally({ 'playbook.md': '# Counter\n\nAnn Example at the river counts.\n' }), { value: 'Ann Example at the river' })).toEqual([{ file: 'playbook.md', line: 3, reason: 'owner_data' }]);
    expect(await faults(tally({ 'playbook.md': '# Counter\n\nWrite to ann@example.org.\n' }))).toContainEqual({ file: 'playbook.md', line: 3, reason: 'email' });
  });

  it('have the form of a playbook, or each line that has not is a fault', async () => {
    const wrong = (line: number | null) => ({ file: 'playbook.md', line, reason: 'playbook' });
    expect(await faults(tally({ 'playbook.md': '# Counter\n\n\tindented\n<b>bold</b>\n[see](there)\n' }))).toEqual([wrong(3), wrong(4), wrong(5)]);
    expect(await faults(tally({ 'playbook.md': `${'a'.repeat(12_001)}\n` }))).toEqual([wrong(null)]);
    expect((await shown(tally({ 'playbook.md': 'no newline' }))).problems[0]).toMatchObject({ reason: 'playbook', messageSaid: { code: 'library.problem.playbook' } });
  });
});

/** Numbers without an order, the same in every run. */
function numbers(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    return x;
  };
}
