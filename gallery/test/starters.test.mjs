// What every starter must do, in both languages: its
// file follows the rules for a widget's page; in a real browser, with the real SDK and the board's own themes, it
// shows its example and no data at all, in light and dark, as its cover at its own size, at the
// smallest tile and on a phone, as one line with nothing to press in a frame at most 100 px high, and opened, without text cut off and without scrolling sideways, and without writing
// anything; every control can be reached and seen with the keyboard; the German and the English
// page have the same shape; the page's words all come from strings.json; and the check of the
// cover (a field outside t-detail, a default size over 4x4) has nothing to say about it.
//
//   node --test gallery/test/          (or: pnpm gallery:test)

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LANGUAGES, listStarters, loadStarter, renderStarter, starterExample } from '../render.mjs';
import { fileProblems, keyboardProblems, layoutProblemsInPage, oneLineProblemsInPage, structureInPage, unlocalizedText } from './checks.mjs';
import { BASE_SIZE, closeBrowser, NOW, openBoard, sizesFor, TODAY, tokens, until } from './harness.mjs';
import { starterNotes } from '../shared.mjs';

const LOCALES = { en: 'en-GB', de: 'de-DE' };
const DATA_CASES = (example) => [
  ['its example', example],
  ['no data', null],
  ['data of another shape', {}],
];

after(closeBrowser);

/** A starter's data after the person took everything out: its example with every list emptied (and countdown without its day). */
function emptied(name, example) {
  if (name === 'countdown') return { milestones: [] };
  if (name === 'weather') return { location: example.location };
  const { example: _shown, ...rest } = example;   // calendar's mark of the gallery's example
  return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, Array.isArray(value) ? [] : value]));
}

it('the check of the cover has no note for any starter', () => {
  assert.deepEqual(starterNotes(), []);
});

const hex = (color) => {
  const n = parseInt(color.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

/** Words of a language that the other one does not use: what would show that a page was not translated. */
function wordsOnlyIn(lang, starter) {
  const words = (value) => new Set((JSON.stringify(value).toLowerCase().match(/\p{L}{4,}/gu) ?? []));
  const other = LANGUAGES.find((l) => l !== lang);
  const mine = words([starter.strings[lang], starter.examples[lang]]);
  const theirs = words([starter.strings[other], starter.examples[other]]);
  return [...mine].filter((w) => !theirs.has(w));
}

for (const name of listStarters()) {
  const starter = loadStarter(name);
  const sizes = sizesFor(starter.manifest.size);

  describe(`starter "${name}"`, { concurrency: 4 }, () => {
    it('keeps every word of its page in strings.json', () => {
      assert.deepEqual(unlocalizedText(starter.html), [], 'text in index.html outside {{t.…}}');
    });

    for (const lang of LANGUAGES) {
      const html = renderStarter(name, lang, { starter });
      const example = starterExample(name, lang, { starter, today: TODAY, now: NOW });

      it(`${lang}: follows the rules for a widget's page in its file`, () => {
        assert.deepEqual(fileProblems(html), []);
      });

      // The board shows a tile collapsed while its page says it has nothing to show (is-empty on its
      // body). A starter the person fills says so only once it was used and emptied: fresh (nothing
      // ever stored) it stays open with its invitation. Weather, filled by its script, says so until
      // its first refresh.
      const fresh = name === 'weather';
      it(`${lang}: says it is empty when emptied${fresh ? ' and fresh' : ', not fresh'}, and not with its example`, async (t) => {
        for (const [dataName, data, empty] of [['fresh', null, fresh], ['emptied', emptied(name, example), true], ['its example', example, false]]) {
          const board = await openBoard({ w: { html, data, ...sizes.own } }, { locale: LOCALES[lang] });
          if (!board) return t.skip('Playwright has no Chromium here');
          try {
            const said = await until(async () => (await board.log()).empty.at(-1), { message: 'the page saying whether it is empty' });
            assert.equal(said.empty, empty, dataName);
          } finally {
            await board.close();
          }
        }
      });

      for (const [dataName, data] of DATA_CASES(example)) {
        it(`${lang}, ${dataName}: shows it in light and dark at every size, nothing cut off, nothing written`, async (t) => {
          for (const [sizeName, size] of Object.entries(sizes)) {
            const board = await openBoard({ w: { html, data, ...size } }, { locale: LOCALES[lang] });
            if (!board) return t.skip('Playwright has no Chromium here');
            try {
              for (const mode of ['light', 'dark']) {
                await board.setTheme('w', mode);
                const at = `${sizeName} (${size.width}x${size.height}), ${mode}`;
                const frame = board.frame('w');
                const text = await frame.evaluate(() => document.body.innerText.trim());
                assert.ok(text.length > 0, `${at}: shows no text at all`);
                const background = await frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
                assert.equal(background, hex(tokens(mode).surface), `${at}: the body is not painted with the board's surface`);
                // The base size of every tile, and figures of one width throughout.
                const type = await frame.evaluate(() => [getComputedStyle(document.body).fontSize, [...document.body.querySelectorAll('*')].filter((e) => getComputedStyle(e).fontVariantNumeric !== 'tabular-nums').length]);
                assert.deepEqual(type, [BASE_SIZE, 0], `${at}: the body's size, and elements without tabular figures`);
                assert.deepEqual(await frame.evaluate(layoutProblemsInPage), [], `${at}: layout`);
                // A frame at most 100 px high: one line, nothing to press.
                if (size.height <= 100) assert.deepEqual(await frame.evaluate(oneLineProblemsInPage), [], `${at}: one line`);
              }
              assert.deepEqual(await board.problems(), [], `${sizeName}: errors`);
              assert.deepEqual(await board.writes(), [], `${sizeName}: it wrote without being asked`);
            } finally {
              await board.close();
            }
          }
        });
      }

      it(`${lang}: every control can be reached with the Tab key, has a name and shows its focus, on the cover and opened`, async (t) => {
        for (const [data, size] of [example, null].flatMap((data) => [sizes.own, sizes.opened].map((size) => [data, size]))) {
          const board = await openBoard({ w: { html, data, ...size } }, { locale: LOCALES[lang] });
          if (!board) return t.skip('Playwright has no Chromium here');
          try {
            assert.deepEqual(await keyboardProblems(board, 'w'), [], `${data ? 'with its example' : 'with no data'}, ${size.view}`);
            assert.deepEqual(await board.problems(), []);
          } finally {
            await board.close();
          }
        }
      });

      it(`${lang}: shows no words of the other language`, async (t) => {
        const foreign = wordsOnlyIn(LANGUAGES.find((l) => l !== lang), starter);
        for (const data of [example, null]) {
          const board = await openBoard({ w: { html, data, width: 900, height: 700 } }, { locale: LOCALES[lang] });
          if (!board) return t.skip('Playwright has no Chromium here');
          try {
            const shown = await board.frame('w').evaluate(() => {
              const names = [...document.querySelectorAll('[aria-label], [title], [placeholder]')].map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''} ${e.getAttribute('placeholder') ?? ''}`);
              return `${document.body.innerText} ${names.join(' ')}`.toLowerCase();
            });
            const words = new Set(shown.match(/\p{L}{4,}/gu) ?? []);
            assert.deepEqual(foreign.filter((w) => words.has(w)), [], 'words of the other language on the page');
          } finally {
            await board.close();
          }
        }
      });
    }

    it('has the same shape in German and in English', async (t) => {
      const en = renderStarter(name, 'en', { starter });
      const de = renderStarter(name, 'de', { starter });
      // At its own width, and so high that every row has room: at its own height longer words can wrap, and
      // the language with more lines shows fewer rows (board.fitRows).
      const roomy = { ...sizes.own, height: 2400 };
      const leftOut = () => (document.getElementById('more')?.getClientRects().length ?? 0) > 0;
      for (const data of [starterExample(name, 'en', { starter, today: TODAY, now: NOW }), null]) {
        const board = await openBoard({ en: { html: en, data, ...roomy }, de: { html: de, data, ...roomy } });
        if (!board) return t.skip('Playwright has no Chromium here');
        try {
          const [a, b] = [await board.frame('en').evaluate(structureInPage), await board.frame('de').evaluate(structureInPage)];
          assert.equal(b, a, data ? 'with the English example in both' : 'with no data');
          if (en.includes('board.fitRows')) for (const lang of LANGUAGES) assert.equal(await board.frame(lang).evaluate(leftOut), false, `${lang}: every row is compared`);
          // Every control in the page, shown or not: what fits may differ with the length of the words.
          const count = () => document.querySelectorAll('button, input, select, textarea, a[href], [tabindex]').length;
          assert.equal(await board.frame('de').evaluate(count), await board.frame('en').evaluate(count), 'the same number of controls');
        } finally {
          await board.close();
        }
      }
    });
  });
}

// The marks of a starter where the viewer may only look: a tick or a dot, no box and no circle that asks for a press.
const MARKS = { todo: '.check', countdown: '.check', 'who-does-what': '.check', shopping: '.t-check', habits: '#list .day', chores: '.done' };

describe('a starter shared only to look at draws its marks flat', () => {
  for (const [name, selector] of Object.entries(MARKS)) {
    it(name, async (t) => {
      // In a look that draws the box as a box.
      const w = { html: renderStarter(name, 'en'), data: starterExample(name, 'en', { today: TODAY, now: NOW }), theme: { style: 'day' }, ...sizesFor(loadStarter(name).manifest.size).opened };
      const board = await openBoard({ look: { ...w, readOnly: true, user: { id: 'u_eve', name: 'Eve' } }, own: { ...w, widget: 'own' } });
      if (!board) return t.skip('Playwright has no Chromium here');
      // How many marks can be seen, how many of them have a line around them, and how many are filled with a colour.
      const seen = (frame) => board.frame(frame).evaluate((sel) => {
        const marks = [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0).map((e) => getComputedStyle(e));
        const clear = 'rgba(0, 0, 0, 0)';
        return { marks: marks.length, lined: marks.filter((s) => s.borderTopWidth !== '0px' && s.borderTopColor !== clear).length, filled: marks.filter((s) => s.backgroundColor !== clear).length };
      }, selector);
      try {
        const own = await until(async () => { const now = await seen('own'); return now.marks > 0 && now; }, { message: 'the marks of the own tile' });
        assert.ok(own.lined > 0, 'the own tile has marks to press');
        const look = await until(async () => { const now = await seen('look'); return now.marks > 0 && now; }, { message: 'the marks of the tile to look at' });
        assert.deepEqual([look.lined, look.filled], [0, 0]);
      } finally {
        await board.close();
      }
    });
  }
});
