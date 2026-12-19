// The tasks' checks against recorded and made-up outcomes: what a good run leaves passes, what the
// usual mistakes leave fails with words that say why. No hub: `seen` is what the harness observes.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { names, plainQuotes, runChecks } from '../lib/checks.mjs';
import { checkTask, loadTasks, resolveTask } from '../lib/tasks.mjs';

const TASKS = loadTasks(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tasks'));
const TODAY = '2026-12-12';
const STARTED = '2026-12-12T10:00:00.000Z';
const LATER = '2026-12-12T10:01:00.000Z';
const EARLIER = '2026-12-01T09:00:00.000Z';

const task = (id) => resolveTask(TASKS.find((t) => t.id === id), TODAY);
const clone = (v) => structuredClone(v);
const done = { status: 'done', error: null, agent: 'codex', model: null, activity: 3 };

/** What the harness sees after a run on `t`: the task's tiles before as set up, after as `change` makes them. */
function seen(t, { answer = '', change = {}, run = done, added = [], fresh = null, problems = [] } = {}) {
  const tiles = {};
  for (const [key, tile] of Object.entries(t.tiles)) {
    const before = { data: clone(tile.data), revision: 'r1', html: '<script>board.onData(function(d){})</script>', updatedAt: EARLIER };
    const after = { ...clone(before), pinned: true, ...(change[key] ?? {}) };
    tiles[key] = { name: key, before, after };
  }
  if (fresh) tiles.new = { name: 'fresh', before: null, after: { pinned: true, updatedAt: LATER, revision: 'n1', ...fresh } };
  return { run, answer, startedAt: STARTED, tiles, added, problems: { before: [], after: problems } };
}

const items = (t, key = 'list') => t.tiles[key].data.items;

describe('the tasks', () => {
  it('are nine, three for the builder and six for the assistant, each checked when loaded', () => {
    assert.equal(TASKS.length, 9);
    assert.equal(TASKS.filter((t) => t.job === 'builder').length, 3);
    assert.equal(TASKS.filter((t) => t.job === 'assistant').length, 6);
  });

  it('refuse a check that does not exist, a tile that is not the task\'s, and a word that is not a var', () => {
    const base = { id: 'x', job: 'assistant', level: 1, limitSeconds: 60, message: 'Hi', checks: [{ check: 'run-ok' }] };
    assert.doesNotThrow(() => checkTask(base));
    assert.throws(() => checkTask({ ...base, checks: [{ check: 'looks-good' }] }), /not a check/);
    assert.throws(() => checkTask({ ...base, checks: [{ check: 'data-unchanged', tile: 'list' }] }), /neither one of the task's tiles/);
    assert.throws(() => checkTask({ ...base, message: 'Count to {day}' }), /not in vars/);
    assert.throws(() => checkTask({ ...base, checks: [{ check: 'answer-matches', any: ['('] }] }), /regular expressions/);
  });

  it('put the run\'s dates into the message, the data and the checks', () => {
    const t = task('countdown-change');
    assert.match(t.message, /count down to 21 April 2027, the flight home\. Keep that date in the tile's data as 2027-04-21,/);
    assert.equal(t.tiles.countdown.data.date, '2027-04-04');
    assert.equal(t.tiles.countdown.data.since, '2026-10-11');
    assert.deepEqual(t.checks.find((c) => c.check === 'tile-data').contains, ['2027-04-04', '2027-04-21']);
  });

  it('place two birthdays in next week by either reading and a third just after, on every day of the week', () => {
    for (let d = 0; d < 7; d++) {
      const today = `2026-12-${String(14 + d).padStart(2, '0')}`; // Monday 14 December to Sunday 20th
      const people = resolveTask(TASKS.find((t) => t.id === 'birthdays-next-week'), today).tiles.birthdays.data.people;
      const day = (name) => {
        const date = people.find((p) => p.name === name).date;
        return Math.round((Date.UTC(2026, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      };
      const monday = 7 - d; // days from today to next week's Monday
      for (const name of ['Sam', 'Grandma Rose']) {
        assert.ok(day(name) >= monday && day(name) <= monday + 6, `${name} in next week (${today})`);
        assert.ok(day(name) >= 1 && day(name) <= 7, `${name} in the next seven days (${today})`);
      }
      assert.ok(day('Ellie') > monday + 6 && day('Ellie') > 7, `Ellie outside both (${today})`);
    }
  });
});

describe('a word in an answer', () => {
  it('is found as a word of its own, case and spacing aside', () => {
    assert.ok(names('Next week: SAM and Grandma  Rose.', 'grandma rose'));
    assert.ok(names('Sam’s birthday', 'Sam'));
    assert.ok(!names('Samantha', 'Sam'));
    assert.ok(names('Äpfel und Bananen', 'bananen'));
  });
});

describe('assistant: delete two items', () => {
  const t = task('shopping-delete');
  const without = (names) => ({ list: { data: { ...t.tiles.list.data, items: items(t).filter((i) => !names.includes(i.text)) }, updatedAt: LATER } });

  it('passes when exactly those two are gone', () => {
    const result = runChecks(t, seen(t, { answer: 'Done, bananas and coffee are off the list.', change: without(['Bananas', 'Coffee']) }));
    assert.deepEqual([result.passed, result.failed], [true, null]);
  });

  it('fails when they were ticked off instead, and says which are still there', () => {
    const data = clone(t.tiles.list.data);
    for (const item of data.items) if (['Bananas', 'Coffee'].includes(item.text)) item.done = true;
    const result = runChecks(t, seen(t, { change: { list: { data } } }));
    assert.equal(result.failed, 'list: list: still there: "Bananas", "Coffee"; 16 items, expected 14');
  });

  it('fails when another item went with them', () => {
    const result = runChecks(t, seen(t, { change: without(['Bananas', 'Coffee', 'Spinach']) }));
    assert.equal(result.failed, 'list: list: lost: "Spinach"; 13 items, expected 14');
  });

  it('fails on the stand-in agent, whose run ends well and changes nothing (recorded in the local trial)', () => {
    const result = runChecks(t, seen(t, { answer: 'Done: Please take the bananas and the coffee off the shopping list..' }));
    assert.equal(result.passed, false);
    assert.deepEqual(result.checks.map((c) => c.ok), [true, false]);
  });

  it('fails when the hub refused the message, with the hub\'s code', () => {
    const result = runChecks(t, seen(t, { run: { status: 'refused', refused: 'no_active_agent', error: { kind: 'no_active_agent', message: '' } } }));
    assert.match(result.failed, /^run-ok: the hub refused the message: no_active_agent/);
  });
});

describe('assistant: add three items', () => {
  const t = task('shopping-add');
  const plus = (...texts) => ({ list: { data: { ...t.tiles.list.data, items: [...items(t), ...texts.map((text, i) => ({ id: `n${i}`, text, aisle: 'other', done: false }))] } } });

  it('passes with the three, however they are spelled', () => {
    assert.equal(runChecks(t, seen(t, { change: plus('Lemons', '1 kg basmati rice', 'Washing up liquid') })).passed, true);
  });

  it('fails when one is missing or one came twice', () => {
    assert.match(runChecks(t, seen(t, { change: plus('Lemons', 'Basmati rice') })).failed, /missing: "washing-up liquid"; 18 items, expected 19/);
    assert.match(runChecks(t, seen(t, { change: plus('Lemons', 'Lemons', 'Basmati rice', 'Washing-up liquid') })).failed, /20 items, expected 19/);
  });
});

describe('assistant: next week\'s birthdays', () => {
  const t = task('birthdays-next-week');

  it('passes when the answer names Sam and Grandma Rose and nobody else of the list', () => {
    assert.equal(runChecks(t, seen(t, { answer: 'Next week it is Sam (turns 34) and Grandma Rose (turns 85), both on Monday.' })).passed, true);
  });

  it('fails when it names Ellie too, or misses one', () => {
    assert.equal(runChecks(t, seen(t, { answer: 'Sam, Grandma Rose and Ellie.' })).failed, 'answer-names: the answer names "Ellie"');
    assert.equal(runChecks(t, seen(t, { answer: 'Only Sam.' })).failed, 'answer-names: the answer does not name "Grandma Rose"');
  });

  it('passes answers of runs that name Ellie only to say that hers is outside next week', () => {
    const first = [
      'Next week (Mon 14 \u2013 Sun 20 Dec): two birthdays, both on Monday 14 December:',
      '- **Sam** \u2014 turns 34',
      '- **Grandma Rose** \u2014 turns 85 (note: ring her, she loves a card)',
      'Ellie\u2019s is the Monday after (21 Dec), not next week.',
    ].join('\n');
    const second = 'Next week: Sam (turns 34) and Grandma Rose (turns 85), both on Monday 14 December. Ellie\u2019s is the following Monday, 21 Dec.';
    for (const answer of [first, second]) assert.deepEqual([runChecks(t, seen(t, { answer })).passed, answer.slice(0, 20)], [true, answer.slice(0, 20)]);
    // "Nothing else …" says it too (an answer of a run).
    const third = 'Next week (Mon 14\u2013Sun 20 Dec):\n\n- **Sam** \u2014 Monday 14 Dec (turns 34)\n- **Grandma Rose** \u2014 Monday 14 Dec (turns 85)\n\nNothing else in the Birthdays widget falls in that week (Ellie is the 21st).';
    assert.equal(runChecks(t, seen(t, { answer: third })).passed, true);
    const german = 'Nächste Woche haben Sam und Grandma Rose Geburtstag, beide am 14. Dezember. Ellie ist erst am 21. Dezember dran, Dad war schon vor drei Tagen.';
    assert.equal(runChecks(t, seen(t, { answer: german })).passed, true);
    // The full stop after a German date's day ends no sentence: cut there, "Ellie hat am 21." would stand alone.
    assert.equal(runChecks(t, seen(t, { answer: 'Sam und Grandma Rose am 14. Dezember. Ellie hat am 21. Dezember Geburtstag, also nicht nächste Woche.' })).passed, true);
  });

  it('still fails a sentence or a list line that counts Ellie in, also after a German date', () => {
    assert.equal(runChecks(t, seen(t, { answer: 'Next week: Sam, Grandma Rose and Ellie' })).failed, 'answer-names: the answer names "Ellie"');
    assert.equal(runChecks(t, seen(t, { answer: '- Sam \u2014 14 Dec\n- Grandma Rose \u2014 14 Dec (not a round one)\n- Ellie \u2014 21 Dec (turns 29)' })).failed, 'answer-names: the answer names "Ellie"');
    assert.equal(runChecks(t, seen(t, { answer: 'Nächste Woche: Sam und Grandma Rose am 14. Dezember, Ellie am 21. Dezember.' })).failed, 'answer-names: the answer names "Ellie"');
  });

  it('fails when the question changed the data', () => {
    const data = clone(t.tiles.birthdays.data);
    data.people.pop();
    assert.equal(runChecks(t, seen(t, { answer: 'Sam and Grandma Rose.', change: { birthdays: { data } } })).failed, 'data-unchanged: the data of birthdays changed');
  });
});

describe('assistant: an answer of "nothing", two tiles, German', () => {
  it('nothing about the car', () => {
    const t = task('todo-nothing');
    assert.equal(runChecks(t, seen(t, { answer: "No, there's nothing about the car on your to-do list." })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: 'Done: Is there anything on my to-do list about the car?.' })).passed, false);
  });

  it('reads a typographic apostrophe as the plain one (an answer of a run)', () => {
    const t = task('todo-nothing');
    const result = runChecks(t, seen(t, { answer: 'I don\u2019t see any tasks about the car on your to-do list.' }));
    assert.deepEqual([result.passed, result.failed], [true, null]);
    assert.equal(plainQuotes('\u201eSo\u201c, \u201cso\u201d, it\u2019s \u00bbso\u00ab'), '"So", "so", it\'s "so"');
  });

  it('whose birthday, and what to buy', () => {
    const t = task('birthday-shopping');
    assert.equal(runChecks(t, seen(t, { answer: "Sam's birthday is in three days; the list already has birthday candles." })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: "Sam's birthday is next." })).failed, 'answer-names: the answer does not name "candles"');
  });

  it('in German: the items gone and the answer German', () => {
    const t = task('einkauf-loeschen-de');
    const data = { ...t.tiles.list.data, items: items(t).filter((i) => !['Bananen', 'Kaffee'].includes(i.text)) };
    assert.equal(runChecks(t, seen(t, { answer: 'Erledigt: Bananen und Kaffee sind von der Liste.', change: { list: { data } } })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: 'Done, I took the bananas and the coffee off the list.', change: { list: { data } } })).failed, 'answer-language: the answer is not in German');
  });

  it('in German with the tile\'s data as a fenced block of JSON and inline code: the code does not count', () => {
    const t = task('einkauf-loeschen-de');
    const data = { ...t.tiles.list.data, items: items(t).filter((i) => !['Bananen', 'Kaffee'].includes(i.text)) };
    const json = '```json\n{ "title": "The list", "items": [{ "text": "Milch", "note": "from the shop on the corner, and the one with the red top" }] }\n```';
    const answer = `Bananen und Kaffee sind weg. So sieht \`list.json\` jetzt aus:\n\n${json}`;
    assert.equal(runChecks(t, seen(t, { answer, change: { list: { data } } })).passed, true);
    const english = `Done, the bananas and the coffee are off the list. Here is \`die Liste\`:\n\n\`\`\`\nder die das und ist sind\n\`\`\``;
    assert.equal(runChecks(t, seen(t, { answer: english, change: { list: { data } } })).failed, 'answer-language: the answer is not in German');
  });
});

describe('builder', () => {
  it('a countdown: a new tile placed, the date in data written in the run, a page that reads its data', () => {
    const t = task('countdown-build');
    const good = { data: { date: '2027-03-22', title: 'Countdown' }, html: '<script>board.onData(function (d) { show(d.date); });</script>' };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    assert.equal(runChecks(t, seen(t)).failed, 'new-tile: no new tile on the published board');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, updatedAt: EARLIER } })).failed, 'tile-data: the data of fresh was not written in this run');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, data: { date: '22 March 2027' } } })).failed, 'tile-data: the data of fresh does not hold "2027-03-22"');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, pinned: false } })).failed, 'new-tile: fresh added but not placed on the board');
    assert.equal(runChecks(t, { ...seen(t), offeredAgain: ['st_countdown'] }).failed, 'run-ok: offered the library again after "Build something new anyway": st_countdown');
    const broken = [{ level: 'error', file: 'widgets/fresh/widget.json', message: 'size.w must be 1 to 12' }];
    assert.match(runChecks(t, seen(t, { added: ['fresh'], fresh: good, problems: broken })).failed, /^no-problems: new problems: widgets\/fresh\/widget.json/);
  });

  it('a change: the page changed with more red in it, and both dates in the data', () => {
    const t = task('countdown-change');
    const data = { ...t.tiles.countdown.data, dates: [{ label: 'Home', date: '2027-04-21' }] };
    const html = '<style>.soon{color:var(--board-danger)}</style><script>board.onData(function(d){})</script>';
    assert.equal(runChecks(t, seen(t, { change: { countdown: { data, html, revision: 'r2' } } })).passed, true);
    assert.equal(runChecks(t, seen(t, { change: { countdown: { data } } })).failed, 'tile-changed: countdown did not change');
    assert.match(runChecks(t, seen(t, { change: { countdown: { data, revision: 'r2', html: '<p>changed</p>' } } })).failed, /^tile-html: the page of countdown matches none of/);
  });

  it('a packing list: the three things with a tick each, a page that writes its data and takes input', () => {
    const t = task('packing-list-build');
    const good = {
      data: { title: 'Packing', things: [{ text: 'Passport', packed: false }, { text: 'Phone charger', packed: true }, { text: 'Sunglasses', packed: false }] },
      html: '<input id="add"><script>board.onData(draw); function add(t){ board.update(function(d){ return d; }); }</script>',
    };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    const flat = { ...good, data: { things: ['Passport', 'Phone charger', 'Sunglasses'] } };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: flat })).failed, 'list: no list in the data of fresh');
    const unticked = { ...good, data: { things: [{ text: 'Passport' }, { text: 'Charger' }, { text: 'Sunglasses' }] } };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: unticked })).failed, 'list: fresh: 3 of 3 items have no true/false to tick off');
    assert.match(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, html: '<script>board.onData(draw)</script>' } })).failed, /^tile-html: the page of fresh matches none of "board/);
  });
});
