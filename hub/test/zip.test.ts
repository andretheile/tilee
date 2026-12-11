// The zip writer (hub/src/zip.ts: an archive made in parts, deflated where that is smaller), opened
// by readers that are not ours: the system's `unzip` and Python's `zipfile`. Each is required where
// it is installed (the Mac and the test machine have both); a machine without one says so and the
// test of the other still runs.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { dosDay, readStoredZip, readZip, storedZip, zipEnd, zipPart, type ZipEntry } from '../src/zip.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const has = (command: string): boolean => {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' });
    return true;
  } catch (error) {
    // unzip has no --version and answers it with a usage line and 0 or 10: it is there.
    return (error as { code?: string }).code !== 'ENOENT';
  }
};
const HAS_UNZIP = has('unzip');
const HAS_PYTHON = has('python3');

/** An archive of `entries` in parts of `per` files, as the hub sends one. */
function archive(entries: readonly ZipEntry[], per: number, day = '2026-12-06'): Buffer {
  const stamp = dosDay(day);
  const records: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i += per) {
    const part = zipPart(entries.slice(i, i + per), offset, stamp);
    records.push(part.records);
    centrals.push(part.central);
    offset += part.records.byteLength;
  }
  const central = Buffer.concat(centrals);
  return Buffer.concat([...records, central, zipEnd(entries.length, central.byteLength, offset)]);
}

const random = (n: number, seed: number): Uint8Array => {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
};

const ENTRIES: ZipEntry[] = [
  { path: 'alice-tiles-2026-12-06/README.txt', bytes: new TextEncoder().encode('Hello\nHallo, Größe: ü\n') },
  { path: 'alice-tiles-2026-12-06/board.json', bytes: new TextEncoder().encode(JSON.stringify({ version: 1, pinned: [] }, null, 2).repeat(50)) },
  { path: 'alice-tiles-2026-12-06/widgets/notes/refresh.mjs', bytes: new TextEncoder().encode('#!/usr/bin/env node\nconsole.log(1)\n'), executable: true },
  { path: 'alice-tiles-2026-12-06/widgets/notes/Straße und Café.md', bytes: new TextEncoder().encode('Ümlaute im Namen\n') },
  { path: 'alice-tiles-2026-12-06/widgets/notes/empty.txt', bytes: new Uint8Array(0) },
  // Random bytes do not get smaller: stored, not deflated.
  { path: 'alice-tiles-2026-12-06/widgets/notes/noise.bin', bytes: random(300_000, 7) },
  { path: 'alice-tiles-2026-12-06/data/notes.json', bytes: new TextEncoder().encode(JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ i, text: 'same text again' })) })) },
];

describe('the zip writer, read by others', () => {
  it('reads back what it wrote, in parts, deflated and stored, with the mode of a script and UTF-8 names', () => {
    const zip = archive(ENTRIES, 3);
    const read = readZip(zip);
    expect(read.map((f) => f.path)).toEqual(ENTRIES.map((e) => e.path));
    for (const [i, entry] of ENTRIES.entries()) {
      expect(Buffer.from(read[i]!.bytes).equals(Buffer.from(entry.bytes))).toBe(true);
      expect(read[i]!.mode).toBe(entry.executable ? 0o100755 : 0o100644);
    }
    // The JSON shrank, the noise did not grow.
    expect(zip.byteLength).toBeLessThan(ENTRIES.reduce((sum, e) => sum + e.bytes.byteLength, 0));
    // The same in one part makes the same bytes.
    expect(archive(ENTRIES, 100).equals(zip)).toBe(true);
  });

  it.runIf(HAS_UNZIP)("the system's unzip tests it, lists it, and puts each file where its name says, with its mode", async () => {
    const dir = await tempDir('zip-unzip-');
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, archive(ENTRIES, 2));
    expect(execFileSync('unzip', ['-t', file], { encoding: 'utf8' })).toMatch(/No errors detected/);
    const out = path.join(dir, 'out');
    execFileSync('unzip', ['-q', file, '-d', out]);
    for (const entry of ENTRIES) {
      const there = path.join(out, ...entry.path.split('/'));
      expect(fs.readFileSync(there).equals(Buffer.from(entry.bytes))).toBe(true);
      expect(fs.statSync(there).mode & 0o111).toBe(entry.executable ? 0o111 : 0);
    }
  });

  it.runIf(HAS_PYTHON)("Python's zipfile tests it and reads every file, its name, size, date and mode", async () => {
    const dir = await tempDir('zip-python-');
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, archive(ENTRIES, 4));
    const script = [
      'import json, sys, zipfile',
      'z = zipfile.ZipFile(sys.argv[1])',
      'assert z.testzip() is None',
      'print(json.dumps([{"name": i.filename, "size": i.file_size, "date": list(i.date_time[:3]), "mode": i.external_attr >> 16, "sha": __import__("hashlib").sha256(z.read(i)).hexdigest()} for i in z.infolist()]))',
    ].join('\n');
    // -I: Python reads nothing of the folder it runs in or its environment.
    const listed = JSON.parse(execFileSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' })) as { name: string; size: number; date: number[]; mode: number; sha: string }[];
    const { createHash } = await import('node:crypto');
    expect(listed).toEqual(
      ENTRIES.map((e) => ({ name: e.path, size: e.bytes.byteLength, date: [2026, 12, 6], mode: e.executable ? 0o100755 : 0o100644, sha: createHash('sha256').update(e.bytes).digest('hex') })),
    );
  });

  it('says where it cannot go on: ZIP64 is not made', () => {
    expect(() => zipPart([{ path: 'x', bytes: new Uint8Array(1) }], 0xffffffff - 10)).toThrow(/ZIP64/);
    expect(() => zipEnd(70_000, 10, 0)).toThrow(/ZIP64/);
  });

  it('the stored archive of a contribution\'s folder is byte for byte the one expected', () => {
    const files = [{ path: 'idea/index.html', bytes: new TextEncoder().encode('<p>hi</p>') }];
    const zip = storedZip(files);
    expect(readStoredZip(zip)).toEqual(files);
    // Its CRC-32 is node:zlib's; the bytes are pinned, so that any change of the format shows.
    expect(Buffer.from(zip).toString('base64')).toBe(
      'UEsDBBQAAAgAAAAAIQBl0jdtCQAAAAkAAAAPAAAAaWRlYS9pbmRleC5odG1sPHA+aGk8L3A+UEsBAhQAFAAACAAAAAAhAGXSN20JAAAACQAAAA8AAAAAAAAAAAAAAAAAAAAAAGlkZWEvaW5kZXguaHRtbFBLBQYAAAAAAQABAD0AAAA2AAAAAAA=',
    );
  });
});
