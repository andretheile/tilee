// A person's own script (rules/tile-script.ts) on the workspace side: the runner writes it as a tile on
// the person's press, runs it on its schedule and keeps what it printed, shows it to the page to be
// changed, and changes it only while it is what the person saw. No agent has a part in it.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { readTileScript, scriptFiles, scriptOf, SCRIPT_CODE_MAX, SCRIPT_LANGUAGES, SCRIPT_OUTPUT_MAX, type TileScript } from '@tilee/rules/tile-script';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { parseScriptWrite, readScriptTile, writeScriptTile } from '../src/script-tile.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, runBoard, templateWithTiles, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
afterAll(cleanupTmp);

const SCRIPT: TileScript = { title: 'Größe der Dateien', language: 'python', code: 'print("7 files")\n', every: '1h', whileAsleep: true, secrets: [] };
const FOLDER = 'widgets/grosse-der-dateien';

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify({ version: 1, title: 'Ann', pinned: [] }, null, 2)}\n`);
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes' }));
  write(dir, 'widgets/notes/index.html', '<p>notes</p>');
  commitAll(dir, env, 'Initial board');
  return { dir, env, g: new Git(dir, env) };
}

async function put(g: Git, trigger: Record<string, unknown>) {
  const read = parseScriptWrite(trigger);
  if ('error' in read) throw new Error(read.error);
  return writeScriptTile(g, read);
}
const text = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

describe('what a person may write', () => {
  it('is read back from its files as it was written, in every language', () => {
    for (const language of SCRIPT_LANGUAGES) {
      const script = { ...SCRIPT, language, secrets: ['API_KEY'], whileAsleep: false };
      const files = scriptFiles(script);
      expect(scriptOf(new Map(files.map((f) => [f.path, f.content])))).toEqual(script);
      expect(files[1]!.content.split('\n')[0]).toMatch(/^#!\/usr\/bin\/env /);
    }
    // A first line of the person's own stays, and a browser's line ends do not reach the interpreter.
    const [, own] = scriptFiles({ ...SCRIPT, code: '#!/usr/bin/env -S python3 -I\r\nprint(1)\r\n' });
    expect(own!.content).toBe('#!/usr/bin/env -S python3 -I\nprint(1)\n');
  });

  it('is refused by the first thing that is wrong with it', () => {
    const wrong: [Record<string, unknown>, string][] = [
      [{ title: ' \u0007 ' }, 'title'],
      [{ title: 'x'.repeat(61) }, 'title'],
      [{ language: 'toString' }, 'language'],
      [{ code: ' \n' }, 'code'],
      [{ code: 'a\0b' }, 'code'],
      [{ code: 'x'.repeat(SCRIPT_CODE_MAX + 1) }, 'code_long'],
      [{ every: '0m' }, 'every'],
      [{ every: 'hourly' }, 'every'],
      [{ secrets: ['BOARD_TOKEN'] }, 'secrets'],
      [{ secrets: 'API_KEY' }, 'secrets'],
    ];
    for (const [change, fault] of wrong) expect(readTileScript({ ...SCRIPT, ...change }), fault).toEqual({ fault });
    expect(readTileScript(null)).toEqual({ fault: 'title' });
  });
});

describe('writing one', () => {
  it('is a tile in one commit, on the board, under a name made of its title', async () => {
    const { dir, env, g } = setup();
    expect(await put(g, { script: SCRIPT, avoid: [] })).toMatchObject({ ok: true, widget: 'grosse-der-dateien' });
    expect(JSON.parse(text(dir, `${FOLDER}/widget.json`))).toEqual({ version: 1, kind: 'script', size: { w: 4, h: 3 }, title: SCRIPT.title, refresh: { command: './refresh.py', every: '1h', whileAsleep: true } });
    expect(fs.statSync(path.join(dir, FOLDER, 'refresh.py')).mode & 0o111).not.toBe(0);
    expect(JSON.parse(text(dir, 'board.json')).pinned).toEqual([{ widget: 'grosse-der-dateien', x: 0, y: 0, w: 4, h: 3 }]);
    expect(git(dir, env, 'status', '--porcelain')).toBe('');
    // A title without a letter that a name can have, and a name that is taken.
    expect(await put(g, { script: { ...SCRIPT, title: '天気' }, avoid: ['script'] })).toMatchObject({ ok: true, widget: 'script-2' });
  });

  it('changes the one that is there and leaves what the form does not say', async () => {
    const { dir, env, g } = setup();
    await put(g, { script: SCRIPT, avoid: [] });
    const manifest = JSON.parse(text(dir, `${FOLDER}/widget.json`));
    write(dir, `${FOLDER}/widget.json`, JSON.stringify({ ...manifest, size: { w: 6, h: 5 }, refresh: { ...manifest.refresh, database: true } }));
    write(dir, `${FOLDER}/names.txt`, 'kept\n');
    commitAll(dir, env, 'The builder changed it');
    const shown = (await readScriptTile(g, 'grosse-der-dateien')).script!;
    expect(shown.script).toEqual(SCRIPT);
    const next = { ...SCRIPT, title: 'Files', language: 'shell', code: 'ls | wc -l\n', whileAsleep: false };
    expect(await put(g, { script: next, widget: 'grosse-der-dateien', base: shown.base })).toMatchObject({ ok: true, widget: 'grosse-der-dateien' });
    expect(fs.readdirSync(path.join(dir, FOLDER)).sort()).toEqual(['names.txt', 'refresh.sh', 'widget.json']);
    expect(JSON.parse(text(dir, `${FOLDER}/widget.json`))).toEqual({ version: 1, kind: 'script', size: { w: 6, h: 5 }, title: 'Files', refresh: { command: './refresh.sh', every: '1h', database: true } });
    // A second page that still shows the one before writes nothing over it.
    expect(await put(g, { script: SCRIPT, widget: 'grosse-der-dateien', base: shown.base })).toMatchObject({ ok: false, messageSaid: { code: 'script.changed' } });
    expect((await readScriptTile(g, 'grosse-der-dateien')).script!.script).toEqual(next);
  });

  it('writes over no other tile, and shows none of one', async () => {
    const { dir, env, g } = setup();
    const head = git(dir, env, 'rev-parse', 'HEAD');
    expect(await readScriptTile(g, 'notes')).toMatchObject({ ok: false, messageSaid: { code: 'script.other_form' } });
    expect(await readScriptTile(g, 'nothing')).toMatchObject({ ok: false, messageSaid: { code: 'script.no_tile' } });
    expect((await readScriptTile(g, '../notes')).ok).toBe(false);
    for (const widget of ['notes', 'nothing']) expect((await put(g, { script: SCRIPT, widget, base: 'a'.repeat(64) })).ok).toBe(false);
    expect(git(dir, env, 'rev-parse', 'HEAD')).toBe(head);
    for (const wrong of [{ script: null, avoid: [] }, { script: SCRIPT, widget: '../x', base: 'a'.repeat(64) }, { script: SCRIPT, widget: 'notes' }, { script: SCRIPT, avoid: 'x' }]) expect(parseScriptWrite(wrong)).toHaveProperty('error');
  });
});

describe('from the page to what it printed', () => {
  it('runs without an agent, and its status has the end of its output, never a secret', async () => {
    const { dir, env } = setup();
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const client = new HubClient(hub.url, hub.issueToken('ann'));
    expect(client.knows.has('scripts')).toBe(true);
    const runner = new Runner({ dir, git: new Git(dir, env), hub: client, log: memoryLogger(), launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.published, 10_000, 'runner ready');
    const send = async (request: Record<string, unknown>) => hub.sendTrigger('ann', request as never).outcome;
    const code = 'for (let n = 0; n < 2000; n++) console.log(`line ${n}`);\n';
    expect(await send({ type: 'script-write', script: { ...SCRIPT, title: 'Lines', language: 'javascript', code }, avoid: [] })).toMatchObject({ ok: true, widget: 'lines' });
    const status = () => user.refresh?.lines;
    await hub.waitFor(() => status()?.ok === true, 10_000, 'its first run');
    expect(status()!.output!.length).toBeLessThanOrEqual(SCRIPT_OUTPUT_MAX);
    expect(status()!.output!.endsWith('line 1998\nline 1999')).toBe(true);
    // One that fails says why, and shows what it had printed until then.
    const change = async (code: string) => {
      const shown = (await readScriptTile(new Git(dir, env), 'lines')).script!;
      expect(await send({ type: 'script-write', script: { ...shown.script, code }, widget: 'lines', base: shown.base })).toMatchObject({ ok: true });
    };
    // A changed one runs at once.
    await change('console.log("so far");\nconsole.error("no more");\nprocess.exit(3);\n');
    await hub.waitFor(() => status()?.ok === false, 10_000, 'the run that failed');
    expect(status()).toMatchObject({ output: 'so far', message: 'no more' });
    // So does one that is changed while the one before it still runs: after it, and its output stays.
    await change('await new Promise((r) => setTimeout(r, 3000));\nconsole.log("the old one");\n');
    await change('console.log("the new one");\n');
    await hub.waitFor(() => status()?.output === 'the new one', 15_000, 'the run of the new one');
  });
});

describe('bin/board', () => {
  it('checks it as the hub does, and names what it is', async () => {
    const dir = tmpDir('cli-script-');
    templateWithTiles(dir);
    for (const { path: file, content } of scriptFiles(SCRIPT)) write(dir, `widgets/files/${file}`, content, file === 'widget.json' ? 0o644 : 0o755);
    const board = (args: string[]) => runBoard(dir, args, { BOARD_HUB_URL: 'http://127.0.0.1:9' });
    const problems = async () => (await board(['check'])).stdout.split('\n').filter((line) => line.includes('widgets/files/'));
    expect(await problems()).toEqual([]);
    write(dir, 'widgets/files/index.html', '<p></p>');
    write(dir, 'widgets/files/widget.json', JSON.stringify({ ...JSON.parse(scriptFiles(SCRIPT)[0]!.content), queries: {} }));
    expect((await problems()).join('\n')).toMatch(/index\.html.*\n?.*queries|queries.*\n?.*index\.html/);
    write(dir, 'widgets/files/widget.json', JSON.stringify({ version: 1, title: 'Files', kind: 'script' }));
    expect((await problems()).join('\n')).toContain('"refresh"');
  });
});
