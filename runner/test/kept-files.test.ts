// `bin/board file keep` as the runner carries it out (runner/src/kept-files.ts with
// runner/exec/board-keep), without users:
// the reading half then runs as the runner itself, so what is shown here is what the program does on
// its own (no link followed at any part of the path, nothing but a regular file opened, nothing that
// blocks, the size by bytes, nothing hashed at a look, the bytes counted on both sides, a copy without
// progress ended, the ledger under one lock, a widget's own folder). That the reading half runs as
// the caller's own user, undumpable, and that /files/kept is a mount nobody in the container can move,
// is shown with real users in containers.test.ts.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { plainSpawn } from '../src/exec.ts';
import { KEEP_MAX_BYTES, KEEP_SCRIPT, KeptFiles } from '../src/kept-files.ts';
import { cleanupTmp, memoryLogger, tmpDir } from './helpers.ts';

afterEach(() => {
  // The folder of kept originals is read-only by design: made writable again to be removed.
  for (const dir of made.splice(0)) spawnSync('chmod', ['-R', 'u+w', dir]);
  cleanupTmp();
});
const made: string[] = [];

/** A workspace as the runner sees it: /files, /workspace, and a folder of the runner's own with its token (mode 700, 600). */
function world(opts: { left?: number; keepTimeMs?: number; stallMs?: number; endGraceMs?: number; readCommand?: string; mounted?: boolean } = {}) {
  const root = tmpDir('kept-');
  made.push(root);
  const filesDir = path.join(root, 'files');
  const workspaceDir = path.join(root, 'workspace');
  const runnerHome = path.join(root, 'home-runner-board');
  for (const d of [filesDir, workspaceDir, path.join(workspaceDir, 'memory')]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(runnerHome, { mode: 0o700 });
  const token = 'ws_THE-WORKSPACE-TOKEN-only-runner-may-read';
  fs.writeFileSync(path.join(runnerHome, 'workspace-token'), token, { mode: 0o600 });
  const log = memoryLogger();
  const added: number[] = [];
  const kept = new KeptFiles({
    filesDir,
    workspaceDir,
    python: process.env.BOARD_PYTHON ?? 'python3',
    spawner: () => plainSpawn,
    readCommand: opts.readCommand ?? KEEP_SCRIPT,
    allowance: { left: () => opts.left ?? 8 * 1024 ** 3, added: (n) => added.push(n), touch: () => {}, refusal: () => null },
    log,
    ...(opts.mounted ? { mounted: true } : {}),
    ...(opts.keepTimeMs ? { keepTimeMs: opts.keepTimeMs } : {}),
    ...(opts.stallMs ? { stallMs: opts.stallMs } : {}),
    ...(opts.endGraceMs ? { endGraceMs: opts.endGraceMs } : {}),
  });
  const keep = (p: string, name?: string, signal = new AbortController().signal, widget = 'watch') => kept.keep('script', widget, p, name, signal);
  return { root, filesDir, workspaceDir, runnerHome, token, kept, keep, log, added, keptDir: path.join(filesDir, 'kept') };
}

const sha = (text: string) => spawnSync('python3', ['-c', 'import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())', text], { encoding: 'utf8' }).stdout.trim();
const ledger = (keptDir: string) => fs.readFileSync(path.join(keptDir, '.kept.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/** A stand-in reader (as the caller's service would start it): `script` is Python, run with board-keep's arguments. */
function reader(dir: string, script: string): string {
  const file = path.join(dir, 'reader.py');
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

describe('keeping an original', () => {
  it('keeps a regular file as a new file of its own in its widget\'s folder, read-only, with its checksum in a ledger beside it, and never replaces one', async () => {
    const w = world();
    fs.mkdirSync(path.join(w.filesDir, 'watch'));
    fs.writeFileSync(path.join(w.filesDir, 'watch', 'run.fit'), 'original bytes');
    const r = await w.keep(path.join(w.filesDir, 'watch', 'run.fit'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, file: { widget: 'watch', name: 'run.fit', path: path.join(w.keptDir, 'watch', 'run.fit'), bytes: 14, sha256: sha('original bytes') } });
    const st = fs.statSync(path.join(w.keptDir, 'watch', 'run.fit'));
    expect(st.mode & 0o777).toBe(0o444);
    expect(st.ino).not.toBe(fs.statSync(path.join(w.filesDir, 'watch', 'run.fit')).ino);
    expect(fs.statSync(path.join(w.keptDir, 'watch')).mode & 0o777).toBe(0o755);
    expect(ledger(w.keptDir)).toEqual([{ op: 'keep', widget: 'watch', name: 'run.fit', bytes: 14, sha256: sha('original bytes'), keptAt: expect.any(String) }]);
    expect(w.added).toEqual([14]);
    // The same name again: refused, never replaced; under another name: kept.
    fs.writeFileSync(path.join(w.filesDir, 'watch', 'run.fit'), 'changed bytes');
    expect((await w.keep(path.join(w.filesDir, 'watch', 'run.fit'))).body).toMatchObject({ error: { code: 'already_kept' } });
    expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'run.fit'), 'utf8')).toBe('original bytes');
    expect((await w.keep(path.join(w.filesDir, 'watch', 'run.fit'), 'run-2.fit')).status).toBe(200);
    // From the repository too, but never from .git or memory/, nor from /files/kept itself.
    fs.writeFileSync(path.join(w.workspaceDir, 'export.csv'), 'a,b');
    fs.writeFileSync(path.join(w.workspaceDir, 'memory', 'notes.md'), 'n');
    expect((await w.keep(path.join(w.workspaceDir, 'export.csv'))).status).toBe(200);
    expect((await w.keep(path.join(w.workspaceDir, 'memory', 'notes.md'))).body).toMatchObject({ error: { code: 'path_not_allowed' } });
    expect((await w.keep(path.join(w.keptDir, 'watch', 'run.fit'), 'again.fit')).body).toMatchObject({ error: { code: 'already_kept' } });
    // Nothing outside the file space and the repository; no .. and no relative path.
    expect((await w.keep(path.join(w.runnerHome, 'workspace-token'))).body).toMatchObject({ error: { code: 'path_not_allowed' } });
    expect((await w.keep(`${w.filesDir}/watch/../../home-runner-board/workspace-token`)).body).toMatchObject({ error: { code: 'invalid_path' } });
    expect((await w.keep('watch/run.fit')).body).toMatchObject({ error: { code: 'invalid_path' } });
    expect((await w.keep(path.join(w.filesDir, 'watch', 'run.fit'), '.hidden')).body).toMatchObject({ error: { code: 'invalid_name' } });
  });

  it('a widget\'s names are its own: another widget\'s script keeps the same name in its own folder, and takes none of the first one\'s', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'a.fit'), 'of the watch');
    fs.writeFileSync(path.join(w.filesDir, 'b.fit'), 'of another widget');
    expect((await w.keep(path.join(w.filesDir, 'a.fit'), 'run.fit')).status).toBe(200);
    expect((await w.keep(path.join(w.filesDir, 'b.fit'), 'run.fit', undefined, 'squatter')).status).toBe(200);
    expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'run.fit'), 'utf8')).toBe('of the watch');
    expect(fs.readFileSync(path.join(w.keptDir, 'squatter', 'run.fit'), 'utf8')).toBe('of another widget');
    const page = await w.kept.list(0, 50);
    expect((page.files as Array<{ widget: string; name: string }>).map((f) => `${f.widget}/${f.name}`)).toEqual(['squatter/run.fit', 'watch/run.fit']);
    expect(await w.kept.remove(['squatter/run.fit'])).toEqual({ removed: ['squatter/run.fit'], failed: [] });
    expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'run.fit'), 'utf8')).toBe('of the watch');
    expect((await w.keep(path.join(w.filesDir, 'a.fit'), 'x.fit', undefined, 'Not-a-widget')).body).toMatchObject({ error: { code: 'invalid' } });
  });

  it('follows no link at any part of the path: a link to the runner\'s folder, in the middle or at the end, is refused', async () => {
    const w = world();
    fs.symlinkSync(w.runnerHome, path.join(w.filesDir, 'd'));
    fs.symlinkSync(path.join(w.runnerHome, 'workspace-token'), path.join(w.filesDir, 'token.fit'));
    expect((await w.keep(path.join(w.filesDir, 'd', 'workspace-token'))).body).toMatchObject({ error: { code: 'symlink_refused' } });
    expect((await w.keep(path.join(w.filesDir, 'token.fit'))).body).toMatchObject({ error: { code: 'symlink_refused' } });
    expect(fs.existsSync(path.join(w.keptDir, 'watch', 'workspace-token'))).toBe(false);
  });

  it('a folder swapped for a link while the runner works never brings it the token: a loop of renames in another process, 60 tries', async () => {
    const w = world();
    fs.mkdirSync(path.join(w.filesDir, 'real'));
    fs.writeFileSync(path.join(w.filesDir, 'real', 'workspace-token'), 'decoy');
    fs.symlinkSync(w.runnerHome, path.join(w.filesDir, 'link'));
    const swapper = spawn('python3', ['-I', '-c', `
import os, sys, time
os.chdir(sys.argv[1])
end = time.time() + 120
while time.time() < end:
    try:
        os.rename('real', 'd'); os.rename('d', 'real')
        os.rename('link', 'd'); os.rename('d', 'link')
    except OSError:
        pass
`, w.filesDir], { stdio: 'ignore' });
    try {
      let kept = 0;
      for (let i = 0; i < 60; i++) {
        const r = await w.keep(path.join(w.filesDir, 'd', 'workspace-token'), `try-${i}`);
        if (r.status === 200) kept += 1;
      }
      const dir = path.join(w.keptDir, 'watch');
      const contents = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('try-')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')) : [];
      expect(contents.length).toBe(kept);
      expect(contents.filter((c) => c !== 'decoy')).toEqual([]);
      expect(contents.join('')).not.toContain(w.token);
    } finally {
      const exited = new Promise((r) => swapper.once('exit', r));
      swapper.kill('SIGKILL');
      await exited;
    }
  }, 150_000);

  it('a named pipe, a folder or a socket is refused at once, and the runner\'s thread goes on meanwhile', async () => {
    const w = world();
    expect(spawnSync('mkfifo', [path.join(w.filesDir, 'pipe.fit')]).status).toBe(0);
    fs.mkdirSync(path.join(w.filesDir, 'folder.fit'));
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 10);
    try {
      const started = Date.now();
      const r = await w.keep(path.join(w.filesDir, 'pipe.fit'));
      expect(r.body).toMatchObject({ error: { code: 'not_a_file' } });
      expect(Date.now() - started).toBeLessThan(5000);
      expect((await w.keep(path.join(w.filesDir, 'folder.fit'))).body).toMatchObject({ error: { code: 'not_a_file' } });
      expect(ticks).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  });

  it('a file\'s real size counts, not its blocks: a sparse file beyond what is left, or beyond 500 MB, is refused before anything is written', async () => {
    const w = world({ left: 64 * 1024 * 1024 });
    const big = path.join(w.filesDir, 'sparse.bin');
    const fd = fs.openSync(big, 'w');
    fs.ftruncateSync(fd, 512 * 1024 * 1024);
    fs.closeSync(fd);
    expect(fs.statSync(big).blocks * 512).toBeLessThan(1024 * 1024);
    const r = await w.keep(big);
    expect(r.status).toBe(413);
    expect(r.body).toMatchObject({ error: { code: 'too_large', message: expect.stringContaining(String(64 * 1024 * 1024)) } });
    expect(fs.readdirSync(path.join(w.keptDir, '.incoming'))).toEqual([]);
    const roomy = world();
    const bigger = path.join(roomy.filesDir, 'sparse.bin');
    const fd2 = fs.openSync(bigger, 'w');
    fs.ftruncateSync(fd2, KEEP_MAX_BYTES + 1);
    fs.closeSync(fd2);
    expect((await roomy.keep(bigger)).body).toMatchObject({ error: { code: 'too_large' } });
    expect(roomy.added).toEqual([]);
  });

  it('what is kept is what the reader read: bytes the reader did not send are not kept', async () => {
    const root = tmpDir('kept-reader-');
    made.push(root);
    // A reader that sends the file and then more, as a script holding its pipe could, but says what it read.
    const liar = reader(root, `import json, os, sys
req = json.loads(sys.argv[-1])
data = open(req['path'], 'rb').read()
os.write(1, data + b'INJECTED-BY-THE-SCRIPT')
sys.stderr.write(json.dumps({'ok': True, 'bytes': len(data)}) + '\\n')
`);
    const w = world({ readCommand: liar });
    fs.writeFileSync(path.join(w.filesDir, 'src.bin'), 'the file');
    const r = await w.keep(path.join(w.filesDir, 'src.bin'));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: { code: 'changed', message: expect.stringContaining('something else wrote into the copy') } });
    expect(fs.existsSync(path.join(w.keptDir, 'watch', 'src.bin'))).toBe(false);
    expect(fs.readdirSync(path.join(w.keptDir, '.incoming'))).toEqual([]);
    // As many bytes as the file had, but not the file's: the SHA-256 the reader says differs.
    const swapped = reader(root, `import hashlib, json, os, sys
req = json.loads(sys.argv[-1])
data = open(req['path'], 'rb').read()
os.write(1, b'X' * len(data))
sys.stderr.write(json.dumps({'ok': True, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}) + '\\n')
`);
    const same = world({ readCommand: swapped });
    fs.writeFileSync(path.join(same.filesDir, 'src.bin'), 'the file');
    expect((await same.keep(path.join(same.filesDir, 'src.bin'))).body).toMatchObject({ error: { code: 'changed', message: expect.stringContaining('another SHA-256') } });
    // A second line beside the reader's (as a process that wrote to its error output would add) is not the reader's.
    const twice = reader(root, `import hashlib, json, os, sys
req = json.loads(sys.argv[-1])
data = open(req['path'], 'rb').read()
os.write(1, data)
line = json.dumps({'ok': True, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}) + '\\n'
sys.stderr.write(line + line)
`);
    const two = world({ readCommand: twice });
    fs.writeFileSync(path.join(two.filesDir, 'src.bin'), 'the file');
    expect((await two.keep(path.join(two.filesDir, 'src.bin'))).body).toMatchObject({ error: { code: 'changed', message: expect.stringContaining('more than once') } });
    expect(two.added).toEqual([]);
  });

  it('a copy that makes no progress (a reader stopped, a pipe held open) holds the one keeping only a short while', async () => {
    const root = tmpDir('kept-reader-');
    made.push(root);
    const stalls = reader(root, `import os, sys, time
os.write(1, b'a few bytes')
time.sleep(60)
`);
    const w = world({ readCommand: stalls, stallMs: 1500 });
    fs.writeFileSync(path.join(w.filesDir, 'src.bin'), 'the file');
    const started = Date.now();
    const r = await w.keep(path.join(w.filesDir, 'src.bin'));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.body).toMatchObject({ error: { code: 'timeout', message: expect.stringContaining('no progress') } });
    // The next keeping goes at once.
    const fine = world();
    fs.writeFileSync(path.join(fine.filesDir, 'ok.fit'), 'x');
    expect((await fine.keep(path.join(fine.filesDir, 'ok.fit'))).status).toBe(200);
  }, 30_000);

  it('a process that got hold of the reader\'s pipes holds nothing once the reader has ended, even while it keeps sending: the reader\'s end is its process\'s', async () => {
    const root = tmpDir('kept-reader-');
    made.push(root);
    // The reader sends the file and ends well; a process beside it (as one of the caller's that opened the
    // pipes in time) keeps both of them open and a byte coming every 300 ms, faster than the limit without progress.
    const holder = reader(root, `import json, os, sys, time
req = json.loads(sys.argv[-1])
data = open(req['path'], 'rb').read()
if os.fork() == 0:
    os.setsid()
    end = time.monotonic() + 60
    while time.monotonic() < end:
        time.sleep(0.3)
        try:
            os.write(1, b'x')
        except OSError:
            break
    os._exit(0)
os.write(1, data)
sys.stderr.write(json.dumps({'ok': True, 'bytes': len(data)}) + '\\n')
sys.stderr.flush()
`);
    const w = world({ readCommand: holder, stallMs: 2000, endGraceMs: 1500 });
    fs.writeFileSync(path.join(w.filesDir, 'src.bin'), 'the file');
    const started = Date.now();
    const r = await w.keep(path.join(w.filesDir, 'src.bin'));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.body).toMatchObject({ error: { code: 'changed', message: expect.stringContaining('something else held the copy open') } });
    expect(fs.existsSync(path.join(w.keptDir, 'watch', 'src.bin'))).toBe(false);
    expect(w.added).toEqual([]);
    // The one keeping is free again at once.
    fs.writeFileSync(path.join(w.filesDir, 'ok.fit'), 'x');
    const plain = new KeptFiles({ filesDir: w.filesDir, workspaceDir: w.workspaceDir, python: process.env.BOARD_PYTHON ?? 'python3', spawner: () => plainSpawn, readCommand: KEEP_SCRIPT, allowance: null, log: memoryLogger() });
    expect((await plain.keep('script', 'watch', path.join(w.filesDir, 'ok.fit'), undefined, new AbortController().signal)).status).toBe(200);
  }, 30_000);

  it('the allowance counts a kept file once: the walk of the file space takes it in its widget\'s folder, and a second name of it (as while it is linked into place) not again', async () => {
    const du = (dir: string) => Number(JSON.parse(spawnSync('python3', ['-I', path.join(path.dirname(KEEP_SCRIPT), 'board_exec.py'), 'du', dir], { encoding: 'utf8' }).stdout).bytes);
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'big.bin'), Buffer.alloc(1024 * 1024, 7));
    const before = du(w.filesDir);
    expect((await w.keep(path.join(w.filesDir, 'big.bin'))).status).toBe(200);
    expect(w.added).toEqual([1024 * 1024]);
    const after = du(w.filesDir);
    expect(after - before).toBeGreaterThanOrEqual(1024 * 1024);
    expect(after - before).toBeLessThan(1.5 * 1024 * 1024);
    fs.linkSync(path.join(w.keptDir, 'watch', 'big.bin'), path.join(w.keptDir, '.incoming', 'second-name'));
    expect(du(w.filesDir)).toBe(after);
  });

  it('one keeping at a time, a time limit, and a caller that goes away ends its copy, leaving nothing', async () => {
    const w = world({ keepTimeMs: 60_000 });
    fs.writeFileSync(path.join(w.filesDir, 'a.fit'), 'a');
    const [first, second] = await Promise.all([w.keep(path.join(w.filesDir, 'a.fit')), w.keep(path.join(w.filesDir, 'a.fit'), 'b.fit')]);
    expect([first.status, second.status].sort()).toEqual([200, 429]);
    expect(second.status === 429 ? second.body : first.body).toMatchObject({ error: { code: 'busy', retryAfterMs: expect.any(Number) } });
    const gone = new AbortController();
    gone.abort();
    fs.writeFileSync(path.join(w.filesDir, 'c.fit'), 'c');
    const cut = await w.keep(path.join(w.filesDir, 'c.fit'), undefined, gone.signal);
    expect(cut.status).not.toBe(200);
    expect(fs.existsSync(path.join(w.keptDir, 'watch', 'c.fit'))).toBe(false);
    const slow = world({ keepTimeMs: 1 });
    fs.writeFileSync(path.join(slow.filesDir, 'big.bin'), Buffer.alloc(8 * 1024 * 1024, 1));
    const timed = await slow.keep(path.join(slow.filesDir, 'big.bin'));
    expect(timed.status).toBe(504);
    expect(fs.existsSync(path.join(slow.keptDir, 'watch', 'big.bin'))).toBe(false);
  }, 120_000);

  it('a look reads the ledger, never the files: a large kept file costs nothing to list, and the checksum is computed again only when asked', async () => {
    const w = world();
    const f = path.join(w.filesDir, 'orig.bin');
    fs.writeFileSync(f, Buffer.alloc(64 * 1024 * 1024, 7));
    expect((await w.keep(f)).status).toBe(200);
    const kept = path.join(w.keptDir, 'watch', 'orig.bin');
    fs.chmodSync(kept, 0o000);
    const started = Date.now();
    const page = await w.kept.list(0, 50);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(page).toMatchObject({ total: 1, bytes: 64 * 1024 * 1024, files: [{ widget: 'watch', name: 'orig.bin', status: 'unchecked' }], verifying: false });
    fs.chmodSync(kept, 0o644);
    fs.appendFileSync(kept, 'x');
    expect(w.kept.verify(null)).toEqual({ ok: true, message: '' });
    expect(w.kept.verify(null).ok).toBe(false);
    for (let i = 0; i < 100 && (await w.kept.list(0, 50)).verifying; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await w.kept.list(0, 50)).toMatchObject({ files: [{ name: 'orig.bin', status: 'changed', checkedAt: expect.any(String) }], lastCheck: { checked: 1, changed: 1, missing: 0 } });
  }, 60_000);

  it('a page of the list, and several removed at once, by <widget>/<name>, with the ledger saying so', async () => {
    const w = world();
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(path.join(w.filesDir, `f${String(i).padStart(2, '0')}.fit`), `f${i}`);
      expect((await w.keep(path.join(w.filesDir, `f${String(i).padStart(2, '0')}.fit`))).status).toBe(200);
    }
    const page = await w.kept.list(5, 4);
    expect(page).toMatchObject({ total: 12, files: [{ name: 'f05.fit' }, { name: 'f06.fit' }, { name: 'f07.fit' }, { name: 'f08.fit' }] });
    const removed = await w.kept.remove(['watch/f01.fit', 'watch/f02.fit', 'watch/nothing.fit']);
    expect(removed).toEqual({ removed: ['watch/f01.fit', 'watch/f02.fit'], failed: [{ ref: 'watch/nothing.fit', message: 'not kept' }] });
    expect((await w.kept.list(0, 200)).total).toBe(10);
    expect(ledger(w.keptDir).filter((e) => e.op === 'remove').map((e) => e.name)).toEqual(['f01.fit', 'f02.fit']);
    // A file that the ledger does not know (put back by hand) is not listed as checked.
    fs.chmodSync(path.join(w.keptDir, 'watch'), 0o755);
    fs.writeFileSync(path.join(w.keptDir, 'watch', 'stranger.fit'), 's');
    expect((await w.kept.list(0, 200)).unrecorded).toBe(1);
  });

  it('the ledger is written anew with what holds once it grows large, and no line is lost to a writer at the same moment', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'a.fit'), 'a');
    expect((await w.keep(path.join(w.filesDir, 'a.fit'))).status).toBe(200);
    const line = `${JSON.stringify({ op: 'check', widget: 'watch', name: 'a.fit', status: 'ok', at: '2026-12-01T00:00:00.000Z' })}\n`;
    fs.chmodSync(w.keptDir, 0o755);
    fs.appendFileSync(path.join(w.keptDir, '.kept.jsonl'), line.repeat(Math.ceil((4.1 * 1024 * 1024) / line.length)));
    // Two writers at once, as a check and a keeping are: the one that writes the ledger anew, and one that appends meanwhile.
    const res = spawnSync('python3', ['-I', '-B', '-c', `
import importlib.machinery, importlib.util, json, os, subprocess, sys
loader = importlib.machinery.SourceFileLoader('bk', sys.argv[1])
spec = importlib.util.spec_from_loader('bk', loader); bk = importlib.util.module_from_spec(spec); loader.exec_module(bk)
kept = os.path.join(sys.argv[2], 'kept')
kept_fd = os.open(kept, os.O_RDONLY | os.O_DIRECTORY)
real_rename = os.rename
other = []
def rename(src, dst, **kw):
    if dst == bk.LEDGER and not other:
        # B, another board-keep, appends now, through append() as every writer does: it waits for the lock.
        other.append(subprocess.Popen([sys.executable, '-I', '-B', '-c', '''
import importlib.machinery, importlib.util, os, sys
loader = importlib.machinery.SourceFileLoader("bk", sys.argv[1])
spec = importlib.util.spec_from_loader("bk", loader); bk = importlib.util.module_from_spec(spec); loader.exec_module(bk)
fd = os.open(sys.argv[2], os.O_RDONLY | os.O_DIRECTORY)
bk.append(fd, [{"op": "keep", "widget": "watch", "name": "b.fit", "bytes": 1, "sha256": "b" * 64, "keptAt": "now"}])
''', sys.argv[1], kept]))
        import time; time.sleep(0.5)
    return real_rename(src, dst, **kw)
bk.os.rename = rename
bk.append(kept_fd, [{'op': 'check', 'widget': 'watch', 'name': 'a.fit', 'status': 'ok', 'at': 'now'}])
other[0].wait(30)
print(json.dumps(sorted(bk.ledger_entries(kept_fd))))
`, KEEP_SCRIPT, w.filesDir], { encoding: 'utf8', timeout: 60_000 });
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout.trim().split('\n').pop()!)).toEqual(['watch/a.fit', 'watch/b.fit']);
    expect(fs.statSync(path.join(w.keptDir, '.kept.jsonl')).size).toBeLessThan(4096);
  }, 60_000);

  it('the ledger\'s lock is the runner\'s own: a process holding the folder changes nothing, and with the lock held by a second process of the runner\'s a keeping and a removal answer within the bound and leave nothing half done', async () => {
    const holders: Array<ReturnType<typeof spawn>> = [];
    const hold = async (folder: string) => {
      const h = spawn('python3', ['-I', '-c', 'import fcntl, os, sys, time\nfd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY)\nfcntl.flock(fd, fcntl.LOCK_EX)\nprint("held", flush=True)\ntime.sleep(120)', folder], { stdio: ['ignore', 'pipe', 'inherit'] });
      holders.push(h);
      await new Promise<void>((resolve, reject) => {
        h.stdout!.setEncoding('utf8').on('data', (c: string) => c.includes('held') && resolve());
        h.once('exit', () => reject(new Error('the holder ended')));
      });
    };
    try {
      const w = world();
      fs.writeFileSync(path.join(w.filesDir, 'first.fit'), 'first');
      expect((await w.keep(path.join(w.filesDir, 'first.fit'))).status).toBe(200);
      // A process that holds kept/ itself, as any user of the workspace could: nothing waits for it now.
      await hold(w.keptDir);
      fs.writeFileSync(path.join(w.filesDir, 'run.fit'), 'the original');
      let started = Date.now();
      expect((await w.keep(path.join(w.filesDir, 'run.fit'))).status).toBe(200);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await w.kept.remove(['watch/run.fit'])).toEqual({ removed: ['watch/run.fit'], failed: [] });
      // The runner's own folder for copies on their way, whose lock it is, is the runner's alone (0700).
      expect(fs.statSync(path.join(w.keptDir, '.incoming')).mode & 0o777).toBe(0o700);
      // A second process of the runner's own holds the lock: a keeping waits its few seconds, says so, and leaves nothing.
      await hold(path.join(w.keptDir, '.incoming'));
      started = Date.now();
      const busy = await w.keep(path.join(w.filesDir, 'run.fit'), 'again.fit');
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(busy.body).toMatchObject({ error: { code: 'busy' } });
      expect(fs.existsSync(path.join(w.keptDir, 'watch', 'again.fit'))).toBe(false);
      expect(fs.readFileSync(path.join(w.keptDir, '.kept.jsonl'), 'utf8')).not.toContain('again.fit');
      expect(fs.readdirSync(path.join(w.keptDir, '.incoming'))).toEqual([]);
      // A removal: within the bound, and the file and its line stay as they were.
      started = Date.now();
      expect(await w.kept.remove(['watch/first.fit'])).toMatchObject({ error: { code: 'busy' } });
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'first.fit'), 'utf8')).toBe('first');
      expect(((await w.kept.list(0, 50)).files as Array<{ name: string; status: string }>).map((f) => `${f.name} ${f.status}`)).toEqual(['first.fit unchecked']);
      for (const h of holders.splice(0)) h.kill('SIGKILL');
      // Free again: the same name is kept at once, it was never taken.
      expect((await w.keep(path.join(w.filesDir, 'run.fit'), 'again.fit')).status).toBe(200);
    } finally {
      for (const h of holders) h.kill('SIGKILL');
    }
  }, 60_000);

  it('keepings take turns in the order the widgets began to wait: two that ask every 20 ms do not take every turn from a third that asks once a second', async () => {
    const root = tmpDir('kept-turns-');
    made.push(root);
    // The real reader, slowed down, as a script that holds back its own reader would make it.
    const slowReader = reader(root, [
      'import importlib.machinery, importlib.util, sys, time',
      'time.sleep(0.6)',
      `loader = importlib.machinery.SourceFileLoader('boardkeep', ${JSON.stringify(KEEP_SCRIPT)})`,
      "spec = importlib.util.spec_from_loader('boardkeep', loader)",
      'm = importlib.util.module_from_spec(spec)',
      'loader.exec_module(m)',
      'sys.exit(m.main(sys.argv[1:]))',
      '',
    ].join('\n'));
    const w = world({ readCommand: slowReader });
    fs.writeFileSync(path.join(w.filesDir, 'src.fit'), 'bytes');
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const turns: string[] = [];
    const aheads: number[] = [];
    let stop = false;
    let n = 0;
    const asker = async (widget: string, every: number) => {
      while (!stop) {
        const r = await w.keep(path.join(w.filesDir, 'src.fit'), `${widget}-${n++}.fit`, new AbortController().signal, widget);
        if (r.status === 200) turns.push(widget);
        else {
          const error = (r.body as { error: { code: string; ahead?: number } }).error;
          expect(error.code).toBe('busy');
          if (widget === 'vv') aheads.push(Number(error.ahead));
          await pause(every);
        }
      }
    };
    const a1 = asker('a1', 20);
    await pause(200);
    const a2 = asker('a2', 20);
    const vv = asker('vv', 1000);
    while (turns.length < 7) await pause(50);
    stop = true;
    await Promise.all([a1, a2, vv]);
    const first = turns.slice(0, 7);
    // With three widgets asking, each waits for at most two copies: the slow asker has every third turn.
    expect(first.filter((t) => t === 'vv').length, first.join(' ')).toBeGreaterThanOrEqual(2);
    const at = first.indexOf('vv');
    expect(at, first.join(' ')).toBeLessThanOrEqual(2);
    for (let i = at + 1; i < first.length; i++) if (first[i] === 'vv') expect(i - first.lastIndexOf('vv', i - 1), first.join(' ')).toBeLessThanOrEqual(3);
    // The runner told it its place: at most the copy going and the one widget that waited longer.
    expect(Math.max(...aheads)).toBeLessThanOrEqual(2);
  }, 60_000);

  it('the hour\'s keepings are each widget\'s own and count what was kept or read; failed asks have their own small limit that touches no other widget', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'real.fit'), 'a real original');
    // 600 asks for a file that is not there: the first 60 fail as such, the rest are this widget's "too often".
    const codes = new Map<string, number>();
    const started = Date.now();
    for (let i = 0; i < 600; i++) {
      const r = await w.keep(path.join(w.filesDir, 'not-there.fit'), `n${i}.fit`, new AbortController().signal, 'noisy');
      const code = String((r.body as { error?: { code?: string } }).error?.code ?? r.status);
      codes.set(code, (codes.get(code) ?? 0) + 1);
    }
    expect(Object.fromEntries(codes)).toEqual({ not_found: 60, too_often: 540 });
    expect(Date.now() - started).toBeLessThan(45_000);
    // Another widget keeps at once.
    expect((await w.keep(path.join(w.filesDir, 'real.fit'), undefined, new AbortController().signal, 'watch')).status).toBe(200);
    // The hour per widget, and only what was kept or read counts toward it.
    const small = new KeptFiles({ filesDir: w.filesDir, workspaceDir: w.workspaceDir, python: process.env.BOARD_PYTHON ?? 'python3', spawner: () => plainSpawn, readCommand: KEEP_SCRIPT, allowance: null, log: memoryLogger(), keepsPerHour: 2, failedPerMinute: 3 });
    const keepWith = (widget: string, file: string, as: string) => small.keep('script', widget, path.join(w.filesDir, file), as, new AbortController().signal);
    expect((await keepWith('a', 'not-there.fit', 'x1.fit')).body).toMatchObject({ error: { code: 'not_found' } });
    expect((await keepWith('a', 'real.fit', 'a1.fit')).status).toBe(200);
    expect((await keepWith('a', 'real.fit', 'a2.fit')).status).toBe(200);
    expect((await keepWith('a', 'real.fit', 'a3.fit')).body).toMatchObject({ error: { code: 'too_often', message: expect.stringContaining('for one widget') } });
    expect((await keepWith('b', 'real.fit', 'b1.fit')).status).toBe(200);
  }, 120_000);

  it('a ledger that cannot be written keeps nothing and removes nothing: the name just given goes again, and a removal leaves the file', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'a.fit'), 'aaa');
    expect((await w.keep(path.join(w.filesDir, 'a.fit'))).status).toBe(200);
    const ledgerFile = path.join(w.keptDir, '.kept.jsonl');
    fs.chmodSync(ledgerFile, 0o444);
    try {
      fs.writeFileSync(path.join(w.filesDir, 'b.fit'), 'bbb');
      const r = await w.keep(path.join(w.filesDir, 'b.fit'));
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(fs.existsSync(path.join(w.keptDir, 'watch', 'b.fit'))).toBe(false);
      expect((await w.kept.list(0, 50)).unrecorded).toBe(0);
      expect(await w.kept.remove(['watch/a.fit'])).toMatchObject({ error: { code: 'failed' } });
      expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'a.fit'), 'utf8')).toBe('aaa');
    } finally {
      fs.chmodSync(ledgerFile, 0o644);
    }
    expect(((await w.kept.list(0, 50)).files as Array<{ name: string }>).map((f) => f.name)).toEqual(['a.fit']);
  });

  it('at the runner\'s start, a kept file the ledger does not know is recorded as found, and so listed and removable by the person', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.filesDir, 'a.fit'), 'aaa');
    expect((await w.keep(path.join(w.filesDir, 'a.fit'))).status).toBe(200);
    // As a keeping cut off between its name and its line would leave it, or a file put there by hand.
    fs.chmodSync(path.join(w.keptDir, 'watch'), 0o755);
    fs.writeFileSync(path.join(w.keptDir, 'watch', 'stray.fit'), 'by hand', { mode: 0o644 });
    expect((await w.kept.list(0, 50)).unrecorded).toBe(1);
    await w.kept.tidy();
    const page = await w.kept.list(0, 50);
    expect(page.unrecorded).toBe(0);
    expect(page.files).toEqual([
      expect.objectContaining({ widget: 'watch', name: 'a.fit' }),
      expect.objectContaining({ widget: 'watch', name: 'stray.fit', bytes: 7, sha256: sha('by hand'), status: 'unchecked' }),
    ]);
    expect(fs.statSync(path.join(w.keptDir, 'watch', 'stray.fit')).mode & 0o777).toBe(0o444);
    expect(w.log.events.some((e) => e.event === 'kept.recorded')).toBe(true);
    expect(await w.kept.remove(['watch/stray.fit'])).toEqual({ removed: ['watch/stray.fit'], failed: [] });
  });

  it('the runner\'s own work after the input ended (the file made safe on a slow disk) is not counted against the 5 seconds', async () => {
    const root = tmpDir('kept-slow-disk-');
    made.push(root);
    const slow = path.join(root, 'board-keep-slow-disk.py');
    fs.writeFileSync(slow, [
      'import importlib.machinery, importlib.util, os, sys, time',
      'real = os.fsync',
      'def fsync(fd):',
      '    time.sleep(6)',
      '    real(fd)',
      'os.fsync = fsync',
      `loader = importlib.machinery.SourceFileLoader('boardkeep', ${JSON.stringify(KEEP_SCRIPT)})`,
      "spec = importlib.util.spec_from_loader('boardkeep', loader)",
      'm = importlib.util.module_from_spec(spec)',
      'loader.exec_module(m)',
      'sys.exit(m.main(sys.argv[1:]))',
      '',
    ].join('\n'));
    const w = world();
    const kept = new KeptFiles({ filesDir: w.filesDir, workspaceDir: w.workspaceDir, python: process.env.BOARD_PYTHON ?? 'python3', spawner: () => plainSpawn, readCommand: KEEP_SCRIPT, script: slow, allowance: null, log: memoryLogger() });
    fs.writeFileSync(path.join(w.filesDir, 'big.fit'), 'nobody else touches this file');
    const r = await kept.keep('script', 'watch', path.join(w.filesDir, 'big.fit'), undefined, new AbortController().signal);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(fs.readFileSync(path.join(w.keptDir, 'watch', 'big.fit'), 'utf8')).toBe('nobody else touches this file');
  }, 90_000);

  it('without users the folder is made at the first keeping; where it must be a mount of its own (in a workspace\'s container) and is not, nothing is kept, listed or removed', async () => {
    const w = world();
    expect(await w.kept.list(0, 50)).toMatchObject({ total: 0 });
    expect(fs.existsSync(w.keptDir)).toBe(false);
    const m = world({ mounted: true });
    fs.writeFileSync(path.join(m.filesDir, 'a.fit'), 'a');
    const r = await m.keep(path.join(m.filesDir, 'a.fit'));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: { code: 'no_kept_folder', message: expect.stringContaining('scripts/add-workspace <handle> --recreate') } });
    fs.mkdirSync(m.keptDir);
    expect(await m.kept.list(0, 50)).toMatchObject({ error: { code: 'no_kept_folder' } });
    expect(await m.kept.remove(['watch/a.fit'])).toMatchObject({ error: { code: 'no_kept_folder' } });
    // A copy cut off mid-way left nothing behind that the next start does not clear.
    fs.writeFileSync(path.join(w.filesDir, 'b.fit'), 'b');
    expect((await w.keep(path.join(w.filesDir, 'b.fit'))).status).toBe(200);
    fs.writeFileSync(path.join(w.keptDir, '.incoming', 'left-over'), 'half a copy');
    await w.kept.tidy();
    expect(fs.readdirSync(path.join(w.keptDir, '.incoming'))).toEqual([]);
  });
});
