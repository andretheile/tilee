// A tile's widget.json, as bin/board check judges it and as the server does: both find something wrong in the same
// ones. What only the command can see, a script that is not there or a page beside an embed, it says beside that.

import { describe, expect, it } from 'vitest';
import { readManifest } from '../api/support/files.ts';
import { NO_HUB, ofTemplate, Repository, type Tile } from './support/repository.ts';

type Manifest = Record<string, unknown>;

const SCRIPT = '#!/usr/bin/env node\n';
const every = (more: Manifest = {}) => ({ command: './refresh.mjs', every: '1h', ...more });
const job = (more: Manifest = {}) => ({ command: './job.mjs', title: 'Sync', ...more });
const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ value: String(i), label: `Number ${i}` }));

/** A tile with every script that a manifest of these tests names. */
const tile = (manifest: Manifest, html?: null): Tile => ({ manifest, html, scripts: html === null ? {} : { 'refresh.mjs': SCRIPT, 'connect.mjs': SCRIPT, 'job.mjs': SCRIPT } });

/** What the command says of a tile's files, without the server. */
const said = async (one: Tile): Promise<string[]> => (await Repository.of({ mine: one }).checked('widgets/mine')).map((line) => line.replace(/\s+/g, ' '));

describe('bin/board check and the server agree on a widget.json', () => {
  /** What stands in it beside its version and title, and what the command says of that; nothing where both find it right. */
  const cases: [string, Manifest, string[]][] = [
    ['a tile that only shows', {}, []],
    ['one with every script', { refresh: every({ secrets: ['FEED_KEY'], files: true }), connect: { command: './connect.mjs', title: 'Sign in', secrets: ['FEED_KEY'] }, jobs: { sync: job({ limit: '12h' }) } }, []],
    ['a kind there is not', { kind: 'frame' }, ['error', '"kind" must be "embed", "site", "memory" or "script", or left out']],
    ['a refresh more often than there may be', { refresh: every({ every: '1s' }) }, ['error', '"refresh.every"']],

    ['a job that may take 13 hours', { jobs: { sync: job({ limit: '13h' }) } }, ['error', '"jobs.sync.limit" must be a number followed by m or h, from 1m to 12h']],
    ['a job with spaces and capitals in its name', { jobs: { 'Bad Name': job() } }, ['error', '"jobs": "Bad Name" is not a job name']],
    ['a job whose name begins with a number', { jobs: { '1st': job() } }, ['error', '"jobs": "1st" is not a job name']],

    ['jobs that ask for a choice and for a day', { jobs: { sync: job({ ask: { label: 'How far back', type: 'choice', default: '1', choices: choices(8) } }), since: job({ ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } }) } }, []],
    ['a question with one answer', { jobs: { sync: job({ ask: { label: 'How far', type: 'choice', choices: choices(1) } }) } }, ['error', '"jobs.sync.ask.choices" must be 2 to 8 choices']],
    ['a question for any text', { jobs: { sync: job({ ask: { label: 'How far', type: 'text' } }) } }, ['error', '"jobs.sync.ask.type" must be "choice" or "date"']],
    ['a question whose last day is tomorrow', { jobs: { sync: job({ ask: { label: 'Day', type: 'date', max: 'tomorrow' } }) } }, ['error', '"jobs.sync.ask.max" must be a day, such as "2020-01-01", or "today"']],
    ['a question that picks what is no answer', { jobs: { sync: job({ ask: { label: 'Pick', type: 'choice', choices: choices(2), default: 'c' } }) } }, ['error', '"jobs.sync.ask.default" must be one of the choices\' values']],

    ['a query that reads', { queries: { weeks: { sql: '-- weekly\nselect week from weekly where week >= $1', params: ['date'] } } }, []],
    ['a query with a capital in its name', { queries: { Weeks: { sql: 'select 1' } } }, ['error', '"queries": "Weeks" is not a query name']],
    ['a query that writes', { queries: { wipe: { sql: 'delete from runs' } } }, ['error', '"queries.wipe.sql" must be one query that reads']],
    ['a query with a value of no kind', { queries: { odd: { sql: 'select $1', params: ['when'] } } }, ['error', '"queries.odd.params" must be a list']],

    ['a window in which it runs more often', { refresh: every({ every: '6h', window: { from: '04:00', until: '09:00', every: '5m' } }) }, []],
    ['a window over midnight', { refresh: every({ every: '6h', window: { from: '22:00', until: '02:00', every: '5m' } }) }, ['"refresh.window.until" is later than "from" on the same day']],
    ['a window in which it runs once an hour', { refresh: every({ every: '6h', window: { from: '05:00', until: '06:00', every: '1h' } }) }, ['"refresh.window.every" is a number of minutes from "5m" to "15m"']],

    ['a script that receives what is sent to its tile', { refresh: every({ receives: 'json' }) }, []],
    ['a script that receives what an iPhone sends', { refresh: every({ receives: 'apple-health' }) }, []],
    ['a script that receives something else', { refresh: every({ receives: 'csv' }) }, ['error', '"refresh.receives" is "json"', 'manual/receive.md']],
    ['a script at home that receives', { runsAt: 'home', refresh: every({ receives: 'json' }) }, ['error', 'gets nothing that is sent to its push address: remove "refresh.receives"']],

    ['what it takes from a file', { takes: 'A photo of a "meter", or the reading as a number' }, []],
    ...['two\nlines', 'x'.repeat(161), '', 7, 'a \u202e turned line'].map((takes): [string, Manifest, string[]] => [`what it takes from a file as ${JSON.stringify(takes).slice(0, 20)}`, { takes }, ['"takes" is one line of at most 160 characters']]),
  ];

  it.each(cases)('%s', async (_what, manifest, words) => {
    const lines = await said(tile(manifest));
    const { problems } = readManifest({ version: 1, title: 'mine', ...manifest }, 'widgets/mine/widget.json');
    expect(lines.length, lines.join('\n')).toBe(words.length > 0 ? 1 : 0);
    expect(problems.length, problems.map(({ message }) => message).join('\n')).toBe(lines.length);
    for (const word of words) expect(lines[0]).toContain(word);
  });

  /** Of all these, the names that somebody finds wrong. */
  const NAMES = ['WEATHER_API_KEY', 'AB', 'K'.repeat(64), 'KEY_', '', 'A', 'a_key', '1KEY', 'KEY-1', 'K'.repeat(65), 'KEY\n', 'ÄKEY'];
  const RESERVED = ['BOARD_X', 'BOARDS', 'PG_X', 'PGHOST', 'LD_PRELOAD', 'NODE_OPTIONS', 'PYTHONPATH', 'PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'TZ', 'TERM', 'TMPDIR', 'GIT_DIR', 'SSH_AUTH_SOCK', 'HTTP_PROXY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN', 'CODEX_HOME', 'CLAUDE_X', 'NPM_TOKEN'];

  it('the names that a secret may have', async () => {
    const wrong = { command: [] as string[], server: [] as string[] };
    const lines = await said(tile({ refresh: every({ secrets: RESERVED.slice(0, 20) }) }));
    for (const names of [NAMES, RESERVED]) {
      for (const name of names) {
        const manifest = { refresh: every({ secrets: [name] }) };
        if ((await said(tile(manifest))).some((line) => line.includes('"refresh.secrets"'))) wrong.command.push(name);
        if (readManifest({ version: 1, title: 'mine', ...manifest }, 'widget.json').problems.some(({ message }) => message.includes('refresh.secrets'))) wrong.server.push(name);
      }
    }
    expect(wrong.command).toEqual(wrong.server);
    expect(wrong.command).toEqual(expect.arrayContaining(['', 'A', 'a_key', '1KEY', 'KEY-1', 'BOARD_X', 'PATH']));
    expect(wrong.command).not.toEqual(expect.arrayContaining(['WEATHER_API_KEY']));
    expect(lines.join('\n')).toContain('"refresh.secrets": "BOARD_X": a secret name may not start with BOARD_');
  });

  it('how many jobs there may be', async () => {
    const seen: boolean[] = [];
    for (const n of [1, 9, 10, 11, 12]) {
      const manifest = { jobs: Object.fromEntries(Array.from({ length: n }, (_, i) => [`job-${i}`, job()])) };
      const [command, server] = [(await said(tile(manifest))).length, readManifest({ version: 1, title: 'mine', ...manifest }, 'widget.json').problems.length];
      expect(command, `${n} jobs`).toBe(server);
      seen.push(command > 0);
    }
    expect(seen).toEqual([false, false, false, true, true]);
  });
});

describe('bin/board check beside that', () => {
  it('names a word for "files" of a refresh', async () => {
    expect((await said(tile({ refresh: every({ files: 'yes' }) })))[0]).toContain('"refresh.files" is true');
  });

  it('names a script that is not there', async () => {
    const lines = await said({ manifest: { refresh: every({ command: './gone.mjs' }), connect: { command: './connect.mjs' }, jobs: { gone: { command: './gone.mjs' } } }, scripts: {} });
    for (const what of ['refresh script ./gone.mjs does not exist', 'connect script ./connect.mjs does not exist', 'job gone script ./gone.mjs does not exist']) expect(lines.join('\n')).toContain(what);
  });

  it('names what goes with no embed: another address than https, a refresh, a page', async () => {
    const lines = (await said({ manifest: { kind: 'embed', embed: { url: 'http://x.example/' }, refresh: every() }, scripts: { 'refresh.mjs': SCRIPT } })).join('\n');
    expect(lines).toContain('"embed.url": it must be an https address, not http');
    expect(lines).toContain('an embed has no data, so it has no refresh script: remove "refresh"');
    expect(lines).toContain('an embed shows its "embed.url" and never this file');
  });

  it('leaves out the windows that together are longer than 8 hours of a day, by name', async () => {
    const windows = (from: string, until: string): Tile => tile({ refresh: every({ every: '6h', window: { from, until, every: '5m' } }) });
    const lines = (await Repository.of({ 'a-one': windows('04:00', '09:00'), 'b-two': windows('08:00', '11:00'), 'c-three': windows('12:00', '13:30') }).checked('/widget.json')).join('\n');
    expect(lines).toContain('its "refresh.window" is not used: the refresh windows of a workspace cover at most 8 hours of the day together, and those of "a-one", "b-two" cover 7 hours');
    expect(lines).toContain('widgets/c-three/widget.json');
    expect(lines).not.toMatch(/widgets\/(a-one|b-two)\/widget\.json/);
  });
});

describe('bin/board new', () => {
  it('makes a tile that check finds right, says where it can go, and shows the page of the manual', async () => {
    const repository = Repository.ofTemplate();
    const made = await repository.run(['new', 'parcel']);
    expect(made.status, made.stderr).toBe(0);
    expect(made.stdout).toContain('"pinned"');
    expect(made.stdout).toContain('bin/board now set parcel --reason "Why it matters now" --until +6h');
    expect(made.stdout).not.toContain('"now"');
    expect(await repository.checked('widgets/parcel')).toEqual([]);
    const page = /```html\n(<!doctype html>[\s\S]*?<\/html>\n)```/.exec(ofTemplate('AGENTS.md'))![1];
    expect(repository.read('widgets/parcel/index.html')).toBe(page);
  });

  it('--embed makes one without a page, and says that the person allows its address on the tile', async () => {
    const repository = Repository.withTiles();
    const made = await repository.run(['new', 'budget', '--embed', 'https://notes.example.org/sim?x=1']);
    expect(made.status, made.stderr).toBe(0);
    expect(JSON.parse(repository.read('widgets/budget/widget.json'))).toEqual({
      version: 1, title: 'Budget', description: 'notes.example.org, shown in a frame', kind: 'embed', embed: { url: 'https://notes.example.org/sim?x=1' }, size: { w: 6, h: 6 },
    });
    expect(repository.has('widgets/budget/index.html')).toBe(false);
    expect(made.stdout).toContain('until they allow notes.example.org on the tile itself');
    expect(made.stdout).toContain('{ "widget": "budget", "x": 0, "y": 3, "w": 6, "h": 6 }');
    expect(await repository.checked('widgets/budget')).toEqual([]);
    for (const [url, message] of [['http://notes.example.org/', 'it must be an https address, not http'], ['https://u:p@x.example/', 'must not carry a user name or password'], ['nonsense', 'is not an address']] as const) {
      const out = await repository.run(['new', 'other', '--embed', url], { env: NO_HUB });
      expect(out.status, url).toBe(2);
      expect(out.stderr, url).toContain(message);
    }
    expect(repository.has('widgets/other')).toBe(false);
  });
});
