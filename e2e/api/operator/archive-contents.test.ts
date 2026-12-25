// What an archive of an account brings along: on the same server everything, on another one nothing that names
// other people or opens the account to them. What it never holds stays on the server with the account.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ARCHIVED_AT, exported, imported, lived, serverOf, type Archive } from '../support/archives.ts';
import { boardFiles } from '../support/board.ts';
import { upload } from '../support/database-world.ts';
import { idFor } from '../support/numbers.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let file: Archive;

const does = async (method: string, url: string, body?: unknown, as = 'alice') => {
  const answer = await world.api(method, url, { as, body });
  expect(answer.status, `${method} ${url} ${answer.text}`).toBeLessThan(300);
  return answer.body;
};

/** Alice shares the tile `todo` in every way there is, and has a page; and the archive has something of all else, too. */
beforeEach(async () => {
  world = await serverOf(['alice', 'bob', 'carol'], { at: ARCHIVED_AT });
  await upload(world, 'alice', boardFiles());
  await does('PUT', '/api/data/todo', { items: ['Write an archive'] });
  const { id } = await does('POST', '/api/lists', { name: 'Family' });
  await does('PUT', `/api/lists/${id}/members/bob`);
  await does('PUT', '/api/shares/todo', { lists: [{ id, access: 'edit' }], instance: 'view', page: true });
  await does('PUT', '/api/shares/todo/people/carol', { access: 'view' });
  await does('POST', '/api/shares/todo/public-link');
  await does('POST', '/api/widgets/todo/push-address');
  await does('PUT', '/api/me/page', { enabled: true, about: 'Alice and her board', indexing: true, listed: true });
  await does('PUT', '/api/me/embed-hosts', { hosts: ['example.com'] });
  file = lived((await exported(world, 'alice', { encrypted: true })).file);
});
afterEach(closeWorlds);

const encrypted = async (from = world, handle = 'alice') => (await exported(from, handle, { encrypted: true })).file;
/** Lists and routines have new numbers after an import; here they go by their names. */
const byName = (archive: Archive): Archive => {
  const named = [...archive.shares.lists.map(({ id, name }: any) => [id, name]), ...archive.routines.map(({ id, title }: any) => [id, title])];
  return JSON.parse(named.reduce((text, [id, name]) => text.replaceAll(`"${id}"`, `"${name}"`), JSON.stringify(archive)));
};
const log = (from: World, how: string) =>
  (from.db.prepare('SELECT change FROM share_log WHERE owner_id = ? AND change LIKE ? ORDER BY rowid').all(idFor('alice'), `From an archive, ${how}: %`) as { change: string }[]).map(({ change }) => change.slice(change.indexOf(': ') + 2));
/** What is said is a list of things, one of each area after the other. */
const inAnyOrder = (said: string[]) => said.toSorted();
const linkWorks = async (token: string) => (await world.api('GET', `/api/public/${token}`)).status === 200;

describe('on the same server', () => {
  const restored = (archive: Archive, more: object = {}) => imported(world, 'alice', archive, { signs: world, encrypted: true, how: ['--replace'], ...more });

  test('everything comes back as it was', async () => {
    expect(await restored(file)).toMatchObject({ restore: true, signed: true, sameServer: true, leftOut: [], broughtBack: [] });
    const after = await encrypted();
    expect(byName(after)).toEqual(byName(file));
    // And it is what the people see.
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body).toMatchObject({ timezone: 'Europe/Berlin', language: 'de' });
    expect((await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', body: { items: ['By Bob'] } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shared/alice/todo/data', { as: 'carol', body: { items: ['By Carol'] } })).status).toBe(403);
    expect(await linkWorks(file.shares.publicLinks[0].token)).toBe(true);
    expect((await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).body.messages.map(({ text }: { text: string }) => text)).toEqual(file.chat.messages.slice(0, 2).map(({ text }: { text: string }) => text));
  });

  test('one that was not encrypted opens nothing: its links are made anew, and the agents sign in again', async () => {
    const { leftOut } = await restored(file, { encrypted: false });
    expect(leftOut).toEqual([
      expect.stringMatching(/^the public link of "todo" is made anew \(the archive was not encrypted/),
      expect.stringMatching(/^the push address of "todo" is made anew \(the archive was not encrypted/),
    ]);
    const { shares, pushAddresses, chat, agents } = await encrypted();
    for (const [now, before] of [[shares.publicLinks, file.shares.publicLinks], [pushAddresses, file.pushAddresses]]) expect(now[0].token).not.toBe(before[0].token);
    expect([await linkWorks(file.shares.publicLinks[0].token), await linkWorks(shares.publicLinks[0].token)]).toEqual([false, true]);
    expect([chat.sessions, agents.access]).toEqual([[], [{ ...file.agents.access[0], signedInUntil: null, counting: false }]]);
  });

  test('it says what comes back that was taken away since, before and in the log', async () => {
    const [{ id }] = file.shares.lists;
    await does('PUT', '/api/shares/todo', { lists: [{ id, access: 'edit' }], instance: false, page: false });
    await does('DELETE', `/api/lists/${id}/members/bob`);
    for (const url of ['/api/shares/todo/people/carol', '/api/shares/todo/public-link', '/api/widgets/todo/push-address']) await does('DELETE', url);
    await does('PUT', '/api/me/page', { enabled: false });
    await does('PUT', '/api/me/embed-hosts', { hosts: [] });
    const back = [
      'bob is on the list "Family" again', '"todo" is shared with carol again (view)', '"todo" is shared with everyone on this server again (view)', '"todo" is on the page again',
      'the page is on again, and listed', 'the public link of "todo" that the archive holds works again', 'the push address of "todo" that the archive holds works again', 'embeds on example.com are allowed again',
    ];
    const before = await restored(file, { how: ['--replace', '--check-only'] });
    const { broughtBack } = await restored(file);
    for (const said of [before.broughtBack, broughtBack, log(world, 'brought back')]) expect(inAnyOrder(said)).toEqual(inAnyOrder(back));
  });

  test('somebody who is another person by now does not come back', async () => {
    // Whoever had these handles then has none any more.
    file.shares.lists[0].members = [{ ...file.shares.lists[0].members[0], id: '1'.repeat(15) }, { ...file.shares.personShares[0], widget: undefined, access: undefined, sharedAt: undefined, addedAt: ARCHIVED_AT }];
    file.shares.personShares[0].id = '2'.repeat(15);
    expect((await restored(file)).leftOut).toEqual(['the list "Family" comes back without bob: that handle is another account now', '"todo" is not shared with carol again: that handle is another account now']);
    expect(await encrypted()).toMatchObject({ shares: { lists: [{ members: [{ handle: 'carol' }] }], personShares: [] } });
  });

  test('the topics of the chats that it replaces are over', async () => {
    await does('POST', '/api/chat/tiles', { widget: 'todo', title: 'Todo' });
    const own = idFor('alice');
    world.db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES (?, 'telegram', '70001', 0, ?)").run(own, ARCHIVED_AT);
    world.db.prepare("INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, tile) VALUES (?, '70001', 'for the tile', 0, 0, 1, 'todo'), (?, '70001', 'for the chat', 0, 0, 1, NULL)").run(own, own);
    await world.restart(() => world.file('alice').patchRecord('tile-chat', 'todo', { threadId: 77 }));
    await restored(file);
    expect(world.db.prepare('SELECT chat_id, thread_id, name FROM telegram_topic_ends').all()).toEqual([{ chat_id: '70001', thread_id: 77, name: 'Todo (entfernt)' }]);
    expect(world.db.prepare('SELECT body FROM telegram_outbox').all()).toEqual([{ body: 'for the chat' }]);
  });
});

test('on another server nobody has anything of it, and its person allows again what it may do', async () => {
  const there = await serverOf(['alice', 'bob', 'carol']);
  const plan = await imported(there, 'alice', file, { signs: world, encrypted: true });
  expect(plan).toMatchObject({ restore: false, signed: false, sameServer: false });
  const leftOut = [
    'the list "Family" comes without its members (bob): handles here may be other people', '"todo" was shared with carol (view): handles here may be other people', '"todo" was shared with everyone on its server (view): not here',
    'the page was on and listed: it comes back off', 'the public link of "todo" is left out', 'the push address of "todo" is left out', 'embeds on example.com are no longer allowed',
    'the routine "Morning briefing" comes back as a proposal: allow it again', 'the routine "Tidy notes" comes back as a proposal: allow it again',
    'the rule "Bob is there" is left out: it reads a tile somebody shared', 'the internet levels of the agents come back to their defaults',
  ];
  for (const said of [plan.leftOut, log(there, 'left out')]) expect(inAnyOrder(said)).toEqual(inAnyOrder(leftOut));
  expect((await there.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).status).toBe(404);

  const now = await encrypted(there);
  expect(now.shares).toMatchObject({ lists: [{ name: 'Family', members: [] }], personShares: [], instanceShares: [], publicLinks: [] });
  expect(now).toMatchObject({ page: { enabled: false, listed: false, indexing: false, about: 'Alice and her board' }, embedHosts: [], pushAddresses: [], agents: { settings: file.agents.settings, internet: null } });
  expect(now.rules).toEqual([file.rules[0]]);
  const proposed = { approved: false, allowed: null, internet: null, onEvent: false, writes: [], tell: [], wantsTell: ['telegram'] };
  expect(now.routines).toMatchObject([{ ...proposed, title: 'Morning briefing', wantsOnEvent: true, wantsWrites: ['todo'] }, { ...proposed, title: 'Tidy notes', wantsOnEvent: false, tidies: true }]);
  // What belongs to them alone is there.
  expect([now.widgetData, now.chat.messages.length, now.chat.wishes]).toEqual([file.widgetData, file.chat.messages.length, file.chat.wishes]);
});

describe('what is in no archive', () => {
  const own = idFor('alice');
  const picture = path.join('given', 'f'.repeat(24));
  const given = (id: string, at: string) => world.db.prepare("INSERT INTO given_files (id, user_id, kind, name, size, picture, type, widget, pic_key, created_at) VALUES (?, ?, 'widget', 'route-0451.png', 29, 1, 'image/png', 'todo', ?, ?)").run(id, own, id, Date.parse(at));
  /** What is on the disk of it. */
  const kept = () => ({
    tables: ['given_files', 'people_switches', 'people_answers', 'widget_origins', 'passkeys'].map((table) => world.db.prepare(`SELECT * FROM ${table}`).all().length),
    picture: fs.existsSync(path.join(world.dataDir, 'users', own, picture)),
  });

  beforeEach(async () => {
    const at = '2026-12-01T10:00:00.000Z';
    fs.mkdirSync(path.join(world.dataDir, 'users', own, 'given'), { recursive: true });
    fs.writeFileSync(path.join(world.dataDir, 'users', own, picture), 'the picture 0451');
    given('f'.repeat(24), at);
    const { db } = world;
    db.prepare("INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES (?, 'todo', ?, ?)").run(own, own, at);
    db.prepare("INSERT INTO people_answers (owner_id, widget, person_id, answer, at) VALUES (?, 'todo', ?, 'yes', ?)").run(own, idFor('bob'), at);
    db.prepare("INSERT INTO widget_origins (owner_id, widget, kind, ref, author_name, at) VALUES (?, 'todo', 'entry', 'entry-0451', 'Someone', ?)").run(own, at);
    db.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at) VALUES ('pk_0451aaaaaaaaaaaa', ?, 'credential-0451', x'00', -7, 'example.com', 'https://example.com', 'Laptop 0451', 'singleDevice', ?)").run(own, at);
  });

  test('is counted where it is of the board, and is there after everything came back', async () => {
    const { text, summary } = await exported(world, 'alice', { encrypted: true });
    for (const word of ['0451', 'alice@example.com', 'bw_', '<!doctype html>']) expect(text).not.toContain(word);
    expect(summary.kept).toEqual({ givenFiles: 1, tilePeople: 1, projects: 0, projectSettings: 0 });
    expect(JSON.parse(await world.admin('archive-target', 'alice')).kept).toEqual(summary.kept);
    await imported(world, 'alice', file, { signs: world, encrypted: true, how: ['--replace'] });
    expect(kept()).toEqual({ tables: [1, 1, 1, 1, 1], picture: true });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.todo).toBeDefined();
  });

  test('goes when another board takes the place of theirs, but for what its workspace gave since', async () => {
    const { file: carols } = await exported(world, 'carol');
    given('e'.repeat(24), '2026-12-04T12:00:00.000Z');
    expect(await imported(world, 'alice', carols, { signs: world, how: ['--replace', '--keep-since', '2026-12-04T11:00:00.000Z'] })).toMatchObject({ restore: false });
    expect(kept()).toEqual({ tables: [1, 0, 0, 0, 1], picture: false });
    expect(world.db.prepare('SELECT id FROM given_files').get()).toEqual({ id: 'e'.repeat(24) });
  });

  test('is the server’s own number, drawn once', async () => {
    const id = fs.readFileSync(path.join(world.dataDir, 'server-id'), 'utf8').trim();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    await world.restart();
    expect([file.server, (await encrypted()).server]).toEqual([id, id]);
  });
});
