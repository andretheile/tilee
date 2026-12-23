// Someone else's widget that the person may edit writes only while the person has just acted in
// it, the browser's own user gesture while the widget's frame has the keyboard, or a moment after the
// keyboard left it (a field that saves on being left), so that it cannot write by itself, or at the
// person's next press anywhere on the board, to learn from `by` who is looking and when. The owner's
// own widgets write freely, a widget that
// saves when it loads or on a timer included. What an editor's copy of such a widget gets is an error
// that the widget and the editor both see: its promise rejects with the reason, and the tile shows it.
// A save that met somebody else's change may be tried again without a new action, as board.update
// does, and no more often than that.
//
// Playwright's tracing takes its snapshots with a user gesture (CDP's userGesture), which would count
// as the person acting on the page, so it is off here; and nothing looks into the page while the
// widget saves by itself, since every query Playwright evaluates in a frame does the same.

import { putToUse } from '../support/press.ts';
import { apiCall, boardFiles, expect, frame, pinned, test } from '../support/server.ts';

test.use({ trace: 'off' });

const STYLE = '<style>html,body{margin:0}body{padding:8px 12px;font:13px/1.4 var(--board-font);color:var(--board-fg)}p{margin:0 0 4px}</style>';

/**
 * Saves once when it loads, once on a click, once six seconds and once three seconds after a click,
 * and what is typed into its field when the field is left.
 */
const SAVER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p id="load">waiting</p>
<button id="save" type="button">Save</button>
<p id="click">idle</p>
<button id="later" type="button">Save in six seconds</button>
<p id="timer">idle</p>
<button id="soon" type="button">Save in three seconds</button>
<p id="soonResult">idle</p>
<input id="note" aria-label="Note">
<p id="noteResult">idle</p>
<script>
  function report(id, promise) {
    promise.then(
      function () { document.getElementById(id).textContent = 'saved'; },
      function (e) { document.getElementById(id).textContent = 'refused: ' + e.message; }
    );
  }
  report('load', board.setData({ when: 'load' }));
  document.getElementById('save').addEventListener('click', function () { report('click', board.setData({ when: 'click' })); });
  document.getElementById('later').addEventListener('click', function () {
    setTimeout(function () { report('timer', board.setData({ when: 'timer' })); }, 6000);
  });
  document.getElementById('soon').addEventListener('click', function () {
    setTimeout(function () { report('soonResult', board.setData({ when: 'soon' })); }, 3000);
  });
  document.getElementById('note').addEventListener('change', function (event) {
    report('noteResult', board.setData({ when: 'note:' + event.target.value }));
  });
</script>
</body></html>`;

function saverFiles() {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { pinned: unknown[] };
  board.pinned.push({ widget: 'saver', x: 0, y: 4, w: 6, h: 3 });
  return {
    ...files,
    'board.json': JSON.stringify(board),
    'widgets/saver/index.html': SAVER_HTML,
    'widgets/saver/widget.json': JSON.stringify({ version: 1, title: 'Saver', size: { w: 6, h: 3 } }),
  };
}

const REFUSED = 'refused: The board did not save this change: a widget saves only right after the person looking at it clicked, tapped or typed in it.';

/** The editor's board: the owner's saver, put on it by reference. */
function editorFiles(owner: string) {
  return { ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Editor board', pinned: [{ widget: `@${owner}/saver`, x: 0, y: 0, w: 6, h: 3 }] }) };
}

test('the owner\'s own widget saves when it loads and on a timer; for an editor the same widget saves only right after they acted in it, and says so otherwise', async ({ world, server }) => {
  test.setTimeout(90_000);
  const alice = await world.user('own', { name: 'Ada Example', files: () => saverFiles() });
  const bob = await world.user('edi', { name: 'Bob Example', files: () => editorFiles(alice.handle) });
  const list = (await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json()) as { id: string };
  expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${list.id}/members/${bob.handle}`)).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/saver', { lists: [{ id: list.id, access: 'edit' }], instance: false })).toBe(200);
  const stored = async () => ((await (await alice.page.request.get('/api/data/saver')).json()) as { data: unknown; by: { id: string } | null });

  // The owner, on her own board: nobody acted, and her widget's saves go through as they always did.
  await alice.page.goto('/');
  await expect.poll(async () => (await stored()).data).toEqual({ when: 'load' });
  const own = frame(alice.page, 'saver');
  await expect(own.locator('#load')).toHaveText('saved');
  await own.getByRole('button', { name: 'Save in six seconds' }).click();
  await alice.page.waitForTimeout(7500);
  expect((await stored()).data).toEqual({ when: 'timer' });
  await expect(own.locator('#timer')).toHaveText('saved');

  // The editor: the same widget, on his board. What it saves by itself when it loads is refused;
  // nothing looks into the page meanwhile.
  await bob.page.goto('/');
  await bob.page.waitForTimeout(4000);
  expect((await stored()).data).toEqual({ when: 'timer' });
  const ref = `@${alice.handle}/saver`;
  const shared = frame(bob.page, ref);
  await expect(shared.locator('#load')).toHaveText(new RegExp(`^${escape(REFUSED)}`));
  // The tile tells the editor.
  await expect(bob.page.locator(pinned(ref)).locator('.tile-alert')).toHaveAttribute('aria-label', /^Error: A change was not saved\. The board did not save this change/);

  // A click: saved, as his change. Another account's widget is put to use first.
  await putToUse(bob.page.locator(pinned(ref)));
  await shared.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(shared.locator('#click')).toHaveText('saved');
  expect(await stored()).toMatchObject({ data: { when: 'click' }, by: { id: bob.handle } });

  // A save on a timer, six seconds after the click, when the browser no longer counts the click as
  // just made (five seconds): refused, and it says so. Again nothing looks into the page meanwhile.
  await shared.getByRole('button', { name: 'Save in six seconds' }).click();
  await bob.page.waitForTimeout(7500);
  expect((await stored()).data).toEqual({ when: 'click' });
  await expect(shared.locator('#timer')).toHaveText(new RegExp(`^${escape(REFUSED)}`));

  // A save three seconds after a click in the widget, while he pressed on the page around it in
  // between: the browser still counts that press, for the whole page, but it was not in the widget,
  // and the widget had not had the keyboard for two seconds. Refused, and nothing looks into the page
  // meanwhile.
  await shared.getByRole('button', { name: 'Save in three seconds' }).click();
  await bob.page.getByRole('heading', { level: 1 }).click();
  await bob.page.waitForTimeout(4000);
  expect((await stored()).data).toEqual({ when: 'click' });
  await expect(shared.locator('#soonResult')).toHaveText(new RegExp(`^${escape(REFUSED)}`));

  // A field that saves when it is left: typed into, then left by a press on the page around it.
  // Saved, as his change, though the keyboard has just left the widget.
  await putToUse(bob.page.locator(pinned(ref)));
  await shared.getByRole('textbox', { name: 'Note' }).click();
  await bob.page.keyboard.type('milk');
  await bob.page.getByRole('heading', { level: 1 }).click();
  await expect(shared.locator('#noteResult')).toHaveText('saved');
  expect(await stored()).toMatchObject({ data: { when: 'note:milk' }, by: { id: bob.handle } });
});

/**
 * Saves on a click with messages of its own instead of the SDK's: refused for newer data, it tries
 * again on that, the first time six seconds later, and goes on until something else is the answer.
 */
const STUBBORN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<button id="save" type="button">Save</button>
<p id="answer">idle</p>
<script>
  var tries = 0;
  function save(base) {
    tries += 1;
    parent.postMessage({ type: 'board:set-data', id: 'own-' + tries, data: { tries: tries }, base: base }, '*');
  }
  window.addEventListener('message', function (event) {
    var m = event.data;
    if (event.source !== parent || !m || m.type !== 'board:set-data-result' || m.id !== 'own-' + tries) return;
    if (m.code === 'changed' && tries < 12) setTimeout(function () { save(m.updatedAt); }, tries === 1 ? 6000 : 0);
    else document.getElementById('answer').textContent = tries + ' ' + (m.ok ? 'saved' : m.code);
  });
  document.getElementById('save').addEventListener('click', function () { tries = 0; save(null); });
</script>
</body></html>`;

test('after one press a save that keeps meeting newer data is tried again four times and no more; the next press starts anew', async ({ world, server }) => {
  const alice = await world.user('own', { name: 'Ada Example', files: () => ({ ...saverFiles(), 'widgets/saver/index.html': STUBBORN_HTML }) });
  const bob = await world.user('edi', { name: 'Bob Example', files: () => editorFiles(alice.handle) });
  const list = (await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json()) as { id: string };
  expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${list.id}/members/${bob.handle}`)).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/saver', { lists: [{ id: list.id, access: 'edit' }], instance: false })).toBe(200);

  // Every save meets a newer version, as if somebody else were always a moment faster.
  let saves = 0;
  await bob.page.route(`**/api/shared/${alice.handle}/saver/data**`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    saves += 1;
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'changed', message: 'changed' }, data: { saves }, updatedAt: new Date(Date.now() + saves * 1000).toISOString(), by: null }),
    });
  });
  await bob.page.goto('/');
  const ref = `@${alice.handle}/saver`;
  const shared = frame(bob.page, ref);
  await expect(shared.locator('#answer')).toHaveText('idle');
  await putToUse(bob.page.locator(pinned(ref)));
  for (const round of [1, 2]) {
    await shared.getByRole('button', { name: 'Save', exact: true }).click();
    // The browser counts the press for five seconds; what comes after them is let through as a new
    // try only. Nothing looks into the page meanwhile.
    await bob.page.waitForTimeout(8000);
    // The press's own save and four tries, as many as board.update makes; the sixth is refused.
    await expect(shared.locator('#answer')).toHaveText('6 no_gesture');
    expect(saves).toBe(5 * round);
  }
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
