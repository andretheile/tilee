// Boards' files on the server's disk: equal files are kept once, the collector against uploads, what a
// power cut or a bad disk leaves of a file, the account's room for uploads, a write whose tile has fallen
// out of memory meanwhile, and the edits of a board on the server beside all that. The form of these
// folders is in docs/architecture.md.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { tempDir } from '../support/folders.ts';
import { sha256 } from '../support/hash.ts';
import { placeOf, sharedCopyOf, storedFiles, take } from '../support/hub-board.ts';
import { idFor } from '../support/numbers.ts';
import type { BoardResponse, BoardView } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { heldBody } from '../support/wire.ts';
import { createWorld, type World, type WorldOptions } from '../support/world.ts';

const VIEWS = ['published', 'draft'] as const;
const PAGE = 'widgets/todo/index.html';
let world: World;
const start = async (options?: WorldOptions, ...handles: string[]): Promise<void> => {
  world = await createWorld(options);
  await world.addUsers(...handles);
};
afterEach(() => world.close());

const put = (handle: string, view: BoardView, files: Record<string, string> = boardFiles()) => world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } });
const board = async (handle: string, view: BoardView = 'draft') => (await world.api<BoardResponse>('GET', `/api/board?view=${view}`, { as: handle })).body;
const damagedIn = ({ problems }: BoardResponse) => problems.filter((one) => one.messageSaid?.code === 'problem.damaged').map((one) => one.file);
/** The number on the disk of a file of the board: two names of one file have the same. */
const fileNumber = (handle: string, view: BoardView, file = PAGE) => fs.statSync(placeOf(world, handle, view, file)).ino;

/** Every shared file with the number of its names. */
function shared(): { name: string; nlink: number; size: number }[] {
  const root = path.join(world.dataDir, 'snapshots', 'blobs');
  const files = fs.existsSync(root) ? fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()) : [];
  return files.map(({ parentPath, name }) => {
    const { nlink, size } = fs.lstatSync(path.join(parentPath, name));
    return { name, nlink, size };
  });
}

describe('equal files are one file', () => {
  it('shares a file between accounts and views on the disk, though never at an upload', async () => {
    await start({}, 'ann', 'ben');
    for (const handle of ['ann', 'ben']) await publish(world, handle);
    // An account's draft took its published files at once, which are its own. Nothing of another account's
    // is shared before the collector's round, so that no upload's time tells anything of the other's.
    expect(fileNumber('ann', 'published')).toBe(fileNumber('ann', 'draft'));
    expect(fileNumber('ben', 'draft')).not.toBe(fileNumber('ann', 'draft'));
    expect(shared()).toEqual([]);
    await world.round('snapshots');
    for (const view of VIEWS) expect(fileNumber('ben', view)).toBe(fileNumber('ann', 'draft'));
    expect(fileNumber('ann', 'draft')).toBe(fs.statSync(sharedCopyOf(world, boardFiles()[PAGE]!)).ino);
    // One shared file for each different one, which has the names of the four views as well.
    expect(shared().map((file) => file.nlink)).toEqual(Array.from(new Set(Object.values(boardFiles())), () => 5));
  });

  it('never writes through a link: the collector refuses, and the board is as uploaded', async () => {
    await start({}, 'ann');
    const outside = await tempDir('snap-outside-');
    fs.mkdirSync(path.join(world.dataDir, 'snapshots'), { recursive: true });
    fs.symlinkSync(outside, path.join(world.dataDir, 'snapshots', 'blobs'));
    await publish(world, 'ann');
    await world.round('snapshots').catch(() => {});
    expect(fs.readdirSync(outside)).toEqual([]);
    await world.restart();
    expect(await board('ann')).toMatchObject({ problems: [], widgets: { todo: {}, notes: {} } });
  });
});

describe('the collector', () => {
  it('never takes a file a board uses: beside uploads, the admin command and restarts every board stays whole', { timeout: 60_000 }, async () => {
    const handles = ['ann', 'ben', 'cat'];
    await start({ every: { snapshots: 5 }, env: { SNAPSHOT_CACHE_MB: '1' } }, ...handles);
    // Versions that come back, as a theme chosen again does, and files that accounts have in common.
    const pages = Array.from({ length: 4 }, (_, i) => `<!doctype html><p>version ${i}</p><!--${randomBytes(6_000).toString('base64')}-->`);
    const versionOf = (round: number) => boardFiles({ [PAGE]: pages[round % 4]!, 'widgets/notes/index.html': pages[(round * 3) % 4]!, 'theme.json': JSON.stringify({ version: 1, mode: round % 4 < 2 ? 'dark' : 'light' }) });

    for (let round = 0; round < 60; round++) {
      // Both views of an account at once, and all accounts at once, while another process collects as well.
      const uploads = handles.flatMap((handle, who) => [put(handle, 'draft', versionOf(round + who)), put(handle, 'published', versionOf(round + who + 1))]);
      const [answers] = await Promise.all([Promise.all(uploads), round % 5 === 0 ? world.admin('gc-snapshots') : null]);
      expect(answers.map((res) => res.status)).toEqual(uploads.map(() => 200));
      if (round % 15 !== 14) continue;
      // After a start nothing is in memory: everything is read from the disk and checked.
      await world.restart();
      for (const [who, handle] of handles.entries()) {
        expect([(await board(handle)).problems, (await board(handle, 'published')).problems], `${handle} after round ${round}`).toEqual([[], []]);
        expect([storedFiles(world, handle, 'draft'), storedFiles(world, handle, 'published')]).toEqual([versionOf(round + who), versionOf(round + who + 1)]);
      }
    }
    expect(world.logged('snapshots.damaged')).toEqual([]);
    // One more round, and only what boards use is there.
    await world.round('snapshots');
    const used = new Set(handles.flatMap((handle) => VIEWS.flatMap((view) => Object.values(storedFiles(world, handle, view)).map(sha256))));
    for (const file of shared()) expect([used.has(file.name), file.nlink > 1], file.name).toEqual([true, true]);
  });

  it('an upload frees at once what only the board before it held; between two rounds at most what was shared at the last stays', async () => {
    await start({}, 'ann');
    /** Every different file of the board and the shared ones, without the boards' records. */
    const held = () => {
      const files = new Map<number, number>();
      for (const root of ['users', 'snapshots']) {
        const folder = path.join(world.dataDir, root);
        for (const { name, parentPath } of fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()) : []) {
          if (name.startsWith('.') || !/snapshots/.test(parentPath)) continue;
          const { ino, size } = fs.lstatSync(path.join(parentPath, name));
          files.set(ino, size);
        }
      }
      return [...files.values()].reduce((sum, size) => sum + size, 0);
    };
    let live = 0;
    let kept = 0;
    for (let i = 0; i < 12; i++) {
      const files = boardFiles({ [PAGE]: `<!doctype html><p>${i}</p><script>const d="${randomBytes(150_000).toString('base64')}"</script>` });
      expect((await put('ann', 'draft', files)).status).toBe(200);
      live = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
      expect(held()).toBeLessThanOrEqual(live + kept);
      if (i < 4) expect(held()).toBe(live);
      if (i % 4 !== 3) continue;
      await world.round('snapshots');
      expect(held()).toBe(live);
      kept = live;
    }
    expect(shared().reduce((sum, file) => sum + file.size, 0)).toBe(live);
  });

  /** A shared file that no board has any more. */
  function leaveLost(): string {
    const lost = sharedCopyOf(world, 'lost');
    fs.mkdirSync(path.dirname(lost), { recursive: true });
    fs.writeFileSync(lost, 'lost');
    return lost;
  }

  it('collects by itself what an interrupted write or a lost link left, and logs it', async () => {
    await start({ every: { snapshots: 50 } }, 'ann');
    expect((await put('ann', 'draft')).status).toBe(200);
    // A write that was interrupted an hour ago, and one that may still go on.
    const [old, young] = ['.incoming-draft-x1y2z3', '.incoming-draft-young1'].map((name) => placeOf(world, 'ann', 'draft', `../${name}`)) as [string, string];
    for (const folder of [old, young]) fs.mkdirSync(path.join(folder, 'widgets', 'todo'), { recursive: true });
    fs.writeFileSync(path.join(old, 'board.json'), '{}');
    const anHourAgo = new Date(Date.now() - 60 * 60_000);
    fs.utimesSync(old, anHourAgo, anHourAgo);
    const lost = leaveLost();
    await waitFor(() => !fs.existsSync(lost) && !fs.existsSync(old));
    expect(fs.existsSync(young)).toBe(true);
    await waitFor(async () => {
      await world.caughtUp();
      return world.logged('snapshots.collected').length > 0;
    });
    expect((await board('ann')).board.title).toBe('Snapshot board');
  });

  it('collects once at the admin command, beside the server, which takes no arguments', async () => {
    await start({}, 'ann');
    await publish(world, 'ann');
    await world.round('snapshots');
    leaveLost();
    const different = new Set(Object.values(boardFiles())).size;
    expect(await world.admin('gc-snapshots')).toBe(`store: ${different} files kept; removed 1 that no board uses (4 bytes) and 0 leftovers of interrupted uploads\nsharing: on`);
    expect((await world.tryAdmin('gc-snapshots', '--min-age-minutes', '0')).code).toBe(2);
    await world.restart();
    expect((await board('ann')).problems).toEqual([]);
  });
});

describe('the room for uploads (UPLOADS_LIMIT_MB) and for data (DATA_LIMIT_MB)', () => {
  const large = (letter: string, bytes: number) => `<!doctype html><p>${letter.repeat(bytes)}</p>`;

  it("DATA_LIMIT_MB counts the tiles' data alone: the board's files neither take its room nor show in its use", async () => {
    await start({ env: { DATA_LIMIT_MB: '1' } }, 'ann');
    const used = async () => (await world.api('GET', '/api/me/storage', { as: 'ann' })).body.used;
    await publish(world, 'ann', boardFiles({ [PAGE]: large('a', 900_000) }));
    expect(await used()).toBe(0);
    const data = JSON.stringify({ blob: 'x'.repeat(600_000) });
    expect((await world.api('PUT', '/api/data/todo', { token: 'ann', body: data })).status).toBe(200);
    expect(await used()).toBe(Buffer.byteLength(data) + 100);
  });

  it("UPLOADS_LIMIT_MB counts each view of each account by its files' sizes, one shared with others in full, and what an upload replaces not at all", async () => {
    await start({ env: { UPLOADS_LIMIT_MB: '2' } }, 'ann', 'ben');
    const one = boardFiles({ [PAGE]: large('a', 700_000) });
    for (const handle of ['ann', 'ben']) await publish(world, handle, one);
    // One file on the disk, with the names of the four views; it counts for each of them.
    await world.round('snapshots');
    expect(shared().find((file) => file.size === Buffer.byteLength(one[PAGE]!))?.nlink).toBe(5);
    const refused = await put('ann', 'draft', { ...one, 'widgets/notes/index.html': large('b', 700_000) });
    expect([refused.status, refused.body.error.code]).toEqual([413, 'workspace_uploads_full']);
    expect(storedFiles(world, 'ann', 'draft')).toEqual(one);
    // The same files again replace what they replace. Ben's room is his own.
    for (const handle of ['ann', 'ben']) expect((await put(handle, 'draft', one)).status).toBe(200);
  });
});

describe('a file is what its name says', () => {
  const page = '<!doctype html><p>a widget that every starter board has</p>';
  const files = boardFiles({ [PAGE]: page });

  it('one that a crash left empty is written again by the next upload of the same file', async () => {
    await start({}, 'ann');
    await put('ann', 'draft', files);
    await world.round('snapshots');
    // The view's file and the shared one are one file.
    fs.truncateSync(sharedCopyOf(world, page), 0);
    await put('ann', 'draft', files);
    expect(storedFiles(world, 'ann', 'draft')).toEqual(files);
    await world.round('snapshots');
    expect(fs.readFileSync(sharedCopyOf(world, page), 'utf8')).toBe(page);
    await world.restart();
    expect((await board('ann')).problems).toEqual([]);
  });

  it('one that changed on the disk is found at the next read, left out with a problem and a line in the log, and the next upload repairs it', async () => {
    await start({}, 'ann', 'ben');
    for (const handle of ['ann', 'ben']) await put(handle, 'draft', files);
    await world.round('snapshots');
    // One byte flipped, the size the same, in the file that both views have.
    const copy = sharedCopyOf(world, page);
    const bytes = fs.readFileSync(copy);
    bytes[20] = bytes[20]! ^ 1;
    fs.writeFileSync(copy, bytes);
    await world.restart();
    const damaged = await board('ann');
    expect(Object.keys(damaged.widgets)).toEqual(['notes']);
    expect(damaged.problems).toContainEqual({ level: 'error', file: PAGE, message: expect.stringMatching(/damaged on the server's disk/), messageSaid: { code: 'problem.damaged' } });
    expect(world.logged('snapshots.damaged')).toEqual([expect.stringMatching(/@ann.*draft.*widgets\/todo\/index\.html/)]);
    // Ann's runner uploads again: the page is written anew, and the next round shares her good copy.
    await put('ann', 'draft', files);
    await world.round('snapshots');
    expect(world.logged('snapshots.store-repaired')).toHaveLength(1);
    expect(fs.readFileSync(copy, 'utf8')).toBe(page);
    // Ben's view keeps the damaged one until his own next upload.
    expect(damagedIn(await board('ben'))).toEqual([PAGE]);
    await put('ben', 'draft', files);
    await world.restart();
    for (const handle of ['ann', 'ben']) expect(Object.keys((await board(handle)).widgets).sort()).toEqual(['notes', 'todo']);
  });

  it('one that is missing is left out as well, and the board still loads', async () => {
    await start({}, 'ann');
    await publish(world, 'ann');
    fs.unlinkSync(placeOf(world, 'ann', 'published', 'widgets/notes/widget.json'));
    await world.restart();
    const left = await board('ann', 'published');
    expect([damagedIn(left), Object.keys(left.widgets)]).toEqual([['widgets/notes/widget.json'], ['todo']]);
    expect(world.logged('snapshots.damaged')).toEqual([expect.stringMatching(/@ann.*published.*widgets\/notes\/widget\.json/)]);
  });
});

it("a push and an editor's write, whose bodies arrive while other accounts' boards push the owner's out of memory, are written", async () => {
  await start({ env: { SNAPSHOT_CACHE_MB: '1' } }, 'ann', 'ben', 'cat', 'dan');
  await publish(world, 'ann');
  expect((await world.api('PUT', '/api/shares/todo', { as: 'ann', body: { lists: [], instance: 'edit' } })).status).toBe(200);
  const push = (await world.api('POST', '/api/widgets/todo/push-address', { as: 'ann' })).body.url as string;
  const others = async () => {
    for (const handle of ['cat', 'dan']) expect((await put(handle, 'published', boardFiles({ [PAGE]: `<!--${randomBytes(450_000).toString('hex')}-->` }))).status).toBe(200);
  };
  const headers = { 'content-type': 'application/json' };
  for (const [items, method, address, init] of [
    [['pushed by a service'], 'POST', new URL(push).pathname, { noOrigin: true }],
    [['edited by somebody'], 'PUT', '/api/shared/ann/todo/data', { as: 'ben' }],
  ] as const) {
    const { body, end } = heldBody(JSON.stringify({ items }));
    const answer = world.request(method, address, { ...init, raw: body, headers });
    await others();
    end();
    expect((await answer).ok, address).toBe(true);
    expect((await world.api('GET', '/api/data/todo', { as: 'ann' })).body.data).toEqual({ items });
  }
});

describe("a view's folder", () => {
  it('without a record that reads is not read in its place: served without its files, named in the log and on the board, left as it is until the next upload', async () => {
    const record = (meta: Record<string, unknown>) => JSON.stringify({ commit: 'deadbeef', uploadedAt: '2026-01-01T00:00:00.000Z', problems: [], ...meta });
    const kinds: [string | null, string][] = [
      [null, 'there is no .snapshot.json'],
      [record({}), ".snapshot.json has no record of the view's files"],
      [record({ files: ['board.json'] }), ".snapshot.json has a record of the view's files that cannot be read"],
      [record({ files: { 'board.json': { sha256: 'abc', bytes: 10 } } }), ".snapshot.json has a record of the view's files that cannot be read"],
      ['{"commit": "deadbeef", "files": {', '.snapshot.json is not JSON'],
    ];
    await start();
    for (const [i, [text, found]] of kinds.entries()) {
      const handle = `ann${i}`;
      await world.addUser(handle);
      const files = { ...boardFiles(), ...(text === null ? {} : { '.snapshot.json': text }) };
      const onDisk = () => Object.fromEntries(Object.keys(files).map((file) => [file, fs.readFileSync(placeOf(world, handle, 'draft', file), 'utf8')]));
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(placeOf(world, handle, 'draft', file)), { recursive: true });
        fs.writeFileSync(placeOf(world, handle, 'draft', file), content);
      }
      const seen = await board(handle);
      expect(seen, found).toMatchObject({ board: { pinned: [] }, widgets: {}, problems: [{ level: 'error', file: '.snapshot.json', messageSaid: { code: 'problem.damaged' } }] });
      expect(world.logged('snapshots.damaged').filter((line) => line.includes(`@${handle}`))).toEqual([expect.stringContaining(found)]);
      await world.round('snapshots');
      expect(onDisk(), found).toEqual(files);
      // The next upload of the view records it.
      expect((await put(handle, 'draft')).status).toBe(200);
      expect((await board(handle)).problems, found).toEqual([]);
    }
  });

  it('is the plain files of the board, with a record of commit, time and problems beside them', async () => {
    await start({}, 'ann');
    const at = await world.now();
    const problem = { level: 'warning', file: 'widgets/todo/index.html', message: 'left out' };
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'ann', body: { commit: '9f2c1e7', files: boardFiles(), problems: [problem] } })).status).toBe(200);
    const { commit, uploadedAt, problems, files } = JSON.parse(fs.readFileSync(placeOf(world, 'ann', 'published', '.snapshot.json'), 'utf8'));
    expect({ commit, problems }).toEqual({ commit: '9f2c1e7', problems: [problem] });
    expect(Math.abs(Date.parse(uploadedAt) - at)).toBeLessThan(60_000);
    expect(files).toEqual(Object.fromEntries(Object.entries(boardFiles()).map(([file, text]) => [file, { sha256: sha256(text), bytes: Buffer.byteLength(text) }])));
    expect(storedFiles(world, 'ann', 'published')).toEqual(boardFiles());
  });
});

describe('an edit of a board on the server', () => {
  const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
  const retheme = () => world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
  const viewFile = (file: string, view: BoardView = 'published') => placeOf(world, 'alice', view, file);
  /** Damage in the file itself, as a power cut or a bad disk leaves it: every view that has it has the damage. */
  const damage = (file: string, text: string) => fs.writeFileSync(viewFile(file), text);
  /** The copy that the board's history has of a file goes too. */
  const forget = (text: string) => fs.rmSync(path.join(world.dataDir, 'users', idFor('alice'), 'hub-history', 'blobs', sha256(text)));
  let original: Record<string, string>;

  beforeEach(async () => {
    await start({}, 'alice');
    await world.workspace('alice', 'hub');
    expect(await take(world, 'alice', 'st_todo')).toBe('todo');
    original = storedFiles(world, 'alice', 'published');
  });

  it("writes a new folder with its record, takes over what did not change, and never writes into a view's file", async () => {
    const [page, folder] = [fileNumber('alice', 'published'), fs.statSync(viewFile('')).ino];
    // Another name of the page, as sharing gives it one: what it holds must not change.
    const other = path.join(world.dataDir, 'other-name');
    fs.linkSync(viewFile(PAGE), other);
    expect((await retheme()).status).toBe(202);
    for (const view of VIEWS) expect(fileNumber('alice', view)).toBe(page);
    expect(fs.readFileSync(other, 'utf8')).toBe(original[PAGE]);
    expect(fs.statSync(viewFile('')).ino).not.toBe(folder);
    const { files } = JSON.parse(fs.readFileSync(viewFile('.snapshot.json'), 'utf8'));
    expect(files['theme.json'].sha256).toBe(sha256(fs.readFileSync(viewFile('theme.json'), 'utf8')));
    expect(fs.existsSync(viewFile('.unshared'))).toBe(true);
    // Read from the disk it is the same board.
    const { revision } = (await board('alice', 'published')).widgets.todo!;
    await world.restart();
    const again = await board('alice', 'published');
    expect([damagedIn(again), again.widgets.todo!.revision]).toEqual([[], revision]);
  });

  it("brings a damaged file back from the board's history, board.json too", async () => {
    damage(PAGE, '\0'.repeat(10));
    damage('board.json', '');
    await world.restart();
    expect((await retheme()).status).toBe(202);
    for (const view of VIEWS) {
      const files = storedFiles(world, 'alice', view);
      expect({ ...files, 'theme.json': '' }).toEqual({ ...original, 'theme.json': '' });
      expect(JSON.parse(files['theme.json']!).accent).toBe('#2f9e44');
    }
    await world.restart();
    const whole = await board('alice');
    expect(Object.keys(whole.widgets)).toContain('todo');
    expect(damagedIn(whole)).toEqual([]);
  });

  it('is refused with what to do when it would lose a file that has no other copy, and taken when it removes its tile', async () => {
    damage(PAGE, '\0'.repeat(10));
    forget(original[PAGE]!);
    expect(shared()).toEqual([]);
    await world.restart();
    const refused = await retheme();
    expect([refused.status, refused.body.error.code]).toEqual([409, 'board_damaged']);
    expect(refused.body.error.message).toMatch(/widgets\/todo\/index\.html.*not saved.*History, or remove those tiles/);
    expect(storedFiles(world, 'alice', 'published')).toEqual({ ...original, [PAGE]: '\0'.repeat(10) });
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    expect(fs.existsSync(viewFile('widgets/todo'))).toBe(false);
    expect((await retheme()).status).toBe(202);
  });

  it('never replaces a damaged board.json that has no other copy by an empty board', async () => {
    damage('board.json', '');
    forget(original['board.json']!);
    await world.restart();
    const refused = await retheme();
    expect([refused.status, refused.body.error.message]).toEqual([409, expect.stringMatching(/board\.json/)]);
    expect(fs.readFileSync(viewFile('board.json'), 'utf8')).toBe('');
  });

  it('never replaces a view without a record of its files; going back to a state of the history does', async () => {
    for (const view of VIEWS) fs.rmSync(viewFile('.snapshot.json', view));
    await world.restart();
    expect(await board('alice')).toMatchObject({ widgets: {}, problems: expect.arrayContaining([expect.objectContaining({ file: '.snapshot.json', messageSaid: { code: 'problem.damaged' } })]) });
    const refused = await retheme();
    expect([refused.status, refused.body.error.code]).toEqual([409, 'board_damaged']);
    expect(refused.body.error.message).toMatch(/\.snapshot\.json/);
    expect(fs.readFileSync(viewFile(PAGE), 'utf8')).toBe(original[PAGE]);
    expect(fs.existsSync(viewFile('.snapshot.json'))).toBe(false);
    const { commits } = (await world.api<{ commits: { sha: string }[] }>('GET', '/api/history', { as: 'alice' })).body;
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: commits[0]!.sha } })).status).toBe(202);
    for (const view of VIEWS) expect(storedFiles(world, 'alice', view)).toEqual(original);
  });
});
