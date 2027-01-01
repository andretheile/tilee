// What `bin/board see` says is wrong with a tile (crates/workspace/src/fenced/see/faults.js): it finds each kind of fault
// where one is, and has nothing to say about any starter, in light and dark, in both languages, on a phone and on a
// computer. How a workspace draws the tile and asks for this, crates/workspace/tests/machine/see.rs.
//
//   node --test gallery/test/see.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { closeBrowser, openBoard, STARTER_NAMES, starterExample, starterManifest, starterPage, tileFrame } from './harness.mjs';

const FAULTS = readFileSync(new URL('../../crates/workspace/src/fenced/see/faults.js', import.meta.url), 'utf8');
const LOCALES = { en: 'en-GB', de: 'de-DE' };

after(closeBrowser);

/** The frames of a tile in the standard look, as crates/runner/src/see/frames.rs has them. */
const framesOf = (size) => ({
  phone: [
    { width: 328, height: size.h * 94 - 50, view: 'cover' },
    { width: 360, height: 590, view: 'open' },
    { width: 300, height: 32, view: 'cover' },
  ],
  computer: [
    { ...tileFrame(size), view: 'cover' },
    { width: 758, height: 594, view: 'open' },
  ],
});

/** What is wrong with a page in each of these frames; null without a browser. */
async function faultsOf(html, data, frames, { byFinger = false, mode = 'light', locale = LOCALES.en } = {}) {
  const named = Object.fromEntries(frames.map((frame, at) => [`f${at}`, { html, data, mode, ...frame }]));
  const board = await openBoard(named, { locale, colorScheme: mode, touch: byFinger, viewport: { width: 1600, height: 1400 } });
  if (!board) return null;
  try {
    return await Promise.all(Object.keys(named).map((name) => board.frame(name).evaluate(`(${FAULTS})(${byFinger})`)));
  } finally {
    await board.close();
  }
}

// The size of a fault is measured in letters, so they come from here and not from the machine.
const LETTERS = readFileSync(new URL('../../shell/src/fonts/plus-jakarta-sans-latin.woff2', import.meta.url)).toString('base64');
const page = (style, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>@font-face { font-family: Letters; font-weight: 200 800; src: url(data:font/woff2;base64,${LETTERS}); }
  body { margin: 0; padding: 12px; font-family: Letters; text-rendering: geometricPrecision; } p { margin: 0; } ${style}</style></head><body>${body}</body></html>`;
const COVER = { width: 300, height: 200, view: 'cover' };
const OPEN = { width: 300, height: 200, view: 'open' };

describe('what is wrong with a tile', { concurrency: 4 }, () => {
  /** Of one frame: its kinds, words, sizes and what else the page's test is about. */
  const says = (name, { html, frame = COVER, expected, ...options }) =>
    it(name, async (t) => {
      const found = await faultsOf(html, null, [frame], options);
      if (!found) return t.skip('Playwright has no Chromium here');
      const [faults] = found;
      assert.deepEqual(faults.map(({ kind, element, words, count, size, needs, other }) => ({ kind, element, words, count, size, ...(needs ? { needs } : {}), ...(other ? { other } : {}) })), expected);
    });

  says('text that is cut off at its side, unless dots say so', {
    html: page('div { width: 60px; overflow: hidden; white-space: nowrap; } .dots { text-overflow: ellipsis; }', '<div><b>Done this week</b></div><div class="dots">Done this week</div>'),
    expected: [{ kind: 'cut', element: 'b', words: 'Done this week', count: 1, size: 51 }],
  });
  says('half a line at the foot of a cover on a computer', {
    html: page('body { padding: 4px; } p { line-height: 30px; }', '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p><p>Six</p><p>Seven</p>'),
    expected: [{ kind: 'half_line', element: 'p', words: 'Seven', count: 1, size: 8 }],
  });
  says('a word that goes on in the next line without a hyphen', {
    frame: OPEN,
    html: page(
      'div { width: 76px; overflow-wrap: anywhere; } .auto { hyphens: auto; } .drop::first-letter { font-size: 40px; float: left; }',
      '<div class="day">Tue: Physiotherapy.</div><div class="day">Paediatrician</div><div>Swimming Mother-daughter-evening</div><div>example.org/swimming/children</div><div>4915112345678</div><div class="auto">Physiotherapy</div><div class="drop">Once</div><div>Physio\u00adtherapy</div>',
    ),
    expected: [{ kind: 'broken_word', element: 'div.day', words: 'Physiotherapy', count: 2, size: 0 }],
  });
  says('letters that nobody can read, also in a drawing that shrank', {
    html: page('', '<svg viewBox="0 0 520 180" width="260" height="90"><text x="10" y="60" font-size="12">Jan</text><text x="60" y="60" font-size="12">Feb</text><text x="110" y="60" font-size="24">2026</text></svg>'),
    expected: [{ kind: 'small_text', element: 'text', words: 'Jan', count: 2, size: 6 }],
  });
  says('pale text, once for each two colours', {
    html: page('.pale { color: #b8b8b8; } .faint { opacity: 0.4; }', '<p class="pale">due Sat</p><p class="pale">due Sun</p><p>Fine</p><p class="faint">4 open</p>'),
    expected: [{ kind: 'contrast', element: 'p.pale', words: 'due Sat', count: 2, size: 1.9, needs: 4.5 }, { kind: 'contrast', element: 'p.faint', words: '4 open', count: 1, size: 2.4, needs: 4.5 }],
  });
  says('text that is there only in the light', { mode: 'dark', html: page('p { color: #1c1c1e; }', '<p>Bins out</p>'), expected: [{ kind: 'contrast', element: 'p', words: 'Bins out', count: 1, size: 1, needs: 4.5 }] });
  says('text on a bar, a drawing or a picture is judged by what is behind it, or not at all', {
    html: page(
      '.bar { position: relative; height: 24px; } .bar i { position: absolute; inset: 0; background: #1c1c1e; } .bar span { position: relative; color: #fff; } .photo { background: linear-gradient(#000, #333); color: #fff; }',
      '<div class="bar"><i></i><span>70 %</span></div><svg width="200" height="60"><rect width="200" height="60" fill="#1c1c1e"/><text x="10" y="30" fill="#fff" font-size="14">Rent</text></svg><p class="photo">Lisbon</p>',
    ),
    expected: [],
  });
  says('two texts on each other', {
    html: page('div { position: relative; } b { position: absolute; left: 4px; top: 0; }', '<div><span>Overdue</span><b>3 left</b></div>'),
    expected: [{ kind: 'overlap', element: 'b', words: 'Overdue', count: 1, size: 19, other: '3 left' }],
  });
  says('a page that is wider than its frame', { frame: OPEN, html: page('.row { display: flex; } button { flex: none; width: 150px; }', '<div class="row"><button>Today</button><button>Week</button><button>Month</button></div>'), expected: [{ kind: 'sideways', element: 'body', words: '', count: 1, size: 162 }] });
  says('what a finger does not meet, and not what has room around it', {
    byFinger: true,
    html: page('button { width: 18px; height: 18px; padding: 0; border: 0; margin: 13px; display: block; } .room { position: relative; } .room::after { content: ""; position: absolute; inset: -13px; }', '<button aria-label="Tick">x</button><button class="room" aria-label="Add">+</button><div style="height: 30px; overflow: auto"><p style="height: 60px">Milk</p><button>y</button></div><div style="height: 32px; overflow: auto"><button class="room" style="margin: 20px 4px">z</button></div><div style="height: 60px"></div>'),
    expected: [{ kind: 'small_to_press', element: 'button', words: 'x', count: 1, size: 18 }],
  });
  says('nothing at all', { html: page('i { display: block; height: 40px; }', '<i></i>'), expected: [{ kind: 'blank', element: 'body', words: '', count: 1, size: 0 }] });
  says('a tile of colours alone is not nothing', { html: page('i { display: block; height: 40px; background: #26303d; }', '<i></i>'), expected: [] });
  says('what is below the frame of an opened tile', {
    frame: OPEN,
    html: page('.far { margin-top: 500px; color: #c8c8c8; }', '<p>Here</p><p class="far">Far below</p>'),
    expected: [{ kind: 'contrast', element: 'p.far', words: 'Far below', count: 1, size: 1.6, needs: 4.5 }],
  });
});

describe('nothing is wrong with a starter', { concurrency: 4 }, () => {
  for (const name of STARTER_NAMES) {
    it(name, async (t) => {
      const frames = framesOf(starterManifest(name).size);
      for (const lang of Object.keys(LOCALES)) {
        for (const [data, modes] of [[starterExample(name, lang), ['light', 'dark']], [null, ['light']]]) {
          for (const mode of modes) {
            for (const [device, views] of Object.entries(frames)) {
              const found = await faultsOf(starterPage(name, lang), data, views, { byFinger: device === 'phone', mode, locale: LOCALES[lang] });
              if (!found) return t.skip('Playwright has no Chromium here');
              assert.deepEqual(found, views.map(() => []), `${lang}, ${mode}, ${device}${data ? '' : ', without data'}`);
            }
          }
        }
      }
    });
  }
});
