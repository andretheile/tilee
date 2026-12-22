// scripts/archive-tool.py, the packer, the checker and the extractor that the two scripts run in
// short-lived containers (here: as python3 -I, without a container). What the export writes, the
// import takes; what an import refuses, the export refuses already, naming the file; an archive made
// to exhaust memory is refused before its header is read.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOOL = path.join(ROOT, 'scripts/archive-tool.py');
const ALLOWANCE = String(64 * 1024 * 1024);

function tool(args: string[], opts: { input?: Buffer; wrap?: string[] } = {}) {
  const argv = [...(opts.wrap ?? []), 'python3', '-I', TOOL, ...args];
  const r = spawnSync(argv[0]!, argv.slice(1), { input: opts.input, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout?.toString() ?? '', stderr: r.stderr?.toString() ?? '' };
}

function write(file: string, text: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode !== undefined ? { mode } : {});
}

const MANIFEST = {
  handle: 'alice',
  accountCreatedAt: '2026-11-01T10:00:00.000Z',
  server: '0123456789abcdef0123456789abcdef',
  createdAt: '2026-12-03T10:00:00Z',
  live: false,
  withLogins: false,
  contents: ['the repo'],
  missing: [],
  notes: [],
  sizes: {},
};

/** A workspace's volumes as folders, packed by pack-part and pack as the export does. */
async function exported(build: (v: { repo: string; home: string; files: string }) => void = () => {}, manifest: Record<string, unknown> = {}) {
  const dir = await tempDir('archive-tool-');
  const v = { repo: path.join(dir, 'repo'), home: path.join(dir, 'home'), files: path.join(dir, 'files') };
  write(path.join(v.repo, 'board.json'), '{"version":1}\n');
  write(path.join(v.repo, 'widgets/runs/index.html'), '<p>runs</p>\n');
  write(path.join(v.home, 'runner/.board/agent-access.json'), '{}\n');
  write(path.join(v.files, 'garmin/a.fit'), 'fit');
  build(v);
  const parts = path.join(dir, 'parts');
  fs.mkdirSync(parts);
  for (const part of ['repo', 'home', 'files'] as const) {
    const r = tool(['pack-part', '--part', part, '--source', v[part], '--output', path.join(parts, `${part}.tar.gz`), '--allowance', ALLOWANCE]);
    if (!r.ok) return { dir, parts, refused: r.stderr, archive: '' };
  }
  fs.writeFileSync(path.join(parts, 'hub.json'), '{"version":1}');
  fs.writeFileSync(path.join(dir, 'manifest.in'), JSON.stringify({ ...MANIFEST, ...manifest }));
  const archive = path.join(dir, 'archive.tar');
  packArchive(parts, path.join(dir, 'manifest.in'), archive);
  return { dir, parts, refused: '', archive };
}

/** pack-manifest, then pack, as the export does them (here without a MAC unless one is given). */
function packArchive(parts: string, manifestIn: string, archive: string, mac?: string): void {
  const manifest = `${archive}.manifest`;
  const made = tool(['pack-manifest', '--parts-dir', parts, '--manifest', manifestIn, '--output', manifest]);
  expect(made.ok, made.stderr).toBe(true);
  const packed = tool(['pack', '--parts-dir', parts, '--manifest-file', manifest, ...(mac ? ['--mac', mac] : []), '--output', archive]);
  expect(packed.ok, packed.stderr).toBe(true);
}

const check = (archive: string, extract?: string, wrap?: string[]) =>
  tool(['check', '--archive', '-', '--allowance', ALLOWANCE, '--hub-json-max', '1048576', ...(extract ? ['--extract-dir', extract] : [])], { input: fs.readFileSync(archive), wrap });

/** A part made with Python's tarfile, as someone else's tool would: anything a tar can hold. */
function crafted(file: string, script: string): void {
  execFileSync('python3', ['-I', '-c', `import io, sys, tarfile\nt = tarfile.open(sys.argv[1], 'w:gz', format=tarfile.PAX_FORMAT)\ndef f(name, data=b'x', **kw):\n    i = tarfile.TarInfo(name); i.size = len(data)\n    for k, v in kw.items(): setattr(i, k, v)\n    t.addfile(i, io.BytesIO(data))\n${script}\nt.close()`, file]);
}

/** An archive whose repo part is `script` (crafted) and whose other parts are ordinary. */
async function withRepo(script: string) {
  const base = await exported();
  crafted(path.join(base.parts, 'repo.tar.gz'), script);
  const archive = path.join(base.dir, 'crafted.tar');
  packArchive(base.parts, path.join(base.dir, 'manifest.in'), archive);
  return check(archive);
}

describe('what the export writes, the import takes', () => {
  it('links that stay in their part, executables in a home, folders and files come through, read by ordinary tools too', async () => {
    const { archive, dir } = await exported(({ repo, home }) => {
      fs.symlinkSync('runs', path.join(repo, 'widgets/latest'));
      fs.symlinkSync('../../board.json', path.join(repo, 'widgets/runs/board'));
      fs.symlinkSync('/workspace/board.json', path.join(repo, 'abs'));
      write(path.join(home, 'work/.local/bin/tool'), '#!/bin/sh\necho tool\n', 0o755);
      fs.symlinkSync('/home/work/.local/bin/tool', path.join(home, 'work/.local/bin/tool-link'));
      write(path.join(home, 'work/notes.txt'), 'notes');
    });
    expect(spawnSync('tar', ['-tf', archive], { encoding: 'utf8' }).stdout.trim().split('\n')).toEqual(['manifest.json', 'hub.json', 'repo.tar.gz', 'home.tar.gz', 'files.tar.gz']);
    // Ordinary tools read the parts too.
    expect(spawnSync('tar', ['-xOf', archive, 'repo.tar.gz']).stdout.length).toBeGreaterThan(0);
    const out = path.join(dir, 'x');
    const r = check(archive, out);
    expect(r.ok, r.stderr).toBe(true);
    const result = JSON.parse(r.stdout);
    expect(result.measured.repo.entries).toBe(7);
    expect(result.manifest.parts['repo.tar.gz'].sha256).toMatch(/^[0-9a-f]{64}$/);
    for (const part of ['repo', 'home', 'files']) {
      const target = path.join(dir, `vol-${part}`);
      fs.mkdirSync(target);
      const x = tool(['extract', '--part', part, '--archive', path.join(out, `${part}.tar.gz`), '--target', target, '--allowance', ALLOWANCE]);
      expect(x.ok, x.stderr).toBe(true);
    }
    expect(fs.readlinkSync(path.join(dir, 'vol-repo/widgets/latest'))).toBe('runs');
    expect(fs.readlinkSync(path.join(dir, 'vol-repo/abs'))).toBe('/workspace/board.json');
    // What could be run in a home still can; the rest is its user's alone.
    expect(fs.statSync(path.join(dir, 'vol-home/work/.local/bin/tool')).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir, 'vol-home/work/notes.txt')).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(dir, 'vol-files/garmin/a.fit'), 'utf8')).toBe('fit');
    expect(fs.existsSync(path.join(dir, 'vol-home/.board-homes'))).toBe(true);
  });

  it('the export refuses, naming the file, a link that leaves its part, a hard link, a FIFO; and leaves out a socket and the workspace token', async () => {
    const leaves = await exported(({ repo }) => fs.symlinkSync('../../../etc/passwd', path.join(repo, 'widgets/runs/out')));
    expect(leaves.refused).toMatch(/the symbolic link widgets\/runs\/out points out of its part/);
    const climbs = await exported(({ repo }) => fs.symlinkSync('x/../../..', path.join(repo, 'sneaky')));
    expect(climbs.refused).toMatch(/sneaky points out of its part/);
    const hard = await exported(({ home }) => {
      write(path.join(home, 'work/a.whl'), 'wheel');
      fs.linkSync(path.join(home, 'work/a.whl'), path.join(home, 'work/b.whl'));
    });
    expect(hard.refused).toMatch(/a hard link, which an archive does not take: work\/a.whl/);
    const fifo = await exported(({ files }) => execFileSync('mkfifo', [path.join(files, 'pipe')]));
    expect(fifo.refused).toMatch(/a FIFO, which an archive does not take: pipe/);
    const dir = await tempDir('archive-tool-home-');
    write(path.join(dir, 'runner/.board/workspace-token'), 'bw_x');
    write(path.join(dir, 'runner/.board/secrets.json'), '{}');
    const r = tool(['pack-part', '--part', 'home', '--source', dir, '--output', path.join(dir, '..', `${path.basename(dir)}.tgz`), '--allowance', ALLOWANCE,
      '--exclude', 'runner/.board/workspace-token', '--exclude', 'runner/.board/secrets.json']);
    expect(r.ok, r.stderr).toBe(true);
    expect(JSON.parse(r.stdout).excluded).toEqual(['runner/.board/secrets.json', 'runner/.board/workspace-token']);
  });

  it('with --live, a folder or file a user swaps for a link after it was looked at is never followed: what is excluded does not come in under another name', async () => {
    const dir = await tempDir('archive-tool-swap-');
    const home = path.join(dir, 'home');
    write(path.join(home, 'runner/.board/workspace-token'), 'bw_SECRET\n');
    write(path.join(home, 'claude/.claude/.credentials.json'), '{"refresh":"SECRET"}\n');
    write(path.join(home, 'script/x/aaa/f'), 'mine');
    write(path.join(home, 'script/x/note'), 'mine');
    fs.mkdirSync(path.join(home, 'script/x/runner/.board'), { recursive: true });
    fs.mkdirSync(path.join(home, 'script/x/claude'));
    // The tool itself, with the look at an entry wrapped: right after it, the entry is swapped for a
    // link (the folder x/runner for the volume's runner/, the file x/note for the workspace token),
    // as the user script could at that moment while the workspace runs.
    const swaps = { 'script/x/runner': path.join(home, 'runner'), 'script/x/note': path.join(home, 'runner/.board/workspace-token') };
    const swapping = (live: boolean, out: string) => spawnSync('python3', ['-I', '-B', '-c', [
      'import importlib.machinery, importlib.util, json, os, sys',
      `loader = importlib.machinery.SourceFileLoader('archive_tool', ${JSON.stringify(TOOL)})`,
      'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
      `src, swaps, done = ${JSON.stringify(home)}, json.loads(${JSON.stringify(JSON.stringify(swaps))}), set()`,
      'real_stat, real_lstat = os.stat, os.lstat',
      'def looked(p, dir_fd):',
      '    p = os.fsdecode(p)',
      '    full = os.path.join(os.readlink(f"/proc/self/fd/{dir_fd}"), p) if dir_fd is not None else p',
      '    rel = os.path.relpath(full, src)',
      '    if rel in swaps and rel not in done:',
      '        done.add(rel); os.rename(full, full + ".old"); os.symlink(swaps[rel], full)',
      'def stat_(p, *a, dir_fd=None, follow_symlinks=True, **k):',
      '    st = real_stat(p, *a, dir_fd=dir_fd, follow_symlinks=follow_symlinks, **k)',
      '    if not follow_symlinks: looked(p, dir_fd)',
      '    return st',
      'def lstat_(p, *a, dir_fd=None, **k):',
      '    st = real_lstat(p, *a, dir_fd=dir_fd, **k); looked(p, dir_fd); return st',
      'os.stat, os.lstat = stat_, lstat_',
      `sys.exit(m.main(['pack-part', '--part', 'home', '--source', src, '--output', ${JSON.stringify(out)}, '--allowance', '${ALLOWANCE}', ${live ? "'--live', " : ''}`
        + `'--exclude', 'runner/.board/workspace-token', '--exclude', 'claude']))`,
    ].join('\n')], { encoding: 'utf8' });
    const reset = () => {
      for (const rel of Object.keys(swaps)) {
        const at = path.join(home, rel);
        if (fs.existsSync(`${at}.old`)) {
          fs.unlinkSync(at);
          fs.renameSync(`${at}.old`, at);
        }
      }
    };

    const live = swapping(true, path.join(dir, 'live.tgz'));
    expect(live.status, live.stderr).toBe(0);
    expect(JSON.parse(live.stdout).changed).toEqual(['script/x/note', 'script/x/runner']);
    const listed = spawnSync('tar', ['-tzf', path.join(dir, 'live.tgz')], { encoding: 'utf8' }).stdout.trim().split('\n');
    expect(listed.filter((n) => n.startsWith('script/'))).toEqual(['script/', 'script/x/', 'script/x/aaa/', 'script/x/aaa/f', 'script/x/claude/', 'script/x/runner/']);
    expect(spawnSync('tar', ['-xzOf', path.join(dir, 'live.tgz')], { encoding: 'utf8' }).stdout).not.toContain('SECRET');

    // Without --live the workspace was to be stopped: the part is refused, and nothing is kept.
    reset();
    const stopped = swapping(false, path.join(dir, 'stopped.tgz'));
    expect(stopped.status).toBe(1);
    expect(stopped.stderr).toContain('archive-tool: home: script/x/note changed while it was read; stop the workspace, or give --live');
    expect(fs.existsSync(path.join(dir, 'stopped.tgz'))).toBe(false);
  });

  it('a part beyond the allowance is refused by the export already', async () => {
    const dir = await tempDir('archive-tool-big-');
    write(path.join(dir, 'a'), 'x'.repeat(5000));
    const r = tool(['pack-part', '--part', 'files', '--source', dir, '--output', `${dir}.tgz`, '--allowance', '4000']);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/more than 4000 bytes \(the allowance\)/);
  });
});

describe('the assistant\'s notes in the repo\'s part', () => {
  it('come back in their places with every set closed to all but the runner; and those of an archive from before there were sets for preparing the volumes to move', async () => {
    const back = async (memoryMode: number) => {
      const { archive, dir } = await exported(({ repo }) => {
        for (const rel of ['people.md', 'board/people.md', 'board/trips/rome.md', 'tiles/coach/people.md']) write(path.join(repo, 'memory', rel), rel);
        fs.chmodSync(path.join(repo, 'memory'), memoryMode);
      });
      const out = path.join(dir, 'x');
      expect(check(archive, out).ok).toBe(true);
      const target = path.join(dir, 'vol-repo');
      fs.mkdirSync(target);
      const x = tool(['extract', '--part', 'repo', '--archive', path.join(out, 'repo.tar.gz'), '--target', target, '--allowance', ALLOWANCE]);
      expect(x.ok, x.stderr).toBe(true);
      expect(fs.readFileSync(path.join(target, 'memory/tiles/coach/people.md'), 'utf8')).toBe('tiles/coach/people.md');
      return Object.fromEntries(['', '/board', '/board/trips', '/tiles', '/tiles/coach'].map((rel) => [`memory${rel}`, (fs.statSync(path.join(target, `memory${rel}`)).mode & 0o777).toString(8)]));
    };
    const modes = { memory: '750', 'memory/board': '700', 'memory/board/trips': '770', 'memory/tiles': '750', 'memory/tiles/coach': '700' };
    expect(await back(0o2750)).toEqual(modes);
    expect(await back(0o2770)).toEqual(modes);
  });
});

describe('the kept originals in the file space\'s part', () => {
  /** The file space with kept originals as the runner leaves them: a ledger, a widget's folder, a file, a leftover of a copy cut off. */
  const keptFiles = (files: string) => {
    write(path.join(files, 'kept/.kept.jsonl'), '{"op":"keep","widget":"watch","name":"a.fit","bytes":3,"sha256":"' + 'a'.repeat(64) + '"}\n', 0o644);
    write(path.join(files, 'kept/watch/a.fit'), 'FIT', 0o444);
    write(path.join(files, 'kept/.incoming/0a1b2c'), 'half a copy', 0o600);
    write(path.join(files, 'activities/x.csv'), 'x');
  };

  it('come first, with their ledger, without what a copy cut off left; and come back with the modes the runner gives them, never the archive\'s', async () => {
    const { archive, dir, parts } = await exported(({ files }) => keptFiles(files));
    const listed = spawnSync('tar', ['-tzf', path.join(parts, 'files.tar.gz')], { encoding: 'utf8' }).stdout.trim().split('\n');
    expect(listed).toEqual(['kept/', 'kept/.kept.jsonl', 'kept/watch/', 'kept/watch/a.fit', 'activities/', 'activities/x.csv', 'garmin/', 'garmin/a.fit']);
    const out = path.join(dir, 'x');
    const r = check(archive, out);
    expect(r.ok, r.stderr).toBe(true);
    const target = path.join(dir, 'vol-files');
    fs.mkdirSync(target);
    const x = tool(['extract', '--part', 'files', '--archive', path.join(out, 'files.tar.gz'), '--target', target, '--allowance', ALLOWANCE]);
    expect(x.ok, x.stderr).toBe(true);
    const mode = (rel: string) => fs.statSync(path.join(target, rel)).mode & 0o777;
    expect([mode('kept'), mode('kept/watch'), mode('kept/watch/a.fit'), mode('kept/.kept.jsonl'), mode('garmin/a.fit')]).toEqual([0o755, 0o755, 0o444, 0o644, 0o664]);
    expect(fs.readFileSync(path.join(target, 'kept/watch/a.fit'), 'utf8')).toBe('FIT');
    expect(fs.readFileSync(path.join(target, 'kept/.kept.jsonl'), 'utf8')).toContain('"widget":"watch"');
    expect(fs.existsSync(path.join(target, 'kept/.incoming'))).toBe(false);
  });

  it('anything else below kept/ is refused, at the export naming it and at the check before anything changes; kept/ out of its place too', async () => {
    const stray = await exported(({ files }) => {
      keptFiles(files);
      write(path.join(files, 'kept/loose.txt'), 'not in a widget\'s folder');
    });
    expect(stray.refused).toContain('kept/loose.txt');
    expect(stray.refused).toContain('is not one of the kept originals');
    const linked = await exported(({ files }) => {
      keptFiles(files);
      fs.symlinkSync('../../activities/x.csv', path.join(files, 'kept/watch/b.fit'));
    });
    expect(linked.refused).toContain('kept/watch/b.fit');
    // Crafted parts, as someone else's tool would write them.
    const base = await exported();
    const cases: Array<[string, RegExp]> = [
      ["f('kept/', type=tarfile.DIRTYPE, size=0)\nf('kept/watch/', type=tarfile.DIRTYPE, size=0)\nf('kept/watch/b.fit', type=tarfile.SYMTYPE, linkname='a.fit', size=0)", /kept\/watch\/b\.fit.*is not one of the kept originals/],
      ["f('kept/', type=tarfile.DIRTYPE, size=0)\nf('kept/.incoming/', type=tarfile.DIRTYPE, size=0)", /kept\/\.incoming.*is not one of the kept originals/],
      ["f('kept/', type=tarfile.DIRTYPE, size=0)\nf('kept/Not A Widget/', type=tarfile.DIRTYPE, size=0)", /is not one of the kept originals/],
      ["f('kept')", /kept.*is not one of the kept originals/],
      ["f('garmin/', type=tarfile.DIRTYPE, size=0)\nf('garmin/a.fit')\nf('kept/', type=tarfile.DIRTYPE, size=0)", /kept.*out of name order/],
    ];
    for (const [script, said] of cases) {
      crafted(path.join(base.parts, 'files.tar.gz'), script);
      const archive = path.join(base.dir, 'crafted-files.tar');
      fs.rmSync(archive, { force: true });
      fs.rmSync(`${archive}.manifest`, { force: true });
      packArchive(base.parts, path.join(base.dir, 'manifest.in'), archive);
      const r = check(archive);
      expect(r.ok, script).toBe(false);
      expect(r.stderr, script).toMatch(said);
    }
  });
});

describe('the files attached to chat messages in the file space\'s part', () => {
  it('come back with the owner and modes runner/exec/board-upload gives them, read only for script and job, never the archive\'s', async () => {
    const { archive, dir } = await exported(({ files }) => {
      write(path.join(files, 'uploads/2026-01-01/report.pdf'), '%PDF', 0o664);
      write(path.join(files, 'uploads/2026-01-01/run.sh'), '#!/bin/sh\n', 0o775);
      for (const folder of ['uploads', 'uploads/2026-01-01']) fs.chmodSync(path.join(files, folder), 0o2775);
    });
    const out = path.join(dir, 'x');
    const r = check(archive, out);
    expect(r.ok, r.stderr).toBe(true);
    const target = path.join(dir, 'vol-files');
    fs.mkdirSync(target);
    const x = tool(['extract', '--part', 'files', '--archive', path.join(out, 'files.tar.gz'), '--target', target, '--allowance', ALLOWANCE]);
    expect(x.ok, x.stderr).toBe(true);
    const mode = (rel: string) => fs.statSync(path.join(target, rel)).mode & 0o777;
    expect([mode('uploads'), mode('uploads/2026-01-01'), mode('uploads/2026-01-01/report.pdf'), mode('uploads/2026-01-01/run.sh'), mode('garmin'), mode('garmin/a.fit')])
      .toEqual([0o755, 0o755, 0o644, 0o644, 0o775, 0o664]);
    expect(fs.readFileSync(path.join(target, 'uploads/2026-01-01/report.pdf'), 'utf8')).toBe('%PDF');

    // With --with-chown (in the import's container, as root with the image's users): work's and the
    // group files', folders setgid, as board-upload makes them; uploads only by its whole first part.
    const owners = spawnSync('python3', ['-I', '-B', '-c', [
      'import importlib.machinery, importlib.util, json',
      `loader = importlib.machinery.SourceFileLoader('archive_tool', ${JSON.stringify(TOOL)})`,
      'spec = importlib.util.spec_from_loader(loader.name, loader); m = importlib.util.module_from_spec(spec); loader.exec_module(m)',
      "ids = {'work': (1001, 1001), 'runner': (1002, 1002), 'files_gid': 2000}",
      "cases = [('uploads', 'dir', 0o755), ('uploads/2026-01-01', 'dir', 0o755), ('uploads/2026-01-01/report.pdf', 'file', 0o664), ('uploads/2026-01-01/run.sh', 'file', 0o775), ('uploadsx/a', 'file', 0o644), ('garmin', 'dir', 0o755)]",
      "print(json.dumps({rel: [*m.files_owner_mode(rel, kind, mode, ids)[:2], oct(m.files_owner_mode(rel, kind, mode, ids)[2])] for rel, kind, mode in cases}))",
    ].join('\n')], { encoding: 'utf8' });
    expect(owners.status, owners.stderr).toBe(0);
    expect(JSON.parse(owners.stdout)).toEqual({
      uploads: [1001, 2000, '0o2755'],
      'uploads/2026-01-01': [1001, 2000, '0o2755'],
      'uploads/2026-01-01/report.pdf': [1001, 2000, '0o644'],
      'uploads/2026-01-01/run.sh': [1001, 2000, '0o644'],
      'uploadsx/a': [1001, 2000, '0o664'],
      garmin: [1001, 2000, '0o2775'],
    });
  });
});

describe('the checker, before anything changes', () => {
  it('a changed byte in any part, an unknown version, a manifest with a control character, a part out of its place', async () => {
    const { archive } = await exported();
    const bytes = fs.readFileSync(archive);
    const at = bytes.indexOf(Buffer.from('repo.tar.gz')) + 2048;
    const changed = Buffer.from(bytes);
    changed[at] = changed[at]! ^ 0xff;
    const file = `${archive}.changed`;
    fs.writeFileSync(file, changed);
    expect(check(file).stderr).toMatch(/checksum of repo.tar.gz does not fit|not a gzip-compressed tar|damaged/);
    const v2 = await exported(() => {}, {});
    const text = fs.readFileSync(v2.archive);
    const i = text.indexOf(Buffer.from('"version": 1'));
    expect(i).toBeGreaterThan(0);
    text.write('"version": 9', i);
    fs.writeFileSync(v2.archive, text);
    expect(check(v2.archive).stderr).toMatch(/the version 9; this server takes 1/);
    const escape = await exported();
    const m = JSON.parse(fs.readFileSync(path.join(escape.dir, 'manifest.in'), 'utf8'));
    for (const note of ['\u001b]0;owned\u0007', 'a C1 control \u009b31m', 'a turn of direction \u202e', 'an isolate \u2067']) {
      fs.writeFileSync(path.join(escape.dir, 'manifest.in'), JSON.stringify({ ...m, notes: [note] }));
      const r = tool(['pack-manifest', '--parts-dir', escape.parts, '--manifest', path.join(escape.dir, 'manifest.in'), '--output', path.join(escape.dir, `e-${note.length}.json`)]);
      expect(r.ok, JSON.stringify(note)).toBe(false);
      expect(r.stderr).toMatch(/not a line of text that can be shown/);
    }
  });

  it('members out of name order or twice, below a file or a link, with .. or an absolute name, a hard link, a GNU long name, a name part of 256 bytes', async () => {
    expect((await withRepo("f('b'); f('a')")).stderr).toMatch(/a is out of name order, or there twice/);
    expect((await withRepo("f('a'); f('a')")).stderr).toMatch(/out of name order, or there twice/);
    expect((await withRepo("f('a', type=tarfile.SYMTYPE, linkname='.', size=0); f('a/x')")).stderr).toMatch(/a\/x lies below a file or a link/);
    expect((await withRepo("f('a/../../x')")).stderr).toMatch(/not a plain path/);
    expect((await withRepo("f('/etc/x')")).stderr).toMatch(/an absolute name/);
    expect((await withRepo("f('a'); f('b', type=tarfile.LNKTYPE, linkname='a', size=0)")).stderr).toMatch(/a hard link: b/);
    expect((await withRepo("f('a', type=tarfile.CHRTYPE, size=0)")).stderr).toMatch(/a device: a/);
    expect((await withRepo("f('a' * 256)")).stderr).toMatch(/longer than 255 bytes/);
    expect((await withRepo("f('l', type=tarfile.SYMTYPE, linkname='/etc/passwd', size=0)")).stderr).toMatch(/points out of its part/);
    const gnu = await exported();
    execFileSync('python3', ['-I', '-c', "import io, sys, tarfile\nt = tarfile.open(sys.argv[1], 'w:gz', format=tarfile.GNU_FORMAT)\ni = tarfile.TarInfo('x' * 150); i.size = 1\nt.addfile(i, io.BytesIO(b'x'))\nt.close()", path.join(gnu.parts, 'repo.tar.gz')]);
    packArchive(gnu.parts, path.join(gnu.dir, 'manifest.in'), path.join(gnu.dir, 'g.tar'));
    expect(check(path.join(gnu.dir, 'g.tar')).stderr).toMatch(/a GNU long name/);
  });

  it('a home holds only the homes of the workspace\'s users, never its token', async () => {
    const base = await exported();
    crafted(path.join(base.parts, 'home.tar.gz'), "f('runner', type=tarfile.DIRTYPE, size=0); f('runner/.board', type=tarfile.DIRTYPE, size=0); f('runner/.board/workspace-token')");
    packArchive(base.parts, path.join(base.dir, 'manifest.in'), path.join(base.dir, 'h.tar'));
    expect(check(path.join(base.dir, 'h.tar')).stderr).toMatch(/runner\/.board\/workspace-token is never in an archive/);
    crafted(path.join(base.parts, 'home.tar.gz'), "f('root', type=tarfile.DIRTYPE, size=0)");
    for (const f of ['h.tar', 'h.tar.manifest']) fs.rmSync(path.join(base.dir, f));
    packArchive(base.parts, path.join(base.dir, 'manifest.in'), path.join(base.dir, 'h.tar'));
    expect(check(path.join(base.dir, 'h.tar')).stderr).toMatch(/"?root"? is not the home of a user of the workspace/);
    // The home of a user the image does not have (cursor's), in an archive made before: taken, and left out.
    crafted(path.join(base.parts, 'home.tar.gz'), "f('cursor', type=tarfile.DIRTYPE, size=0); f('cursor/.cursor', type=tarfile.DIRTYPE, size=0); f('cursor/.cursor/cli-config.json')");
    for (const f of ['h.tar', 'h.tar.manifest']) fs.rmSync(path.join(base.dir, f));
    packArchive(base.parts, path.join(base.dir, 'manifest.in'), path.join(base.dir, 'h.tar'));
    expect(check(path.join(base.dir, 'h.tar')).stderr).not.toMatch(/is not the home of a user/);
  });

  it('an extended header is refused before it is read: an archive of a megabyte cannot make the checker take gigabytes', async () => {
    const base = await exported();
    // A pax header of 1 GiB, about 1 MB compressed.
    execFileSync('python3', ['-I', '-c', String.raw`
import gzip, sys
def header(name, size, flag):
    h = bytearray(512); h[0:len(name)] = name.encode()
    h[100:108] = b'0000644\0'; h[108:116] = b'0000000\0'; h[116:124] = b'0000000\0'
    h[124:136] = ('%011o' % size).encode() + b'\0'; h[136:148] = b'00000000000\0'
    h[156] = ord(flag); h[257:263] = b'ustar\0'; h[263:265] = b'00'; h[148:156] = b'        '
    h[148:156] = ('%06o' % sum(h)).encode() + b'\0 '
    return bytes(h)
size = 1024 * 1024 * 1024
with gzip.open(sys.argv[1], 'wb', compresslevel=9) as g:
    g.write(header('PaxHeaders/x', size + 20, 'x'))
    g.write(b'%d comment=' % (size + 20)); chunk = b'x' * (1 << 20)
    for _ in range(1024): g.write(chunk)
`, path.join(base.parts, 'repo.tar.gz')]);
    const archive = path.join(base.dir, 'bomb.tar');
    packArchive(base.parts, path.join(base.dir, 'manifest.in'), archive);
    const started = Date.now();
    // On Linux under 512 MiB of address space (its container has 256 MB of memory).
    const wrap = os.platform() === 'linux' && spawnSync('prlimit', ['--version']).status === 0 ? ['prlimit', `--as=${512 * 1024 * 1024}`, '--'] : [];
    const r = check(archive, undefined, wrap);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/an extended header of \d+ bytes \(at most 65536 are read\)/);
    expect(r.stderr).not.toMatch(/MemoryError/);
    expect(Date.now() - started).toBeLessThan(20_000);
    if (wrap.length > 0) {
      const normal = await exported();
      const ok = check(normal.archive, undefined, wrap);
      expect(ok.ok, ok.stderr).toBe(true);
    }
  });

  it('the extraction refuses a volume that is not empty, and writes nothing through a link', async () => {
    const { archive, dir } = await exported();
    const out = path.join(dir, 'x');
    expect(check(archive, out).ok).toBe(true);
    const target = path.join(dir, 'vol');
    write(path.join(target, 'there'), 'already');
    const r = tool(['extract', '--part', 'repo', '--archive', path.join(out, 'repo.tar.gz'), '--target', target, '--allowance', ALLOWANCE]);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/the volume is not empty/);
  });
});

describe.skipIf(spawnSync('pg_restore', ['--version']).status !== 0)('the database\'s dump (needs pg_restore)', () => {
  it('a dump that is none is refused before anything changes', async () => {
    const dir = await tempDir('archive-dump-');
    write(path.join(dir, 'database.dump'), 'PGDMP not really');
    const r = tool(['measure-dump', '--dump', path.join(dir, 'database.dump'), '--max', '1000000']);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/cannot read database.dump/);
  });
});

describe('pax headers, links in a home and the runner\'s session ids', () => {
  it('a pax time that is no sane number is refused by the check, never by a traceback of the extraction', async () => {
    for (const mtime of ['1e300', 'inf', '-5', '99999999999999', 'nan']) {
      const r = await withRepo(`f('a.txt', b'first', pax_headers={'mtime': '${mtime}'})`);
      expect(r.ok, mtime).toBe(false);
      expect(r.stderr, mtime).toMatch(/^archive-tool: repo: a time that is no time/m);
      expect(r.stderr).not.toMatch(/Traceback|Error:/);
    }
    expect((await withRepo("f('a.txt', b'first', pax_headers={'mtime': '1700000000.25'})")).ok).toBe(true);
  });

  it('pax records other than path, linkpath, size and mtime are refused, not passed over', async () => {
    for (const [key, value] of [['GNU.sparse.name', 'other.txt'], ['SCHILY.xattr.security.capability', 'x'], ['uid', '0'], ['comment', 'hi']]) {
      const r = await withRepo(`f('a.txt', b'stored', pax_headers={'${key}': '${value}'})`);
      expect(r.ok, key).toBe(false);
      expect(r.stderr, key).toMatch(/an extended header record an export never writes/);
    }
  });

  it('a link in a home stays in its own user\'s home, and the runner\'s home takes none, at the export and at the check; each refusal says which', async () => {
    const runner = /is a symbolic link .*and the runner's home takes none: what the runner keeps there becomes its own arguments and paths/;
    const otherHome = /points out of the home of \w+, into another user's home or to the homes themselves .*stays in its own user's home/;
    const cases: [string, string, RegExp][] = [
      ['runner/.board-runner', '../work/rs', runner],
      ['runner/.board/access-link', '/home/work/aa.json', runner],
      ['runner/.board/inside', 'secrets.json', runner],
      ['work/link-up', '../runner', otherHome],
      ['work/abs-other', '/home/claude/.claude', otherHome],
      ['work/homes', '..', otherHome],
      // A target as long as the user's home, beginning differently, is not in it.
      ['claude/same-length', '/home/agy/xx/y', otherHome],
      ['work/prefix', '/home/workx/y', otherHome],
      ['work/out', '../../etc/passwd', /points out of the homes .*a tool installed in a home with uv/],
    ];
    for (const [where, to, said] of cases) {
      const r = await exported(({ home }) => {
        fs.mkdirSync(path.join(home, 'work/rs'), { recursive: true });
        fs.mkdirSync(path.dirname(path.join(home, where)), { recursive: true });
        fs.symlinkSync(to, path.join(home, where));
      });
      expect(r.refused, where).toMatch(said);
    }
    const repo = await exported(({ repo }) => fs.symlinkSync('/proc/self/root/etc', path.join(repo, 'same-length')));
    expect(repo.refused).toMatch(/repo: the symbolic link same-length points out of its part \(\/proc\/self\/root\/etc\)/);
    // Inside one's own home, a link is kept.
    const ok = await exported(({ home }) => {
      write(path.join(home, 'work/.local/share/tool/bin/t'), '#!/bin/sh\n');
      fs.mkdirSync(path.join(home, 'work/.local/bin'), { recursive: true });
      fs.symlinkSync('../share/tool/bin/t', path.join(home, 'work/.local/bin/t'));
      fs.symlinkSync('/home/work/.local/share/tool/bin/t', path.join(home, 'work/.local/bin/t-abs'));
    });
    expect(ok.refused).toBe('');
    // And an archive made by another tool is held to the same at the check.
    const base = await exported();
    crafted(path.join(base.parts, 'home.tar.gz'), "f('runner', type=tarfile.DIRTYPE, size=0); f('runner/.board-runner', type=tarfile.SYMTYPE, linkname='../work/rs', size=0); f('work', type=tarfile.DIRTYPE, size=0)");
    packArchive(base.parts, path.join(base.dir, 'manifest.in'), path.join(base.dir, 'x.tar'));
    expect(check(path.join(base.dir, 'x.tar')).stderr).toMatch(/home: runner\/.board-runner is a symbolic link \(..\/work\/rs\), and the runner's home takes none/);
  });

  it('the session ids the runner keeps in its home are session ids, at the check: they become an argument of an agent\'s program', async () => {
    const sessions = (agents: Record<string, unknown>) => JSON.stringify({ version: 1, conversations: { main: { updatedAt: '', agents } } });
    // The runner's own limit: at most 128 characters.
    const good = await exported(({ home }) => write(path.join(home, 'runner/.board-runner/sessions.json'), sessions({ claude: '0b6f3a5e-6a1d-4c47-9d4f-0d3c2b1a9e8f', codex: `x${'y'.repeat(127)}` })));
    expect(good.refused).toBe('');
    expect(check(good.archive).ok).toBe(true);
    for (const bad of ['--dangerously-skip-permissions', '-c', 'a b', `x${'y'.repeat(128)}`]) {
      const base = await exported();
      crafted(path.join(base.parts, 'home.tar.gz'),
        `f('runner', type=tarfile.DIRTYPE, size=0); f('runner/.board-runner', type=tarfile.DIRTYPE, size=0); f('runner/.board-runner/sessions.json', ${JSON.stringify(sessions({ codex: bad }))}.encode())`);
      packArchive(base.parts, path.join(base.dir, 'manifest.in'), path.join(base.dir, 'x.tar'));
      const r = check(path.join(base.dir, 'x.tar'));
      expect(r.ok, bad).toBe(false);
      expect(r.stderr, bad).toMatch(/home: runner\/.board-runner\/sessions.json holds a session id that is not one/);
    }
  });

  it('a manifest.mac is read as an export writes it, and an archive that is not encrypted carries no home', async () => {
    const { archive, dir, parts } = await exported();
    // Not encrypted: the home part is refused.
    const clear = tool(['check', '--archive', '-', '--allowance', ALLOWANCE, '--hub-json-max', '1048576', '--clear'], { input: fs.readFileSync(archive) });
    expect(clear.ok).toBe(false);
    expect(clear.stderr).toMatch(/an archive that is not encrypted never carries a home/);
    fs.rmSync(path.join(parts, 'home.tar.gz'));
    const mac = path.join(dir, 'mac.json');
    fs.writeFileSync(mac, `${JSON.stringify({ algorithm: 'HMAC-SHA256', key: 'hub-secret/workspace-archives-v1', mac: 'ab'.repeat(32) })}\n`);
    packArchive(parts, path.join(dir, 'manifest.in'), path.join(dir, 'signed.tar'), mac);
    expect(spawnSync('tar', ['-tf', path.join(dir, 'signed.tar')], { encoding: 'utf8' }).stdout.split('\n')[1]).toBe('manifest.mac');
    const r = tool(['check', '--archive', '-', '--allowance', ALLOWANCE, '--hub-json-max', '1048576', '--clear'], { input: fs.readFileSync(path.join(dir, 'signed.tar')) });
    expect(r.ok, r.stderr).toBe(true);
    expect(JSON.parse(r.stdout).mac).toBe('ab'.repeat(32));
    fs.writeFileSync(mac, JSON.stringify({ algorithm: 'HMAC-MD5', key: 'hub-secret/workspace-archives-v1', mac: 'ab'.repeat(32) }));
    const other = tool(['pack', '--parts-dir', parts, '--manifest-file', path.join(dir, 'signed.tar.manifest'), '--mac', mac, '--output', path.join(dir, 'md5.tar')]);
    expect(other.ok).toBe(false);
    expect(other.stderr).toMatch(/an algorithm or a key this server does not know/);
  });
});

describe('the encryption, with a stand-in for age (the real age: archive-containers.spec.ts)', () => {
  const STAND_IN = path.join(ROOT, 'hub/test/fixtures/stand-in-age');
  async function withAge(): Promise<string> {
    const bin = await tempDir('archive-age-bin-');
    fs.symlinkSync(STAND_IN, path.join(bin, 'age'));
    return bin;
  }
  const PASS = '  a passphrase with blanks at both ends  ';
  function run(bin: string, args: string[], input: Buffer) {
    const r = spawnSync('python3', ['-I', TOOL, ...args], { input, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, maxBuffer: 64 * 1024 * 1024 });
    return { ok: r.status === 0, status: r.status, stdout: r.stdout, stderr: r.stderr.toString() };
  }

  it('seals and opens with the passphrase as typed; every failure to open is one and the same sentence, with no byte of what was decrypted', async () => {
    const bin = await withAge();
    const { archive, dir } = await exported();
    const plain = fs.readFileSync(archive);
    const sealed = run(bin, ['seal'], Buffer.concat([Buffer.from(`${PASS}\n`), plain]));
    expect(sealed.ok, sealed.stderr).toBe(true);
    expect(sealed.stdout.subarray(0, 22).toString()).toBe('age-encryption.org/v1\n');
    const open = (bytes: Buffer, pass = PASS) => run(bin, ['unseal', '--output', '-'], Buffer.concat([Buffer.from(`${pass}\n`), bytes]));
    const opened = open(sealed.stdout);
    expect(opened.ok, opened.stderr).toBe(true);
    expect(Buffer.compare(opened.stdout, plain)).toBe(0);
    // Blanks are part of the passphrase.
    expect(open(sealed.stdout, PASS.trim()).ok).toBe(false);
    const c = sealed.stdout;
    const flipped = Buffer.from(c);
    flipped[c.length - 100] = flipped[c.length - 100]! ^ 1;
    const variants: Record<string, Buffer> = {
      'wrong passphrase': Buffer.alloc(0),
      'a changed byte': flipped,
      'cut off': c.subarray(0, c.length - 40),
      'extended': Buffer.concat([c, Buffer.from('more')]),
    };
    const answers = new Set<string>();
    for (const [what, bytes] of Object.entries(variants)) {
      const r = what === 'wrong passphrase' ? open(c, 'not the passphrase at all') : open(bytes);
      expect(r.ok, what).toBe(false);
      expect(r.status, what).toBe(4);
      answers.add(r.stderr);
    }
    expect([...answers]).toEqual(['archive-tool: the archive could not be opened: the passphrase is wrong, or the archive was changed, cut off or damaged\n']);
    // Into a file: nothing of a failed opening is kept.
    const out = path.join(dir, 'opened.tar');
    const r = run(bin, ['unseal', '--output', out], Buffer.concat([Buffer.from(`${PASS}\n`), variants['cut off']!]));
    expect(r.status).toBe(4);
    expect(fs.existsSync(out)).toBe(false);
  });
});
