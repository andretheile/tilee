// The library: a copy that a workspace prepared, which its owner alone sees, judged; the offer of exactly
// what they were shown; the next version of an entry; the limits; and how an entry goes, withdrawn by its
// owner, removed by an administrator or with the account. What is wrong with a copy is in checked.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { counts, Library, REFRESHES, SCRIPT, TALLY, tally } from '../support/library.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { LIBRARY_CONSENT_VERSION } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const AT = '2026-12-10T10:00:00.000Z';
const HOUR = 60 * 60_000;

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld({ at: AT });
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(closeWorlds);

const rows = (sql: string) => world.db.prepare(sql).all() as Record<string, any>[];

describe('a prepared copy', () => {
  it('is its owner’s alone, who hears of it and sees it judged, until the workspace has it no more', async () => {
    const page = await world.shell('alice');
    await library.upload('alice', 'tally', tally(), { hash: 'a'.repeat(64) });
    await page.waitFor(({ event }) => event === 'offers');
    expect((await world.api('GET', '/api/workspace/offers', { token: 'alice' })).body).toEqual({ offers: [{ widget: 'tally', hash: 'a'.repeat(64) }] });
    const shown = await library.prepared('alice');
    expect(shown).toMatchObject({ widget: 'tally', commit: 'abc1234', title: 'Tally', description: 'Counts what you tap', example: { count: 3 }, problems: [], hasScript: false, entry: null });
    expect(shown.preview).toMatch(/\/l\/[A-Za-z0-9_-]+\/$/);
    expect((await library.tryPrepared('bob')).status).toBe(404);
    await library.drop('alice', 'tally');
    expect((await library.tryPrepared('alice')).status).toBe(404);
  });

  it('holds only a tile’s files, each once and at most 256 KB, 512 KB together; and there are 50 of them', async () => {
    const refused = async (files: ReturnType<typeof tally>, tile = 'tally') => {
      const answer = await library.tryUpload('alice', tile, files);
      return [answer.status, codeOf(answer)];
    };
    for (const name of ['notes.txt', '../x', 'refresh.mjs/x', 'widgets/a/index.html', 'example.json.bak', '.hidden']) expect(await refused(tally({ [name]: 'x' })), name).toEqual([400, 'invalid_path']);
    expect((await refused([...tally(), { path: 'index.html', content: 'again' }]))[0]).toBe(400);
    expect((await refused(tally(), 'Not_A_Name'))[0]).toBe(400);
    // More files than a copy can have.
    expect((await refused(Array.from({ length: 9 }, (_, i) => ({ path: `refresh.x${i}`, content: 'x' }))))[0]).toBe(400);
    expect((await refused(tally({ 'refresh.mjs': 'x'.repeat(256 * 1024 + 1) })))[0]).toBe(413);
    const large = 'y'.repeat(200 * 1024);
    expect((await refused(tally({ 'index.html': large, 'refresh.mjs': large, 'connect.mjs': large })))[0]).toBe(413);
    for (let i = 0; i < 50; i++) await library.upload('alice', `w${i}`);
    expect(await refused(tally(), 'w50')).toEqual([409, 'too_many_prepared']);
    await library.upload('alice', 'w49', tally(counts(4)));
  });

  it('comes with what its runner found wrong, of which the server takes what a runner can know', async () => {
    const problems = [{ file: 'example.json', line: 2, reason: 'secret_value', secret: 'TALLY_KEY' }, { file: 'notes.txt', line: null, reason: 'not_allowed' }, { file: 'a', line: 1, reason: 'email' }, { file: 'b', line: -3, reason: 'link' }, { file: 'x', reason: 'made_up' }];
    await library.upload('alice', 'tally', tally(), { problems });
    const shown = (await library.prepared('alice')).problems.map(({ file, line, reason, messageSaid }) => [file, line, reason, messageSaid?.code]);
    expect(shown.sort()).toEqual([['b', null, 'link', 'library.problem.link'], ['example.json', 2, 'secret_value', 'library.problem.secret_value'], ['notes.txt', null, 'not_allowed', 'library.problem.not_allowed']]);
  });
});

describe('an offer', () => {
  it('makes an entry of what was shown, with the consent, the time and who gave it, which others see as its owner’s', async () => {
    const made = await library.offer('alice', 'tally', tally({ 'refresh.mjs': SCRIPT }, { refresh: { ...REFRESHES.refresh, secrets: ['TALLY_KEY'] } }));
    expect(made).toMatchObject({ id: expect.stringMatching(/^le_[A-Za-z0-9_-]{12}$/), version: 1, title: 'Tally', by: { name: 'Alice Example' }, hasScript: true, contacts: ['api.example.org'], wantsSecrets: ['TALLY_KEY'], mine: true, starter: false, widget: 'tally', taken: 0, offeredAt: AT });
    expect([made.files.map(({ path }) => path), made.example]).toEqual([['index.html', 'widget.json', 'refresh.mjs'], { count: 3 }]);
    expect(rows('SELECT consent, offered_by, offered_at FROM library_versions')).toEqual([{ consent: LIBRARY_CONSENT_VERSION, offered_by: idFor('alice'), offered_at: AT }]);
    expect(await library.entry('bob', made.id)).toMatchObject({ id: made.id, mine: false, by: { name: 'Alice Example' } });
    expect(await library.ids('bob')).toContain(made.id);
  });

  it('of the same tile is the next version of its entry, and the dialog says before it what changes', async () => {
    const made = await library.offer('alice', 'tally', tally({ 'refresh.mjs': SCRIPT }, { refresh: { ...REFRESHES.refresh, secrets: ['TALLY_KEY'] } }));
    await library.upload('alice', 'tally', tally(counts(4)));
    const shown = await library.prepared('alice');
    expect(shown.entry).toMatchObject({ id: made.id, version: 1, same: false, removed: false });
    expect(shown.changes).toEqual({ since: 1, page: false, scripts: [{ path: 'refresh.mjs', kind: 'refresh', change: 'removed' }], secretsAdded: [], secretsRemoved: ['TALLY_KEY'], hostsAdded: [], dataVersion: null, card: false, example: true, playbook: false });
    // When the tile was last changed is known once its workspace told the history.
    expect([shown.preparedAt, shown.tileChangedAt]).toEqual([AT, null]);
    const at = '2026-12-09T10:00:00.000Z';
    const commit = { sha: 'abc1234', message: 'Tally', at, author: 'agent' };
    expect((await world.api('PUT', '/api/workspace/history', { token: 'alice', body: { head: 'abc1234', commits: [{ ...commit, widgets: ['tally'] }], widgets: { tally: [commit] } } })).status).toBe(200);
    expect((await library.prepared('alice')).tileChangedAt).toBe(at);

    expect((await library.tryOffer('alice', 'tally', shown.shown)).body).toMatchObject({ id: made.id, version: 2, hasScript: false, example: { count: 4 } });
    expect(await library.prepared('alice')).toMatchObject({ entry: { id: made.id, version: 2, same: true }, changes: null });
    // With nothing prepared any more, the refusal names the entry.
    await library.drop('alice', 'tally');
    const none = await library.tryPrepared('alice');
    expect([none.status, none.body]).toEqual([404, expect.objectContaining({ error: expect.objectContaining({ code: 'not_prepared' }), entry: expect.objectContaining({ id: made.id, version: 2, same: false, removed: false }), tileChangedAt: at })]);
    // What is left of the version before is that it was, without its files.
    expect(rows('SELECT version, files FROM library_versions ORDER BY version')).toEqual([{ version: 1, files: '[]' }, { version: 2, files: expect.stringContaining('index.html') }]);
  });

  it('is refused for a copy that is another one by now, which comes with the refusal; for an old consent; and for nothing prepared', async () => {
    await library.upload('alice', 'tally');
    const { shown } = await library.prepared('alice');
    await library.upload('alice', 'tally', tally(counts(99)));
    const refused = await library.tryOffer('alice', 'tally', shown);
    expect([refused.status, codeOf(refused), refused.body.prepared.example]).toEqual([409, 'changed', { count: 99 }]);
    expect(refused.body.prepared.shown).not.toBe(shown);
    const old = await library.tryOffer('alice', 'tally', refused.body.prepared.shown, '0');
    expect([old.status, codeOf(old), old.body.consent]).toEqual([409, 'consent_outdated', { version: LIBRARY_CONSENT_VERSION, text: expect.stringContaining('I offer this tile') }]);
    expect((await library.tryOffer('alice', 'other', shown)).status).toBe(404);
    expect(rows('SELECT id FROM library_entries')).toEqual([]);
  });

  it('is refused for a copy with a fault, with the list that the dialog showed', async () => {
    await publish(world, 'alice', { 'board.json': '{"version":1}', 'widgets/tally/widget.json': '{"title":"Tally"}', 'widgets/tally/index.html': '<p>' });
    expect((await world.api('PUT', '/api/data/tally', { as: 'alice', body: { count: 3, owner: 'Alice in Wonderland' } })).status).toBe(200);
    await library.upload('alice', 'tally', tally({ 'example.json': '{\n  "count": 3,\n  "owner": "Alice in Wonderland",\n  "mail": "alice@example.org"\n}\n' }));
    const { problems, shown } = await library.prepared('alice');
    expect(problems.map(({ file, line, reason }) => [file, line, reason])).toEqual([['example.json', 3, 'owner_data'], ['example.json', 4, 'email']]);
    const refused = await library.tryOffer('alice', 'tally', shown);
    expect([refused.status, codeOf(refused), refused.body.problems]).toEqual([422, 'not_offerable', problems]);
    expect(rows('SELECT id FROM library_entries')).toEqual([]);
  });

  it('with instructions for an assistant keeps them for the gallery: others see that they are there, and not what they say', async () => {
    const playbook = '# Tally\n\nThe tile counts taps. Answer with the count.\n';
    await library.upload('alice', 'tally', tally({ 'playbook.md': playbook }));
    expect((await library.prepared('alice')).files.map(({ path }) => path)).toEqual(['index.html', 'widget.json', 'example.json', 'playbook.md']);
    const made = await library.offer('alice', 'tally', tally({ 'playbook.md': playbook }));
    expect([made.playbook, rows('SELECT files FROM library_versions')[0]!.files]).toEqual([true, expect.stringContaining('playbook.md')]);
    const listed = await library.entries('bob');
    expect(['st_weather', made.id].map((id) => listed.find((entry) => entry.id === id)!.playbook)).toEqual([undefined, true]);
    const seen = await library.entry('bob', made.id);
    expect([seen.playbook, seen.files.map(({ path }) => path)]).toEqual([true, ['index.html', 'widget.json']]);
    // A copy that changes nothing but them says so.
    await library.upload('alice', 'tally', tally({ 'playbook.md': `${playbook}Count from zero.\n` }));
    expect((await library.prepared('alice')).changes).toMatchObject({ page: false, example: false, card: false, playbook: true });
  });
});

describe('how many', () => {
  it('ten offers an hour, those that were withdrawn included, which is looked at before the copy is judged', async () => {
    const page = await world.shell('bob');
    const heard = () => page.events.filter(({ event }) => event === 'library').length;
    const before = heard();
    for (let i = 0; i < 10; i++) await library.withdraw('alice', (await library.offer('alice', 'tally')).id);
    // Everybody hears of each.
    await world.settled();
    expect(heard() - before).toBe(20);
    const { shown } = await library.prepared('alice');
    const refused = await library.tryOffer('alice', 'tally', shown);
    expect([refused.status, codeOf(refused)]).toEqual([429, 'too_many_offers']);
    // Its faults are not looked for first.
    await library.upload('alice', 'tally', tally({ 'example.json': '{ "mail": "alice@example.org" }' }));
    const faulty = await library.prepared('alice');
    expect([faulty.problems.length, codeOf(await library.tryOffer('alice', 'tally', faulty.shown))]).toEqual([1, 'too_many_offers']);
    await world.pass(HOUR);
    expect(codeOf(await library.tryOffer('alice', 'tally', faulty.shown))).toBe('not_offerable');
  });

  it('fifty entries of a person', async () => {
    for (let i = 0; i < 50; i++) {
      if (i > 0 && i % 10 === 0) await world.pass(HOUR);
      await library.offer('alice', `w${i}`);
      // The workspace has the copy no more: fifty of those are kept.
      await library.drop('alice', `w${i}`);
    }
    await world.pass(HOUR);
    await library.upload('alice', 'w50');
    const refused = await library.tryOffer('alice', 'w50', (await library.prepared('alice', 'w50')).shown);
    expect([refused.status, codeOf(refused)]).toEqual([409, 'too_many_entries']);
  }, 30_000);
});

describe('an entry goes', () => {
  const gone = async (id: string) => expect([(await library.ids('bob')).includes(id), (await library.tryEntry('bob', id)).status, (await library.tryTake('bob', id)).status]).toEqual([false, 404, 404]);
  /** What the search keeps of an entry, as the service that reads it would have made it. */
  const vectorOf = (id: string, entry: string | null = id) => world.db.prepare("INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at, entry_ref) VALUES (?, '', 'h', 'hash+p1', x'00', 'now', ?)").run(id, entry);

  it('when its owner withdraws it, and nobody else, from every answer at once and with all that is kept of it', async () => {
    const { id } = await library.offer('alice');
    const page = await world.shell('bob');
    expect((await library.tryWithdraw('bob', id)).status).toBe(404);
    vectorOf(id);
    await library.withdraw('alice', id);
    await page.waitFor(({ event }) => event === 'library');
    await gone(id);
    expect([rows('SELECT * FROM library_vectors'), rows('SELECT * FROM library_versions')]).toEqual([[], []]);
  });

  it('for as long as its owner is suspended', async () => {
    const { id } = await library.offer('alice');
    await world.admin('suspend', 'alice');
    await gone(id);
    await world.admin('unsuspend', 'alice');
    expect(await library.ids('bob')).toContain(id);
  });

  it('when an administrator removes it, until they bring it back; meanwhile it has no next version', async () => {
    const { id } = await library.offer('alice');
    await world.admin('library', 'remove', id);
    await gone(id);
    expect(await library.ids('alice')).not.toContain(id);
    await library.upload('alice', 'tally', tally(counts(5)));
    const again = await library.tryOffer('alice', 'tally', (await library.prepared('alice')).shown);
    expect([again.status, codeOf(again)]).toEqual([409, 'entry_removed']);
    expect((await world.admin('library', 'list')).split('\n').find((line) => line.includes(id))).toContain('REMOVED');
    await world.admin('library', 'restore', id);
    expect((await library.tryEntry('bob', id)).status).toBe(200);
  });

  it('with its owner’s account, and their prepared copies with it', async () => {
    const deleting = await createDeletingWorld();
    [world, library] = [deleting, new Library(deleting)];
    for (const handle of ['alice', 'bob']) await world.addUser(handle, undefined, { password: PASSWORD });
    const { id } = await library.offer('alice');
    await library.upload('alice', 'other');
    vectorOf(id);
    await deleted(deleting, 'alice');
    await gone(id);
    for (const table of ['prepared', 'versions', 'entries', 'vectors']) expect(rows(`SELECT * FROM library_${table}`), table).toEqual([]);
  });

  it('and what the search still has of one that went meanwhile goes when the server starts', async () => {
    const { id } = await library.offer('alice');
    await world.restart(() => {
      vectorOf(id);
      for (const starter of ['st_nothing', 'st_todo']) vectorOf(starter, null);
      world.db.prepare('UPDATE library_entries SET removed_at = ? WHERE id = ?').run(AT, id);
    });
    expect(rows('SELECT entry_id FROM library_vectors')).toEqual([{ entry_id: 'st_todo' }]);
  });
});

describe('the list of an administrator', () => {
  it('shows what is not to be seen in a title or a name, as it may stand there from an earlier time', async () => {
    await library.offer('alice');
    world.db.prepare('UPDATE library_versions SET title = ?').run(`${TALLY.title}\u001b[2K\r  le_hidden  "Nothing to see"\u202e`);
    world.db.prepare('UPDATE users SET name = ? WHERE id = ?').run('Alice\u001b]0;owned\u0007', idFor('alice'));
    const line = (await world.admin('library', 'list')).split('\n').find((one) => one.includes('le_'))!;
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(line).toContain('\\u001b[2K\\r');
    expect(line).toContain('\\u202e');
  });
});
