// What the operator takes down stays down, also when the server's database is put back from a backup of
// before: the server keeps a record of it beside the database, and what was lifted since stays lifted.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { idFor } from '../support/numbers.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let record: string;
beforeEach(async () => {
  world = await createWorld();
  record = path.join(world.dataDir, 'takedowns');
  await world.addUsers('alice', 'bob');
});
afterEach(closeWorlds);

const FILE = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
interface Line {
  kind: string;
  subject: string;
  down: boolean;
  at: string;
  sha?: string;
}
const lines = (): Line[] => fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const has = (sql: string, ...values: string[]) => world.db.prepare(sql).get(...values) !== undefined;
const suspended = (handle: string) => has('SELECT 1 FROM users WHERE handle = ? AND suspended_at IS NOT NULL', handle);

/** The server's database as it is now. */
async function backupOf(): Promise<string> {
  const file = path.join(await tempDir('backup-'), 'hub.sqlite');
  world.db.prepare('VACUUM INTO ?').run(file);
  return file;
}
/** The server starts with the database of the backup, and with everything else as it is. */
const restore = (backup: string) =>
  world.restart(() => {
    world.log.length = 0;
    for (const more of ['', '-wal', '-shm']) fs.rmSync(path.join(world.dataDir, `hub.sqlite${more}`), { force: true });
    fs.copyFileSync(backup, path.join(world.dataDir, 'hub.sqlite'));
  });

/** What can be taken down: the commands, and whether it is down. */
const KINDS: [string, { take: string[]; lift: string[]; down: () => Promise<boolean> }][] = [
  ['an account', { take: ['suspend', 'alice'], lift: ['unsuspend', 'alice'], down: async () => suspended('alice') }],
  ['a file of a library of a tile', { take: ['mirror', 'block', FILE], lift: ['mirror', 'unblock', FILE], down: async () => has("SELECT 1 FROM tile_library_files WHERE path = ? AND state = 'blocked'", FILE) }],
  [
    'a tile of the library',
    {
      take: ['library', 'remove', 'st_todo'],
      lift: ['library', 'restore', 'st_todo'],
      down: async () => (await world.api('GET', '/api/library/st_todo', { as: await signedIn('bob') })).status === 404,
    },
  ],
  [
    'a gallery',
    {
      take: ['galleries', 'hide', 'product'],
      lift: ['galleries', 'show', 'product'],
      down: async () => /product.*hidden|hidden.*product/is.test(await world.admin('galleries')),
    },
  ],
];
async function signedIn(handle: string): Promise<string> {
  await world.session(handle);
  return handle;
}

describe.each(KINDS)('%s', (_, { take, lift, down }) => {
  it('taken down since the backup is taken down again when the server starts with it, once', async () => {
    const backup = await backupOf();
    expect(await down()).toBe(false);
    await world.admin(...take);
    expect(await down()).toBe(true);
    await restore(backup);
    expect([await down(), world.logged('takedown.restored').length]).toEqual([true, 1]);
    await world.restart(() => void (world.log.length = 0));
    expect([await down(), world.logged('takedown.')]).toEqual([true, []]);
  });

  it('lifted since stays lifted', async () => {
    const backup = await backupOf();
    await world.admin(...take);
    await world.admin(...lift);
    expect(lines().map((line) => line.down)).toEqual([false]);
    await restore(backup);
    expect([await down(), world.logged('takedown.')]).toEqual([false, []]);
  });
});

describe('the record', () => {
  it('of something lifted after the backup leaves it as the backup has it, and the log says how to lift it again', async () => {
    await world.admin('suspend', 'alice');
    const backup = await backupOf();
    await world.admin('unsuspend', 'alice');
    await restore(backup);
    expect(suspended('alice')).toBe(true);
    expect(world.logged('takedown.lifted-but-down')).toEqual([expect.stringMatching(/@alice\b.*unsuspend alice/)]);
    expect(lines()).toEqual([expect.objectContaining({ kind: 'account', subject: idFor('alice'), down: false })]);
  });

  it('is made up when the server starts, of what is down and does not stand in it; nobody else reads it', async () => {
    await world.admin('suspend', 'alice');
    await world.restart(() => fs.rmSync(record));
    expect(lines()).toEqual([expect.objectContaining({ kind: 'account', subject: idFor('alice'), down: true })]);
    expect(fs.statSync(record).mode & 0o777).toBe(0o600);
  });

  it('may name what the database does not have: it stays noted', async () => {
    const at = new Date(await world.now()).toISOString();
    const sha = 'b'.repeat(64);
    const noted = [
      { kind: 'account', subject: '999999999999999', down: true, at },
      { kind: 'library', subject: 'le_AAAAAAAAAAAA', down: true, at },
      { kind: 'library', subject: 'st_nothing', down: true, at },
      // A file of a library is blocked before anybody asked for it, with its bytes.
      { kind: 'mirror', subject: FILE, down: true, at, sha },
    ];
    await world.restart(() => fs.writeFileSync(record, `${noted.map((line) => JSON.stringify(line)).join('\n')}\nnot json\n{"kind":"account","subject":"x"}\n`));
    expect(world.db.prepare('SELECT state, sha256 FROM tile_library_files WHERE path = ?').get(FILE)).toEqual({ state: 'blocked', sha256: sha });
    expect([world.logged('takedown.file-lines-skipped'), world.logged('takedown.restored')]).toEqual([[expect.stringMatching(/\b2\b/)], [expect.stringContaining(FILE)]]);
    expect(lines().map(({ subject }) => subject).sort()).toEqual(noted.map(({ subject }) => subject).sort());
  });

  it('that cannot be read stops nothing but a lifting, and is left as it is until it is moved aside', async () => {
    await world.admin('suspend', 'alice');
    await world.restart(() => {
      fs.rmSync(record);
      fs.mkdirSync(record);
    });
    expect(world.logged('takedown.')).toEqual([expect.stringMatching(/^takedown\.file-failed\b.*takedowns/)]);
    expect(fs.statSync(record).isDirectory()).toBe(true);
    // Lifted without a note, the next backup that is put back would take it down.
    const refused = await world.tryAdmin('unsuspend', 'alice');
    expect([refused.code, refused.err.join(' '), suspended('alice')]).toEqual([1, expect.stringContaining(record), true]);
    const taken = await world.tryAdmin('suspend', 'bob');
    expect([taken.code, taken.err.join(' '), suspended('bob')]).toEqual([0, expect.stringContaining(record), true]);
    fs.renameSync(record, `${record}.aside`);
    await world.admin('unsuspend', 'alice');
    await world.restart();
    expect(lines().map(({ subject, down }) => [subject, down]).sort()).toEqual([[idFor('alice'), false], [idFor('bob'), true]].sort());
  });

  it('is at most 4 MB: what was lifted goes first, then what was taken down the longest ago', async () => {
    const MOST = 4 * 1024 * 1024;
    const count = Math.ceil((MOST / 4000) * 1.3);
    const now = await world.now();
    const long = 'x'.repeat(4000);
    const many = Array.from({ length: count }, (_, i): Line => ({ kind: 'mirror', subject: `/npm/${i}@1.0.0/${long}.js`, down: i % 10 !== 9, at: new Date(now - (count - i) * 1000).toISOString() }));
    const written = (line: Line) => `${JSON.stringify(line)}\n`;
    let size = 0;
    const first = many.filter((line) => (size += written(line).length) <= MOST);
    // To the last byte: one more is too much.
    const rest: Line = { kind: 'mirror', subject: '/npm/rest@1.0.0/', down: true, at: new Date(now).toISOString() };
    const room = MOST - first.map(written).join('').length - written(rest).length;
    if (room >= 0) first.push({ ...rest, subject: `${rest.subject}${'x'.repeat(room)}` });
    fs.writeFileSync(record, first.map(written).join(''));
    await world.admin('suspend', 'alice');
    await world.admin('suspend', 'bob');
    expect(fs.statSync(record).size).toBeLessThanOrEqual(MOST);
    const kept = lines();
    const down = first.filter((line) => line.down).map(({ subject }) => subject);
    const lifted = first.filter((line) => !line.down).map(({ subject }) => subject);
    const subjects = kept.map(({ subject }) => subject);
    expect([subjects.includes(idFor('alice')), subjects.includes(idFor('bob'))]).toEqual([true, true]);
    // One of those that were lifted made room; none that is still down did.
    expect([down.every((subject) => subjects.includes(subject)), subjects.includes(lifted[0]!), subjects.includes(lifted.at(-1)!)]).toEqual([true, false, true]);
  });
});
