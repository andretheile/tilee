// Snapshots kept by their content: equal files shared on disk and in memory, the collector against
// uploads, damaged files, the account's limit, the cache's bound, and the checks of a right at the
// moment of the write, after an eviction.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runGcSnapshotsCommand } from '../src/admin-commands.ts';
import { createHub } from './test-hub.ts';
import { readSnapshotFiles, seedHubBoard } from '../src/hub-board.ts';
import type { BoardView } from '../src/shared/types.ts';
import { blobFilePath, blobHash, checkSnapshotUpload, loadSnapshotDir, SnapshotStore, storedBytes, type CheckedUpload } from '../src/snapshots.ts';
import { loadWorkspace } from '../src/workspace.ts';
import { boardFiles, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const MB = 1024 * 1024;
let world: World | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

async function made(files: Record<string, string>, commit = 'abc1234'): Promise<CheckedUpload> {
  const checked = await checkSnapshotUpload(new TextEncoder().encode(JSON.stringify({ commit, files })), 'draft');
  if (!checked.ok) throw new Error(checked.message);
  return checked.upload;
}

const blobsOf = (dataDir: string) => path.join(dataDir, 'snapshots', 'blobs');

/** Every name in the store with its link count and size. */
function storeEntries(dataDir: string): { name: string; nlink: number; size: number; ino: number }[] {
  const out: { name: string; nlink: number; size: number; ino: number }[] = [];
  const root = blobsOf(dataDir);
  if (!fs.existsSync(root)) return out;
  for (const prefix of fs.readdirSync(root)) {
    for (const name of fs.readdirSync(path.join(root, prefix))) {
      const stat = fs.lstatSync(path.join(root, prefix, name));
      out.push({ name, nlink: stat.nlink, size: stat.size, ino: stat.ino });
    }
  }
  return out;
}

/** Every view's folder on disk, checked as it must be: each recorded file there, and what it says. */
function checkViews(dataDir: string): { views: number; files: Map<string, number> } {
  const files = new Map<string, number>();
  let views = 0;
  const users = path.join(dataDir, 'users');
  for (const user of fs.existsSync(users) ? fs.readdirSync(users) : []) {
    for (const view of ['draft', 'published']) {
      const dir = path.join(users, user, 'snapshots', view);
      if (!fs.existsSync(dir)) continue;
      views++;
      const meta = JSON.parse(fs.readFileSync(path.join(dir, '.snapshot.json'), 'utf8')) as { files: Record<string, { sha256: string; bytes: number }> };
      for (const [rel, recorded] of Object.entries(meta.files)) {
        const bytes = fs.readFileSync(path.join(dir, rel));
        expect(blobHash(bytes.toString('utf8')), `${user}/${view}/${rel}`).toBe(recorded.sha256);
        files.set(recorded.sha256, recorded.bytes);
      }
    }
  }
  return { views, files };
}

describe('equal files are one file', () => {
  it('shares a file between accounts and views on disk, and a page between snapshots in memory', async () => {
    const dir = await tempDir('snap-share-');
    const store = new SnapshotStore(dir);
    const up = await made(boardFiles());
    for (const user of ['ann', 'ben']) for (const view of ['draft', 'published'] as const) await store.put(idFor(user), view, up);
    // Each account's published view took its draft's files at once (its own); the store has nothing
    // yet, and each account keeps its own copies until the collector's next run shares them, so that
    // no upload's time told an account anything of the other's.
    const ino = (user: string, view: string) => fs.statSync(path.join(dir, 'users', idFor(user), 'snapshots', view, 'widgets', 'todo', 'index.html')).ino;
    expect(ino('ann', 'published')).toBe(ino('ann', 'draft'));
    expect(ino('ben', 'draft')).not.toBe(ino('ann', 'draft'));
    expect(storeEntries(dir)).toEqual([]);
    expect((await store.collect({ share: true })).shared).toBeGreaterThan(0);
    expect(ino('ben', 'draft')).toBe(ino('ann', 'draft'));
    expect(ino('ben', 'published')).toBe(ino('ann', 'draft'));
    // One name in the store per different file, each linked by the four views.
    const different = new Set(Object.values(boardFiles())).size;
    const entries = storeEntries(dir);
    expect(entries).toHaveLength(different);
    for (const entry of entries) expect(entry.nlink).toBe(5);
    const page = fs.statSync(path.join(dir, 'users', idFor('ben'), 'snapshots', 'published', 'widgets', 'todo', 'index.html'));
    expect(page.ino).toBe(fs.statSync(blobFilePath(blobsOf(dir), blobHash('<!doctype html><p>todo v1</p>'))).ino);
    // Four snapshots in memory, two pages.
    expect(store.stats()).toMatchObject({ cachedSnapshots: 4, uniqueBlobs: 2 });
  });

  it('never writes the store through a link: the collector refuses, and the board is as uploaded', async () => {
    const dir = await tempDir('snap-link-');
    const outside = await tempDir('snap-outside-');
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    fs.symlinkSync(outside, blobsOf(dir));
    const store = new SnapshotStore(dir);
    await store.put(idFor('ann'), 'draft', await made(boardFiles()));
    await expect(store.collect({ share: true })).rejects.toThrow(/not a directory/);
    await expect(store.collect()).rejects.toThrow(/not a directory/);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect((await new SnapshotStore(dir).get(idFor('ann'), 'draft'))?.damaged).toEqual([]);
  });
});

describe('a file system that makes no hard link between the views and the store', () => {
  it('uploads keep copies, boards read whole, the log says so once per start, and gc-snapshots says sharing is off', async () => {
    const dir = await tempDir('snap-nolinks-');
    const lines: string[] = [];
    const realLink = fsp.link.bind(fsp);
    vi.spyOn(fsp, 'link').mockImplementation((async (from: fs.PathLike, to: fs.PathLike) => {
      if ([from, to].some((p) => String(p).includes(path.join('snapshots', 'blobs')))) throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      return realLink(from, to);
    }) as typeof fsp.link);
    const store = new SnapshotStore(dir, { log: (line) => lines.push(line) });
    for (const user of ['ann', 'ben']) for (const view of ['draft', 'published'] as const) await store.put(idFor(user), view, await made(boardFiles()));
    await store.collect({ share: true });
    await store.collect({ share: true });
    const out: string[] = [];
    expect(await runGcSnapshotsCommand([], serverConfig(dir), { out: (l) => out.push(l), err: () => {} })).toBe(0);
    vi.restoreAllMocks();
    expect(lines.filter((l) => l.startsWith('snapshots.no-links'))).toEqual([expect.stringMatching(/^snapshots\.no-links EXDEV: .*nothing is shared/)]);
    expect(out[1]).toMatch(/^sharing: off \(EXDEV\)/);
    expect(storeEntries(dir)).toEqual([]);
    for (const user of ['ann', 'ben']) for (const view of ['draft', 'published'] as const) expect((await new SnapshotStore(dir).get(idFor(user), view))?.damaged).toEqual([]);
  });
});

describe('the collector never takes a file a view uses', () => {
  it('a restore while the collector removes the old version\'s store name keeps its file', async () => {
    const dir = await tempDir('snap-race-a-');
    const store = new SnapshotStore(dir, { log: () => {} });
    const old = '<!doctype html><p>the version from last week</p>';
    const oldHash = blobHash(old);
    // A name only the store holds, as a crash between a swap and its release leaves one.
    fs.mkdirSync(path.dirname(blobFilePath(blobsOf(dir), oldHash)), { recursive: true });
    fs.writeFileSync(blobFilePath(blobsOf(dir), oldHash), old);
    // The collector has seen its link count of 1; before it removes it, the person restores that version
    // (written as the account's own copy: the upload touches nothing of the store).
    const realUnlink = fsp.unlink.bind(fsp);
    let restored = false;
    vi.spyOn(fsp, 'unlink').mockImplementation(async (p) => {
      if (String(p) === blobFilePath(blobsOf(dir), oldHash) && !restored) {
        restored = true;
        await store.put(idFor('ann'), 'draft', await made(boardFiles({ 'widgets/todo/index.html': old })));
      }
      return realUnlink(p);
    });
    const swept = await store.collect();
    vi.restoreAllMocks();
    expect(restored).toBe(true);
    expect(swept.removed).toBe(1);
    // The store's name went; the view kept the data, and a start reads it whole.
    const again = new SnapshotStore(dir, { log: () => {} });
    const loaded = await again.get(idFor('ann'), 'draft');
    expect(loaded?.damaged).toEqual([]);
    expect(loaded?.html.get('todo')).toBe(old);
    expect((await again.readFiles(idFor('ann'), 'draft'))['widgets/todo/index.html']).toBe(old);
  });

  it('a sharing whose link to the store finds the name gone (another process collected it) keeps the view\'s copy, which becomes the store\'s', async () => {
    const dir = await tempDir('snap-race-b-');
    const store = new SnapshotStore(dir, { log: () => {} });
    const page = '<!doctype html><p>a theme chosen again</p>';
    await store.put(idFor('ben'), 'draft', await made(boardFiles({ 'widgets/todo/index.html': page })));
    await store.collect({ share: true });
    await store.put(idFor('ben'), 'draft', await made(boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>another</p>' })));
    await store.put(idFor('ann'), 'draft', await made(boardFiles({ 'widgets/todo/index.html': page })));
    // The store's name of the page now has no view but itself; Ann's sharing is about to take it, and
    // the administrator's collector, in another process, removes it in that moment.
    const realLink = fsp.link.bind(fsp);
    let taken = false;
    vi.spyOn(fsp, 'link').mockImplementation(async (from, to) => {
      if (String(from) === blobFilePath(blobsOf(dir), blobHash(page)) && !taken) {
        taken = true;
        fs.unlinkSync(String(from));
      }
      return realLink(from, to);
    });
    await store.collect({ share: true });
    vi.restoreAllMocks();
    expect(taken).toBe(true);
    expect(fs.statSync(blobFilePath(blobsOf(dir), blobHash(page))).ino).toBe(fs.statSync(path.join(store.dir(idFor('ann'), 'draft'), 'widgets', 'todo', 'index.html')).ino);
    const again = new SnapshotStore(dir, { log: () => {} });
    for (const user of ['ann', 'ben']) expect((await again.get(idFor(user), 'draft'))?.damaged).toEqual([]);
    expect((await again.get(idFor('ann'), 'draft'))?.html.get('todo')).toBe(page);
  });

  it('runs against uploads in a loop, in this process and in another one, and every view stays whole', { timeout: 120_000 }, async () => {
    const dir = await tempDir('snap-loop-');
    const log: string[] = [];
    let store = new SnapshotStore(dir, { maxCacheBytes: 256 * 1024, log: (line) => log.push(line) });
    // Versions that come back (a restore, a theme chosen again), files shared by accounts.
    const pages = Array.from({ length: 4 }, (_, i) => `<!doctype html><p>version ${i}</p><!--${randomBytes(6_000).toString('base64')}-->`);
    const themes = [JSON.stringify({ version: 1, mode: 'dark' }), JSON.stringify({ version: 1, mode: 'light' })];
    const versionOf = (round: number, who: number) =>
      boardFiles({ 'widgets/todo/index.html': pages[(round + who) % pages.length]!, 'theme.json': themes[(round >> 1) % 2]!, 'widgets/notes/index.html': pages[(round * 3 + who) % pages.length]! });
    const users = ['ann', 'ben', 'cat'];

    // Another process collects all the time (the admin CLI beside the hub).
    const stop = path.join(dir, 'stop-collecting');
    const snapshotsModule = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'snapshots.ts');
    const script = `
      import fs from 'node:fs';
      const { SnapshotStore } = await import(${JSON.stringify(snapshotsModule)});
      const store = new SnapshotStore(${JSON.stringify(dir)}, { log: () => {} });
      let runs = 0;
      while (!fs.existsSync(${JSON.stringify(stop)})) { await store.collect(); runs++; }
      console.log(runs);
    `;
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let childOut = '';
    child.stdout.on('data', (chunk: Buffer) => (childOut += chunk.toString()));
    const childDone = new Promise<number>((resolve) => child.on('exit', (code) => resolve(code ?? 1)));

    // And this process collects too, back to back, beside its own uploads.
    let collecting = true;
    let inProcessRuns = 0;
    const collector = (async () => {
      while (collecting) {
        await store.collect({ share: true });
        inProcessRuns++;
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();

    const realWriteFile = fsp.writeFile.bind(fsp);
    for (let round = 0; round < 24; round++) {
      if (round % 6 === 5) {
        // An upload cut off half way (the disk filled): nothing of it is kept, and it links nothing.
        let calls = 0;
        vi.spyOn(fsp, 'writeFile').mockImplementation(async (...args: Parameters<typeof fsp.writeFile>) => {
          if (++calls === 3) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
          return realWriteFile(...args);
        });
        await expect(store.put(idFor('dan'), 'draft', await made(versionOf(round, 3)))).rejects.toThrow(/no space/);
        vi.restoreAllMocks();
      }
      const work: Promise<unknown>[] = [];
      for (const [who, user] of users.entries()) {
        const up = await made(versionOf(round, who));
        // Both views of one account at once, and two accounts at once.
        work.push(store.put(idFor(user), 'draft', up), store.put(idFor(user), 'published', await made(versionOf(round + 1, who))));
      }
      await Promise.all(work);
      if (round % 8 === 7) {
        // A start: nothing in memory, everything read from disk and checked.
        store = new SnapshotStore(dir, { maxCacheBytes: 256 * 1024, log: (line) => log.push(line) });
        for (const user of users) {
          for (const view of ['draft', 'published'] as BoardView[]) {
            const loaded = await store.get(idFor(user), view);
            expect(loaded?.damaged, `${user}/${view} after round ${round}`).toEqual([]);
            expect(Object.keys(loaded?.snapshot.widgets ?? {}).sort()).toEqual(['notes', 'todo']);
          }
        }
      }
    }
    collecting = false;
    await collector;
    fs.writeFileSync(stop, '');
    expect(await childDone).toBe(0);
    expect(Number(childOut.trim())).toBeGreaterThan(0);
    expect(inProcessRuns).toBeGreaterThan(0);

    // Every view whole; after one more run the store holds only files the views use (a name the
    // collector took while an upload linked it is a file the view keeps without a name in the store).
    const { views, files } = checkViews(dir);
    expect(views).toBe(6);
    await store.collect({ share: true });
    const entries = storeEntries(dir);
    for (const entry of entries) {
      expect(files.has(entry.name)).toBe(true);
      expect(entry.nlink).toBeGreaterThan(1);
    }
    expect(entries.length).toBeGreaterThan(files.size / 2);
    expect(log.filter((line) => line.startsWith('snapshots.damaged'))).toEqual([]);
  });
});

describe('the collector runs by itself, and the disk holds what the views hold', () => {
  it('an upload frees at once the copies only the folder it replaced held; between two runs the store keeps at most what it shared at the last', async () => {
    const dir = await tempDir('snap-release-');
    const store = new SnapshotStore(dir);
    let live = 0;
    // Every different file once, the store's names and the views' together, not their records.
    const held = () => {
      const seen = new Set<number>();
      let total = 0;
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) walk(full);
          else if (e.isFile() && !e.name.startsWith('.')) {
            const st = fs.lstatSync(full);
            if (!seen.has(st.ino)) total += st.size;
            seen.add(st.ino);
          }
        }
      };
      walk(dir);
      return total;
    };
    let shared = 0;
    for (let i = 0; i < 12; i++) {
      const files = boardFiles({ 'widgets/todo/index.html': `<!doctype html><p>${i}</p><script>const d="${randomBytes(150_000).toString('base64')}"</script>` });
      await store.put(idFor('ann'), 'draft', await made(files));
      live = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
      // Before any sharing, or right after one: what the view holds. Between: also the store's name of
      // the page the last run shared, which no view has any more.
      expect(held()).toBeLessThanOrEqual(live + shared);
      if (i < 4) expect(held()).toBe(live);
      if (i % 4 === 3) {
        await store.collect({ share: true });
        expect(held()).toBe(live);
        shared = live;
      }
    }
    await store.collect({ share: true });
    expect(held()).toBe(live);
    expect(storeEntries(dir).reduce((sum, e) => sum + e.size, 0)).toBe(live);
  });

  it('collects by itself after a start, what an interrupted write or a lost link left, and logs it', async () => {
    world = await createWorld({ routineTickMs: 0, config: { port: 0, widgetPort: 0 }, snapshotCollect: { firstMs: 20, everyMs: 50 } });
    world.addUser('ann');
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'ann', body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    // A name no view links any more, and an interrupted write's folder, both older than 10 minutes.
    const lost = blobFilePath(blobsOf(world.dataDir), blobHash('lost'));
    fs.mkdirSync(path.dirname(lost), { recursive: true });
    fs.writeFileSync(lost, 'lost');
    const incoming = path.join(world.dataDir, 'users', idFor('ann'), 'snapshots', '.incoming-draft-x1y2z3');
    fs.mkdirSync(path.join(incoming, 'widgets', 'todo'), { recursive: true });
    fs.writeFileSync(path.join(incoming, 'board.json'), '{}');
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(incoming, anHourAgo, anHourAgo);
    // A young one may be a write still running: it stays.
    const young = path.join(world.dataDir, 'users', idFor('ann'), 'snapshots', '.incoming-draft-young1');
    fs.mkdirSync(young);
    await world.hub.start();
    const deadline = Date.now() + 5000;
    // The run removes the files and then logs: wait for both.
    const logged = () => world!.log.some((line) => line.startsWith('snapshots.collected'));
    while ((fs.existsSync(lost) || fs.existsSync(incoming) || !logged()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(fs.existsSync(lost)).toBe(false);
    expect(fs.existsSync(incoming)).toBe(false);
    expect(fs.existsSync(young)).toBe(true);
    expect(world.log.some((line) => /^snapshots\.collected removed=1 bytes=4 leftovers=1 /.test(line))).toBe(true);
    // The board is as it was.
    expect(checkViews(world.dataDir).views).toBe(1);
    expect((await world.api('GET', '/api/board', { as: 'ann' })).body.board.title).toBe('Snapshot board');
  });

  it('the admin command collects once, beside the hub, and takes no arguments', async () => {
    const dir = await tempDir('snap-admin-');
    const store = new SnapshotStore(dir);
    await store.put(idFor('ann'), 'draft', await made(boardFiles()));
    await store.collect({ share: true });
    const lost = blobFilePath(blobsOf(dir), blobHash('lost'));
    fs.mkdirSync(path.dirname(lost), { recursive: true });
    fs.writeFileSync(lost, 'lost');
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    expect(await runGcSnapshotsCommand([], serverConfig(dir), io)).toBe(0);
    expect(out).toEqual([`store: ${new Set(Object.values(boardFiles())).size} files kept; removed 1 that no board uses (4 bytes) and 0 leftovers of interrupted uploads`, 'sharing: on']);
    expect(await runGcSnapshotsCommand(['--min-age-minutes', '0'], serverConfig(dir), io)).toBe(2);
    expect((await new SnapshotStore(dir).get(idFor('ann'), 'draft'))?.damaged).toEqual([]);
  });
});

describe("one limit counts snapshots: UPLOADS_LIMIT_MB", () => {
  const files = (page: string) => boardFiles({ 'widgets/todo/index.html': page });
  const put = (w: World, user: string, view: string, f: Record<string, string>) =>
    w.api('PUT', `/api/workspace/snapshot/${view}`, { token: user, body: { commit: 'abc1234', files: f } });
  const used = async (w: World, user: string) => (await w.api('GET', '/api/me/storage', { as: user })).body.used as number;

  it("DATA_LIMIT_MB counts the widgets' data alone: the board's files neither take its room nor show in its use", async () => {
    world = await createWorld({ routineTickMs: 0, config: { dataLimitBytes: 1 * MB } });
    world.addUser('ann');
    const page = `<!doctype html><p>${'a'.repeat(900_000)}</p>`;
    for (const view of ['draft', 'published']) expect((await put(world, 'ann', view, files(page))).status).toBe(200);
    expect(await used(world, 'ann')).toBe(0);
    // 0.6 MB of data fits in 1 MB, whatever the board's files hold.
    const data = JSON.stringify({ blob: 'x'.repeat(600_000) });
    expect((await world.api('PUT', '/api/data/todo', { token: 'ann', body: data })).status).toBe(200);
    expect(await used(world, 'ann')).toBe(Buffer.byteLength(data) + 100);
  });

  it("UPLOADS_LIMIT_MB counts each view of each account by its own files' sizes, a file linked from others in full, and what an upload replaces not at all", async () => {
    world = await createWorld({ routineTickMs: 0, config: { uploadsLimitBytes: 2 * MB } });
    world.addUser('ann');
    world.addUser('ben');
    const page = `<!doctype html><p>${'a'.repeat(700_000)}</p>`;
    for (const user of ['ann', 'ben']) for (const view of ['draft', 'published']) expect((await put(world, user, view, files(page))).status).toBe(200);
    // The collector shares the page: one file on the disk, linked by four views and the store.
    await world.hub.context.server!.snapshots.collect({ share: true });
    expect(storeEntries(world.dataDir).find((e) => e.size === Buffer.byteLength(page))?.nlink).toBe(5);
    // Each account still counts both of its views in full (the folders as they lie, .snapshot.json with them).
    const viewBytes = (user: string, view: string) => {
      let total = 0;
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) walk(path.join(d, e.name));
          else if (e.isFile()) total += fs.lstatSync(path.join(d, e.name)).size;
        }
      };
      walk(path.join(world!.dataDir, 'users', idFor(user), 'snapshots', view));
      return total;
    };
    for (const user of ['ann', 'ben']) {
      const usage = await world.hub.context.server!.runnerUploads.usage(idFor(user));
      expect(usage.total).toBe(viewBytes(user, 'draft') + viewBytes(user, 'published'));
      expect(usage.total).toBeGreaterThan(2 * Buffer.byteLength(page));
    }
    // A second page as large would take Ann over 2 MB: refused by the uploads' limit, and nothing stored.
    const two = { ...files(page), 'widgets/notes/index.html': `<!doctype html><p>${'b'.repeat(700_000)}</p>` };
    const refused = await put(world, 'ann', 'draft', two);
    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe('workspace_uploads_full');
    expect(fs.readFileSync(path.join(world.dataDir, 'users', idFor('ann'), 'snapshots', 'draft', 'widgets', 'notes', 'index.html'), 'utf8')).toBe('<!doctype html><p>notes</p>');
    // The same files again replace what they replace and are taken; Ben's room is his own.
    expect((await put(world, 'ann', 'draft', files(page))).status).toBe(200);
    expect((await put(world, 'ben', 'draft', files(page))).status).toBe(200);
  });
});

describe('a file is what its name says', () => {
  const page = '<!doctype html><p>a widget that every starter board has</p>';

  it('a file a crash left empty is written again by the next upload of the same file, the cache warm', async () => {
    const dir = await tempDir('snap-empty-');
    const store = new SnapshotStore(dir, { log: () => {} });
    const up = await made(boardFiles({ 'widgets/todo/index.html': page }));
    await store.put(idFor('ann'), 'draft', up);
    await store.collect({ share: true });
    // The view's file and the store's, one file, emptied.
    fs.truncateSync(blobFilePath(blobsOf(dir), blobHash(page)), 0);
    await store.put(idFor('ann'), 'draft', up);
    const loaded = await new SnapshotStore(dir).get(idFor('ann'), 'draft');
    expect(loaded?.damaged).toEqual([]);
    expect(loaded?.html.get('todo')).toBe(page);
    // The collector gives the store the view's checked copy.
    await store.collect({ share: true });
    expect(fs.readFileSync(blobFilePath(blobsOf(dir), blobHash(page)), 'utf8')).toBe(page);
  });

  it('a file changed on disk is found at the next read, left out with a problem and a log line, and the next upload repairs it', async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('ann');
    world.addUser('ben');
    const f = boardFiles({ 'widgets/todo/index.html': page });
    for (const user of ['ann', 'ben']) expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: user, body: { commit: 'abc1234', files: f } })).status).toBe(200);
    // The collector shares the two accounts' copies of the page.
    expect((await world.hub.context.server!.snapshots.collect({ share: true })).shared).toBeGreaterThan(0);
    // One byte flipped, the size the same: the file both views link.
    const blob = blobFilePath(blobsOf(world.dataDir), blobHash(page));
    const bytes = fs.readFileSync(blob);
    bytes[20] = bytes[20]! ^ 1;
    fs.writeFileSync(blob, bytes);
    const dataDir = world.dataDir;
    await world.close();
    world = await createWorld({ routineTickMs: 0, dataDir });
    world.session('ann');
    world.session('ben');
    const board = await world.api('GET', '/api/board', { as: 'ann' });
    expect(board.status).toBe(200);
    expect(Object.keys(board.body.widgets)).toEqual(['notes']);
    expect(board.body.problems).toContainEqual({
      level: 'error',
      file: 'widgets/todo/index.html',
      message: expect.stringMatching(/damaged on the server's disk/),
      messageSaid: { code: 'problem.damaged' },
    });
    expect(world.log).toContainEqual(expect.stringMatching(/^snapshots\.damaged @ann draft: 1 stored file\(s\) .*\(widgets\/todo\/index\.html\)/));
    // A board the hub edits reads what is whole, and does not fail.
    expect(Object.keys(await world.hub.context.server!.snapshots.readFiles(idFor('ann'), 'draft'))).not.toContain('widgets/todo/index.html');
    // Ann's runner uploads again: her own copy was damaged, so the page is written anew; the
    // collector's next run gives the store her checked copy.
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'ann', body: { commit: 'abc1234', files: f } })).status).toBe(200);
    await world.hub.context.server!.snapshots.collect({ share: true });
    expect(world.log).toContainEqual(expect.stringMatching(/^snapshots\.store-repaired /));
    expect(fs.readFileSync(blob, 'utf8')).toBe(page);
    // Ben's view still links the damaged copy until his own next upload, which takes the good one.
    expect((await world.api('GET', '/api/board', { as: 'ben' })).body.problems).toContainEqual(expect.objectContaining({ file: 'widgets/todo/index.html' }));
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'ben', body: { commit: 'abc1234', files: f } })).status).toBe(200);
    await world.close();
    world = await createWorld({ routineTickMs: 0, dataDir });
    for (const user of ['ann', 'ben']) {
      world.session(user);
      expect(Object.keys((await world.api('GET', '/api/board', { as: user })).body.widgets).sort()).toEqual(['notes', 'todo']);
    }
  });

  it('a file missing from a view is left out as well, and the board still loads', async () => {
    const dir = await tempDir('snap-missing-');
    const log: string[] = [];
    const store = new SnapshotStore(dir, { log: (line) => log.push(line) });
    await store.put(idFor('ann'), 'published', await made(boardFiles()));
    fs.unlinkSync(path.join(dir, 'users', idFor('ann'), 'snapshots', 'published', 'widgets', 'notes', 'widget.json'));
    const loaded = await new SnapshotStore(dir, { log: (line) => log.push(line) }).get(idFor('ann'), 'published');
    expect(loaded?.damaged).toEqual(['widgets/notes/widget.json']);
    expect(Object.keys(loaded!.snapshot.widgets)).toEqual(['todo']);
    expect(log).toEqual([expect.stringMatching(new RegExp(`^snapshots\\.damaged @${idFor('ann')} published: 1 stored file`))]);
  });

  it('the check of every file at a read costs a small part of the read (measured)', async () => {
    const dir = await tempDir('snap-measure-');
    const store = new SnapshotStore(dir);
    const page = `<!doctype html><p>${'A page of text with words in it. '.repeat(29_000)}</p>`;
    const files: Record<string, string> = { 'board.json': '{ "version": 1, "title": "Stored" }', 'theme.json': '{ "version": 1 }' };
    for (let i = 0; i < 7; i++) {
      files[`widgets/w${i}/index.html`] = `${page}${i}`;
      files[`widgets/w${i}/widget.json`] = JSON.stringify({ version: 1, title: `W${i}` });
    }
    await store.put(idFor('ann'), 'draft', await made(files));
    const viewDir = path.join(dir, 'users', idFor('ann'), 'snapshots', 'draft');
    const bytes = Object.values(files).reduce((sum, t) => sum + Buffer.byteLength(t), 0);
    const reads: number[] = [];
    const hashes: number[] = [];
    for (let i = 0; i < 5; i++) {
      let t = performance.now();
      expect((await loadSnapshotDir(viewDir))?.damaged).toEqual([]);
      reads.push(performance.now() - t);
      const buffers = await Promise.all(Object.keys(files).map((rel) => fsp.readFile(path.join(viewDir, rel))));
      t = performance.now();
      for (const b of buffers) blobHash(b.toString('utf8'));
      hashes.push(performance.now() - t);
    }
    const best = (xs: number[]) => Math.min(...xs);
    console.log(`[snapshot-store] a stored snapshot of ${(bytes / MB).toFixed(1)} MB: read and checked in ${best(reads).toFixed(1)} ms, of which the hashes ${best(hashes).toFixed(1)} ms`);
    expect(best(hashes)).toBeLessThan(best(reads));
  });
});

describe('the cache is bounded by what it holds, and an eviction never changes an answer', () => {
  it('counts what a snapshot holds, not only its pages, and evicts the least recently used', async () => {
    const dir = await tempDir('snap-bound-');
    const store = new SnapshotStore(dir, { maxCacheBytes: 2 * MB });
    const queries: Record<string, { sql: string; params: string[] }> = {};
    for (let q = 0; q < 20; q++) queries[`q${q}`] = { sql: `select '${'x'.repeat(7_900)}' as v${q}`, params: [] };
    const files: Record<string, string> = { 'board.json': JSON.stringify({ version: 1, title: 'b', pinned: [] }), 'theme.json': JSON.stringify({ version: 1 }) };
    for (let w = 0; w < 10; w++) {
      files[`widgets/w${w}/index.html`] = '<!doctype html><p>w</p>';
      files[`widgets/w${w}/widget.json`] = JSON.stringify({ version: 1, title: `W${w}`, queries });
    }
    const up = await made(files);
    for (let u = 0; u < 5; u++) await store.put(idFor(`user${u}`), 'published', up);
    const held = JSON.stringify((await store.get(idFor('user4'), 'published'))!.snapshot).length;
    const stats = store.stats();
    expect(stats.cachedBytes).toBeGreaterThanOrEqual(held);
    expect(stats.cachedBytes).toBeLessThanOrEqual(2 * MB);
    // user4's published snapshot, and its draft, which it has none of.
    expect(stats.cachedSnapshots).toBe(2);
    expect(store.current(idFor('user4'), 'draft')).toBeNull();
    expect(store.current(idFor('user0'), 'published')).toBeUndefined();
    // Read again from disk when asked.
    expect(Object.keys((await store.get(idFor('user0'), 'published'))!.snapshot.widgets)).toHaveLength(10);
  });

  it('a snapshot held for a write is not evicted, and goes once it is let go', async () => {
    const dir = await tempDir('snap-hold-');
    const store = new SnapshotStore(dir, { maxCacheBytes: 100 * 1024 });
    const big = (label: string) => made(boardFiles({ 'widgets/todo/index.html': `<!doctype html><p>${label}</p><!--${label.repeat(60_000)}-->` }));
    await store.put(idFor('owner'), 'published', await big('o'));
    const release = await store.hold(idFor('owner'), 'published');
    await store.put(idFor('other1'), 'published', await big('a'));
    expect(store.current(idFor('owner'), 'published')).toBeTruthy();
    release();
    await store.put(idFor('other2'), 'published', await big('b'));
    expect(store.current(idFor('owner'), 'published')).toBeUndefined();
    // Holding one that fell out reads it again from disk.
    const again = await store.hold(idFor('owner'), 'published');
    expect(store.current(idFor('owner'), 'published')?.html.get('todo')).toMatch(/^<!doctype html><p>o<\/p>/);
    again();
  });

  /** A body that arrives only when `go` resolves, as a slow client sends one. */
  function slowBody(text: string, go: Promise<void>): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream({
      async start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        await go;
        controller.enqueue(bytes.slice(1));
        controller.close();
      },
    });
  }

  it("a push and an editor's write whose bodies arrive while other accounts' snapshots evict the owner's are written", async () => {
    world = await createWorld({ routineTickMs: 0, config: { snapshotCacheBytes: 64 * 1024 } });
    for (const user of ['ann', 'ben', 'cat', 'dan']) world.addUser(user);
    for (const view of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'ann', body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
    expect((await world.api('PUT', '/api/shares/todo', { as: 'ann', body: { lists: [], instance: 'edit' } })).status).toBe(200);
    const pushUrl = (await world.api('POST', '/api/widgets/todo/push-address', { as: 'ann' })).body.url as string;
    const evict = async () => {
      for (const [i, user] of ['cat', 'dan'].entries()) {
        const big = boardFiles({ 'widgets/todo/index.html': `<!doctype html><p>${user}</p><!--${randomBytes(40_000).toString('hex')}${i}-->` });
        expect((await world!.api('PUT', '/api/workspace/snapshot/published', { token: user, body: { commit: 'abc1234', files: big } })).status).toBe(200);
      }
      expect(world!.hub.context.server!.snapshots.current(idFor('ann'), 'published')).toBeUndefined();
    };
    const headers = { 'content-type': 'application/json' };

    let go!: () => void;
    let gate = new Promise<void>((resolve) => (go = resolve));
    const pushed = world.request('POST', new URL(pushUrl).pathname, { raw: slowBody('{"items":["pushed"]}', gate), headers, noOrigin: true });
    await new Promise((r) => setTimeout(r, 50));
    await evict();
    go();
    expect((await pushed).status).toBe(204);

    gate = new Promise<void>((resolve) => (go = resolve));
    const edited = world.request('PUT', '/api/shared/ann/todo/data', { as: 'ben', raw: slowBody('{"items":["edited"]}', gate), headers });
    await new Promise((r) => setTimeout(r, 50));
    await evict();
    go();
    const answer = await edited;
    expect(answer.status, await answer.clone().text()).toBe(200);
    expect(JSON.parse((await world.hub.context.store.get(idFor('ann'), 'todo'))!.json)).toEqual({ items: ['edited'] });
  });
});

describe('view folders without a record of their files, and the reading of a view as a plain folder', () => {
  it('a folder without a record that reads is not read in its place: served without its files, named in the log and on the board, left as it is until its next upload', async () => {
    const record = (meta: Record<string, unknown>) => JSON.stringify({ commit: 'deadbeef', uploadedAt: '2026-01-01T00:00:00.000Z', problems: [], ...meta });
    const kinds: [string, string | null, string][] = [
      ['no record at all', null, 'there is no .snapshot.json'],
      ['a record without the files', record({}), ".snapshot.json has no record of the view's files"],
      ['a record whose files are a list', record({ files: ['board.json'] }), ".snapshot.json has a record of the view's files that cannot be read"],
      ['a record whose hash is no SHA-256', record({ files: { 'board.json': { sha256: 'abc', bytes: 10 } } }), ".snapshot.json has a record of the view's files that cannot be read"],
      ['a record that is not JSON', '{"commit": "deadbeef", "files": {', '.snapshot.json is not JSON'],
    ];
    for (const [what, text, found] of kinds) {
      const dir = await tempDir('snap-unrecorded-');
      const view = path.join(dir, 'users', idFor('ann'), 'snapshots', 'draft');
      fs.mkdirSync(path.join(view, 'widgets', 'todo'), { recursive: true });
      fs.writeFileSync(path.join(view, 'board.json'), JSON.stringify({ version: 1, title: 'Unrecorded', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 4 }] }));
      fs.writeFileSync(path.join(view, 'theme.json'), JSON.stringify({ version: 1 }));
      fs.writeFileSync(path.join(view, 'widgets', 'todo', 'widget.json'), JSON.stringify({ version: 1, title: 'Unrecorded Todo' }));
      fs.writeFileSync(path.join(view, 'widgets', 'todo', 'index.html'), '<!doctype html><p>unrecorded</p>');
      if (text !== null) fs.writeFileSync(path.join(view, '.snapshot.json'), text);
      const before = Object.fromEntries(fs.readdirSync(view, { recursive: true, encoding: 'utf8' }).sort().map((rel) => [rel, fs.statSync(path.join(view, rel)).isFile() ? fs.readFileSync(path.join(view, rel), 'utf8') : null]));
      const log: string[] = [];
      const store = new SnapshotStore(dir, { log: (line) => log.push(line) });
      const loaded = await store.get(idFor('ann'), 'draft');
      expect(loaded?.snapshot.board, what).toMatchObject({ pinned: [] });
      expect(loaded?.snapshot.widgets, what).toEqual({});
      expect(loaded?.snapshot.problems.map((p) => ({ level: p.level, file: p.file, said: p.messageSaid?.code })), what).toEqual([{ level: 'error', file: '.snapshot.json', said: 'problem.damaged' }]);
      expect(loaded?.damaged, what).toEqual(['.snapshot.json']);
      const line = `snapshots.damaged @${idFor('ann')} draft: ${found}; the folder is not read, and the view is served without its files until the next upload`;
      expect(log, what).toEqual([line]);
      // Each read from disk names it again.
      expect(await store.readChecked(idFor('ann'), 'draft'), what).toEqual({ files: {}, damaged: [{ path: '.snapshot.json', sha256: null }] });
      expect(log, what).toEqual([line, line]);
      await store.collect({ share: true });
      const after = Object.fromEntries(fs.readdirSync(view, { recursive: true, encoding: 'utf8' }).sort().map((rel) => [rel, fs.statSync(path.join(view, rel)).isFile() ? fs.readFileSync(path.join(view, rel), 'utf8') : null]));
      expect(after, what).toEqual(before);
      // The next upload of the view records it.
      await store.put(idFor('ann'), 'draft', await made(boardFiles()));
      const again = new SnapshotStore(dir, { log: (line) => log.push(line) });
      expect((await again.get(idFor('ann'), 'draft'))?.damaged, what).toEqual([]);
      expect(log, what).toHaveLength(2);
    }
  });

  it('what this hub writes reads as a plain folder, with the fields of .snapshot.json a plain reader knows', async () => {
    const dir = await tempDir('snap-back-');
    const store = new SnapshotStore(dir);
    await store.put(idFor('ann'), 'published', await made(boardFiles(), '9f2c1e7'));
    // A plain reader reads a view as loadWorkspace reads a folder, and commit, uploadedAt and problems
    // of .snapshot.json; it ignores what else that file holds.
    const view = store.dir(idFor('ann'), 'published');
    const snapshot = await loadWorkspace(view);
    expect(snapshot.board.title).toBe('Snapshot board');
    expect(Object.keys(snapshot.widgets).sort()).toEqual(['notes', 'todo']);
    expect(snapshot.problems).toEqual([]);
    const meta = JSON.parse(fs.readFileSync(path.join(view, '.snapshot.json'), 'utf8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ commit: '9f2c1e7', problems: [] });
    expect(typeof meta.uploadedAt).toBe('string');
    // And this hub, started again, finds it as it left it.
    const hub = createHub(serverConfig(dir));
    try {
      expect((await hub.context.server!.snapshots.get(idFor('ann'), 'published'))?.commit).toBe('9f2c1e7');
    } finally {
      await hub.close();
    }
  });
});

describe('what one account can learn of another\'s files', () => {
  it('an upload of files new to the account does nothing to the store: the same calls whether or not another account has them', async () => {
    const dir = await tempDir('snap-same-work-');
    const store = new SnapshotStore(dir, { log: () => {} });
    const secret = `<!doctype html><p>${randomBytes(200_000).toString('base64')}</p>`;
    await store.put(idFor('victim'), 'draft', await made(boardFiles({ 'widgets/todo/index.html': secret })));
    await store.collect({ share: true });
    expect(fs.existsSync(blobFilePath(blobsOf(dir), blobHash(secret)))).toBe(true);
    const measure = async (prober: string, page: string) => {
      const calls: Record<string, number> = {};
      const store: string[] = [];
      for (const name of ['writeFile', 'readFile', 'link', 'rename', 'unlink', 'lstat', 'stat', 'open', 'rm', 'mkdir', 'readdir'] as const) {
        const real = (fsp[name] as (...a: unknown[]) => Promise<unknown>).bind(fsp);
        vi.spyOn(fsp, name).mockImplementation((async (...args: unknown[]) => {
          calls[name] = (calls[name] ?? 0) + 1;
          for (const arg of args.slice(0, 2)) if (typeof arg === 'string' && arg.includes(path.join('snapshots', 'blobs'))) store.push(`${name} ${arg}`);
          return real(...args);
        }) as never);
      }
      await new SnapshotStore(dir, { log: () => {} }).put(idFor(prober), 'draft', await made(boardFiles({ 'widgets/todo/index.html': page })));
      vi.restoreAllMocks();
      return { calls, store };
    };
    // Two accounts in the same state: one uploads the victim's page, the other a page nobody has.
    const held = await measure('prober1', secret);
    const fresh = await measure('prober2', secret.replace('<p>', '<p>x'));
    expect(held.store).toEqual([]);
    expect(fresh.store).toEqual([]);
    expect(held.calls).toEqual(fresh.calls);
  });
});

describe('an edit of a board on the hub, with views kept by their content', () => {
  const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
  async function hubBoard(): Promise<World> {
    const w = await createWorld({ routineTickMs: 0 });
    w.addUser('alice');
    w.hub.context.server!.accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(w.hub.context, idFor('alice'), 'en');
    // A new board has no tile: the person takes the gallery's to-do list.
    const version = (await w.api('GET', '/api/library/st_todo?lang=en', { as: 'alice' })).body.version;
    expect((await w.api('POST', '/api/library/st_todo/take?lang=en', { as: 'alice', body: { version } })).status).toBe(202);
    return w;
  }
  const viewFile = (w: World, view: string, rel: string) => path.join(w.dataDir, 'users', idFor('alice'), 'snapshots', view, ...rel.split('/'));
  /** Damage written into the file itself, as a power cut or a bad disk would leave it: every view that links it has it. */
  const damage = (w: World, rel: string, text: string) => fs.writeFileSync(viewFile(w, 'published', rel), text);
  async function restart(w: World): Promise<World> {
    const dataDir = w.dataDir;
    await w.close();
    const again = await createWorld({ routineTickMs: 0, dataDir });
    again.session('alice');
    return again;
  }

  it('patch writes a new folder with its record, links what did not change, and never writes into a view\'s file', async () => {
    world = await hubBoard();
    const before = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published');
    const page = viewFile(world, 'published', 'widgets/todo/index.html');
    const inode = fs.statSync(page).ino;
    const folder = fs.statSync(path.dirname(path.dirname(path.dirname(page)))).ino;
    // Another name of the page, as a sharing gives it: an edit must not change what it holds.
    const other = path.join(world.dataDir, 'other-name');
    fs.linkSync(page, other);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    expect(fs.statSync(page).ino).toBe(inode);
    expect(fs.readFileSync(other, 'utf8')).toBe(before['widgets/todo/index.html']);
    // A new folder, swapped in whole, whose record names the new theme.
    expect(fs.statSync(path.dirname(path.dirname(path.dirname(page)))).ino).not.toBe(folder);
    const meta = JSON.parse(fs.readFileSync(viewFile(world, 'published', '.snapshot.json'), 'utf8')) as { files: Record<string, { sha256: string }> };
    expect(meta.files['theme.json']!.sha256).toBe(blobHash(fs.readFileSync(viewFile(world, 'published', 'theme.json'), 'utf8')));
    expect(fs.existsSync(viewFile(world, 'published', '.unshared'))).toBe(true);
    // Checked at a read like any other, and its digest is that of the files as stored.
    const digest = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
    world = await restart(world);
    const loaded = await world.hub.context.server!.snapshots.get(idFor('alice'), 'published');
    expect(loaded?.damaged).toEqual([]);
    expect((await world.api('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo.revision).toBe(digest.widgets.todo.revision);
  });

  it('a file damaged on disk comes back from the board\'s history at its next edit, board.json too, and is not lost', async () => {
    world = await hubBoard();
    const original = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published');
    damage(world, 'widgets/todo/index.html', '\0'.repeat(10));
    damage(world, 'board.json', '');
    world = await restart(world);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    for (const view of ['published', 'draft'] as const) {
      const files = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), view);
      expect(files['widgets/todo/index.html']).toBe(original['widgets/todo/index.html']);
      expect(files['board.json']).toBe(original['board.json']);
      expect(JSON.parse(files['theme.json']!).accent).toBe('#2f9e44');
    }
    world = await restart(world);
    const board = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    expect(Object.keys(board.widgets)).toContain('todo');
    expect(board.problems.filter((p: { messageSaid?: { code: string } }) => p.messageSaid?.code === 'problem.damaged')).toEqual([]);
  });

  it('with no copy anywhere, an edit that would lose the file is refused with what to do, and one that removes its tile is taken', async () => {
    world = await hubBoard();
    const original = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published');
    damage(world, 'widgets/todo/index.html', '\0'.repeat(10));
    // The history's copy is gone too, and the store has none (nothing was shared).
    fs.rmSync(path.join(world.dataDir, 'users', idFor('alice'), 'hub-history', 'blobs', blobHash(original['widgets/todo/index.html']!)));
    expect(fs.existsSync(path.join(world.dataDir, 'snapshots', 'blobs'))).toBe(false);
    world = await restart(world);
    const refused = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('board_damaged');
    expect(refused.body.error.message).toMatch(/widgets\/todo\/index\.html.*not saved.*History, or remove those tiles/);
    // Nothing changed: the theme is as it was, the damaged file still where it was.
    expect(JSON.parse((await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published'))['theme.json']!).accent).not.toBe('#2f9e44');
    expect(fs.readFileSync(viewFile(world, 'published', 'widgets/todo/index.html'), 'utf8')).toBe('\0'.repeat(10));
    // Removing that tile loses nothing that is not meant to go.
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    expect(fs.existsSync(viewFile(world, 'published', 'widgets/todo'))).toBe(false);
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
  });

  it('a damaged board.json with no copy anywhere is never replaced by an empty board', async () => {
    world = await hubBoard();
    const original = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published');
    damage(world, 'board.json', '');
    fs.rmSync(path.join(world.dataDir, 'users', idFor('alice'), 'hub-history', 'blobs', blobHash(original['board.json']!)));
    world = await restart(world);
    const refused = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/board\.json/);
    expect(fs.readFileSync(viewFile(world, 'published', 'board.json'), 'utf8')).toBe('');
  });

  it('a view without a record of its files is never replaced by an edit, only by a restore from the history', async () => {
    world = await hubBoard();
    const original = await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published');
    for (const view of ['published', 'draft']) fs.rmSync(viewFile(world, view, '.snapshot.json'));
    world = await restart(world);
    const board = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets).toEqual({});
    expect(board.problems).toContainEqual(expect.objectContaining({ file: '.snapshot.json', messageSaid: { code: 'problem.damaged' } }));
    const refused = await world.api('PUT', '/api/theme', { as: 'alice', body: THEME });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('board_damaged');
    expect(refused.body.error.message).toMatch(/\.snapshot\.json/);
    // The folder is as it was.
    expect(fs.readFileSync(viewFile(world, 'published', 'widgets/todo/index.html'), 'utf8')).toBe(original['widgets/todo/index.html']);
    expect(fs.existsSync(viewFile(world, 'published', '.snapshot.json'))).toBe(false);
    // Going back to a state of the history writes both views again, with their records.
    const commits = (await world.api('GET', '/api/history', { as: 'alice' })).body.commits as { sha: string }[];
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: commits[0]!.sha } })).status).toBe(202);
    expect(await readSnapshotFiles(world.hub.context.server!.snapshots, idFor('alice'), 'published')).toEqual(original);
    expect(fs.existsSync(viewFile(world, 'published', '.snapshot.json'))).toBe(true);
  });

  it('a board on the hub is counted as views on disk are: files and record, links in full, the mark as nothing', async () => {
    world = await hubBoard();
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    const server = world.hub.context.server!;
    const onDisk = await server.runnerUploads.usage(idFor('alice'));
    for (const view of ['published', 'draft'] as const) {
      const files = await readSnapshotFiles(server.snapshots, idFor('alice'), view);
      const kept = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) + (await server.snapshots.recordBytes(idFor('alice'), view));
      expect(onDisk.of({ kind: 'snapshot', view })).toBe(kept);
    }
    // The two views link one file each: both count it.
    expect(fs.statSync(viewFile(world, 'published', 'widgets/todo/index.html')).ino).toBe(fs.statSync(viewFile(world, 'draft', 'widgets/todo/index.html')).ino);
  });

  it("a put's beforeSwap runs once the new folder is on the disk and before it is seen, and never when writing fails", async () => {
    const dir = await tempDir('snap-before-');
    const store = new SnapshotStore(dir, { log: () => {} });
    await store.put(idFor('ann'), 'published', await made(boardFiles()));
    const page = (view: BoardView) => fs.readFileSync(path.join(store.dir(idFor('ann'), view), 'widgets', 'todo', 'index.html'), 'utf8');
    const next = await made(boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo v2</p>' }));
    const seen: string[] = [];
    await store.patch(idFor('ann'), 'published', next, { write: ['widgets/todo/index.html'], remove: [] }, {
      beforeSwap: () => {
        // The old state is what is seen, on disk and in memory; the new folder is written.
        seen.push(page('published'), store.current(idFor('ann'), 'published')!.html.get('todo')!);
        const incoming = fs.readdirSync(path.dirname(store.dir(idFor('ann'), 'published'))).filter((n) => n.startsWith('.incoming-published-'));
        seen.push(String(incoming.length));
      },
    });
    expect(seen).toEqual(['<!doctype html><p>todo v1</p>', '<!doctype html><p>todo v1</p>', '1']);
    expect(page('published')).toBe('<!doctype html><p>todo v2</p>');
    // A write that fails (the disk fills) calls nothing.
    const realWrite = fsp.writeFile.bind(fsp);
    vi.spyOn(fsp, 'writeFile').mockImplementation(async (...args: Parameters<typeof fsp.writeFile>) => {
      if (String(args[0]).endsWith('index.html')) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return realWrite(...args);
    });
    let called = false;
    const third = await made(boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo v3</p>' }));
    await expect(store.patch(idFor('ann'), 'published', third, { write: ['widgets/todo/index.html'], remove: [] }, { beforeSwap: () => (called = true) })).rejects.toThrow(/no space/);
    vi.restoreAllMocks();
    expect(called).toBe(false);
    expect(page('published')).toBe('<!doctype html><p>todo v2</p>');
  });

  it('an upload is counted with its record, as the view on disk is', async () => {
    const dir = await tempDir('snap-count-');
    const store = new SnapshotStore(dir);
    const up = await made(boardFiles());
    await store.put(idFor('ann'), 'draft', up);
    let onDisk = 0;
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name));
        else onDisk += fs.lstatSync(path.join(d, e.name)).size;
      }
    };
    walk(store.dir(idFor('ann'), 'draft'));
    expect(storedBytes(up)).toBe(onDisk);
  });
});

