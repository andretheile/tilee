// An archive is taken for hostile: whatever in it the server itself would not take refuses it whole, before
// anything is changed; and what an account has is replaced only by who says so.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { exported, imported, lived, serverOf, tryImport, type Archive } from '../support/archives.ts';
import { boardFiles } from '../support/board.ts';
import { upload } from '../support/database-world.ts';
import { idFor } from '../support/numbers.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let file: Archive;
afterEach(closeWorlds);

const start = async (env: Record<string, string> = {}) => {
  world = await serverOf(['alice'], { env });
  file = lived((await exported(world, 'alice', { encrypted: true })).file);
};
const data = (widget: string, bytes: number) => ({ widget, json: JSON.stringify({ pad: 'x'.repeat(bytes) }), updatedAt: '2026-12-01T00:00:00.000Z', bySelf: true, goneSince: null });
/** Why it is not taken. */
async function refused(archive: Archive, ...how: string[]): Promise<string> {
  const { code, err } = await tryImport(world, 'alice', archive, { how });
  expect(code).toBe(1);
  return err.join('\n');
}

describe('it is not taken with', () => {
  beforeEach(() => start());
  const [message, routine, rule] = [(part: object) => ({ chat: { ...file.chat, messages: [{ ...file.chat.messages[0], ...part }] } }), (part: object) => ({ routines: [{ ...file.routines[0], ...part }] }), (part: object) => ({ rules: [{ ...file.rules[0], ...part }] })];
  const chat = (part: object) => ({ chat: { ...file.chat, ...part } });
  const chosen = (by: unknown) => ({ agents: { ...file.agents, chosen: { agent: 'claude', by } } });
  const shares = (part: object) => ({ shares: { ...file.shares, ...part } });
  const at = '2026-12-01T00:00:00.000Z';

  const WRONG: Record<string, [() => object, RegExp][]> = {
    'a part that no archive has': [[() => ({ extra: 1 }), /hub\.json/]],
    'data of a tile twice, or too large': [[() => ({ widgetData: [data('one', 1), data('one', 1)] }), /twice/], [() => ({ widgetData: [data('big', 1024 * 1024)] }), /longer than 1048576 bytes/]],
    'somebody who is no account': [[() => shares({ lists: [{ id: 'l1', name: 'Family', createdAt: at, members: [{ id: '../x', handle: 'mallory', addedAt: at }] }] }), /lists\.0\.members\.0\.id: not the number of an account/]],
    'a token, and says that it has none': [[() => ({ withTokens: false, ...shares({ publicLinks: [{ widget: 'todo', token: 'q'.repeat(43), createdAt: at }] }) }), /holds no tokens, and holds some/]],
    // It goes to the agent's program as an argument.
    'a session that is no number of one': ['-c', `x${'y'.repeat(128)}`].map((session) => [() => chat({ sessions: [{ conversation: 'builder', session, fresh: false }] }), /not a session id/]),
    'a message that no server writes': [
      [() => message({ notice: 'other' }), /messages\.0\W+notice/],
      [() => message({ textSaid: { code: 'no code' } }), /not the code of a text/],
      [() => message({ attachments: [{ id: 'up_1', name: 'x.png', size: 1, type: 'image/png', preview: 'data:text/html;base64,PGI+' }] }), /not a preview the page makes/],
      [() => message({ offers: [{ entry: '../x', sentence: '' }] }), /not an entry of a library/],
      [() => message({ prepared: ['../x'] }), /not a (widget|tile's) name/],
      [() => message({ next: ['two\nlines'] }), /not a next step/],
      [() => message({ contents: [{ tile: 'todo', changes: null }] }), /messages\.0/],
      [() => message({ conversation: 'assistant:Bad Name' }), /hub\.json/],
    ],
    'chats of tiles, or words for an assistant, that do not fit together': [
      [() => chat({ tileChats: [...file.chat.tileChats, ...file.chat.tileChats] }), /twice/],
      [() => chat({ tileChats: [] }), /names the tile chat of "todo"/],
      [() => chat({ wishes: [...file.chat.wishes, ...file.chat.wishes] }), /twice/],
      [() => chat({ wishes: [{ ...file.chat.wishes[0], text: 'x'.repeat(1001) }] }), /not words on how an assistant should be/],
    ],
    'a routine that nobody could make': [
      ...[1, 0, -5].map((minutes): [() => object, RegExp] => [() => routine({ schedule: { kind: 'every', minutes } }), /routines\.0\.schedule.*minutes must be at least 15/]),
      [() => routine({ schedule: { kind: 'daily' } }), /schedule/],
      [() => routine({ internet: 'everything' }), /internet/],
    ],
    'a rule that nobody could make': [
      [() => rule({ rule: { ...file.rules[0].rule, then: 'mail' } }), /rules\.0/],
      [() => rule({ rule: { ...file.rules[0].rule, gap: 'a\u202eb' } }), /rules\.0/],
      [() => rule({ tiles: file.rules[0].tiles.slice(1) }), /rules\.0/],
      [() => rule({ watched: true }), /rules\.0/],
      [() => ({ rules: Array.from({ length: 21 }, () => file.rules[0]) }), /rules/],
    ],
    'an agent, and not who chose it': [null, 'auto'].map((by) => [() => chosen(by), /hub\.json: agents\.chosen\.by: /]),
  };
  test.each(Object.keys(WRONG))('%s', async (what) => {
    for (const [change, why] of WRONG[what]!) expect(await refused({ ...file, ...change() }, '--check-only')).toMatch(why);
  });
});

test('who chose the agent comes along, and a model that is not known here is the default', async () => {
  await start();
  await upload(world, 'alice', boardFiles());
  const none = { model: null, effort: null };
  const settings = [{ agent: 'claude', settings: { builder: { model: 'opus', effort: 'endless' }, assistant: { model: '--help me', effort: null }, routine: { model: 'sonnet', effort: 'low' } } }];
  for (const by of ['user', 'only', 'takeover']) {
    await imported(world, 'alice', { ...file, agents: { ...file.agents, chosen: { agent: 'claude', by }, settings } }, { how: ['--replace'] });
    expect((await exported(world, 'alice')).file.agents).toMatchObject({ chosen: { agent: 'claude', by }, settings: [{ agent: 'claude', settings: { builder: none, assistant: none, routine: { model: 'sonnet', effort: 'low' } } }] });
  }
});

describe('what the account has', () => {
  const stored = async (tile: string) => (await world.api('GET', `/api/data/${tile}`, { token: 'alice' })).body.data;

  test('is replaced only with --replace, but for what its workspace wrote since', async () => {
    await start();
    await upload(world, 'alice', boardFiles());
    const write = async (tile: string, value: string) => expect((await world.api('PUT', `/api/data/${tile}`, { token: 'alice', body: { by: value } })).status).toBe(200);
    await write('todo', 'the runner before');
    await write('notes', 'the runner before');
    file = { ...file, widgetData: [data('todo', 3), data('notes', 3)] };
    expect(await refused(file)).toMatch(/has data on this hub that the import would replace; give --replace/);
    const since = new Date((await world.pass(1000)) - 500).toISOString();
    await write('todo', 'the new runner');
    expect(await imported(world, 'alice', file, { how: ['--replace', '--keep-since', since] })).toMatchObject({ keptNewer: ['todo'] });
    expect([await stored('todo'), await stored('notes')]).toEqual([{ by: 'the new runner' }, { pad: 'xxx' }]);
  });

  test('has the room of any account, also with what it holds after an import', async () => {
    await start({ DATA_LIMIT_MB: '1' });
    await upload(world, 'alice', boardFiles());
    const large = { ...file, widgetData: [data('todo', 600_000), data('notes', 600_000)] };
    for (const how of [['--check-only'], []]) expect(await refused(large, '--replace', ...how)).toMatch(/exceeds this server's data limit/);
    await imported(world, 'alice', { ...file, widgetData: [data('todo', 900_000)] }, { how: ['--replace'] });
    const { status, body } = await world.api('PUT', '/api/data/notes', { token: 'alice', body: { pad: 'z'.repeat(200_000) } });
    expect([status, body.error.code]).toEqual([413, 'storage_full']);
  });

  test('keeps its administrator’s word on the builder', async () => {
    await start({ ADMINS: 'ruth' });
    await world.addUser('ruth');
    const builds = async () => (await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder === undefined;
    const switched = async (on: boolean) => expect((await world.api('PUT', '/api/admin/accounts/alice/builder', { as: 'ruth', body: { on } })).status).toBe(200);
    await switched(false);
    const { text, file: without } = await exported(world, 'alice');
    expect(text).not.toMatch(/builder_?off|noBuilder|new_builder/i);
    await switched(true);
    await imported(world, 'alice', without, { signs: world, how: ['--replace'] });
    expect(await builds()).toBe(true);
    await switched(false);
    await imported(world, 'alice', without, { signs: world, how: ['--replace'] });
    expect(await builds()).toBe(false);
  });
});

test('while a board waits to be handed over to the workspace there is neither an archive nor an import', async () => {
  await start();
  const waits = async (version: string | null) => {
    world.db.prepare('UPDATE users SET board_handover = ? WHERE id = ?').run(version, idFor('alice'));
    expect(JSON.parse(await world.admin('archive-target', 'alice')).handover).toBe(version !== null);
    return [await world.tryAdmin('export-account', 'alice'), await tryImport(world, 'alice', file, { how: ['--check-only'] })];
  };
  for (const run of await waits('ab'.repeat(20))) expect(run).toMatchObject({ code: 1, err: [expect.stringMatching(/the board of "alice" waits to be handed over.*hub admin end-handover alice/)] });
  expect((await waits(null)).map(({ code }) => code)).toEqual([0, 0]);
});
