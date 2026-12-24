// Single notes shown to somebody else (src/entry-shares.ts, notes-api.ts, shown-api.ts), with a hub, and
// workspaces whose notes the runner's own code answers for. First the five rules of who sees what, each by
// itself; then what the person can do, what ends it, its limits, and what an account's deletion leaves.
//
// Ann shows; Nora and Ben look. Every note that somebody must not see holds a word of its own that is
// looked for in everything the hub answers to them.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOTE_LIMITS } from '@tilee/rules/note-pages';
import { ENTRIES_PER_PERSON, PEOPLE_PER_OWNER } from '../src/entry-shares.ts';
import type { ChatRun, NotePageResponse, NoteReadersResponse, NotesFromOthersResponse, NotesListResponse, NoticesResponse, PostMessageResponse, ShownNotesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { notePage, notesWorkspace, type NotesWorkspace } from './notes-workspace.ts';
import { newTileChat, TILE_CHAT } from '../src/tile-chats.ts';
import { putRecords } from './records.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let ann: NotesWorkspace;
const workspaces: NotesWorkspace[] = [];

const LINDAU = 'memory/board/lindau.md';
const FILES = {
  [LINDAU]: notePage(
    'p-lindau01', 'Christmas in Lindau', 'Three days by the lake.',
    '2026-12-01: The train leaves at nine. [[p-hotel001|where we stay]] <!-- f-train001 you -->',
    '2026-12-02: Bring the red sledge. <!-- f-sledge01 mail - other -->',
    '2026-12-03: The present is in the CELLAR. <!-- f-gift0001 you -->',
    '2026-12-04: Aunt Eva has the FLU. <!-- f-flu00001 you -->',
  ),
  'memory/board/hotel.md': notePage('p-hotel001', 'Hotel SEEHOF', 'Two rooms.', '2026-12-01: Costs 412 euros. <!-- f-hotel001 you -->'),
  'memory/board/doctor.md': notePage('p-doctor01', 'DOCTOR', '', '2026-12-05: Next visit in January. <!-- f-doctor01 you -->'),
};
/** Words of Ann's notes that nobody was shown in the tests that show the train and the sledge. */
const HIDDEN = ['CELLAR', 'FLU', 'SEEHOF', '412', 'DOCTOR', 'January', 'f-gift0001', 'f-flu00001', 'p-hotel001', 'where we stay', 'lindau.md'];

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 2000, routineTickMs: 0, deletionTimes: { logoutMs: 200, syncMs: 50, keepMs: 0, checkpointMs: 50, removeWaitMs: 60_000, inventoryWaitMs: 0 } });
  for (const handle of ['ann', 'nora', 'ben']) world.addUser(handle);
  ann = await workspace('ann', FILES);
});
afterEach(async () => {
  for (const one of workspaces.splice(0)) one.close();
  await world.close();
});
afterAll(removeTempDirs);

async function workspace(handle: string, files: Record<string, string> | Map<string, string>, knows?: string): Promise<NotesWorkspace> {
  expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1000', files: boardFiles() } })).status).toBe(200);
  const made = await notesWorkspace(world, handle, files, knows);
  workspaces.push(made);
  return made;
}

const server = () => world.hub.context.server!;
const page = async (file = LINDAU, as = 'ann') => (await world.api<NotePageResponse>('POST', '/api/notes/page', { as, body: { set: null, path: path.basename(file) } })).body;
const change = (body: Record<string, unknown>, as = 'ann') => world.api<NotePageResponse>('POST', '/api/notes/change', { as, body: { set: null, change: body } });
/** Shows the page to somebody as its window does: the page as it is now, and these of its facts. */
async function show(person: string, facts: string[], file = LINDAU, as = 'ann', beside?: { head: boolean }) {
  const { page: now } = await page(file, as);
  return world.api<NoteReadersResponse>('POST', '/api/notes/show', { as, body: { set: null, path: path.basename(file), sha: now!.sha, person, facts, beside } });
}
const unshow = (person: string, entry: string | null) => world.api('POST', '/api/notes/unshow', { as: 'ann', body: { person, entry } });
const shownTo = async (as: string) => (await world.api<NotesFromOthersResponse>('GET', '/api/shown-notes', { as })).body;
const say = async (as: string, answer: string, owner = 'ann') => (await world.api<NotesFromOthersResponse>('PUT', `/api/shown-notes/${owner}`, { as, body: { answer } })).body;
/** What somebody sees of Ann's notes: each page's title with the words of its facts. */
const sees = async (as: string, owner = 'ann') => Object.fromEntries((await shownTo(as)).from.filter((from) => from.owner.handle === owner).flatMap(({ pages }) => pages.map((p) => [p.title, p.facts.map((fact) => fact.text)])));
/** An assistant changes a file, as a run does, and the run ends. */
async function assistant(edit: () => void, handle = 'ann') {
  const { run } = (await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: handle, body: { text: 'go on', conversation: 'assistant' } })).body as { run: ChatRun };
  const its = workspaces.find((one) => one.asked('agent-run').some((t) => t.run === run.id)) ?? (await waitFor(() => workspaces.find((one) => one.asked('agent-run').some((t) => t.run === run.id))));
  edit();
  const before = its.asked('notes-entries').length;
  expect((await world.api('POST', `/api/workspace/runs/${run.id}/events`, { token: handle, body: { events: [{ type: 'end', ok: true, text: 'done', error: null, commit: null }] } })).status).toBe(200);
  if (await server().entryShares.shows(idFor(handle))) await waitFor(() => its.asked('notes-entries')[before]);
  await new Promise((resolve) => setTimeout(resolve, 30));
}
const edit = (file: string, from: string | RegExp, to: string) => {
  const was = ann.files.get(file)!;
  expect(was.replace(from, to)).not.toBe(was);
  ann.files.set(file, was.replace(from, to));
};

const EVERYTHING = ['/api/board', '/api/me', '/api/notices', '/api/shown-notes', '/api/shared', '/api/lists', '/api/notes/shown', '/api/chat', '/api/now', '/api/asks'];
/** Everything the hub answers to somebody, in one text: their pages' questions, and what their stream was sent. */
async function everythingFor(handle: string): Promise<string> {
  const stream = await world.shell(handle);
  const texts = await Promise.all(EVERYTHING.map(async (route) => (await world.api('GET', route, { as: handle })).text));
  return [...texts, JSON.stringify(stream.events)].join('\n');
}

describe('the five rules', () => {
  it('1: without a right only the owner sees an entry: of four facts Nora sees the two she was shown, and what is new on the page stays the owner\'s', async () => {
    expect((await show('nora', ['f-train001', 'f-sledge01'])).body).toEqual({ readers: [{ handle: 'nora', name: 'Nora Example', head: null, facts: { 'f-train001': null, 'f-sledge01': null } }] });
    await say('nora', 'look');
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
    const all = await everythingFor('nora');
    for (const word of HIDDEN) expect(all, word).not.toContain(word);
    // Nor how many there are besides, whose words they were, or which file it is.
    expect((await shownTo('nora')).from[0]!.pages[0]).toEqual({
      id: 'p-lindau01', title: 'Christmas in Lindau', kind: 'plan', about: 'Three days by the lake.',
      facts: [{ id: 'f-train001', date: '2026-12-01', text: 'The train leaves at nine.', links: [] }, { id: 'f-sledge01', date: '2026-12-02', text: 'Bring the red sledge.', links: [] }],
    });
    // Somebody else sees nothing at all.
    expect(await shownTo('ben')).toEqual({ offers: [], from: [], never: [] });

    // The assistant notes something on the page she sees, and so does Ann.
    await assistant(() => edit(LINDAU, '- 2026-12-04', '- 2026-12-22: SOCKS for Nora. <!-- f-socks001 -->\n- 2026-12-04'));
    const { page: now } = await page();
    expect((await change({ do: 'text', path: 'lindau.md', sha: now!.sha, text: `${now!.text}- 2026-12-22: BOOKS for Nora. <!-- f-books001 you -->\n` })).status).toBe(200);
    expect(await everythingFor('nora')).not.toMatch(/SOCKS|BOOKS/);
    expect((await page()).readers).toEqual([{ handle: 'nora', name: 'Nora Example', head: null, facts: { 'f-train001': null, 'f-sledge01': null } }]);
  });

  it('2: a right never follows a link: a page that a shown note links to stays closed until it is shown itself', async () => {
    await show('nora', ['f-train001']);
    await say('nora', 'look');
    expect(await everythingFor('nora')).not.toMatch(/p-hotel001|SEEHOF|where we stay/);
    // Shown to somebody else, it is still not hers.
    await show('ben', ['f-hotel001'], 'memory/board/hotel.md');
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    await show('nora', ['f-hotel001'], 'memory/board/hotel.md');
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'], 'Hotel SEEHOF': ['Costs 412 euros.'] });
  });

  it('3: a right holds for the words the person saw: what the assistant makes of a note waits for a yes', async () => {
    await show('nora', ['f-train001', 'f-sledge01']);
    await say('nora', 'look');
    await assistant(() => {
      edit(LINDAU, 'The train leaves at nine.', 'Eva is ILL again.');
      edit(LINDAU, 'title: Christmas in Lindau', 'title: SURPRISE for Nora');
    });
    expect(await everythingFor('nora')).not.toMatch(/ILL|SURPRISE/);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
    // Ann is told on the page, and that there is one.
    expect((await page()).readers).toEqual([
      { handle: 'nora', name: 'Nora Example', head: { title: 'Christmas in Lindau', kind: 'plan', about: 'Three days by the lake.' }, facts: { 'f-train001': 'The train leaves at nine.', 'f-sledge01': null } },
    ]);
    const list = await world.api<NotesListResponse>('POST', '/api/notes/list', { as: 'ann', body: { set: null } });
    expect(list.body.outline.older).toEqual(['lindau.md']);

    // Her yes is to the words she has before her: not to those that came since.
    const { page: before } = await page();
    edit(LINDAU, 'Eva is ILL again.', 'Eva is VERY ill.');
    const late = await world.api('POST', '/api/notes/show', { as: 'ann', body: { set: null, path: 'lindau.md', sha: before!.sha, person: 'nora', facts: ['f-train001', 'f-sledge01'] } });
    expect([late.status, late.body.error.code]).toEqual([409, 'notes_changed']);
    expect(await everythingFor('nora')).not.toMatch(/ILL|VERY|SURPRISE/);
    expect((await show('nora', ['f-train001', 'f-sledge01'])).status).toBe(200);
    expect(await sees('nora')).toEqual({ 'SURPRISE for Nora': ['Eva is VERY ill.', 'Bring the red sledge.'] });
  });

  it('3: an id that stands at another text, on another page or at two texts opens nothing', async () => {
    await show('nora', ['f-train001']);
    await say('nora', 'look');
    // The id of the shown note at the text of another, and its page's id at another page.
    await assistant(() => {
      edit(LINDAU, 'f-train001', 'f-train002');
      edit(LINDAU, 'f-gift0001', 'f-train001');
    });
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    edit(LINDAU, 'The present', 'So the present');
    const { page: now } = await page();
    // Ann changes something else on that page: what waits is not taken along.
    expect((await change({ do: 'text', path: 'lindau.md', sha: now!.sha, text: now!.text.replace('FLU', 'flu') })).status).toBe(200);
    expect(await everythingFor('nora')).not.toMatch(/CELLAR/);
    // Twice on the page, the first has it. Ann deletes that one in the page's text: the second has it now, and is not shown.
    ann.files.set(LINDAU, FILES[LINDAU]);
    await show('nora', ['f-train001', 'f-sledge01']);
    ann.files.set(LINDAU, FILES[LINDAU].replace('- 2026-12-04', '- 2026-12-04: The CODE is 7731. <!-- f-train001 -->\n- 2026-12-04'));
    const twice = await page();
    expect((await change({ do: 'text', path: 'lindau.md', sha: twice.page!.sha, text: twice.page!.text.replace(/^- 2026-12-01.*\n/m, '') })).status).toBe(200);
    expect(ann.files.get(LINDAU)).not.toContain('at nine');
    expect(await everythingFor('nora')).not.toMatch(/CODE/);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    expect((await page()).readers![0]!.facts).toEqual({ 'f-sledge01': null });
    // On another page, it is no longer there: the right ends.
    await assistant(() => {
      edit(LINDAU, 'f-sledge01', 'f-other001');
      edit('memory/board/doctor.md', 'f-doctor01', 'f-sledge01');
    });
    expect(await shownTo('nora')).toEqual({ offers: [], from: [], never: [] });
  });

  it('4: a link to something the reader does not see is left out, and nothing says so', async () => {
    await show('nora', ['f-train001', 'f-sledge01']);
    await say('nora', 'look');
    const facts = async () => (await shownTo('nora')).from[0]!.pages.find((p) => p.id === 'p-lindau01')!.facts;
    const without = await facts();
    expect(without.map((fact) => fact.links)).toEqual([[], []]);
    await show('nora', ['f-hotel001'], 'memory/board/hotel.md');
    expect((await facts())[0]!.links).toEqual([{ to: 'p-hotel001', why: 'where we stay', needs: false }]);
    // Closed again, it is as if it never was.
    await unshow('nora', 'p-hotel001');
    expect(await facts()).toEqual(without);
    // The owner sees that a link of hers leads on; a reader's answer is the same, whether one is left out or not.
    ann.files.set(LINDAU, ann.files.get(LINDAU)!.replace(' [[p-hotel001|where we stay]]', ''));
    await show('nora', ['f-train001', 'f-sledge01']);
    expect(await facts()).toEqual(without);
  });

  it('5: only to look, and only for named people: no page account, not oneself, no way to change or pass on', async () => {
    const founded = server().accounts.createPageAccount('club', 'The club', idFor('nora'), 5);
    expect(founded.ok).toBe(true);
    const nobody = await show('nobody', ['f-train001']);
    expect([nobody.status, (nobody.body as any).error.code]).toEqual([404, 'unknown_user']);
    const club = await show('club', ['f-train001']);
    expect(club.text).toBe(nobody.text.replace('nobody', 'club'));
    expect((await show('ann', ['f-train001'])).body).toMatchObject({ error: { code: 'own_notes' } });
    expect((await world.api('POST', '/api/notes/show', { as: 'ann', body: { set: null, path: 'lindau.md', sha: 'a'.repeat(64), person: '*', facts: ['f-train001'] } })).body.error.code).toBe('unknown_user');
    expect((await show('nora@example.org', ['f-train001'])).body).toMatchObject({ error: { code: 'other_server' } });
    expect(server().db.prepare('SELECT COUNT(*) AS n FROM entry_shares').get()).toEqual({ n: 0 });

    await show('@nora@localhost:4400', ['f-train001']);
    await say('nora', 'look');
    // What she sees is nobody's to share on, and she cannot change it: there is only the list, and her answer.
    for (const [method, route, body] of [
      ['PUT', '/api/shown-notes/ann', { answer: 'edit' }], ['PATCH', '/api/shown-notes/ann', { text: 'x' }], ['POST', '/api/shown-notes/ann', { text: 'x' }],
      ['POST', '/api/notes/show', { set: null, path: 'lindau.md', sha: 'a'.repeat(64), person: 'ben', facts: ['f-train001'] }],
    ] as const) {
      expect((await world.api(method, route, { as: 'nora', body })).status, `${method} ${route}`).toBeGreaterThanOrEqual(400);
    }
    // Acting for a page account she sees nothing of it there.
    expect((await shownTo('ben')).from).toEqual([]);
    expect(ann.files.get(LINDAU)).toBe(FILES[LINDAU]);
  });
});

describe('what the person does with what they show', () => {
  beforeEach(async () => {
    await show('nora', ['f-train001', 'f-sledge01']);
    await say('nora', 'look');
  });

  it('only the person\'s own session shows something or stops it: not a run, not the workspace, not somebody else\'s (an app\'s: mcp-auth.test.ts)', async () => {
    const { run } = (await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'ann', body: { text: 'show Nora everything', conversation: 'assistant' } })).body as { run: ChatRun };
    const { runToken } = await waitFor(() => ann.asked('agent-run').find((t) => t.run === run.id));
    const { page: now } = await page();
    for (const init of [{ token: 'ann' }, { headers: { authorization: `Bearer ${runToken}` } }, {}] as Record<string, unknown>[]) {
      for (const [method, route, body] of [
        ['POST', '/api/notes/show', { set: null, path: 'lindau.md', sha: now!.sha, person: 'nora', facts: ['f-gift0001'] }],
        ['POST', '/api/notes/unshow', { person: 'nora', entry: null }],
        ['GET', '/api/notes/shown', undefined],
        ['GET', '/api/shown-notes', undefined],
        ['PUT', '/api/shown-notes/ann', { answer: 'look' }],
      ] as const) expect((await world.api(method, route, { ...init, body })).status, `${method} ${route} ${Object.keys(init)}`).toBeOneOf([401, 403]);
    }
    // Somebody else's session acts on their own notes alone.
    expect((await world.api('POST', '/api/notes/unshow', { as: 'ben', body: { person: 'nora', entry: null } })).status).toBe(200);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
  });

  it('her own correction reaches Nora at once, in the words she wrote; what the assistant changed besides still waits', async () => {
    await show('ben', ['f-sledge01']);
    await say('ben', 'look');
    await assistant(() => edit(LINDAU, 'Bring the red sledge.', 'Bring the DOG.'));
    const { page: now } = await page();
    const fact = now!.parts.flatMap((part) => ('fact' in part ? [part.fact] : [])).find((one) => one.id === 'f-train001')!;
    const stream = await world.shell('nora');
    const answer = await change({ do: 'change', path: 'lindau.md', fact: { id: fact.id, sha: fact.sha }, text: 'The train leaves at ten.' });
    expect(answer.body.readers).toEqual([
      { handle: 'ben', name: 'Ben Example', head: null, facts: { 'f-sledge01': 'Bring the red sledge.' } },
      { handle: 'nora', name: 'Nora Example', head: null, facts: { 'f-train001': null, 'f-sledge01': 'Bring the red sledge.' } },
    ]);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.', 'The train leaves at ten.'] });
    expect(await sees('ben')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await waitFor(() => stream.events.find((e) => e.event === 'shown-notes'));

    // The page's title and first words are hers to change too, in its text.
    const { page: again } = await page();
    await change({ do: 'text', path: 'lindau.md', sha: again!.sha, text: again!.text.replace('Christmas in Lindau', 'Christmas by the lake') });
    expect(Object.keys(await sees('nora'))).toEqual(['Christmas by the lake']);
    // Two people can see two versions of one note while the newer waits.
    await show('ben', ['f-sledge01']);
    expect([await sees('ben'), await sees('nora')]).toEqual([{ 'Christmas by the lake': ['Bring the DOG.'] }, { 'Christmas by the lake': ['Bring the red sledge.', 'The train leaves at ten.'] }]);
  });

  /** What Nora reads of the note about the train. */
  const train = async (as = 'nora') => (await shownTo(as)).from[0]!.pages[0]!.facts.find((fact) => fact.id === 'f-train001')!;
  const HUT = 'memory/board/hut.md';
  const hut = notePage('p-hut00001', 'Hut', '', '2026-12-01: Has a stove. <!-- f-hut00001 you -->');

  it('a change to another page passes nothing on that an assistant wrote: a page that the note leads to is deleted', async () => {
    await assistant(() => edit(LINDAU, 'The train leaves at nine.', 'Eva is ILL again.'));
    const { page: hotel } = await page('memory/board/hotel.md');
    expect((await change({ do: 'delete', path: 'hotel.md', sha: hotel!.sha })).status).toBe(200);
    expect(await everythingFor('nora')).not.toMatch(/ILL/);
    expect((await train()).text).toBe('The train leaves at nine.');
    expect((await page()).readers![0]!.facts['f-train001']).toBe('The train leaves at nine.');
  });

  it('nor when a page comes that the note leads to; who had the newest words before gets the link, who waits keeps the older ones', async () => {
    edit(LINDAU, '[[p-hotel001|where we stay]]', '[[hut|where we stay]]');
    await show('nora', ['f-train001', 'f-sledge01']);
    await assistant(() => edit(LINDAU, 'The train leaves at nine.', 'Eva is ILL again.'));
    // Ben is shown the new words, Nora still sees the older ones: one is up to date, the other waits.
    await show('ben', ['f-train001']);
    await say('ben', 'look');
    expect((await change({ do: 'text', path: 'hut.md', sha: null, text: hut })).status).toBe(200);
    expect([(await train()).text, (await train('ben')).text]).toEqual(['The train leaves at nine.', 'Eva is ILL again.']);
    const readers = async () => Object.fromEntries((await page()).readers!.map((reader) => [reader.handle, reader.facts['f-train001']]));
    expect(await readers()).toEqual({ ben: null, nora: 'The train leaves at nine.' });
    // The link was there when each was shown the note, so both have it once they see where it leads.
    for (const person of ['nora', 'ben']) await show(person, ['f-hut00001'], HUT);
    for (const person of ['nora', 'ben']) expect((await train(person)).links).toEqual([{ to: 'p-hut00001', why: 'where we stay', needs: false }]);
    expect(await readers()).toEqual({ ben: null, nora: 'The train leaves at nine.' });
    // And both lose it with the page.
    const { page: there } = await page(HUT);
    await change({ do: 'delete', path: 'hut.md', sha: there!.sha });
    for (const person of ['nora', 'ben']) expect((await train(person)).links).toEqual([]);
    expect((await train()).text).toBe('The train leaves at nine.');
  });

  it('of one note or one title her change passes on what she changed in it, and no link or word that waits beside it', async () => {
    ann.files.set(HUT, hut);
    await show('nora', ['f-hut00001'], HUT);
    await assistant(() => {
      edit(LINDAU, '[[p-hotel001|where we stay]]', '[[p-hotel001|where we stay]] [[hut|because Eva is ILL]]');
      edit(LINDAU, 'Three days by the lake.', 'Without Eva, who is ILL.');
    });
    const { page: now } = await page();
    const fact = now!.parts.flatMap((part) => ('fact' in part ? [part.fact] : [])).find((one) => one.id === 'f-train001')!;
    const { page: again } = (await change({ do: 'change', path: 'lindau.md', fact: { id: fact.id, sha: fact.sha }, text: 'The train leaves at ten.' })).body;
    expect((await change({ do: 'text', path: 'lindau.md', sha: again!.sha, text: again!.text.replace('title: Christmas in Lindau', 'title: Christmas by the lake') })).status).toBe(200);
    // The new words and the new title are there; the assistant's link and its first words are not.
    expect(await everythingFor('nora')).not.toMatch(/ILL/);
    const lake = (await shownTo('nora')).from[0]!.pages.find((one) => one.id === 'p-lindau01')!;
    expect([lake.title, lake.about, await train()]).toEqual(['Christmas by the lake', 'Three days by the lake.', { id: 'f-train001', date: expect.any(String), text: 'The train leaves at ten.', links: [] }]);
    // The page says to Ann that both still wait, and her yes gives them.
    expect((await page()).readers![0]).toMatchObject({ head: { title: 'Christmas by the lake', about: 'Three days by the lake.' }, facts: { 'f-train001': 'The train leaves at ten.' } });
    await show('nora', ['f-train001', 'f-sledge01']);
    expect((await train()).links).toEqual([{ to: 'p-hut00001', why: 'because Eva is ILL', needs: false }]);
    expect((await page()).readers![0]).toMatchObject({ head: null, facts: { 'f-train001': null } });
  });

  it('one more note comes beside what Nora sees, and one yes is to one note: the others that wait still do', async () => {
    await assistant(() => {
      edit(LINDAU, 'Bring the red sledge.', 'Bring the DOG.');
      edit(LINDAU, 'title: Christmas in Lindau', 'title: SURPRISE');
    });
    expect((await show('nora', ['f-flu00001'], LINDAU, 'ann', { head: false })).body.readers[0]).toEqual({
      handle: 'nora', name: 'Nora Example', head: { title: 'Christmas in Lindau', kind: 'plan', about: 'Three days by the lake.' }, facts: { 'f-train001': null, 'f-sledge01': 'Bring the red sledge.', 'f-flu00001': null },
    });
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.', 'Aunt Eva has the FLU.'] });
    await show('nora', ['f-sledge01'], LINDAU, 'ann', { head: false });
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the DOG.', 'Aunt Eva has the FLU.'] });
    await show('nora', [], LINDAU, 'ann', { head: true });
    expect(Object.keys(await sees('nora'))).toEqual(['SURPRISE']);
    // Nothing of a page can be shown but its title alone, neither to her nor to somebody new.
    expect((await show('nora', [])).status).toBe(400);
    expect((await show('ben', [], LINDAU, 'ann', { head: true })).body).toMatchObject({ error: { code: 'notes_changed' } });
    // Somebody new sees its head with the first note.
    await show('ben', ['f-train001'], LINDAU, 'ann', { head: false });
    await say('ben', 'look');
    expect(await sees('ben')).toEqual({ SURPRISE: ['The train leaves at nine.'] });
  });

  it('a deleted note goes from her at once, whoever deletes it; a page without any goes too, and a renamed file changes nothing', async () => {
    const drop = async (id: string) => {
      const { page: now } = await page();
      const fact = now!.parts.flatMap((part) => ('fact' in part ? [part.fact] : [])).find((one) => one.id === id)!;
      return change({ do: 'drop', path: 'lindau.md', fact: { id, sha: fact.sha } });
    };
    expect((await drop('f-train001')).status).toBe(200);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await assistant(() => {
      ann.files.set('memory/board/trip.md', ann.files.get(LINDAU)!);
      ann.files.delete(LINDAU);
    });
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await assistant(() => ann.files.set('memory/board/trip.md', ann.files.get('memory/board/trip.md')!.replace(/^- 2026-12-02.*\n/m, '')));
    expect(await shownTo('nora')).toEqual({ offers: [], from: [], never: [] });
    expect(await world.hub.context.store.shownCopies(idFor('ann'))).toEqual([]);

    // Her page, and everything, deleted by Ann.
    for (const wipe of [async () => change({ do: 'delete', path: 'hotel.md', sha: (await page('hotel.md')).page!.sha }), () => change({ do: 'clear' })]) {
      await show('nora', ['f-hotel001'], 'hotel.md');
      expect(await sees('nora')).toEqual({ 'Hotel SEEHOF': ['Costs 412 euros.'] });
      expect((await wipe()).status).toBe(200);
      expect(await sees('nora')).toEqual({});
      ann.files.set('memory/board/hotel.md', FILES['memory/board/hotel.md']);
    }
    // A file that is back under its old name is not shown because it was once.
    await assistant(() => {});
    expect(await sees('nora')).toEqual({});
  });

  it('a change the workspace refuses changes nothing for her, and one from a workspace that says nothing about it takes everything away', async () => {
    ann.working = true;
    const { page: now } = await page();
    expect((await change({ do: 'delete', path: 'lindau.md', sha: now!.sha })).body).toMatchObject({ error: { code: 'notes_working' } });
    expect((await sees('nora'))['Christmas in Lindau']).toHaveLength(2);
    ann.working = false;
    const older = ann.answer.bind(ann);
    ann.answer = (trigger) => older({ ...trigger, shown: undefined } as typeof trigger);
    expect((await change({ do: 'text', path: 'lindau.md', sha: now!.sha, text: now!.text })).status).toBe(200);
    expect(await sees('nora')).toEqual({});
  });

  it('she stops one note, the page or everything, for one person, without her workspace', async () => {
    await show('nora', ['f-hotel001'], 'hotel.md');
    await show('ben', ['f-train001']);
    await say('ben', 'look');
    ann.close();
    await waitFor(() => !server().triggers.isOnline(idFor('ann')) || undefined);
    const overview = async () => (await world.api<ShownNotesResponse>('GET', '/api/notes/shown', { as: 'ann' })).body.shown.map(({ handle: id, pages }) => [id, ...pages.map((p) => `${p.title}: ${p.facts}`)]);
    expect(await overview()).toEqual([['ben', 'Christmas in Lindau: 1'], ['nora', 'Christmas in Lindau: 2', 'Hotel SEEHOF: 1']]);
    // She still sees them while the workspace sleeps.
    expect(Object.keys(await sees('nora'))).toEqual(['Christmas in Lindau', 'Hotel SEEHOF']);
    await unshow('nora', 'f-train001');
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'], 'Hotel SEEHOF': ['Costs 412 euros.'] });
    await unshow('nora', 'p-lindau01');
    expect(await sees('nora')).toEqual({ 'Hotel SEEHOF': ['Costs 412 euros.'] });
    await unshow('nora', null);
    expect(await sees('nora')).toEqual({});
    expect(await sees('ben')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    await unshow('ben', 'f-train001');
    expect([await overview(), await world.hub.context.store.shownCopies(idFor('ann'))]).toEqual([[], []]);
    // Whoever is named, it is answered alike.
    expect((await unshow('nobody', null)).text).toBe((await unshow('nora', null)).text);
    // Showing needs the workspace: its words are only there.
    expect((await world.api('POST', '/api/notes/show', { as: 'ann', body: { set: null, path: 'lindau.md', sha: 'a'.repeat(64), person: 'nora', facts: ['f-train001'] } })).status).toBe(409);
  });

  it('what a sleeping workspace lost meanwhile goes when it is back; one that never comes back takes nothing', async () => {
    ann.close();
    await waitFor(() => !server().triggers.isOnline(idFor('ann')) || undefined);
    ann.files.set(LINDAU, ann.files.get(LINDAU)!.replace(/^- 2026-12-02.*\n/m, ''));
    expect((await sees('nora'))['Christmas in Lindau']).toHaveLength(2);
    workspaces.push((ann = await notesWorkspace(world, 'ann', ann.files)));
    await waitFor(async () => (await world.hub.context.store.shownCopies(idFor('ann'))).length === 2 || undefined);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
  });

  it('an older workspace is not asked: showing says that it needs an update, and everything else works', async () => {
    ann.close();
    await waitFor(() => !server().triggers.isOnline(idFor('ann')) || undefined);
    workspaces.push((ann = await notesWorkspace(world, 'ann', ann.files, 'folders, notes, notes-look')));
    expect((await show('ben', ['f-train001'])).body).toMatchObject({ error: { code: 'runner_before_shown' } });
    expect(ann.asked('notes-entries')).toEqual([]);
    expect((await sees('nora'))['Christmas in Lindau']).toHaveLength(2);
  });

  it('two people who show each other the same page each see the other\'s, and nothing is merged', async () => {
    const theirs = { 'memory/board/xmas.md': FILES[LINDAU].replace('The train leaves at nine.', 'Nora drives.') };
    await workspace('nora', theirs);
    await show('ann', ['f-train001'], 'xmas.md', 'nora');
    await say('ann', 'look', 'nora');
    expect(await sees('ann', 'nora')).toEqual({ 'Christmas in Lindau': ['Nora drives.'] });
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
    // Ann links her page with Nora's: that is Ann's, and Nora hears nothing of it.
    const link = { do: 'link', path: 'lindau.md', text: 'Nora has a page about this too.', to: '@nora/p-lindau01', why: 'the same' };
    expect((await change(link)).body.page!.parts.at(-1)).toMatchObject({ fact: { text: 'Nora has a page about this too.', source: 'you', links: [{ to: '@nora/p-lindau01', page: null }] } });
    expect(await everythingFor('nora')).not.toMatch(/page about this too|@nora\/p-/);
    // Only a page that is shown to her can be linked, and every other one is answered alike.
    const no = await Promise.all(['@nora/p-other001', '@nobody/p-lindau01', '@ben/p-lindau01'].map(async (to) => (await change({ ...link, to })).text));
    expect(new Set(no).size).toBe(1);
    expect(no[0]).toContain('notes_gone');
    // Nora's end stops hers alone.
    await say('nora', 'stop');
    expect([await sees('nora'), await sees('ann', 'nora')]).toEqual([{}, { 'Christmas in Lindau': ['Nora drives.'] }]);
  });
});

describe('the one who is shown something', () => {
  const notices = async (as: string) => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.filter((notice) => notice.kind === 'shown-notes');

  it('is asked once, in the bell, without a word of the notes; until she says yes she sees nothing', async () => {
    await show('nora', ['f-train001']);
    await show('nora', ['f-hotel001'], 'hotel.md');
    const [asked, ...more] = await notices('nora');
    expect(more).toEqual([]);
    expect(asked).toMatchObject({ group: 'waiting', kind: 'shown-notes', owner: { handle: 'ann', name: 'Ann Example' }, pages: 2, dismissable: false });
    const all = await everythingFor('nora');
    for (const word of ['Lindau', 'train', 'SEEHOF', '412', 'p-lindau01']) expect(all, word).not.toContain(word);
    expect((await shownTo('nora')).from).toEqual([]);
    expect(await notices('ben')).toEqual([]);
    // No is an answer: nothing is shown, and Ann may ask again.
    await say('nora', 'stop');
    expect([await notices('nora'), await world.hub.context.store.shownCopies(idFor('ann'))]).toEqual([[], []]);
    await show('nora', ['f-train001']);
    expect((await notices('nora'))[0]).toMatchObject({ pages: 1 });
    await say('nora', 'look');
    // She is not asked again for what comes later.
    await show('nora', ['f-hotel001'], 'hotel.md');
    expect(await notices('nora')).toEqual([]);
    expect(Object.keys(await sees('nora'))).toEqual(['Christmas in Lindau', 'Hotel SEEHOF']);
    // A question about nothing is taken back.
    await show('ben', ['f-train001']);
    expect(await notices('ben')).toHaveLength(1);
    await unshow('ben', null);
    expect(await notices('ben')).toEqual([]);
  });

  it('can refuse everything from one person, who is told so, and allow them to ask again', async () => {
    await show('nora', ['f-train001']);
    expect(await say('nora', 'never')).toEqual({ offers: [], from: [], never: [{ handle: 'ann', name: 'Ann Example' }] });
    const refused = await show('nora', ['f-train001']);
    expect([refused.status, (refused.body as any).error.code]).toEqual([409, 'not_wanted']);
    expect(await world.hub.context.store.shownCopies(idFor('ann'))).toEqual([]);
    for (const answer of ['look', 'stop', 'never']) expect((await say('nora', answer)).never).toHaveLength(1);
    expect(await say('nora', 'again')).toEqual({ offers: [], from: [], never: [] });
    expect((await show('nora', ['f-train001'])).status).toBe(200);
    // It works after a yes as well.
    await say('nora', 'look');
    expect((await say('nora', 'never')).from).toEqual([]);
  });

  it('answers to somebody who never asked change nothing, and say nothing of who is there', async () => {
    for (const owner of ['ann', 'ben', 'nobody', 'NOBODY!', '*']) for (const answer of ['look', 'stop', 'never', 'again']) expect(await say('nora', answer, owner)).toEqual({ offers: [], from: [], never: [] });
    expect(server().db.prepare('SELECT COUNT(*) AS n FROM entry_share_people').get()).toEqual({ n: 0 });
  });

  it('a suspended person shows nothing and is shown nothing, until they are back', async () => {
    await show('nora', ['f-train001']);
    await say('nora', 'look');
    server().db.prepare(`UPDATE users SET suspended_at = '2026-12-22T00:00:00.000Z' WHERE id = '${idFor('ann')}'`).run();
    expect((await shownTo('nora')).from).toEqual([]);
    server().db.prepare(`UPDATE users SET suspended_at = NULL WHERE id = '${idFor('ann')}'`).run();
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    server().db.prepare(`UPDATE users SET suspended_at = '2026-12-22T00:00:00.000Z' WHERE id = '${idFor('nora')}'`).run();
    expect(await server().entryShares.shownTo(idFor('nora'))).toEqual([]);
    expect(await server().entryShares.sees(idFor('nora'), idFor('ann'), 'f-train001')).toBeNull();
  });

  it('her board\'s assistant reads it, and no tile\'s chat, routine, builder or workspace does', async () => {
    const nora = await workspace('nora', {});
    await show('nora', ['f-train001']);
    await say('nora', 'look');
    const read = async (conversation: string) => {
      const { run } = (await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'nora', body: { text: 'when does the train go?', conversation } })).body as { run: ChatRun };
      const { runToken } = await waitFor(() => nora.asked('agent-run').find((t) => t.run === run.id));
      const answer = await world.api('GET', '/api/workspace/shown-notes', { headers: { authorization: `Bearer ${runToken}` } });
      await world.api('POST', `/api/workspace/runs/${run.id}/events`, { token: 'nora', body: { events: [{ type: 'end', ok: true, text: 'done', error: null, commit: null }] } });
      return answer;
    };
    expect(await read('assistant')).toMatchObject({ status: 200, body: { from: [{ owner: { handle: 'ann' }, pages: [{ id: 'p-lindau01' }] }] } });
    await putRecords(await world.records('nora'), TILE_CHAT, newTileChat('todo', 'To do', '2026-12-22T00:00:00.000Z'));
    for (const conversation of ['assistant:todo', 'builder']) {
      const refused = await read(conversation);
      expect([refused.status, refused.text.includes('Lindau')], conversation).toEqual([403, false]);
    }
    const routine = await world.api('POST', '/api/routines', { as: 'nora', body: { title: 'Morning', prompt: 'Look', schedule: { kind: 'every', minutes: 15 } } });
    expect((await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'nora' })).status).toBeLessThan(300);
    const { runToken } = await waitFor(() => nora.asked('agent-run').find((t) => t.routine));
    const refused = await world.api('GET', '/api/workspace/shown-notes', { headers: { authorization: `Bearer ${runToken}` } });
    expect([refused.status, refused.text.includes('Lindau')]).toEqual([403, false]);
    expect((await world.api('GET', '/api/workspace/shown-notes', { token: 'nora' })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/shown-notes', { as: 'nora' })).status).toBe(403);
  });
});

describe('the limits', () => {
  const many = (page: number, count: number) => Array.from({ length: count }, (_, i) => `f-n${page}x${String(i).padStart(4, '0')}`);

  it(`one person sees at most ${ENTRIES_PER_PERSON} notes of one other`, async () => {
    for (const p of [1, 2]) ann.files.set(`memory/board/n${p}.md`, notePage(`p-many000${p}`, `Many ${p}`, '', ...many(p, 150).map((id) => `Note ${id}. <!-- ${id} you -->`)));
    expect((await show('nora', many(1, 150), 'n1.md')).status).toBe(200);
    const over = await show('nora', many(2, 51), 'n2.md');
    expect([over.status, (over.body as any).error.code]).toEqual([409, 'too_many_shown']);
    expect((await show('nora', many(2, 50), 'n2.md')).status).toBe(200);
    // The page's own notes are counted once, not beside what was shown of it before.
    expect((await show('nora', many(2, 150).slice(100), 'n2.md')).status).toBe(200);
    expect((await show('ben', many(2, 150), 'n2.md')).status).toBe(200);
    await say('nora', 'look');
    expect(Object.values(await sees('nora')).map((facts) => facts.length)).toEqual([150, 50]);
  });

  it(`one person shows notes to at most ${PEOPLE_PER_OWNER} people`, async () => {
    const people = Array.from({ length: PEOPLE_PER_OWNER + 1 }, (_, i) => `friend${i}`);
    for (const handle of people) world.addUser(handle);
    for (const handle of people.slice(0, -1)) expect((await show(handle, ['f-train001'])).status, handle).toBe(200);
    const over = await show(people.at(-1)!, ['f-train001']);
    expect([over.status, (over.body as any).error.code]).toEqual([409, 'too_many_readers']);
    expect((await show(people[0]!, ['f-train001', 'f-sledge01'])).status).toBe(200);
    await unshow(people[1]!, null);
    expect((await show(people.at(-1)!, ['f-train001'])).status).toBe(200);
  });

  it('a note longer than a note is cannot be shown', async () => {
    ann.files.set('memory/board/long.md', notePage('p-long0001', 'Long', '', `${'x'.repeat(NOTE_LIMITS.fact + 1)} <!-- f-long0001 you -->`, 'Short. <!-- f-short001 you -->'));
    expect((await show('nora', ['f-long0001'], 'long.md')).body).toMatchObject({ error: { code: 'note_too_long' } });
    expect((await show('nora', ['f-short001'], 'long.md')).status).toBe(200);
  });

  it('handles nobody has are counted together with those of a tile\'s share; after too many nothing is looked up, but the people Ann knows are', async () => {
    await show('nora', ['f-train001']);
    const codes: string[] = [];
    for (let i = 0; i < 31; i += 1) {
      const answer = i % 2 === 0 ? await show(`nobody${i}`, ['f-train001']) : await world.api('POST', '/api/lists', { as: 'ann', body: { name: `L${i}` } }).then((list) => world.api('PUT', `/api/lists/${list.body.id}/members/nobody${i}`, { as: 'ann' }));
      codes.push((answer.body as any).error?.code);
    }
    expect(codes.slice(0, 30)).toEqual(Array(30).fill('unknown_user'));
    expect(codes[30]).toBe('too_many_handles');
    // Ben is there, and is refused like somebody who is not; Nora is known.
    expect((await show('ben', ['f-train001'])).body).toMatchObject({ error: { code: 'too_many_handles' } });
    expect((await show('nora', ['f-sledge01'])).status).toBe(200);
  });
});

describe('what is kept, and for how long', () => {
  /** The files under the data folder that hold any of these words. */
  const filesWith = (...words: string[]) => {
    server().db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return fs
      .readdirSync(world.dataDir, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => path.join(file.parentPath, file.name))
      .filter((file) => words.some((word) => fs.readFileSync(file).includes(word)))
      .map((file) => path.relative(world.dataDir, file));
  };

  it('only what is shown, in the owner\'s own data file, and no longer than it is shown: not a byte of it, nor a word in a log', async () => {
    await show('nora', ['f-train001', 'f-gift0001']);
    await say('nora', 'look');
    expect(filesWith('at nine').filter((file) => !file.startsWith(`users/${idFor('ann')}/`))).toEqual([]);
    expect(filesWith('at nine')).not.toEqual([]);
    // The hub's own database says who sees which entry, without a word of it.
    expect(filesWith('FLU', 'SEEHOF', 'red sledge')).toEqual([]);
    await unshow('nora', 'f-gift0001');
    expect(filesWith('CELLAR')).toEqual([]);
    await unshow('nora', null);
    expect(filesWith('at nine', 'Lindau')).toEqual([]);
    expect(world.log.join('\n')).not.toMatch(/Lindau|train|CELLAR|lindau\.md/);
  });

  it('a copy without a right goes at the next start; a right without its copy, or with another\'s words in it, shows nothing', async () => {
    await show('nora', ['f-train001', 'f-sledge01']);
    await say('nora', 'look');
    const { store } = world.hub.context;
    const copies = await store.shownCopies(idFor('ann'));
    const other = { ...copies.find((copy) => copy.entry === 'f-train001')!, words: JSON.stringify({ page: 'p-lindau01', date: null, text: 'FORGED', links: [] }) };
    await store.setShownCopies(idFor('ann'), [], copies.filter((copy) => copy.entry !== 'f-train001').map((copy) => `${copy.entry} ${copy.sha}`));
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await store.setShownCopies(idFor('ann'), [other], [...copies.map((copy) => `${copy.entry} ${copy.sha}`)]);
    expect(await sees('nora')).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await store.setShownCopies(idFor('ann'), [{ ...other, entry: 'f-orphan01' }], [...copies.map((copy) => `${copy.entry} ${copy.sha}`), `f-orphan01 ${other.sha}`]);
    expect(filesWith('FORGED')).not.toEqual([]);
    for (const owner of (await world.hub.context.accountFiles.sweep()).showing) await server().entryShares.sweep(owner);
    expect((await store.shownCopies(idFor('ann'))).map((copy) => copy.entry)).not.toContain('f-orphan01');
  });

  it('an account\'s deletion takes what it showed and what only it was shown, to the last byte; two that show each other leave nothing', async () => {
    const nora = await workspace('nora', { 'memory/board/xmas.md': notePage('p-noraxmas', 'Nora\'s WISHES', '', 'A blue SCARF. <!-- f-scarf001 you -->') });
    await show('ann', ['f-scarf001'], 'xmas.md', 'nora');
    await say('ann', 'look', 'nora');
    await show('nora', ['f-train001', 'f-sledge01']);
    await say('nora', 'look');
    await show('ben', ['f-train001']);
    await say('ben', 'look');
    const gone = async (handle: string) => {
      workspaces.find((one) => one === (handle === 'ann' ? ann : nora))!.close();
      server().deletions.begin(idFor(handle), { by: 'admin', pageAccounts: 'all' });
      await waitFor(() => server().accounts.user(idFor(handle)) === null || undefined, 20_000);
      await server().deletions.settled();
    };
    // While it is being deleted already, nobody sees anything of it, nor it of anybody.
    await gone('nora');
    expect((await shownTo('ann')).from).toEqual([]);
    expect(filesWith('SCARF', 'WISHES', 'sledge')).toEqual([]);
    // Ben still sees his.
    expect(await sees('ben')).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    await gone('ann');
    expect((await shownTo('ben')).from).toEqual([]);
    for (const table of ['entry_shares', 'entry_share_people']) expect(server().db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    await waitFor(() => filesWith('Lindau', 'at nine', 'SCARF', 'p-lindau01', 'f-train001', 'p-noraxmas').length === 0 || undefined, 20_000);
  });
});
