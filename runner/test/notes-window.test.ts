// The runner's answers about an assistant's notes, for their owner's window on the board (src/notes.ts):
// the outline of a set, one page, and a change to it. First the answers themselves, with the real helper
// (exec/board-repo) on folders of notes; then through a runner and the stand-in hub, beside a run that
// goes. That the folders keep the rights of a workspace's users is in containers.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { factsOf, marksText, NOTE_LIMITS, noteHash, parseMarks, parsePage, type NoteChange, type NoteChecks, type NoteMark, type NotePageShown, type NotesOutline, type PageEntries } from '@tilee/rules/note-pages';
import { plainExec, type Exec } from '../src/exec.ts';
import { Notes } from '../src/notes.ts';
import { RepoFiles } from '../src/repo-files.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, memoryLogger, tmpDir, until, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const PAGE = (id: string, title: string, kind: string, ...body: string[]) => `---\nid: ${id}\ntitle: ${title}\nkind: ${kind}\n---\n${body.join('\n')}\n`;
const EMIL = PAGE('p-emil0001', 'Emil', 'person', 'Your son, five years old.', '', '- 2026-12-10: Swims on Thursdays. [[swimming|his course]] <!-- f-emil0001 you 8e21f0ab -->', '- 2026-12-12: Has a cold. [[@nora/p-12345678|her notes]] <!-- f-emil0002 mail - other -->');
const SWIMMING = PAGE('p-swim0001', 'Swimming course', 'plan', '- 2026-12-11: Costs 80 euros. needs [[p-emil0001|his health]] [[gone|no page]] <!-- f-swim0001 web -->');

interface Answer {
  outline?: NotesOutline;
  page?: NotePageShown | null;
  pages?: PageEntries[];
  was?: PageEntries[];
  now?: PageEntries[];
  error?: { code: string; message: string };
}

function setup(files: Record<string, string> = {}) {
  const dir = tmpDir('notes-');
  for (const set of ['board', 'tiles/coach', 'tiles/savings']) fs.mkdirSync(path.join(dir, 'memory', set), { recursive: true });
  for (const [rel, text] of Object.entries(files)) write(dir, `memory/${rel}`, text);
  const answers: Answer[] = [];
  const log = memoryLogger();
  let working = false;
  const notes = new Notes({
    files: new RepoFiles({ root: dir }),
    betweenRuns: async (change) => (working ? 'working' : change()),
    today: () => '2026-12-22',
    hub: {
      request: async (method, route, body) => {
        expect([method, route]).toEqual(['POST', '/api/workspace/notes-answers/q1']);
        answers.push(body as Answer);
        return {};
      },
    },
    log,
  });
  const ask = async (type: string, set: unknown, more: Record<string, unknown> = {}): Promise<Answer> => {
    const result = await notes.trigger({ id: 'q1', type, set, ...more });
    const answer = answers.pop()!;
    expect(result).toEqual({ ok: !answer.error, message: '' });
    return answer;
  };
  return {
    dir, log, ask,
    list: async (set: string | null) => (await ask('notes-list', set)).outline!,
    page: async (set: string | null, file: string) => (await ask('notes-page', set, { path: file })).page!,
    change: (set: string | null, change: NoteChange) => ask('notes-change', set, { change }),
    read: (rel: string) => fs.readFileSync(path.join(dir, 'memory', rel), 'utf8'),
    there: (rel: string) => fs.existsSync(path.join(dir, 'memory', rel)),
    busy: (is: boolean) => (working = is),
  };
}

const factOf = (page: NotePageShown, id: string | null) => page.parts.flatMap((part) => ('fact' in part && part.fact.id === id ? [part.fact] : []))[0]!;

describe('the outline of a set and one page', () => {
  it('holds the pages of that set alone, with their links, and leads to the other sets only from the board\'s', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL, 'tiles/coach/more/swimming.md': SWIMMING.replace('p-emil0001', 'emil'), 'tiles/coach/swimming.md': SWIMMING, 'tiles/savings/emil.md': PAGE('p-savings1', 'Emil', 'person', '- Costs a lot') });
    const outline = await s.list('coach');
    expect(outline).toMatchObject({ left: [], more: 0, sets: null });
    expect(outline.entries.map((e) => [e.path, e.page, e.title, e.kind, e.facts, e.others, e.newest])).toEqual([
      ['emil.md', true, 'Emil', 'person', 2, 1, '2026-12-12'],
      ['more/swimming.md', true, 'Swimming course', 'plan', 1, 1, '2026-12-11'],
      ['swimming.md', true, 'Swimming course', 'plan', 1, 1, '2026-12-11'],
    ]);
    expect(outline.entries[0]!.links).toEqual([
      { fact: 'f-emil0001', to: 'swimming', page: 'swimming.md', why: 'his course', needs: false },
      { fact: 'f-emil0002', to: '@nora/p-12345678', page: null, why: 'her notes', needs: false },
    ]);
    // A link by a page's id leads to it as one by its file's name does; one to nowhere is there, without a page.
    expect(outline.entries[2]!.links.map((l) => [l.to, l.page, l.needs])).toEqual([['p-emil0001', 'emil.md', true], ['gone', null, false]]);
    const board = await s.list(null);
    expect(board).toEqual({ entries: [], left: [], more: 0, sets: [{ key: 'coach', files: 3 }, { key: 'savings', files: 1 }] });
    // A tile without notes yet has an empty set, not a mistake.
    expect(await s.list('meals')).toEqual({ entries: [], left: [], more: 0, sets: null });

    const page = await s.page('coach', 'emil.md');
    expect(page).toMatchObject({ title: 'Emil', about: 'Your son, five years old.', sha: noteHash(EMIL), text: EMIL });
    expect(page.from).toEqual([
      { page: 'more/swimming.md', title: 'Swimming course', why: 'his health', needs: true },
      { page: 'swimming.md', title: 'Swimming course', why: 'his health', needs: true },
    ]);
    expect(factOf(page, 'f-emil0001')).toMatchObject({ text: 'Swims on Thursdays.', source: 'you', run: '8e21f0ab', other: false, links: [{ page: 'swimming.md', title: 'Swimming course' }] });
    expect(factOf(page, 'f-emil0002')).toMatchObject({ other: true, links: [{ to: '@nora/p-12345678', page: null, title: null }] });
    // From the web: somebody else's, though its mark does not say so.
    expect(factOf(await s.page('coach', 'swimming.md'), 'f-swim0001').other).toBe(true);
  });

  it('answers in no time for a set that is full of links, and names the first 500 that lead to a page', async () => {
    // As much as a set may hold: each fact links to one of the last page.
    const facts = (p: number) => Array.from({ length: 1700 }, (_, f) => `- [[f-31x${f}xx]] <!-- f-${p}x${f}xx -->`).join('\n');
    const s = setup(Object.fromEntries(Array.from({ length: 32 }, (_, p) => [`board/p${p}.md`, facts(p)])));
    const start = performance.now();
    const outline = await s.list(null);
    const page = await s.page(null, 'p31.md');
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(outline.entries.map((e) => [e.facts, e.links.length, e.links[0]!.page])).toEqual(Array.from({ length: 32 }, () => [1700, 60, 'p31.md']));
    expect(page.from).toHaveLength(500);
    expect(page.from[0]).toEqual({ page: 'p0.md', title: 'P0', why: '', needs: false });
  });

  it('refuses every other set and path before it is part of one', async () => {
    const s = setup({ 'board/people.md': '- Likes tea\n', 'tiles/coach/emil.md': EMIL });
    write(s.dir, 'secret.md', 'x');
    for (const set of ['../board', 'board/', 'Coach', '', 7, undefined, ['coach'], 'a'.repeat(41)]) expect((await s.ask('notes-list', set)).error?.code, JSON.stringify(set)).toBe('invalid');
    for (const file of ['../coach/emil.md', '../../board/people.md', '/etc/passwd', '../../../secret.md', 'emil', '', '.', undefined, 7]) {
      expect((await s.ask('notes-page', 'savings', { path: file })).error?.code, String(file)).toBe('gone');
      expect((await s.change('savings', { do: 'delete', path: file as string, sha: null })).error?.code, String(file)).toMatch(/gone|invalid/);
      expect((await s.change('savings', { do: 'text', path: file as string, sha: null, text: 'x' })).error?.code, String(file)).toBe('invalid');
    }
    expect(s.read('tiles/coach/emil.md')).toBe(EMIL);
    expect(s.read('board/people.md')).toBe('- Likes tea\n');
    expect(fs.readFileSync(path.join(s.dir, 'secret.md'), 'utf8')).toBe('x');
  });

  it('never goes through a link, and names what cannot be shown: it can be deleted', async () => {
    const s = setup({ 'tiles/coach/old.txt': 'Tea at five.\n', 'tiles/coach/more/deep/er/x.md': 'x', 'tiles/coach/picture.png': 'x', 'tiles/coach/.hidden.md': 'x', 'tiles/coach/large.md': 'x'.repeat(NOTE_LIMITS.fileBytes + 1), 'board/people.md': '- Likes tea\n' });
    fs.writeFileSync(path.join(s.dir, 'memory/tiles/coach/bytes.md'), Buffer.from([0xff, 0xfe, 0x41]));
    fs.symlinkSync('../../board/people.md', path.join(s.dir, 'memory/tiles/coach/link.md'));
    fs.symlinkSync('../../board', path.join(s.dir, 'memory/tiles/coach/linked'));
    fs.writeFileSync(path.join(s.dir, 'memory/tiles/coach/.notes.lock'), '');
    const outline = await s.list('coach');
    expect(outline.entries.map((e) => [e.path, e.page, e.title])).toEqual([['old.txt', false, 'Old']]);
    expect(Object.fromEntries(outline.left.map((l) => [l.path, l.why]))).toEqual({
      '.hidden.md': 'kind', 'bytes.md': 'text', 'large.md': 'size', 'link.md': 'link', linked: 'link', 'more/deep/er': 'folder', 'picture.png': 'kind',
    });
    expect((await s.ask('notes-page', 'coach', { path: 'link.md' })).error?.code).toBe('gone');
    expect((await s.ask('notes-page', 'coach', { path: 'linked/people.md' })).error?.code).toBe('gone');
    // Nothing is written through it either, and its removal takes the link, not what it leads to.
    expect((await s.change('coach', { do: 'text', path: 'link.md', sha: null, text: 'x' })).error?.code).toBe('changed');
    expect((await s.change('coach', { do: 'delete', path: 'linked/people.md', sha: null })).error?.code).toBe('gone');
    for (const file of ['link.md', 'linked', 'more/deep/er', 'large.md']) expect(await s.change('coach', { do: 'delete', path: file, sha: null }), file).toEqual({ page: null });
    expect(s.read('board/people.md')).toBe('- Likes tea\n');
    expect((await s.list('coach')).left.map((l) => l.path)).toEqual(['.hidden.md', 'bytes.md', 'picture.png']);
  });

  it('holds the limits, and says what it left out', async () => {
    const s = setup(Object.fromEntries(Array.from({ length: NOTE_LIMITS.files + 230 }, (_, i) => [`tiles/coach/n${String(i).padStart(4, '0')}.md`, `- ${i}\n`])));
    const outline = await s.list('coach');
    expect([outline.entries.length, outline.left.length, outline.more]).toEqual([NOTE_LIMITS.files, 200, 30]);
    expect(new Set(outline.left.map((l) => l.why))).toEqual(new Set(['many']));
    const big = setup(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`tiles/coach/n${i}.md`, 'x'.repeat(60 * 1024)])));
    const some = await big.list('coach');
    expect(some.entries.length).toBe(Math.floor(NOTE_LIMITS.bytes / (60 * 1024)));
    expect((await big.change('coach', { do: 'text', path: 'one-more.md', sha: null, text: 'x'.repeat(60 * 1024) })).error?.code).toBe('limit');
  });
});

describe('what somebody else can be shown', () => {
  const OLD = '# Trips\n\n- 2026-12-01: By train.\n- By car. <!-- f-car00001 you -->\n- By bus. <!-- f-car00001 you -->\n';
  const entries = async (s: ReturnType<typeof setup>, more: Record<string, unknown>) => (await s.ask('notes-entries', 'coach', more)).pages!;

  it('is a page\'s head and its facts, each alone: no source, no run, and no link but to a page of the same notes', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL, 'tiles/coach/swimming.md': SWIMMING, 'tiles/savings/emil.md': EMIL });
    expect(await entries(s, { path: 'emil.md' })).toEqual([
      {
        path: 'emil.md', sha: noteHash(EMIL), id: 'p-emil0001', head: { title: 'Emil', kind: 'person', about: 'Your son, five years old.' },
        facts: [
          { id: 'f-emil0001', page: 'p-emil0001', date: '2026-12-10', text: 'Swims on Thursdays.', links: [{ to: 'p-swim0001', why: 'his course', needs: false }], linksSha: expect.stringMatching(/^[0-9a-f]{64}$/) },
          { id: 'f-emil0002', page: 'p-emil0001', date: '2026-12-12', text: 'Has a cold.', links: [], linksSha: expect.stringMatching(/^[0-9a-f]{64}$/) },
        ],
      },
    ]);
    // By their ids: the pages that hold any of them, with those alone; nothing of one that is not there, or of another set.
    const some = await entries(s, { entries: ['f-emil0002', 'p-swim0001', 'f-nothere1'] });
    expect(some.map((page) => [page.id, page.facts.map((fact) => fact.id)])).toEqual([['p-emil0001', ['f-emil0002']], ['p-swim0001', []]]);
    expect(await entries(s, { entries: [] })).toEqual([]);
    expect(await entries(s, { path: '../savings/emil.md' })).toEqual([]);
  });

  it('says of a fact\'s links whether they are others, or only what they lead to came or went', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL, 'tiles/coach/swimming.md': SWIMMING });
    const first = async () => (await entries(s, { entries: ['f-emil0001'] }))[0]!.facts[0]!;
    const was = await first();
    fs.rmSync(path.join(s.dir, 'memory/tiles/coach/swimming.md'));
    expect(await first()).toEqual({ ...was, links: [] });
    // One that leads nowhere is another link all the same.
    write(s.dir, 'memory/tiles/coach/emil.md', EMIL.replace('Swims on Thursdays.', 'Swims on Thursdays. [[nowhere|a secret]]'));
    const now = await first();
    expect([now.text, now.links]).toEqual([was.text, []]);
    expect(now.linksSha).not.toBe(was.linksSha);
  });

  it('needs ids: a page without them is put into its form when the person asks for it, and from the text they saw', async () => {
    const s = setup({ 'tiles/coach/trips.md': OLD, 'tiles/coach/old.txt': OLD });
    expect(await entries(s, { path: 'trips.md' })).toEqual([]);
    expect((await s.change('coach', { do: 'ids', path: 'trips.md', sha: noteHash('other') })).error?.code).toBe('changed');
    expect(s.read('tiles/coach/trips.md')).toBe(OLD);
    expect((await s.change('coach', { do: 'ids', path: 'trips.md', sha: noteHash(OLD) })).error).toBeUndefined();
    const [page] = await entries(s, { path: 'trips.md' });
    expect(page).toMatchObject({ head: { title: 'Trips', kind: 'topic' }, facts: [{ text: 'By train.' }, { id: 'f-car00001', text: 'By car.' }, { text: 'By bus.' }] });
    expect(new Set(page!.facts.map((fact) => fact.id)).size).toBe(3);
    expect((await s.change('coach', { do: 'ids', path: 'old.txt', sha: noteHash(OLD) })).error?.code).toBe('invalid');
  });

  it('comes with a change as it was right before and is right after it, without an id that stood at two texts', async () => {
    const twice = EMIL.replace('- 2026-12-12', '- 2026-12-11: The code is 7731. <!-- f-emil0001 -->\n- 2026-12-12');
    const s = setup({ 'tiles/coach/emil.md': EMIL, 'tiles/coach/swimming.md': SWIMMING });
    const shown = ['p-emil0001', 'f-emil0001', 'f-swim0001'];
    const text = (pages: PageEntries[] | undefined) => pages!.flatMap((page) => page.facts.map((fact) => `${fact.id} ${fact.text}`));
    const { sha } = factOf(await s.page('coach', 'emil.md'), 'f-emil0001');
    const changed = await s.ask('notes-change', 'coach', { change: { do: 'change', path: 'emil.md', fact: { id: 'f-emil0001', sha }, text: 'Swims on Fridays.' }, shown });
    expect([text(changed.was), text(changed.now)]).toEqual([['f-emil0001 Swims on Thursdays.', 'f-swim0001 Costs 80 euros.'], ['f-emil0001 Swims on Fridays.', 'f-swim0001 Costs 80 euros.']]);
    expect(changed.page?.id).toBe('p-emil0001');
    // Nobody is shown anything: nothing more than the page.
    expect(Object.keys(await s.change('coach', { do: 'text', path: 'emil.md', sha: noteHash(s.read('tiles/coach/emil.md')), text: twice }))).toEqual(['page']);
    const gone = await s.ask('notes-change', 'coach', { change: { do: 'text', path: 'emil.md', sha: noteHash(twice), text: twice.replace(/^- 2026-12-10.*\n/m, '') }, shown });
    expect([text(gone.was), text(gone.now)]).toEqual([['f-swim0001 Costs 80 euros.'], ['f-emil0001 The code is 7731.', 'f-swim0001 Costs 80 euros.']]);
    const none = await s.ask('notes-change', 'coach', { change: { do: 'clear' }, shown });
    expect([none.was!.length, none.now]).toEqual([2, []]);
    // A change that is refused says nothing of them.
    s.busy(true);
    expect(await s.ask('notes-change', 'coach', { change: { do: 'clear' }, shown })).toEqual({ error: { code: 'working', message: 'the assistant is working' } });
  });

  it('is linked with somebody else\'s page by a note of the person\'s own, and with nothing else that way', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL });
    const { page } = await s.change('coach', { do: 'link', path: 'emil.md', text: 'Nora has a page about him.', to: '@nora/p-emil0009', why: 'the same [one]' });
    expect(page!.parts.at(-1)).toMatchObject({ fact: { date: '2026-12-22', text: 'Nora has a page about him.', source: 'you', links: [{ to: '@nora/p-emil0009', why: 'the same one', page: null }] } });
    for (const to of ['p-emil0001', '@nora/kita', '@nora/p-emil0009]] [[x', 'https://example.org']) expect((await s.change('coach', { do: 'link', path: 'emil.md', text: 'x', to, why: '' })).error?.code, to).toBe('invalid');
  });
});

describe('a change', () => {
  it('is made to the fact that was read, and to nothing else', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL, 'tiles/coach/swimming.md': SWIMMING });
    fs.chmodSync(path.join(s.dir, 'memory/tiles/coach'), 0o2700);
    const page = await s.page('coach', 'emil.md');
    const { sha } = factOf(page, 'f-emil0001');
    const done = await s.change('coach', { do: 'change', path: 'emil.md', fact: { id: 'f-emil0001', sha }, text: ' Swims on\nFridays. ' });
    const lines = s.read('tiles/coach/emil.md').split('\n');
    expect(lines).toEqual(EMIL.split('\n').with(7, '- 2026-12-22: Swims on Fridays. [[swimming|his course]] <!-- f-emil0001 corrected -->'));
    expect(done.page).toMatchObject({ sha: noteHash(lines.join('\n')) });
    // The folder has the rights it had, and the file those of a note.
    expect((fs.statSync(path.join(s.dir, 'memory/tiles/coach')).mode & 0o7777).toString(8)).toBe('2700');
    expect((fs.statSync(path.join(s.dir, 'memory/tiles/coach/emil.md')).mode & 0o777).toString(8)).toBe('664');
    expect(fs.readdirSync(path.join(s.dir, 'memory/tiles/coach')).sort()).toEqual(['emil.md', 'swimming.md']);

    // The same change again, from the page as it was: another one now, and here it is.
    const again = await s.change('coach', { do: 'drop', path: 'emil.md', fact: { id: 'f-emil0001', sha } });
    expect(again).toMatchObject({ error: { code: 'changed' }, page: { sha: done.page!.sha } });
    // Another fact of the page is as it was, and so can be deleted by what was read before.
    const other = factOf(page, 'f-emil0002');
    const dropped = await s.change('coach', { do: 'drop', path: 'emil.md', fact: { id: other.id, sha: other.sha } });
    expect(parsePage(s.read('tiles/coach/emil.md')).parts).toHaveLength(2);
    expect((await s.change('coach', { do: 'drop', path: 'emil.md', fact: { id: other.id, sha: other.sha } })).error?.code).toBe('gone');
    // Put back: the text as it was before, by the page as it is.
    await s.change('coach', { do: 'text', path: 'emil.md', sha: dropped.page!.sha, text: done.page!.text });
    expect(s.read('tiles/coach/emil.md')).toBe(done.page!.text);
    expect((await s.change('coach', { do: 'change', path: 'emil.md', fact: { id: other.id, sha: other.sha }, text: ' \n ' })).error?.code).toBe('invalid');
  });

  it('of a fact from a tile only says that it is right all the same, with what the tile holds now', async () => {
    const LATE = PAGE('p-late0001', 'Shifts', 'plan', '- 2026-12-20: Late on Friday. [[swimming|the course]] <!-- f-late0001 tile:@nora/shifts#w51~0f3a9c1e Ab3dEf90 other -->', '- 2026-12-21: Off on Monday. <!-- f-late0002 tile:shifts -->');
    const s = setup({ 'board/shifts.md': LATE, 'board/swimming.md': SWIMMING });
    const still = async (id: string, stamp: unknown) => {
      const { sha } = factOf(await s.page(null, 'shifts.md'), id);
      return s.change(null, { do: 'still', path: 'shifts.md', fact: { id, sha }, stamp: stamp as string });
    };
    await still('f-late0001', '1a2b3c4d');
    expect(s.read('board/shifts.md')).toBe(LATE.replace('~0f3a9c1e', '~1a2b3c4d'));
    // Words that the person confirmed stay confirmed.
    const { sha } = factOf(await s.page(null, 'shifts.md'), 'f-late0001');
    await s.change(null, { do: 'confirm', path: 'shifts.md', fact: { id: 'f-late0001', sha } });
    expect(factOf((await still('f-late0001', '5e6f7a8b')).page!, 'f-late0001')).toMatchObject({ source: 'tile:@nora/shifts#w51~5e6f7a8b', run: 'Ab3dEf90', other: true, confirmed: true });
    // The thing is gone from the tile: the note comes from the tile as a whole then, and nothing is compared.
    expect(factOf((await still('f-late0001', null)).page!, 'f-late0001')).toMatchObject({ source: 'tile:@nora/shifts', other: true, confirmed: true });
    for (const [id, stamp] of [['f-late0001', '5e6f7a8b'], ['f-late0002', null]] as const) expect((await still(id, stamp)).error?.code, id).toBe('invalid');
    fs.writeFileSync(path.join(s.dir, 'memory/board/shifts.md'), LATE);
    for (const stamp of ['5E6F7A8B', '5e6f7a8b9', '', 'x -->', 7, undefined]) expect((await still('f-late0001', stamp)).error?.code, String(stamp)).toBe('invalid');
    expect(s.read('board/shifts.md')).toBe(LATE);
    // The outline counts what comes from each tile, for a hub that asks for it.
    expect((await s.ask('notes-list', null, { tiles: true })).outline!.entries.map((entry) => [entry.path, entry.tiles])).toEqual([['shifts.md', [{ tile: '@nora/shifts', facts: 1 }, { tile: 'shifts', facts: 1 }]], ['swimming.md', []]]);
    expect((await s.list(null)).entries[0]).not.toHaveProperty('tiles');
  });

  it('leaves an older note its form, and puts a page right', async () => {
    const old = '# People\n\n- 2026-11-25: Prefers trains.\n- Likes tea\n- Likes tea\n';
    const s = setup({ 'board/people.md': old, 'board/run.md': '---\ntitle: Run\nkind: habit\n---\n- Runs on Sundays\n- Rests <!-- f-aaaa1111 you -->\n- Rests <!-- f-aaaa1111 you -->\n' });
    const people = await s.page(null, 'people.md');
    expect(people.page).toBe(false);
    const [, trains, tea] = people.parts.flatMap((part) => ('fact' in part ? [part.fact] : [null])) as { id: null; sha: string }[];
    await s.change(null, { do: 'change', path: 'people.md', fact: { id: null, sha: trains!.sha }, text: 'Prefers flights.' });
    await s.change(null, { do: 'change', path: 'people.md', fact: { id: null, sha: tea!.sha }, text: 'Likes coffee' });
    expect(s.read('board/people.md')).toBe('# People\n\n- 2026-12-22: Prefers flights.\n- Likes coffee\n- Likes tea\n');
    const run = await s.page(null, 'run.md');
    const sundays = factOf(run, null);
    const right = (await s.change(null, { do: 'change', path: 'run.md', fact: { id: null, sha: sundays.sha }, text: 'Runs on Mondays' })).page!;
    const ids = right.parts.flatMap((part) => ('fact' in part ? [part.fact.id] : []));
    expect(ids).toEqual([expect.stringMatching(/^f-/), 'f-aaaa1111', expect.stringMatching(/^f-/)]);
    expect(new Set(ids).size).toBe(3);
    expect(right).toMatchObject({ id: expect.stringMatching(/^p-/), title: 'Run', kind: 'habit' });
  });

  it('deletes a page, brings it back, and deletes everything; a file changed in between stays', async () => {
    const s = setup({ 'tiles/coach/more/emil.md': EMIL, 'tiles/coach/picture.png': 'x', 'tiles/savings/x.md': 'x' });
    expect(await s.change('coach', { do: 'delete', path: 'more/emil.md', sha: noteHash('other') })).toMatchObject({ error: { code: 'changed' }, page: { text: EMIL } });
    expect(await s.change('coach', { do: 'delete', path: 'more/emil.md', sha: noteHash(EMIL) })).toEqual({ page: null });
    expect((await s.change('coach', { do: 'text', path: 'more/emil.md', sha: null, text: EMIL })).page?.text).toBe(EMIL);
    expect((await s.change('coach', { do: 'text', path: 'more/emil.md', sha: null, text: 'over it' })).error?.code).toBe('changed');
    expect(await s.change('coach', { do: 'clear' } as NoteChange)).toEqual({ page: null });
    expect(fs.readdirSync(path.join(s.dir, 'memory/tiles/coach'))).toEqual([]);
    expect(s.there('tiles/savings/x.md')).toBe(true);
    // No folder is made here: only a run's start makes one, with its rights.
    expect((await s.change('meals', { do: 'text', path: 'x.md', sha: null, text: 'x' })).error?.code).toBe('gone');
    expect(s.there('tiles/meals')).toBe(false);
  });

  it('is refused while an assistant works; the notes can be read', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL });
    s.busy(true);
    const { sha } = factOf(await s.page('coach', 'emil.md'), 'f-emil0001');
    for (const change of [{ do: 'drop', path: 'emil.md', fact: { id: 'f-emil0001', sha } }, { do: 'clear' }, { do: 'delete', path: 'emil.md', sha: noteHash(EMIL) }] as NoteChange[]) expect((await s.change('coach', change)).error?.code).toBe('working');
    expect(s.read('tiles/coach/emil.md')).toBe(EMIL);
  });

  it('puts no name and no word of a note into the log', async () => {
    const s = setup({ 'tiles/coach/emil.md': EMIL });
    fs.rmSync(path.join(s.dir, 'memory/board'), { recursive: true });
    fs.writeFileSync(path.join(s.dir, 'memory/board'), 'a file where the folder was');
    expect((await s.ask('notes-list', null)).error).toEqual({ code: 'unavailable', message: 'the notes cannot be read now' });
    await s.ask('notes-page', 'coach', { path: 'emil.md' });
    await s.ask('notes-page', 'coach', { path: 'emil-secret.md' });
    const lines = JSON.stringify(s.log.lines);
    expect(lines).toContain('notes.not-read');
    expect(lines).not.toMatch(/emil|Swims|coach/i);
  });
});

describe('what the person has to decide', () => {
  const TRAIN = PAGE('p-trai0001', 'Train', 'topic', '- 2026-12-01: Leaves at 15:04. <!-- f-trai0001 you -->', '- 2026-12-20: Leaves at 15:09. <!-- f-trai0002 you -->', '- No id');
  const raw = (file: string, id: string) => factsOf(parsePage(file)).find((fact) => fact.id === id)!.raw;
  const fact = (file: string, id: string) => ({ fact: id, sha: noteHash(raw(file, id)) });
  const MARKS: NoteMark[] = [
    { id: 'c-over0001', why: 'over', of: [{ page: 'swimming', sha: noteHash(SWIMMING) }], says: 'The course has ended', kept: false },
    { id: 'c-same0001', why: 'same', of: [{ page: 'swimming', sha: null }, { page: 'emil', sha: null }], says: '', kept: false },
    { id: 'c-clas0001', why: 'clash', of: [fact(TRAIN, 'f-trai0001'), fact(TRAIN, 'f-trai0002')], says: 'Two times for one train', kept: false },
    { id: 'c-kept0001', why: 'over', of: [fact(EMIL, 'f-emil0001')], says: 'Kept', kept: true },
    { id: 'c-gone0001', why: 'over', of: [{ fact: 'f-emil0001', sha: 'a'.repeat(64) }], says: 'Another line since', kept: false },
    { id: 'c-gone0002', why: 'over', of: [{ page: 'nowhere', sha: null }], says: 'Not there', kept: false },
  ];
  const files = { 'board/emil.md': EMIL, 'board/swimming.md': SWIMMING, 'board/train.md': TRAIN, 'board/.check.json': marksText({ marks: MARKS, noOffer: false }) };
  const checks = async (s: ReturnType<typeof setup>, set: string | null = null) => (await s.ask('notes-list', set, { check: true })).outline!.check as NoteChecks;
  const short = (check: NoteChecks) => check.items.map((item) => [item.why, item.notes.map((note) => note.fact?.text ?? note.title)]);

  it('are clashes, then the other suggestions, then what somebody else wrote; only while the notes are what they were', async () => {
    const s = setup(files);
    // A hub from before does not ask for it, and would refuse an answer that has it. The file is no note.
    expect(await s.list(null)).not.toHaveProperty('check');
    expect((await s.list(null)).left).toEqual([]);
    const check = await checks(s);
    expect(check).toMatchObject({ more: 0, noOffer: false });
    expect(short(check)).toEqual([
      ['clash', ['Leaves at 15:04.', 'Leaves at 15:09.']],
      ['over', ['Swimming course']],
      ['same', ['Swimming course', 'Emil']],
      ['other', ['Has a cold.']],
      ['other', ['Costs 80 euros.']],
    ]);
    expect(check.items[0]).toEqual({
      why: 'clash', id: 'c-clas0001', says: 'Two times for one train',
      notes: ['f-trai0001', 'f-trai0002'].map((id, i) => ({ path: 'train.md', title: 'Train', kind: 'topic', sha: noteHash(raw(TRAIN, id)), fact: { id, text: ['Leaves at 15:04.', 'Leaves at 15:09.'][i], date: ['2026-12-01', '2026-12-20'][i], source: 'you' } })),
    });
    // What a tile said that others may change too is theirs as well.
    write(s.dir, 'memory/tiles/coach/list.md', PAGE('p-list0001', 'List', 'topic', '- Milk. <!-- f-list0001 tile:shopping -->', '- Tea. <!-- f-list0002 tile:mine -->'));
    expect(short((await s.ask('notes-list', 'coach', { check: true, theirs: ['shopping'] })).outline!.check!)).toEqual([['other', ['Milk.']]]);
    expect(short(await checks(s, 'coach'))).toEqual([]);
    fs.rmSync(path.join(s.dir, 'memory/tiles/coach/list.md'));
    // Broken, or only that file: no suggestions, and no assistant with notes.
    fs.writeFileSync(path.join(s.dir, 'memory/board/.check.json'), '{');
    expect(short(await checks(s)).map(([why]) => why)).toEqual(['other', 'other']);
    write(s.dir, 'memory/tiles/coach/.check.json', '{}');
    expect((await s.list(null)).sets).toEqual([]);
  });

  it('is answered by the person: the wrong one deleted and put back, a suggestion not followed, words confirmed', async () => {
    const s = setup(files);
    // The right one is chosen: the other goes, and with it the question. "Undo" brings back both.
    const [clash] = (await checks(s)).items;
    const before = await s.page(null, 'train.md');
    const after = await s.change(null, { do: 'drop', path: 'train.md', fact: { id: clash!.notes[0]!.fact!.id, sha: clash!.notes[0]!.sha } });
    expect(after.page!.parts).toHaveLength(2);
    expect(short(await checks(s))[0]![0]).toBe('over');
    await s.change(null, { do: 'text', path: 'train.md', sha: after.page!.sha, text: before.text });
    expect(short(await checks(s))[0]).toEqual(['clash', ['Leaves at 15:04.', 'Leaves at 15:09.']]);

    // Not followed: nothing of the notes changes, and it can be asked again.
    expect(await s.change(null, { do: 'keep', id: 'c-clas0001', kept: true })).toEqual({ page: null });
    expect(short(await checks(s)).map(([why]) => why)).toEqual(['over', 'same', 'other', 'other']);
    expect([s.read('board/train.md'), s.read('board/emil.md')]).toEqual([before.text, EMIL]);
    await s.change(null, { do: 'keep', id: 'c-clas0001', kept: false });
    expect(short(await checks(s))[0]![0]).toBe('clash');
    expect((await s.change(null, { do: 'keep', id: 'c-nobody00', kept: true })).error?.code).toBe('gone');

    // "That is right" to what somebody else wrote: it keeps its words, day and source, and is no question any more.
    const cold = (await checks(s)).items.find((item) => item.notes[0]!.fact?.text === 'Has a cold.')!.notes[0]!;
    const confirmed = await s.change(null, { do: 'confirm', path: cold.path, fact: { id: cold.fact!.id, sha: cold.sha } });
    expect(factOf(confirmed.page!, 'f-emil0002')).toMatchObject({ text: 'Has a cold.', date: '2026-12-12', source: 'mail', other: true, confirmed: true });
    expect(short(await checks(s)).filter(([why]) => why === 'other')).toEqual([['other', ['Costs 80 euros.']]]);
    // With other words in its place, it is one again.
    write(s.dir, 'memory/board/emil.md', s.read('board/emil.md').replace('Has a cold.', 'Has no school.'));
    expect(short(await checks(s)).filter(([why]) => why === 'other')).toHaveLength(2);
    expect((await s.change(null, { do: 'confirm', path: cold.path, fact: { id: cold.fact!.id, sha: cold.sha } })).error?.code).toBe('changed');

    expect(await s.change(null, { do: 'no-offer' })).toEqual({ page: null });
    expect(await checks(s)).toMatchObject({ noOffer: true });
    // Those whose note was another one, or gone, from the start went from the file with the first change.
    expect(parseMarks(s.read('board/.check.json')).marks.map((mark) => mark.id).sort()).toEqual(['c-clas0001', 'c-kept0001', 'c-over0001', 'c-same0001']);
    s.busy(true);
    expect((await s.change(null, { do: 'keep', id: 'c-clas0001', kept: true })).error?.code).toBe('working');
  });

  it('leaves the file with the note it is about, its words and all, and is back with it', async () => {
    const s = setup(files);
    const marks = () => parseMarks(s.read('board/.check.json')).marks.map((mark) => mark.id);
    const [before, course] = [await s.page(null, 'train.md'), await s.page(null, 'swimming.md')];
    const { id, sha } = factOf(before, 'f-trai0001');
    const after = await s.change(null, { do: 'drop', path: 'train.md', fact: { id, sha } });
    expect(s.read('board/.check.json')).not.toContain('Two times for one train');
    await s.change(null, { do: 'delete', path: 'swimming.md', sha: course.sha });
    expect(s.read('board/.check.json')).not.toContain('The course has ended');
    expect(marks()).toEqual(['c-kept0001']);
    // Each comes back as it was and where it was, with "Undo" of its own note; one that was not followed too.
    await s.change(null, { do: 'text', path: 'swimming.md', sha: null, text: course.text });
    expect(marks()).toEqual(['c-over0001', 'c-same0001', 'c-kept0001']);
    await s.change(null, { do: 'text', path: 'train.md', sha: after.page!.sha, text: before.text });
    expect(marks()).toEqual(['c-over0001', 'c-same0001', 'c-clas0001', 'c-kept0001']);
    const emil = await s.page(null, 'emil.md');
    const other = await s.change(null, { do: 'change', path: 'emil.md', fact: { id: 'f-emil0001', sha: factOf(emil, 'f-emil0001').sha }, text: 'Swims on Fridays.' });
    expect(marks()).not.toContain('c-kept0001');
    await s.change(null, { do: 'text', path: 'emil.md', sha: other.page!.sha, text: emil.text });
    expect(parseMarks(s.read('board/.check.json')).marks.find((mark) => mark.id === 'c-kept0001')).toEqual(MARKS[3]);
    // Everything deleted is deleted: a page of the same name brings nothing back.
    expect(await s.change(null, { do: 'clear' })).toEqual({ page: null });
    expect(s.there('board/.check.json')).toBe(false);
    await s.change(null, { do: 'text', path: 'swimming.md', sha: null, text: course.text });
    expect(s.there('board/.check.json')).toBe(false);
  });

  it('is at most as much as one goes through, and its number says the rest', async () => {
    const lines = Array.from({ length: NOTE_LIMITS.checks + 7 }, (_, i) => `- Fact ${i} <!-- f-many${String(i).padStart(4, '0')} mail -->`);
    const check = await checks(setup({ 'tiles/coach/many.md': PAGE('p-many0001', 'Many', 'topic', ...lines) }), 'coach');
    expect([check.items.length, check.more]).toEqual([NOTE_LIMITS.checks, 7]);
  });
});

describe('beside a run', () => {
  it('a change waits for no run and a run for the change; while one goes, nothing is written', async () => {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const ws = agentWorkspace();
    signIn(ws.home, 'claude');
    write(ws.dir, 'memory/board/emil.md', EMIL);
    // What the runner does with the notes, in its order: a write is held until it is let go.
    const order: string[] = [];
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    class Files extends RepoFiles {
      override async write(...args: Parameters<RepoFiles['write']>) {
        order.push('write');
        await held;
        await super.write(...args);
        order.push('written');
      }
    }
    const exec: Exec = {
      ...plainExec(tmpDir('home-')),
      memoryFiles: (root) => new Files({ root }),
      keepMemory: async (_repo, notes) => {
        order.push(notes === 'closed' ? 'closed' : 'opened');
        return { aside: null, restored: null, made: false, mode: false, others: [], moved: 0, stuck: [] };
      },
    };
    const { log } = await startAgentRunner(ws, hub, token, cleanups, { exec });
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
    const cookie = hub.createSession('ann');
    await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' });
    const ask = (trigger: Record<string, unknown>) => hub.askDatabase('ann', { set: null, ...trigger } as never) as Promise<Answer>;
    const chat = async (text: string) => {
      const res = await call(hub, cookie, 'POST', '/api/chat/messages', { text, conversation: 'assistant' });
      return user.chat.runs.get(res.json.run.id)!;
    };
    order.length = 0;

    const page = (await ask({ type: 'notes-page', path: 'emil.md' })).page!;
    const { sha } = factOf(page, 'f-emil0001');
    const changing = ask({ type: 'notes-change', change: { do: 'change', path: 'emil.md', fact: { id: 'f-emil0001', sha }, text: 'Swims on Fridays.' } });
    await until(() => order.includes('write'), 10_000, 'the write');
    const run = await chat('Look [fake:mark going] [fake:wait-for go]');
    // The run has looked at the folder already when the note is written, and does not put it back.
    await until(() => log.has('run.check-begun'), 10_000, 'the check\'s begin');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(order).toEqual(['write']);
    letGo();
    expect((await changing).page?.text).toContain('Swims on Fridays.');
    await until(() => fs.existsSync(path.join(ws.home, '.fake-agents', 'going')), 15_000, 'the run');
    expect(order).toEqual(['write', 'written', 'opened']);

    // The run goes: its notes can be looked at, and are not written.
    expect((await ask({ type: 'notes-list' })).outline?.entries).toHaveLength(1);
    expect((await ask({ type: 'notes-change', change: { do: 'clear' } })).error?.code).toBe('working');
    fs.writeFileSync(path.join(ws.home, '.fake-agents', 'go'), '');
    await hub.waitFor(() => run.endedAt, 30_000, 'the run\'s end');
    await until(() => order.at(-1) === 'closed', 10_000, 'the notes closed');
    expect((await ask({ type: 'notes-change', change: { do: 'delete', path: 'emil.md', sha: noteHash(fs.readFileSync(path.join(ws.dir, 'memory/board/emil.md'))) } })).page).toBeNull();
    expect(JSON.stringify(log.lines)).not.toMatch(/emil|Swims/i);
  }, 60_000);
});
