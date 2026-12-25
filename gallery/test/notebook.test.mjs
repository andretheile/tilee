// The "Notebook" starter: a note is written, saved as it is typed and linked by its title; a summary the
// assistant wrote says when its notes changed since; Markdown files come in as a copy, and again without
// doubles; the Graph is the page's where the board has one, and the tile's own everywhere else; and
// whoever only looks changes nothing.

import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import { closeBrowser, openBoard, starterPage, until } from './harness.mjs';

after(closeBrowser);

const OPENED = { width: 758, height: 720 };
const html = starterPage('notebook', 'en');
const data = () => ({
  folders: [
    { id: 'home', name: 'Family', icon: '🏡' },
    { id: 'garden', name: 'Garden', icon: '🌱' },
  ],
  notes: [
    { id: 'swim', folder: 'home', title: 'Swimming', text: '- [ ] Pay for the spring\n\nSee [[Packing list]].', edited: '2026-11-26T09:00:00.000Z' },
    { id: 'pack', folder: 'home', title: 'Packing list', text: 'Towel and book.', edited: '2026-11-20T09:00:00.000Z' },
    { id: 'tom', folder: 'garden', title: 'Tomatoes', text: 'Sow in March, after [[Swimming]].', edited: '2026-11-19T09:00:00.000Z' },
  ],
  summaries: [],
  wanted: [],
});

let board;
/** The notebook opened, with this data; `also` is more of the frame. */
async function open(t, also = {}, frames = {}) {
  board = await openBoard({ w: { html, data: data(), ...OPENED, ...also }, ...frames });
  if (!board) t.skip('no Chromium');
  return board?.locator('w');
}
afterEach(async () => {
  if (!board) return;
  const problems = await board.problems();
  await board.close();
  board = undefined;
  assert.deepEqual(problems, []);
});
const note = (stored, title) => stored.notes.find((one) => one.title === title);
const graphs = async () => (await board.log()).graphs.map(({ note, refused }) => ({ note, refused }));

describe('the notebook: writing', () => {
  it('saves a new note as it is written, and links it by the title chosen after two brackets', async (t) => {
    const w = await open(t);
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Garden' }).click();
    await w.getByRole('button', { name: 'New note' }).click();
    // The keyboard is in the title already.
    await board.page.keyboard.type('Bed plan');
    await board.page.keyboard.press('Enter');
    await board.page.keyboard.type('Bed 2: [[tom');
    await w.locator('.hits').getByRole('button', { name: 'Tomatoes' }).click();
    await board.page.keyboard.type(', basil');
    await until(async () => note(await board.stored(), 'Bed plan')?.text === 'Bed 2: [[Tomatoes]], basil', { message: 'the note is stored' });
    assert.equal(note(await board.stored(), 'Bed plan').folder, 'garden');
    await w.getByRole('button', { name: 'Done' }).click();
    // Read, the link leads to the other note, and that one says who links to it.
    await w.locator('#main').getByRole('button', { name: 'Tomatoes' }).click();
    await w.locator('#main').getByRole('heading', { name: 'Tomatoes' }).waitFor();
    await w.locator('#main .rows').getByText('Bed plan').first().waitFor();
  });

  it('keeps what two write at the same time, each in a note of its own', async (t) => {
    const w = await open(t, {}, { other: { html, ...OPENED, user: { id: 'u_lena', name: 'Lena' } } });
    if (!w) return;
    for (const [frame, title] of [['w', 'From me'], ['other', 'From Lena']]) {
      const page = board.locator(frame);
      await page.locator('#nav').getByRole('button', { name: 'Garden' }).click();
      await page.getByRole('button', { name: 'New note' }).click();
      await page.getByRole('textbox', { name: 'Title' }).fill(title);
    }
    await until(async () => { const stored = await board.stored(); return note(stored, 'From me') && note(stored, 'From Lena'); }, { message: 'both notes are stored' });
  });

  it('ticks a box of a note where it is read', async (t) => {
    const w = await open(t);
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Family' }).click();
    await w.locator('#main').getByRole('button', { name: /^Swimming/ }).click();
    await w.getByRole('checkbox', { name: 'Pay for the spring' }).click();
    await until(async () => note(await board.stored(), 'Swimming').text.startsWith('- [x] Pay'), { message: 'the tick is stored' });
  });

  it('is only to be read by whoever may not change it', async (t) => {
    const w = await open(t, { readOnly: true });
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Family' }).click();
    assert.equal(await w.getByRole('button', { name: 'New note' }).isVisible(), false);
    await w.locator('#main').getByRole('button', { name: /^Swimming/ }).click();
    assert.equal(await w.getByRole('checkbox').isDisabled(), true);
    assert.equal(await w.getByRole('button', { name: 'Edit', exact: true }).isVisible(), false);
    assert.deepEqual(await board.writes(), []);
  });
});

describe('the notebook: what the assistant sums up', () => {
  it('is asked for in the data, which the assistant reads', async (t) => {
    const w = await open(t);
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Family' }).click();
    await w.getByRole('button', { name: 'Study questions' }).click();
    await until(async () => (await board.stored()).wanted?.length === 1, { message: 'the wish is stored' });
    assert.deepEqual((await board.stored()).wanted, [{ folder: 'home', kind: 'questions' }]);
  });

  it('says how many of its notes changed since', async (t) => {
    const summed = { ...data(), summaries: [{ folder: 'home', kind: 'summary', text: 'The bag is packed. [[Packing list]]', at: '2026-11-25T09:00:00.000Z', of: ['swim', 'pack'] }] };
    const w = await open(t, { data: summed });
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Family' }).click();
    await w.locator('.sum').getByText('1 note changed since').waitFor();
    await w.locator('.sum').getByRole('button', { name: 'Packing list' }).click();
    await w.locator('#main').getByText('Towel and book.').waitFor();
  });
});

it('Markdown files come in as a copy, each folder a subject, and again without doubles', async (t) => {
  const w = await open(t);
  if (!w) return;
  await w.getByRole('button', { name: 'Import from Obsidian' }).click();
  const files = w.locator('input[type=file][accept]');
  const file = (name, text) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });
  await files.setInputFiles([file('Trip.md', 'With [[Packing list]].'), file('picture.png', 'no')]);
  await w.getByText('1 added, 0 updated, 0 unchanged').waitFor();
  const stored = await board.stored();
  assert.equal(note(stored, 'Trip').text, 'With [[Packing list]].');
  assert.equal(stored.notes.length, 4);
  await w.getByRole('button', { name: 'Import from Obsidian' }).click();
  await files.setInputFiles([file('Trip.md', 'With [[Packing list]].')]);
  await w.getByText('0 added, 0 updated, 1 unchanged').waitFor();
  assert.equal((await board.stored()).notes.length, 4);
});

describe('the notebook: its graph', () => {
  it('is the page’s where the board has one: for all notes, for one, and a note chosen there opens here', async (t) => {
    const w = await open(t, { graph: true });
    if (!w) return;
    await w.locator('#open-graph').click();
    await until(async () => (await graphs()).length === 1, { message: 'the graph is asked for' });
    // The tile draws none of its own beside it.
    assert.equal(await w.locator('.dot-b').count(), 0);
    await board.shell(() => window.fakeShell.openNote('w', 'tom'));
    await w.locator('#main').getByRole('heading', { name: 'Tomatoes' }).waitFor();
    await w.getByRole('button', { name: 'Show in the graph' }).click();
    await until(async () => (await graphs()).length === 2, { message: 'the graph is asked for again' });
    assert.deepEqual(await graphs(), [{ note: null, refused: null }, { note: 'tom', refused: null }]);
    // One that is gone since changes nothing.
    await board.shell(() => window.fakeShell.openNote('w', 'nobody'));
    await w.locator('#main').getByRole('heading', { name: 'Tomatoes' }).waitFor();
  });

  it('has what is being written in it: the text is stored before the graph opens', async (t) => {
    const w = await open(t, { graph: true });
    if (!w) return;
    await w.locator('#nav').getByRole('button', { name: 'Garden' }).click();
    await w.getByRole('button', { name: 'New note' }).click();
    await board.page.keyboard.type('Quick thought');
    await w.locator('#open-graph').click();
    await until(async () => (await graphs()).length === 1, { message: 'the graph is asked for' });
    assert.ok(note(await board.stored(), 'Quick thought'));
  });

  it('is the tile’s own everywhere else, and a dot leads to its note', async (t) => {
    const w = await open(t);
    if (!w) return;
    await w.locator('#open-graph').click();
    assert.equal(await w.locator('.dot-b').count(), 3);
    assert.deepEqual(await graphs(), []);
    await w.locator('.dot-b', { hasText: 'Tomatoes' }).click();
    await w.getByRole('button', { name: 'Open note', exact: true }).click();
    await w.locator('#main').getByText('Sow in March').waitFor();
  });
});
