// The riddles starter: which answers count (and which must not), hints one at a time, an answer that is
// nowhere on the page before it is found or asked for, giving up, a riddle written, changed and
// deleted, two people at one tile, someone who may only look, and riddles the assistant adds meanwhile.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { LANGUAGES, renderStarter, starterExample } from '../render.mjs';
import { layoutProblemsInPage } from './checks.mjs';
import { closeBrowser, NOW, openBoard, sizesFor, TODAY, until } from './harness.mjs';

after(closeBrowser);

const html = renderStarter('riddles', 'en');
const example = (lang = 'en') => starterExample('riddles', lang, { today: TODAY, now: NOW });
const opened = sizesFor({ w: 4, h: 2 }).opened;
const own = sizesFor({ w: 4, h: 2 }).own;
const TWO = {
  riddles: [
    { id: 'a', question: 'What has a face and two hands?', answers: ['clock', 'watch'], hints: ['It hangs on a wall.', 'It ticks.'], why: 'The hands show the time.' },
    { id: 'b', question: 'What has teeth and never bites?', answers: ['comb'] },
  ],
};

/** The tile of one frame, as a person uses it. */
const tile = (board, name = 'w') => {
  const at = (selector) => board.locator(name).locator(selector);
  return {
    at,
    text: () => board.frame(name).evaluate(() => document.body.innerText),
    question: () => at('#question').textContent(),
    said: () => at('#said').textContent(),
    answer: async (text) => {
      await at('#answer').fill(text);
      await at('#answer').press('Enter');
    },
    pick: (n) => at('.pick').nth(n - 1).click(),
  };
};
const byId = (data, id) => data.riddles.find((r) => r.id === id);

describe('the riddles starter: which answers count', () => {
  let board;
  before(async () => {
    board = await openBoard({ w: { html, data: null } });
  });
  after(async () => {
    await board?.close();
  });
  const judged = (cases) => board.frame('w').evaluate((list) => list.map(([given, answers]) => isAnswer(given, answers)), cases);

  it('takes capitals, accents, articles, a plural, a small mistake in a long word and a short sentence', async (t) => {
    if (!board) return t.skip('no Chromium');
    const right = [
      ['shadow', ['shadow']], ['SHADOW!', ['shadow']], ['a shadow', ['shadow']], ['my shadow', ['Shadow']], ['shadow', ['the shadow']],
      ['it is a shadow', ['shadow']], ["It's a shadow", ['shadow']], ['shadw', ['shadow']], ['towels', ['towel']], ['towel', ['towels']],
      ['watch', ['clock', 'watch']], ['tooth brush', ['toothbrush']], ['tooth-brush', ['toothbrush']], ['the letter e', ['the letter E']], ['e', ['E']],
      ['Fußspuren', ['Fussspuren']], ['fussspuren', ['Fußspuren']], ['Fluegel', ['Flügel']], ['flugel', ['Flügel']], ['ein Schlüssel', ['Schlüssel']],
      ['cafe', ['café']], ['Das ist der Wasserhahn', ['Wasserhahn']], ['wasserhan', ['Wasserhahn']], ['12', ['12']], ['12 months', ['12']], ['тень', ['Тень']], ['影子', ['影子']],
    ];
    assert.deepEqual((await judged(right)).map((ok, i) => [right[i][0], ok]), right.map(([given]) => [given, true]));
  });

  it('does not take another word, another number, an empty answer or a guess at everything', async (t) => {
    if (!board) return t.skip('no Chromium');
    const wrong = [
      ['', ['shadow']], ['?!', ['shadow']], ['the', ['shadow']], ['light', ['shadow']], ['tower', ['towel']], ['hand', ['hemd']], ['cat', ['car']],
      ['13', ['12']], ['112', ['12']], ['123456', ['123457']], ['a', ['age']], ['sun moon rain wind shadow dog', ['shadow']],
      ['shadow', []], ['shadow', ['']], ['shadow', ['…']], ['foot', ['footsteps']], ['Hahn', ['Wasserhahn']],
    ];
    assert.deepEqual((await judged(wrong)).map((ok, i) => [wrong[i][0], ok]), wrong.map(([given]) => [given, false]));
  });

  for (const lang of LANGUAGES) {
    it(`${lang}: every example is solved by each of its answers, and gives none of them away`, async (t) => {
      if (!board) return t.skip('no Chromium');
      const { riddles } = example(lang);
      const cases = riddles.flatMap((r) => r.answers.map((a) => [a, r.answers]));
      assert.ok((await judged(cases)).every(Boolean));
      for (const r of riddles) {
        assert.ok(r.hints.length >= 1 && r.hints.length <= 3 && r.why, r.id);
        const shown = [r.question, ...r.hints].join(' ').toLowerCase().match(/\p{L}+/gu);
        for (const a of r.answers) assert.ok(!shown.includes(a.toLowerCase()), `${r.id}: "${a}" stands in the riddle or a hint`);
        for (const other of riddles) if (other !== r) assert.ok(!r.answers.some((a) => other.answers.includes(a)), `${r.id} and ${other.id} share an answer`);
      }
    });
  }
});

describe('the riddles starter on a board', () => {
  it('shows hints one at a time, says a wrong answer is wrong, and keeps a solved riddle with the hints it took', async (t) => {
    const board = await openBoard({ w: { html, data: TWO, ...opened } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    try {
      assert.equal(await w.question(), 'What has a face and two hands?');
      assert.equal(await w.at('#hint').textContent(), 'Hint (2 left)');
      await w.answer('a person');
      assert.equal(await w.said(), 'Not that. Try again, or take a hint.');
      assert.deepEqual(await board.writes(), [], 'a wrong answer is not kept');
      await w.at('#hint').click();
      assert.deepEqual(await w.at('#hints li').allTextContents(), ['It hangs on a wall.']);
      assert.equal(await w.at('#hint').textContent(), 'Hint (1 left)');
      await w.answer('The clock');
      assert.equal(await w.said(), 'Right, with 1 hint.');
      assert.equal(await w.at('#solution').textContent(), 'clock');
      assert.equal(await w.at('#why').textContent(), 'The hands show the time.');
      assert.deepEqual(await board.stored(), { riddles: [{ ...TWO.riddles[0], solved: { on: TODAY, hints: 1 } }, TWO.riddles[1]] });
      // On with the keyboard alone: "Next riddle" has the focus, then the field.
      await board.page.keyboard.press('Enter');
      assert.equal(await w.question(), 'What has teeth and never bites?');
      assert.equal(await w.at('#hint').isVisible(), false, 'a riddle without hints offers none');
      await board.page.keyboard.type('comb');
      await board.page.keyboard.press('Enter');
      assert.equal(await w.said(), 'Right, without a hint!');
      assert.equal(await w.at('#next').textContent(), 'Done');
      await w.at('#next').click();
      assert.equal(await w.question(), 'Every riddle solved');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('has the answer, the reason and the hints nowhere on the page before they are found or asked for', async (t) => {
    const board = await openBoard({ w: { html, data: TWO, ...opened }, cover: { html, data: TWO, ...own, view: 'cover' } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    const page = (name) => board.frame(name).evaluate(() => [...document.body.children].filter((e) => e.tagName !== 'SCRIPT').map((e) => e.outerHTML).join('') + [...document.querySelectorAll('input, textarea')].map((e) => e.value).join(' '));
    try {
      for (const name of ['w', 'cover']) assert.doesNotMatch(await page(name), /clock|watch|comb|wall|ticks|show the time/i, name);
      // Changing it shows the answer, so the first press asks.
      await w.at('#edit').click();
      assert.equal(await w.at('#edit').textContent(), 'Edit, and see the answer?');
      assert.equal(await w.at('#sheet').isVisible(), false);
      assert.doesNotMatch(await page('w'), /clock/i);
      await w.answer('clock');
      await board.stored();
      assert.match(await page('w'), /clock/);
      assert.doesNotMatch(await tile(board, 'cover').text(), /clock/i, 'the cover names no answer');
      await until(async () => (await tile(board, 'cover').at('#cover').textContent()) === 'What has teeth and never bites?', { message: 'the cover showing the next riddle' });
      assert.equal(await tile(board, 'cover').at('#progress').textContent(), '1 of 2 solved');
    } finally {
      await board.close();
    }
  });

  it('shows the answer only at the second press, does not count it as solved, and starts over at the second press', async (t) => {
    const board = await openBoard({ w: { html, data: TWO, ...opened } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    try {
      await w.at('#reveal').click();
      assert.equal(await w.at('#reveal').textContent(), 'Really show it?');
      assert.equal(await w.at('#solution').isVisible(), false);
      await w.at('#answer').focus();
      assert.equal(await w.at('#reveal').textContent(), 'Show the answer', 'a press elsewhere takes the question back');
      await w.at('#reveal').click();
      await w.at('#reveal').click();
      assert.equal(await w.said(), 'Answer shown');
      assert.equal(await w.at('#solution').textContent(), 'clock');
      assert.deepEqual(byId(await board.stored(), 'a').solved, { on: TODAY, hints: 0, shown: true });
      await w.at('#next').click();
      await w.answer('comb');
      await w.at('#next').click();
      assert.equal(await w.question(), 'No riddle left');
      assert.equal(await w.at('#where').textContent(), '1 of 2 solved');
      await w.at('#again').click();
      assert.equal(await w.at('#again').textContent(), 'Forget what is solved?');
      await w.at('#again').click();
      assert.deepEqual(await board.stored(), TWO, 'as it was, without what was solved');
      assert.equal(await w.question(), 'What has a face and two hands?');
    } finally {
      await board.close();
    }
  });

  it('writes, changes and deletes a riddle, and leaves what it does not know in the data', async (t) => {
    const data = { ...TWO, theme: 'home', riddles: [{ ...TWO.riddles[0], by: 'Maya', solved: { on: TODAY, hints: 0 } }, TWO.riddles[1]] };
    const board = await openBoard({ w: { html, data, ...opened } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    try {
      await w.at('#add').click();
      await w.at('#f-question').fill('What can you catch but not throw?');
      await w.at('#sheet [type=submit]').click();
      assert.equal(await w.at('#sheet-error').textContent(), 'Fill in the riddle and its answer.');
      await w.at('#f-answer').fill('a cold');
      await w.at('#f-others').fill('flu, , sniffles');
      await w.at('.hint').nth(1).fill('It comes in winter.');
      await w.at('#sheet [type=submit]').click();
      await until(async () => !(await w.at('#sheet').isVisible()), { message: 'the form closing' });
      const added = (await board.stored()).riddles[2];
      assert.deepEqual(added, { id: added.id, question: 'What can you catch but not throw?', answers: ['a cold', 'flu', 'sniffles'], hints: ['It comes in winter.'] });
      // A solved one opens its form at the first press, and keeps what it holds besides.
      await w.pick(1);
      await w.at('#edit').click();
      assert.equal(await w.at('#f-others').inputValue(), 'watch');
      await w.at('#f-why').fill('');
      await w.at('.hint').first().fill('It is round.');
      await w.at('#sheet [type=submit]').click();
      await until(async () => !(await w.at('#sheet').isVisible()), { message: 'the form closing' });
      const { why, ...rest } = data.riddles[0];
      const now = await board.stored();
      assert.deepEqual(byId(now, 'a'), { ...rest, hints: ['It is round.', 'It ticks.'] });
      assert.equal(now.theme, 'home');
      await w.at('#edit').click();
      await w.at('#delete').click();
      assert.equal((await board.stored()).riddles.length, 3, 'the first press only asks');
      await w.at('#delete').click();
      await until(async () => !(await w.at('#sheet').isVisible()), { message: 'the form closing' });
      assert.deepEqual((await board.stored()).riddles.map((r) => r.id), ['b', added.id]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps what two people solve at the same moment, and the first one\'s where it is the same riddle', async (t) => {
    const board = await openBoard({ ann: { html, data: TWO, ...opened, user: { id: 'u_a', name: 'Ann' } }, ben: { html, data: TWO, ...opened, user: { id: 'u_b', name: 'Ben' } } });
    if (!board) return t.skip('no Chromium');
    const [ann, ben] = [tile(board, 'ann'), tile(board, 'ben')];
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await ann.answer('clock');
      await ben.at('#hint').click();
      await ben.answer('watch');
      await ben.at('#next').click();
      await ben.answer('comb');
      await board.shell(() => window.fakeShell.release());
      const now = await board.stored();
      assert.deepEqual(now.riddles.map((r) => r.solved), [{ on: TODAY, hints: 0 }, { on: TODAY, hints: 0 }]);
      // Ann still looks at hers, though Ben went on.
      assert.equal(await ann.question(), 'What has a face and two hands?');
      assert.equal(await ann.said(), 'Right, without a hint!');
    } finally {
      await board.close();
    }
  });

  it('goes back and says so when an answer could not be stored', async (t) => {
    const board = await openBoard({ w: { html, data: TWO, ...opened } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    try {
      await board.shell(() => window.fakeShell.failNext('w', 'disk full'));
      await w.answer('clock');
      await until(() => w.at('#error').isVisible(), { message: 'the error' });
      assert.equal(await w.at('#error').textContent(), 'Could not save: disk full');
      assert.equal(await w.at('#answer').isVisible(), true, 'the riddle can be answered again');
      assert.deepEqual(await board.stored(), TWO);
    } finally {
      await board.close();
    }
  });

  it('lets somebody who may only look play for themselves, and shows them nobody else\'s answers', async (t) => {
    const data = { riddles: [{ ...TWO.riddles[0], solved: { on: TODAY, hints: 0 } }, TWO.riddles[1], { id: 'c', question: 'Half written', answers: [] }] };
    const board = await openBoard({ eve: { html, data, ...opened, readOnly: true, user: { id: 'u_eve', name: 'Eve' } } });
    if (!board) return t.skip('no Chromium');
    const eve = tile(board, 'eve');
    try {
      assert.doesNotMatch(await eve.text(), /clock|Half written/);
      for (const id of ['#add', '#edit']) assert.equal(await eve.at(id).isVisible(), false, id);
      await eve.answer('clock');
      assert.equal(await eve.said(), 'Right, without a hint!');
      await eve.at('#next').click();
      await eve.answer('comb');
      await eve.at('#next').click();
      assert.equal(await eve.question(), 'Every riddle solved');
      await eve.at('#again').click();
      await eve.at('#again').click();
      assert.equal(await eve.question(), 'What has a face and two hands?');
      assert.deepEqual(await board.writes(), []);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps the riddle in hand and what is typed when the assistant adds some, and says which one has no answer', async (t) => {
    const board = await openBoard({ w: { html, data: TWO, ...opened } });
    if (!board) return t.skip('no Chromium');
    const w = tile(board);
    try {
      await w.at('#hint').click();
      await w.at('#answer').fill('clo');
      const more = { riddles: [{ question: 'What runs but has no legs?', answers: ['water', 'river'] }, ...TWO.riddles, { question: 'What is mine?', answers: [] }] };
      await board.shell((d) => window.fakeShell.change('starter', d, null), more);
      await until(async () => (await w.at('.pick').count()) === 4, { message: 'the new riddles' });
      assert.equal(await w.question(), 'What has a face and two hands?');
      assert.equal(await w.at('#answer').inputValue(), 'clo');
      assert.equal(await w.at('#hints li').count(), 1);
      assert.equal(await w.at('.pick .state').nth(3).textContent(), 'Has no answer yet');
      await w.pick(4);
      assert.equal(await w.at('#sheet-title').textContent(), 'Change riddle');
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.id), 'f-answer');
      await board.page.keyboard.press('Escape');
      assert.equal(await w.at('#sheet').isVisible(), false);
      // One without an id is solved like any other.
      await w.pick(1);
      await w.answer('a river');
      assert.deepEqual((await board.stored()).riddles[0].solved, { on: TODAY, hints: 0 });
    } finally {
      await board.close();
    }
  });

  it('cuts a long riddle on the cover at a whole line, and shows all of it opened', async (t) => {
    const question = `${'I walk through the night with a lamp in my hand and nobody hears me. '.repeat(7)}Who am I?`;
    const data = { riddles: [{ id: 'long', question, answers: ['moon'] }] };
    const board = await openBoard({ cover: { html, data, ...own, view: 'cover' }, w: { html, data, ...sizesFor({ w: 4, h: 2 })['opened on a phone'] } });
    if (!board) return t.skip('no Chromium');
    try {
      const fits = await board.frame('cover').evaluate(() => {
        const [cover, progress] = ['cover', 'progress'].map((id) => document.getElementById(id));
        return { cut: cover.scrollHeight > cover.clientHeight, lines: cover.getBoundingClientRect().height / parseFloat(getComputedStyle(cover).lineHeight), under: innerHeight - progress.getBoundingClientRect().bottom };
      });
      assert.equal(fits.cut, true);
      assert.ok(Math.round(fits.lines) >= 3 && Math.abs(fits.lines - Math.round(fits.lines)) < 0.01, `${fits.lines} lines`);
      assert.ok(fits.under >= 0, 'how far one is still fits under it');
      for (const name of ['cover', 'w']) assert.deepEqual(await board.frame(name).evaluate(layoutProblemsInPage), [], name);
      assert.equal(await tile(board).question(), question);
    } finally {
      await board.close();
    }
  });
});
