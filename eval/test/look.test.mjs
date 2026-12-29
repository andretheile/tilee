// The look at a tile in a browser, on a small stand-in of the hub's pages: what it finds on the board and opened, in
// light and dark, and which pictures it leaves for a comparison (compare.mjs).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startLooker } from '../lib/look.mjs';

/** Pale in the light, unreadable in the dark, and cut off once it is opened. */
const TILE = `<!doctype html><style>
  body { margin: 0; background: #fff; color: #000; font: 14px sans-serif; }
  .pale { color: #bbb; } .ink { color: #222; } .short { width: 60px; }
  @media (prefers-color-scheme: dark) { body, .pale { background: #222; color: #fff; } }
  [data-view=open] .short { overflow: hidden; white-space: nowrap; }
</style><p class="pale">due Sat</p><p class="ink">Bins out</p><p class="short">Wastepaper and cardboard</p><label><input type="checkbox" style="width: 44px; height: 44px"> Passport</label>
<script>if (location.search) document.documentElement.dataset.view = 'open';</script>`;
const FINE = '<!doctype html><style>body { background: #fff; color: #000; font: 14px sans-serif; }</style><p>Nothing to do</p>';
const LIST = `<!doctype html><style>body { background: #fff; color: #000; font: 14px sans-serif; } input { height: 44px; }</style><p>My books</p><form><input aria-label="New book"></form>
<script>document.forms[0].onsubmit = (event) => { event.preventDefault(); document.body.append(document.querySelector('input').value); };</script>`;
/** At rest it shows only the first tea; opened, a form to add one, a clock, and a table that is too wide for a phone. */
const TEAS = `<!doctype html><meta name="viewport" content="width=device-width"><style>body { background: #fff; color: #000; font: 14px sans-serif; } .cut { overflow: hidden; width: 30px; white-space: nowrap; } input, button, select, textarea { min-height: 44px; }</style>
<p>Assam</p><div id="more" hidden><button id="new">New tea</button><form hidden><input aria-label="Kind"><select><option>bag</option><option>loose</option></select>
<label><input type="radio" name="points" style="position: absolute; opacity: 0; width: 1px; min-height: 1px">4 of 5</label><button>Save</button></form>
<p id="said"></p><p>Darjeeling</p><p class="cut">Himalaya garden</p><p id="clock"></p><button id="stop">Stop</button><p id="page">page 1</p><button id="next">Next</button><textarea aria-label="Note"></textarea>
<svg width="200" height="80"><text y="20">Jan</text></svg></div>
<script>
  const $ = (id) => document.getElementById(id);
  const isOpen = location.search.includes('open');
  $('more').hidden = !isOpen;
  const form = document.forms[0];
  $('new').onclick = () => { form.hidden = false; };
  form.onsubmit = (event) => { event.preventDefault(); $('said').textContent = [form[0].value, form[1].value, form[2].checked].join(' '); };
  let at = 0;
  const clock = setInterval(() => { $('clock').textContent = '24:' + (59 - (at += 1)); }, 1000);
  $('stop').onclick = () => clearInterval(clock);
  let page = 1;
  $('next').onclick = () => { $('page').textContent = 'page ' + (page += 1); };
</script>`;
/** A tile on a page of another site, which takes it away when it has the keyboard and the pointer is not on it, as the board does. */
const page = (zone, name, more = '') => `<!doctype html><meta name="viewport" content="width=device-width"><div data-zone="${zone}" data-widget="${name}"><iframe src="http://localhost:${server.address().port}/tile/${name}${more}" width="300" height="300"></iframe></div>
<script>onblur = () => { const tile = document.querySelector('iframe'); if (document.activeElement === tile && !tile.matches(':hover')) tile.replaceWith('stopped'); };</script>`;

let server;
let hub;
let folder;
before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-look-'));
  let shown = '';
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    const [, kind, name] = url.pathname.split('/');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (kind === 'tile') response.end({ fine: FINE, books: LIST, teas: TEAS }[name] ?? TILE);
    else response.end(kind === 'widget' ? page('full', name, '?open') : page('pinned', shown));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  hub = { origin: `http://127.0.0.1:${server.address().port}`, cookies: new Map([['session', 'x']]), get: async () => ({ timezone: 'Europe/Berlin' }), shows: (name) => { shown = name; } };
});
after(() => {
  server.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('a look in a browser', () => {
  it('names what a person could not read or reach, once, with every place that it is at, and presses and types as a person does', async () => {
    const looker = await startLooker(hub, path.join(folder, 'pictures'));
    assert.equal(looker.notStarted, undefined);
    try {
      hub.shows('bins');
      const steps = [{ press: { role: 'checkbox', name: 'passport' } }, { shows: { role: 'checkbox', name: 'passport', checked: true } }];
      const looked = await looker.look({ task: { id: 'bins-build', look: steps }, rep: 2, name: 'bins', names: { new: 'bins' } });
      assert.deepEqual([looked.ok, looked.words, looked.steps.map(({ ok }) => ok)], [true, '', [true, true]]);
      assert.deepEqual(
        looked.faults.map(({ kind, words, places }) => [kind, words, places]),
        [
          ['contrast', 'due Sat', ['desktop', 'desktop, opened', 'phone', 'phone, opened']],
          ['cut', 'Wastepaper and cardboard', ['desktop, opened', 'phone, opened', 'desktop, opened, dark', 'phone, opened, dark']],
          ['contrast', 'Bins out', ['desktop, dark', 'desktop, opened, dark', 'phone, dark', 'phone, opened, dark']],
        ],
      );
      assert.deepEqual(looked.pictures, ['desktop', 'desktop-opened', 'phone', 'phone-opened', 'opened'].map((view) => `pictures/bins-build-2-${view}.png`));

      hub.shows('fine');
      const fine = await looker.look({ task: { id: 'fine-build', look: [] }, rep: 1, name: 'fine', names: { new: 'fine' } });
      assert.deepEqual([fine.ok, fine.faults], [true, []]);

      hub.shows('books');
      const types = [{ type: 'The Left Hand of Darkness', into: { role: 'textbox' }, enter: true }, { shows: 'Left Hand of Darkness' }];
      const books = await looker.look({ task: { id: 'books-build', look: types }, rep: 1, name: 'books', names: { new: 'books' } });
      assert.deepEqual([books.ok, books.words], [true, '']);
    } finally {
      await looker.close();
    }
  });

  it('takes the steps of a task where each says, and has words for the one that fails', async () => {
    const looker = await startLooker(hub, path.join(folder, 'pictures'));
    hub.shows('teas');
    const looked = async (...steps) => (await looker.look({ task: { id: 'teas-build', look: steps }, rep: 1, name: 'teas', names: { new: 'teas' } })).words;
    try {
      const newTea = { press: { role: 'button', name: 'new' }, unless: { role: 'textbox', name: 'kind' } };
      const right = await looked(
        { shows: 'Assam', at: 'board' }, { hides: 'Darjeeling', at: 'board' }, { shows: 'Darjeeling' }, { reads: ['Assam', 'Darjeeling'], at: 'phone' },
        newTea, newTea, { type: 'Sencha', into: { role: 'textbox', name: 'kind' } }, { type: 'loose', into: { role: ['spinbutton', 'combobox'] } }, { choose: 'bag' }, { choose: 'loose' }, { choose: '4' }, { press: { role: 'button', name: 'save' } }, { shows: 'Sencha loose true' },
        { press: { role: 'button', name: 'next' }, until: 'page 5' }, { shows: 'page 5' },
        { type: 'first', into: { role: 'textbox', name: 'note' } }, { type: ' then', into: { role: 'textbox', name: 'note' }, slowly: true }, { shows: { role: 'textbox', value: '^first then$' } },
        { draws: 'Jan' }, { press: { role: 'button', name: 'stop' } }, { stands: '24:\\d+' },
      );
      assert.equal(right, '');
      assert.match(await looked({ reads: ['Assam', 'Himalaya garden'], at: 'phone' }), /^look step 1: nobody can read \/Himalaya garden\/ without swiping sideways$/);
      assert.match(await looked({ stands: '24:\\d+' }), /^look step 1: "24:\d+" does not stand still/);
      assert.match(await looked({ draws: ['Jan', 'Feb'] }), /the drawing does not name \/Feb\/$/);
      assert.match(await looked({ hides: 'Darjeeling' }), /the tile shows \/Darjeeling\/$/);
      assert.match(await looked({ hides: { role: 'button', name: 'stop' } }), /the tile shows button named \/stop\/$/);
      assert.match(await looked(newTea, { type: 'leaf', into: { role: 'combobox' } }), /could not type into combobox: it has no choice "leaf"$/);
    } finally {
      await looker.close();
    }
  });
});
