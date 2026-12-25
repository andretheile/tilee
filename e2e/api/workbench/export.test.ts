// Taking one's tiles along: what is in the archive, where its files come from, and what a workspace may send for it.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { file, filesBody, Giver, takeAlong, tryAlong, unpacked } from '../support/export-world.ts';
import { hubPerson, putView } from '../support/hub-board.ts';
import { refusal } from '../support/publish-world.ts';
import { Sharing } from '../support/shares.ts';
import { heldBody } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

const holds = async (handle: string, tile: string, data: unknown) => expect((await world.api('PUT', `/api/data/${tile}`, { token: handle, body: data })).status).toBe(200);
const today = () => new Date().toISOString().slice(0, 10);
const names = (files: Map<string, unknown>) => [...files.keys()].sort();

/** The tiles as the workspace has them: more than the board needs of them, and a script that may be run. */
const WHOLE = [
  ...Object.entries(boardFiles()).map(([path, text]) => file(path, text)),
  file('widgets/todo/refresh.mjs', '#!/usr/bin/env node\nconsole.log("refresh")\n', true),
  file('widgets/todo/lib/helper.py', 'def helper():\n    return 1\n'),
  file('widgets/todo/Straße und Café.md', 'Notizen\n'),
  file('widgets/todo/empty.txt', ''),
];

describe('of a workspace', () => {
  test('has every file that it gives as it is, and what each of its tiles holds', async () => {
    await holds('alice', 'todo', { items: ['milk', 'bread'] });
    // It left the board, and what it held is kept for a while.
    await publish(world, 'alice', boardFiles({ 'widgets/gone/index.html': '<p>gone</p>', 'widgets/gone/widget.json': '{"version":1,"title":"Gone"}' }));
    await holds('alice', 'gone', { old: true });
    await publish(world, 'alice');
    const { put, res } = await (await Giver.of(world, 'alice')).answers(filesBody(WHOLE));
    expect([put.status, put.body]).toEqual([200, { ok: true }]);
    const top = `alice-tiles-${today()}`;
    // For a browser to save, never to show, and for nobody to keep.
    expect(Object.fromEntries(['content-type', 'content-disposition', 'cache-control', 'x-content-type-options', 'content-encoding', 'x-export-from', 'x-export-left'].map((name) => [name, res.headers.get(name)]))).toEqual({
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${top}.zip"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-encoding': null,
      'x-export-from': 'workspace',
      'x-export-left': '0',
    });
    const along = await unpacked(res);
    expect(along.top).toBe(top);
    expect(names(along.files)).toEqual(['README.txt', 'data/todo.json', ...WHOLE.map(({ path }) => path)].sort());
    for (const { path, bytes, exec } of WHOLE) expect(along.files.get(path), path).toEqual({ text: Buffer.from(bytes).toString(), mode: exec ? 0o100755 : 0o100644 });
    expect(JSON.parse(along.files.get('data/todo.json')!.text)).toEqual({ items: ['milk', 'bread'] });
    expect(along.readme).toContain('The tiles of @alice on ');
    expect(along.readme).toContain('To put a tile into another board');
    expect(along.readme).toContain('Um eine Kachel in ein anderes Board zu bringen');
    expect(along.readme).not.toMatch(/Left out|Weggelassen|could not be reached/);
  });

  test('has a tile that is shared with others, and nothing that others share', async () => {
    await world.addUser('bob');
    await publish(world, 'bob', boardFiles({ 'widgets/todo/index.html': '<p>of-bob</p>' }));
    const sharing = new Sharing(world);
    expect((await sharing.tryGive('alice', 'bob')).status).toBeLessThan(300);
    expect((await sharing.tryGive('bob', 'alice')).status).toBeLessThan(300);
    await holds('alice', 'todo', { items: ['of-alice'] });
    await holds('bob', 'todo', { items: ['of-bob'] });
    for (const [as, others] of [['alice', 'of-bob'], ['bob', 'of-alice']] as const) {
      const { files } = await unpacked(await takeAlong(world, as, 'hub'));
      expect(files.get('data/todo.json')!.text).toContain(`of-${as}`);
      for (const [name, { text }] of files) expect(text, name).not.toContain(others);
    }
  });

  test('says which files are not in it, and why, in English and in German', async () => {
    const left = [
      { path: 'widgets/todo/config.txt', why: 'secret' },
      { path: 'widgets/todo/login\u202e.json', why: 'link' },
    ];
    const names = ['board.json', 'widgets/todo/index.html', 'widgets/todo/CON', 'widgets/todo/aux.js', 'widgets/todo/aσ.txt', 'widgets/todo/aς.txt', 'widgets/todo/ﬁle.js', 'widgets/todo/file.js', 'widgets/con/index.html'];
    const { res } = await (await Giver.of(world, 'alice')).answers(filesBody(names.map((name) => file(name)), { left, leftMore: 7 }));
    expect(res.headers.get('x-export-left')).toBe('14');
    const { files, readme } = await unpacked(res);
    // Of two names that are one for some systems, the first of the archive is in it.
    expect([...files.keys()].sort()).toEqual(['README.txt', 'board.json', 'widgets/todo/aς.txt', 'widgets/todo/file.js', 'widgets/todo/index.html']);
    expect(readme.split('\n').filter((line) => /^ {2}(widgets\/(todo|con)\/|and |und )/.test(line))).toEqual([
      '  widgets/todo/config.txt: it holds the value of a secret',
      '  widgets/todo/login?.json: it is a link or another repository, not a file',
      '  widgets/con/index.html: its name is one Windows keeps for a device (such as CON, NUL or COM1)',
      '  widgets/todo/CON: its name is one Windows keeps for a device (such as CON, NUL or COM1)',
      '  widgets/todo/aux.js: its name is one Windows keeps for a device (such as CON, NUL or COM1)',
      '  widgets/todo/aσ.txt: another file or folder has the same name in another case or form',
      '  widgets/todo/ﬁle.js: another file or folder has the same name in another case or form',
      '  and 7 more',
      '  widgets/todo/config.txt: sie enthält den Wert eines Secrets',
      '  widgets/todo/login?.json: sie ist ein Link oder ein anderes Repository, keine Datei',
      '  widgets/con/index.html: ihr Name ist einer, den Windows für ein Gerät freihält (etwa CON, NUL oder COM1)',
      '  widgets/todo/CON: ihr Name ist einer, den Windows für ein Gerät freihält (etwa CON, NUL oder COM1)',
      '  widgets/todo/aux.js: ihr Name ist einer, den Windows für ein Gerät freihält (etwa CON, NUL oder COM1)',
      '  widgets/todo/aσ.txt: eine andere Datei oder ein anderer Ordner hat denselben Namen in anderer Schreibung',
      '  widgets/todo/ﬁle.js: eine andere Datei oder ein anderer Ordner hat denselben Namen in anderer Schreibung',
      '  und 7 weitere',
    ]);
  });

  test('that is not there: its person learns why, and may have what the server has', async () => {
    await holds('alice', 'todo', { items: [1] });
    const unreachable = (reason: string) => ({ error: { code: 'workspace_unreachable' }, reason });
    const offline = await tryAlong(world, 'alice');
    expect([offline.status, offline.body]).toMatchObject([409, unreachable('offline')]);
    const giver = await Giver.of(world, 'alice');
    const failed = await giver.answers(`${JSON.stringify({ version: 1, error: 'git cat-file failed (exit\u0000 128)' })}\n`);
    expect([failed.put.status, failed.res.status]).toEqual([200, 409]);
    expect(await failed.res.json()).toMatchObject({ error: { code: 'workspace_unreachable', message: 'the workspace could not give its files: git cat-file failed (exit? 128)' }, reason: 'failed' });

    const res = await takeAlong(world, 'alice', 'hub');
    expect([res.headers.get('x-export-from'), res.headers.get('x-export-left')]).toEqual(['hub', '0']);
    const { files, readme } = await unpacked(res);
    expect(names(files)).toEqual(['README.txt', 'data/todo.json', ...Object.keys(boardFiles())].sort());
    for (const [path, text] of Object.entries(boardFiles())) expect(files.get(path)!.text, path).toBe(text);
    expect(readme).toContain('because your workspace could not be reached');
    expect(readme).toContain('Tiles whose widget.json names a script: todo.');
    expect(readme).toContain('weil dein Arbeitsbereich nicht erreichbar war');
    expect(readme).toContain('Kacheln, deren widget.json ein Skript nennt: todo.');
  });

  test('of which the server has what is published, and the draft before anything is', async () => {
    const token = await world.tokenFor('alice');
    expect((await putView(world, token, 'draft', boardFiles({ 'widgets/todo/index.html': '<p>not yet</p>' }))).status).toBe(200);
    expect((await unpacked(await takeAlong(world, 'alice', 'hub'))).files.get('widgets/todo/index.html')!.text).toContain('todo v1');
    await world.addUser('bob');
    expect((await putView(world, await world.tokenFor('bob'), 'draft', boardFiles())).status).toBe(200);
    expect((await unpacked(await takeAlong(world, 'bob', 'hub'))).files.get('widgets/todo/index.html')!.text).toContain('todo v1');
    // Somebody who has nothing yet.
    await world.addUser('carol');
    expect(names((await unpacked(await takeAlong(world, 'carol', 'hub'))).files)).toEqual(['README.txt']);
  });
});

test('of a board that the server keeps: all there is of it, without asking anybody', async () => {
  await hubPerson(world, 'carol');
  await world.api('PUT', '/api/theme', { as: 'carol', body: { version: 1, mode: 'dark' } });
  const res = await takeAlong(world, 'carol');
  expect(res.headers.get('x-export-from')).toBe('hub');
  const { files, readme } = await unpacked(res);
  expect(names(files)).toEqual(['README.txt', 'board.json', 'theme.json']);
  expect(JSON.parse(files.get('theme.json')!.text)).toMatchObject({ mode: 'dark' });
  expect(readme).not.toContain('could not be reached');
});

describe('what a workspace sends', () => {
  const line = (more: object) => `${JSON.stringify({ version: 1, files: [], ...more })}\n`;
  const long = Array.from({ length: 2001 }, (_, i) => ({ path: `widgets/a/${i}`, size: 0 }));

  test.each<[string, Uint8Array<ArrayBuffer> | string, number, string]>([
    ['an absolute path', filesBody([file('/etc/passwd')]), 400, 'invalid_export'],
    ['a path that climbs out', filesBody([file('widgets/todo/../../../x')]), 400, 'invalid_export'],
    ['a backslash', filesBody([file('widgets/todo\\..\\x')]), 400, 'invalid_export'],
    ['a file of no tile', filesBody([file('AGENTS.md')]), 400, 'invalid_export'],
    ['a name with a dot before it', filesBody([file('widgets/todo/.env')]), 400, 'invalid_export'],
    ['a name that turns text around', filesBody([file('widgets/todo/x\u202egnp.exe')]), 400, 'invalid_export'],
    ['a control character in a name', filesBody([file('widgets/todo/a\nb')]), 400, 'invalid_export'],
    ['a name twice, in another case', filesBody([file('widgets/todo/A.txt'), file('widgets/todo/a.txt')]), 400, 'invalid_export'],
    ['more bytes than it names', new Uint8Array([...filesBody([file('widgets/todo/a.txt')]), 1]), 400, 'invalid_export'],
    ['fewer bytes than it names', filesBody([file('widgets/todo/a.txt', 'abc')]).subarray(0, -1), 400, 'invalid_export'],
    ['a size that is none', line({ files: [{ path: 'widgets/a/b', size: -1 }] }), 400, 'invalid_export'],
    ['no line of JSON', 'PK\u0003\u0004 an archive of its own', 400, 'invalid_export'],
    ['JSON that is no list of files', '{"version":1}\n', 400, 'invalid_export'],
    ['another version', line({ version: 2 }), 400, 'invalid_export'],
    ['a reason that nobody knows', line({ left: [{ path: 'widgets/a/b', why: 'damaged' }] }), 400, 'invalid_export'],
    ['a first line that is too long', line({ pad: 'x'.repeat(256 * 1024) }), 400, 'invalid_export'],
    ['a file of more than 5 MB', line({ files: [{ path: 'widgets/a/b', size: 5 * 1024 * 1024 + 1 }] }), 413, 'export_too_large'],
    ['more than 2,000 files', line({ files: long }), 413, 'export_too_large'],
    ['more than 32 MB', new Uint8Array(33 * 1024 * 1024).fill(0x20), 413, 'export_too_large'],
  ])('is not taken with %s, and its person learns that', async (_, body, status, code) => {
    const { put, res } = await (await Giver.of(world, 'alice')).answers(body);
    expect(refusal(put)).toEqual([status, code]);
    expect([res.status, await res.json()]).toMatchObject([409, { error: { code: 'workspace_unreachable' }, reason: 'failed' }]);
  });

  test('may be 2,000 files, some of 5 MB, and 32 MB together', async () => {
    const MB = 1024 * 1024;
    const size = (i: number) => (i < 6 ? 5 * MB : i === 6 ? 2 * MB - 1993 : 1);
    const many = Array.from({ length: 2000 }, (_, i) => ({ path: `widgets/many/f${i}.txt`, bytes: Buffer.alloc(size(i), 0x61) }));
    expect(many.reduce((sum, { bytes }) => sum + bytes.length, 0)).toBe(32 * MB);
    const { put, res } = await (await Giver.of(world, 'alice')).answers(filesBody(many));
    expect(put.status).toBe(200);
    const { files } = await unpacked(res);
    expect([files.size, files.get('widgets/many/f0.txt')!.text.length]).toEqual([2001, 5 * MB]);
  }, 30_000);

  test('is taken once, and only what it is asked for', async () => {
    await world.addUser('mallory');
    const [alice, mallory] = [await Giver.of(world, 'alice'), await Giver.of(world, 'mallory')];
    const asks = takeAlong(world, 'alice');
    const id = await alice.asked();
    const evil = filesBody([file('widgets/evil/index.html', 'EVIL')]);
    expect(refusal(await mallory.gives(id, evil))).toEqual([404, 'unknown_export']);
    expect(refusal(await alice.gives('00000000-0000-0000-0000-000000000000', evil))).toEqual([404, 'unknown_export']);
    expect((await alice.gives(id, filesBody([file('widgets/todo/index.html', 'MINE')]))).status).toBe(200);
    expect(names((await unpacked(await asks)).files)).toEqual(['README.txt', 'widgets/todo/index.html']);
    expect(refusal(await alice.gives(id, evil))).toEqual([404, 'unknown_export']);
  });

  test('may be longer on its way than it is waited for, and a second answer is not read meanwhile', async () => {
    const slow = await createWorld({ waits: { export: 400 } });
    await slow.addUser('alice');
    const alice = await Giver.of(slow, 'alice');
    const asks = takeAlong(slow, 'alice');
    const id = await alice.asked();
    const held = heldBody(filesBody([file('widgets/todo/index.html', 'SLOW')]));
    const gives = alice.gives(id, held.body);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(refusal(await alice.gives(id, filesBody([])))).toEqual([404, 'unknown_export']);
    held.end();
    expect((await gives).status).toBe(200);
    expect((await unpacked(await asks)).files.get('widgets/todo/index.html')!.text).toBe('SLOW');
  });

  test('has its time, after which its person learns that it did not come', async () => {
    const slow = await createWorld({ waits: { 'export-body': 400 } });
    await slow.addUser('alice');
    const alice = await Giver.of(slow, 'alice');
    const asks = tryAlong(slow, 'alice');
    const gives = alice.gives(await alice.asked(), heldBody(filesBody([])).body);
    expect(refusal(await gives)).toEqual([408, 'too_slow']);
    expect((await asks).body).toMatchObject({ error: { code: 'workspace_unreachable' }, reason: 'failed' });
  });
});

describe('who may', () => {
  test('is the person at the page, and nobody else', async () => {
    const asks = (init: object) => world.api('POST', '/api/me/export', { body: {}, ...init });
    expect(refusal(await asks({ token: 'alice' }))).toEqual([403, 'token_not_allowed']);
    expect((await asks({})).status).toBe(401);
    expect(refusal(await asks({ as: 'alice', noOrigin: true }))).toEqual([403, 'forbidden_origin']);
    expect(refusal(await asks({ as: 'alice', headers: { origin: 'https://elsewhere.example' } }))).toEqual([403, 'forbidden_origin']);
    expect((await world.api('GET', '/api/me/export', { as: 'alice' })).status).toBe(404);
    for (const body of [{ from: 'workspace' }, { to: 'hub' }]) expect(refusal(await asks({ as: 'alice', body }))).toEqual([400, 'invalid_body']);
    // Only the workspace answers for its files.
    expect(refusal(await world.api('PUT', '/api/workspace/export/00000000-0000-0000-0000-000000000000', { as: 'alice', raw: 'x' }))).toEqual([403, 'token_required']);
  });

  test('is nobody any more once their session is over', async () => {
    const alice = await Giver.of(world, 'alice');
    const asks = tryAlong(world, 'alice');
    const id = await alice.asked();
    const began = Date.now();
    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBeLessThan(300);
    expect(refusal(await asks)).toEqual([401, 'not_signed_in']);
    // Long before the workspace's minute is over.
    expect(Date.now() - began).toBeLessThan(5000);
    expect(refusal(await alice.gives(id, filesBody([])))).toEqual([404, 'unknown_export']);
  });
});

test('a server that stops lets nobody wait', async () => {
  const alice = await Giver.of(world, 'alice');
  const asks = tryAlong(world, 'alice');
  await alice.asked();
  await world.restart();
  expect(refusal(await asks)).toEqual([503, 'busy']);
});
