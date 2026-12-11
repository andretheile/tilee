// The checks of checks.mjs find what they are meant to find: pages made to break each rule fail,
// and the ways a page may shorten or scroll text on purpose pass.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { fileProblems, keyboardProblems, layoutProblemsInPage, unlocalizedText } from './checks.mjs';
import { closeBrowser, openBoard } from './harness.mjs';

after(closeBrowser);

const page = (body, style = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{background:var(--board-surface);color:var(--board-fg);font:14px/1.4 var(--board-font);overflow:hidden}${style}</style></head><body>${body}<script>board.onData(() => {});</script></body></html>`;

async function layout(html, size = { width: 200, height: 100 }) {
  const board = await openBoard({ w: { html, ...size } });
  if (!board) return null;
  try {
    return await board.frame('w').evaluate(layoutProblemsInPage);
  } finally {
    await board.close();
  }
}

describe('the layout check', () => {
  it('finds text below the bottom of a frame that does not scroll', async (t) => {
    const problems = await layout(page('<div style="height:90px">top</div><p>below the fold</p>'));
    if (!problems) return t.skip('no Chromium');
    assert.match(problems.join('\n'), /below the fold.*cut off/);
  });

  it('finds a page that scrolls sideways, and text beyond the side', async (t) => {
    const problems = await layout(page('<div style="width:600px">a very wide line of text that goes on</div>').replace('overflow:hidden', 'overflow:auto'));
    if (!problems) return t.skip('no Chromium');
    assert.match(problems.join('\n'), /scrolls sideways/);
  });

  it('finds text cut at the side by a box that clips without an ellipsis', async (t) => {
    const problems = await layout(page('<div style="width:80px;overflow:hidden;white-space:nowrap">Kündigungsfrist verpasst</div>'));
    if (!problems) return t.skip('no Chromium');
    assert.match(problems.join('\n'), /Kündigungsfrist.*cut off at the side/);
  });

  it('finds text that a flex item lets spill over its clipping parent', async (t) => {
    const problems = await layout(page('<div style="display:flex;width:100px;overflow:hidden"><span style="flex:none">Überweisungsbetrag fällig</span></div>'));
    if (!problems) return t.skip('no Chromium');
    assert.equal(problems.length, 1);
  });

  it('finds text cut by a flex box that asks for an ellipsis, which browsers do not draw there', async (t) => {
    const problems = await layout(page('<div style="display:flex;width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Kündigungsfrist verpasst</div>'));
    if (!problems) return t.skip('no Chromium');
    assert.match(problems.join('\n'), /Kündigungsfrist.*cut off at the side/);
  });

  it('accepts text shortened with an ellipsis, a list that scrolls, and hidden parts', async (t) => {
    const problems = await layout(
      page(
        '<div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Kündigungsfrist verpasst</div>' +
          '<ul style="height:40px;overflow-y:auto;margin:0">' + '<li>item</li>'.repeat(10) + '</ul>' +
          '<p hidden>hidden text far below</p><p style="display:none">not shown</p>',
      ),
    );
    if (!problems) return t.skip('no Chromium');
    assert.deepEqual(problems, []);
  });
});

describe('the keyboard check', () => {
  it('finds a control without a name, one that hides its focus, and passes a good one', async (t) => {
    const html = page(
      '<button id="a">Add</button><button id="b"><svg width="10" height="10"></svg></button><button id="c" style="outline:none">Quiet</button>',
    );
    const board = await openBoard({ w: { html, width: 300, height: 200 } });
    if (!board) return t.skip('no Chromium');
    try {
      const problems = await keyboardProblems(board, 'w');
      assert.ok(problems.some((p) => /a button has no name/.test(p)), problems.join('\n'));
      assert.ok(problems.some((p) => /"Quiet" does not show that it has the focus/.test(p)), problems.join('\n'));
      assert.ok(!problems.some((p) => /"Add"/.test(p)), problems.join('\n'));
    } finally {
      await board.close();
    }
  });
});

describe('the stand-in shell', () => {
  it('records a write that a page makes by itself', async (t) => {
    const html = page('<p>x</p>').replace('board.onData(() => {});', 'board.onData(() => {}); setTimeout(() => board.update(() => ({ n: 1 })).catch(() => {}), 50);');
    const board = await openBoard({ w: { html } });
    if (!board) return t.skip('no Chromium');
    try {
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual(await board.writes(), [{ frame: 'w', data: { n: 1 }, hasBase: true, base: null }]);
      assert.deepEqual(await board.stored(), { n: 1 });
    } finally {
      await board.close();
    }
  });

  it('reports a request the sandbox blocks', async (t) => {
    const html = page('<p>x</p>').replace('board.onData(() => {});', "board.onData(() => {}); fetch('https://example.org/x').catch(() => {});");
    const board = await openBoard({ w: { html } });
    if (!board) return t.skip('no Chromium');
    try {
      await new Promise((r) => setTimeout(r, 400));
      assert.match((await board.problems()).join('\n'), /Blocked by the widget sandbox: connect-src/);
    } finally {
      await board.close();
    }
  });
});

describe('the file check', () => {
  it("finds what the rules for a widget's page forbid", () => {
    const bad = page('<link rel="stylesheet" href="https://x.org/a.css"><img src="https://x.org/a.png">', '.a{color:#ff0000}.b{background:rgb(1,2,3)}.c{border-color:white}').replace(
      'board.onData(() => {});',
      "fetch('/x'); localStorage.setItem('a', 1); confirm('sure?'); location.href = 'x';",
    );
    const problems = fileProblems(bad.replace('</body>', '<script src="https://evil.example/x.js"></script></body>'));
    for (const want of ['fetch', 'browser storage', 'alert, confirm', 'navigates', '<link>', 'not inline', 'hex', 'colour function', 'names a colour', 'evil.example']) {
      assert.ok(problems.some((p) => p.includes(want)), `expected a problem about ${want}: ${problems.join('; ')}`);
    }
  });

  it('accepts ids that look like hex and a script from an allowed CDN with a version', () => {
    const good = page('<div id="add"></div>', '#add{color:var(--board-fg)} #bad{padding:0} body:not(.is-empty) #add-person{gap:2px} @media (max-width:300px){ #fade:hover{opacity:.5} }').replace('</body>', '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script></body>');
    assert.deepEqual(fileProblems(good), []);
  });

  it('finds words of the page that are not placeholders', () => {
    assert.deepEqual(unlocalizedText('<p>{{t.a}}</p><button aria-label="{{t.b}}">×</button>'), []);
    assert.deepEqual(unlocalizedText('<p>Add</p><input placeholder="Neue Aufgabe">'), ['Add', 'placeholder="Neue Aufgabe"']);
  });
});
