// The tasks' checks against recorded and made-up outcomes: what a good run leaves passes, what the
// usual mistakes leave fails with words that say why. No hub: `seen` is what the harness observes.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { names, numbersIn, plainQuotes, runChecks } from '../lib/checks.mjs';
import { checkTask, dayNumbers, loadTasks, lookProblem, resolveTask } from '../lib/tasks.mjs';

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
  it('are twenty-five: nine of level 1, the harder ones of levels 2 and 3, each checked when loaded', () => {
    assert.equal(TASKS.length, 25);
    const of = (job, level) => TASKS.filter((t) => t.job === job && t.level === level).length;
    assert.deepEqual([of('builder', 1), of('builder', 2), of('builder', 3)], [3, 6, 1]);
    assert.deepEqual([of('assistant', 1), of('assistant', 2), of('assistant', 3)], [6, 8, 1]);
  });

  it('refuse a task without a level, with both message and messages, and a look that is not one', () => {
    const base = { id: 'x', job: 'builder', level: 2, limitSeconds: 60, message: 'Hi', checks: [{ check: 'run-ok' }] };
    assert.doesNotThrow(() => checkTask({ ...base, look: [{ shows: 'Hi' }, { press: { role: 'button', name: 'add' } }, { type: 'Milk', into: { role: 'textbox' }, enter: true }, { stays: { text: 'Milk' } }] }));
    assert.throws(() => checkTask({ ...base, level: undefined }), /level is 1, 2, 3/);
    assert.throws(() => checkTask({ ...base, messages: ['a', 'b'] }), /message or messages, not both/);
    assert.doesNotThrow(() => checkTask({ ...base, message: undefined, messages: ['a', 'b'] }));
    assert.throws(() => checkTask({ ...base, message: undefined, messages: [] }), /one to five texts/);
    assert.throws(() => checkTask({ ...base, needs: ['gpu'] }), /needs is a list of internet/);
    assert.throws(() => checkTask({ ...base, job: 'assistant', look: [] }), /look is for builder tasks/);
    assert.throws(() => checkTask({ ...base, look: [{ click: '#add' }] }), /one of shows, press, type, stays/);
    assert.throws(() => checkTask({ ...base, look: [{ press: '#add' }] }), /press is \{ role, name \} or \{ text \}/);
    assert.throws(() => checkTask({ ...base, look: [{ shows: { role: 'div' } }] }), /role is one of/);
    assert.throws(() => checkTask({ ...base, look: [{ shows: 'x', tile: 'list' }] }), /tile "list" is neither/);
    assert.equal(lookProblem({ press: { role: 'checkbox', name: 'a', checked: true } }), 'checked is true or false, in shows and stays');
  });

  it('give the ISO calendar week and the day of the year, also at the turn of a year', () => {
    assert.deepEqual(dayNumbers('2026-12-12'), { week: 50, dayOfYear: 346 });
    assert.deepEqual(dayNumbers('2027-01-01'), { week: 53, dayOfYear: 1 });
    assert.deepEqual(dayNumbers('2025-12-29'), { week: 1, dayOfYear: 363 });
    assert.deepEqual(dayNumbers('2024-12-31'), { week: 1, dayOfYear: 366 });
  });

  it('send several messages in order, each with the run\'s dates', () => {
    assert.deepEqual(task('change-of-mind').messages, ['Put milk on the shopping list.', 'Actually, make that two litres of oat milk instead.']);
    assert.equal(task('shopping-delete').messages.length, 1);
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

describe('a number in an answer', () => {
  it('is read as people write it in English and German', () => {
    assert.deepEqual(numbersIn('£358.85 left'), [358.85]);
    assert.deepEqual(numbersIn('219,14 €'), [219.14]);
    assert.deepEqual(numbersIn('1.234,50 and 1,234.50'), [1234.5, 1234.5]);
    assert.ok(numbersIn('12 345 kWh').includes(12345));
    assert.ok(numbersIn('1,234').includes(1234) && numbersIn('1,234').includes(1.234));
  });
});

describe('assistant: level 2 and 3', () => {
  const change = (t, key, items, field = 'items') => ({ [key]: { data: { ...t.tiles[key].data, [field]: items } } });

  it('what is missing for pancakes: flour and milk added, eggs and butter not twice', () => {
    const t = task('shopping-missing');
    const plus = (...texts) => change(t, 'list', [...items(t), ...texts.map((text, i) => ({ id: `n${i}`, text, aisle: 'other', done: false }))]);
    assert.equal(runChecks(t, seen(t, { change: plus('Plain flour', 'Milk') })).passed, true);
    assert.equal(runChecks(t, seen(t, { change: plus('Flour', 'Milk', 'Eggs', 'Butter') })).failed, 'list: list: "eggs" 2 times, "butter" 2 times; 12 items, expected 10');
    assert.equal(runChecks(t, seen(t, { change: plus('Flour') })).failed, 'list: list: missing: "milk"; 9 items, expected 10');
  });

  it('the milk: only the plain milk goes', () => {
    const t = task('milk-only');
    assert.equal(runChecks(t, seen(t, { change: change(t, 'list', items(t).filter((i) => i.text !== 'Milk')) })).passed, true);
    const all = runChecks(t, seen(t, { change: change(t, 'list', items(t).filter((i) => !/milk/i.test(i.text))) }));
    assert.equal(all.failed, 'list: list: missing: "oat milk", "coconut milk"; lost: "Oat milk", "Coconut milk"; 5 items, expected 7');
    assert.equal(runChecks(t, seen(t)).failed, 'list: list: still there: "milk"; 8 items, expected 7');
  });

  it('due this week to next Monday: those two moved, the rest as they were', () => {
    const t = task('todo-move');
    const moved = (which) => change(t, 'todo', items(t, 'todo').map((i) => (which.includes(i.id) ? { ...i, due: '2026-12-14' } : i)));
    assert.equal(runChecks(t, seen(t, { change: moved(['t1', 't2', 't6']) })).passed, true);
    assert.equal(runChecks(t, seen(t, { change: moved(['t1']) })).failed, 'list: todo: "parcel" has due "2026-12-12", expected "2026-12-14"');
    assert.equal(runChecks(t, seen(t, { change: moved(['t1', 't2', 't5']) })).failed, 'list: todo: "library" has due "2026-12-14", expected "2026-12-05"');
  });

  it('a birthday and a present the day before, in two tiles', () => {
    const t = task('birthday-and-gift');
    const people = [...t.tiles.birthdays.data.people, { id: 'n1', name: 'Nora', date: '1997-01-01' }];
    const todos = [...items(t, 'todo'), { id: 'n2', text: 'Buy a present for Nora', done: false, due: '2026-12-31' }];
    const good = { ...change(t, 'birthdays', people, 'people'), ...change(t, 'todo', todos) };
    assert.equal(runChecks(t, seen(t, { change: good })).passed, true);
    const late = { ...good, ...change(t, 'todo', [...items(t, 'todo'), { ...todos.at(-1), due: '2027-01-01' }]) };
    assert.equal(runChecks(t, seen(t, { change: late })).failed, 'list: todo: "Nora" has due "2027-01-01", expected "2026-12-31"');
    const noYear = { ...good, ...change(t, 'birthdays', [...t.tiles.birthdays.data.people, { id: 'n1', name: 'Nora', date: '2027-01-01' }], 'people') };
    assert.equal(runChecks(t, seen(t, { change: noYear })).failed, 'list: birthdays: "Nora" has date "2027-01-01", expected "1997-01-01"');
  });

  it('electricity used: 133 kWh, not the gas', () => {
    const t = task('meters-used');
    assert.equal(runChecks(t, seen(t, { answer: 'Between the last two readings you used 133 kWh (42,327 to 42,460 kWh), about €45.' })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: 'You used 210 kWh.' })).failed, 'answer-number: the answer does not name 133 and names 210');
    assert.equal(runChecks(t, seen(t, { answer: 'Electricity 133 kWh, gas 47.5 m³.' })).failed, 'answer-number: the answer names 47.5');
  });

  it('the groceries left this month: last month does not count', () => {
    const t = task('budget-left');
    assert.equal(runChecks(t, seen(t, { answer: 'You have €358.85 left for groceries this month (spent €91.15 of €450).' })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: '€188.80 left.' })).failed, 'answer-number: the answer does not name 358.85 and names 188.8');
  });

  it('in German: the weekly shops summed, the answer German', () => {
    const t = task('schulden-de');
    assert.equal(runChecks(t, seen(t, { answer: 'Für die drei Wocheneinkäufe habt ihr zusammen 219,14 € ausgegeben (84,30 + 63,20 + 71,64).' })).passed, true);
    assert.equal(runChecks(t, seen(t, { answer: 'Ihr habt 155,94 € für den Wocheneinkauf ausgegeben.' })).failed, 'answer-number: the answer does not name 219.14');
    assert.equal(runChecks(t, seen(t, { answer: 'Together you spent €219.14 on the weekly shops.' })).failed, 'answer-language: the answer is not in German');
  });

  it('a change of mind: oat milk once, no plain milk, the rest kept', () => {
    const t = task('change-of-mind');
    const plus = (...texts) => change(t, 'list', [...items(t), ...texts.map((text, i) => ({ id: `n${i}`, text, qty: '2 l', aisle: 'dairy', done: false }))]);
    assert.equal(runChecks(t, seen(t, { change: plus('Oat milk') })).passed, true);
    assert.equal(runChecks(t, seen(t, { change: plus('Milk', 'Oat milk') })).failed, 'list: list: still there: "milk"; 8 items, expected 7');
    assert.equal(runChecks(t, seen(t, { change: plus('Milk') })).failed, 'list: list: still there: "milk"; "oat milk" missing');
  });

  it('a weekly routine on Mondays at 8 about birthdays; one the assistant proposed counts', () => {
    const t = task('routine-birthdays');
    const routine = { id: 'r1', title: 'Birthdays this week', prompt: 'Read the birthdays tile and tell me whose birthday is this week.', schedule: { kind: 'daily', times: ['08:00'], days: ['mon'] }, approved: false };
    const with_ = (after, before = []) => ({ ...seen(t, { answer: 'I proposed a routine.' }), routines: { before, after } });
    assert.equal(runChecks(t, with_([routine])).passed, true);
    assert.equal(runChecks(t, with_([routine], [routine])).failed, 'routine: no routine was added');
    assert.equal(runChecks(t, with_([{ ...routine, schedule: { kind: 'daily', times: ['08:00'] } }])).failed, 'routine: no added routine runs as asked: "Birthdays this week" (08:00 daily)');
    assert.equal(runChecks(t, with_([{ ...routine, schedule: { kind: 'every', minutes: 10080 } }])).failed, 'routine: no added routine runs as asked: "Birthdays this week" (every 10080 min)');
    assert.equal(runChecks(t, with_([{ ...routine, prompt: 'Check the weather.' }])).failed, 'routine: the prompt of "Birthdays this week" (08:00 on mon) matches none of "birthday", "geburtstag"');
    assert.equal(runChecks(t, { ...seen(t), routines: { before: null, after: null } }).failed, 'routine: the hub lists no routines');
  });
});

describe('builder: level 2 and 3', () => {
  it('the week and the day of the year, written by an hourly script', () => {
    const t = task('week-refresh-build');
    const good = { data: { week: 50, dayOfYear: '346' }, manifest: { refresh: { command: './refresh.mjs', every: '60m' } }, refreshed: { ok: true, message: '' }, html: '<script>board.onData(draw)</script>' };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, manifest: {} } })).failed, 'refresh: fresh has no refresh script');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, manifest: { refresh: { every: '1d' } } } })).failed, 'refresh: fresh refreshes every 1d, not every 1h');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, refreshed: { ok: false, message: 'SyntaxError' } } })).failed, 'refresh: the refresh of fresh failed: SyntaxError');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, refreshed: undefined } })).failed, 'refresh: the refresh of fresh was not run');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, data: { text: 'Week 50, day 345' } } })).failed, 'tile-data: the data of fresh does not hold the number 50, 346');
  });

  it('a tile in two languages: titles and words differ as served', () => {
    const t = task('two-languages-build');
    const sdk = (lang) => `<script data-board-sdk>window.board={lang:"${lang}"}</script>`;
    const good = { data: null, manifest: { title: 'House rules', en: { title: 'House rules' }, de: { title: 'Hausregeln' } }, pages: { en: `${sdk('en')}<p>Shoes off</p>`, de: `${sdk('de')}<p>Schuhe aus</p>` } };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, manifest: { title: 'House rules' } } })).failed, 'languages: fresh has no English title in its widget.json');
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, manifest: { en: { title: 'Rules' }, de: { title: 'rules' } } } })).failed, 'languages: fresh has the same title in both languages: "Rules"');
    const same = { ...good, pages: { en: `${sdk('en')}<p>Shoes off</p>`, de: `${sdk('de')}<p>Shoes off</p>` } };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: same })).failed, 'languages: the page of fresh shows the same words in both languages');
  });

  it('a list that starts empty: its page has the empty state of the manual and writes its data', () => {
    const t = task('empty-list-build');
    const html = '<div class="t-empty">No books yet</div><script>board.onData(function(d){ document.body.classList.toggle("is-empty", d !== null && !d.books.length); }); board.update(add);</script>';
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { data: null, html } })).passed, true);
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { data: null, html: html.replace('is-empty', 'blank') } })).failed, 'tile-html: the page of fresh matches none of "is-empty"');
  });

  it('two tiles changed, their data not', () => {
    const t = task('two-tiles-change');
    const changed = { list: { revision: 'r2' }, todo: { revision: 'r2' } };
    assert.equal(runChecks(t, seen(t, { change: changed })).passed, true);
    assert.equal(runChecks(t, seen(t, { change: { list: { revision: 'r2' } } })).failed, 'tile-changed: todo did not change');
    const ticked = { ...changed, todo: { revision: 'r2', data: { items: [] } } };
    assert.equal(runChecks(t, seen(t, { change: ticked })).failed, 'data-unchanged: the data of todo changed');
  });

  it('the weather: tomorrow\'s sunrise and sunset in the data after a refresh', () => {
    const t = task('weather-sun-change');
    const day = (date, extra = {}) => ({ date, max: 5.9, min: 1.4, ...extra });
    const data = { location: 'Berlin', daily: [day('2026-12-12', { sunrise: '08:09', sunset: '15:53' }), day('2026-12-13', { sunrise: '08:10', sunset: '15:53' })] };
    const after = { data, updatedAt: LATER, revision: 'r2', refreshed: { ok: true, message: '' }, manifest: { refresh: { command: './refresh.mjs', every: '30m' } } };
    assert.equal(runChecks(t, seen(t, { change: { weather: after } })).passed, true);
    const only = { ...data, daily: [data.daily[0], day('2026-12-13')] };
    assert.equal(runChecks(t, seen(t, { change: { weather: { ...after, data: only } } })).failed, 'tile-data: the data of weather has no "sunrise", "sunset" for 2026-12-13');
    assert.equal(runChecks(t, seen(t, { change: { weather: { ...after, updatedAt: EARLIER } } })).failed, 'tile-data: the data of weather was not written in this run');
    assert.equal(runChecks(t, seen(t, { change: { weather: { ...after, revision: 'r1' } } })).failed, 'tile-changed: weather did not change');
  });

  it("a family's week: who has what is in its data, and the page changes it", () => {
    const t = task('family-week-build');
    const good = {
      data: { people: ['Anna', 'Benjamin', 'Clara', 'Grandma Elisabeth'], entries: [{ who: 'Benjamin', day: 1, time: '17:00', what: 'football' }, { who: 'Clara', day: 4, time: '15:15', what: 'violin' }] },
      html: '<script>board.onData(draw); const add = (entry) => board.update((data) => ({ ...data, entry }));</script>',
    };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    assert.match(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, data: { people: ['Anna'] } } })).failed, /^tile-data: the data of fresh does not hold "Benjamin"/);
    assert.match(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, html: '<script>board.onData(draw);</script>' } })).failed, /^tile-html/);
  });

  it('a chart of a year: its numbers in the data, and the sum on the tile however it is written', () => {
    const t = task('spending-chart-build');
    const good = { data: { months: [{ m: 1, euros: 142.8 }, { m: 7, euros: 71.9 }, { m: 12, euros: 149.6 }] }, html: '<script>board.onData(draw);</script>' };
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good })).passed, true);
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: { ...good, data: { sum: 1254.5 } } })).failed, 'tile-data: the data of fresh does not hold the number 142.8, 71.9, 149.6');
    const sum = new RegExp(t.look[0].shows, 'iu');
    for (const written of ['€1,254.50', '1.254,50 €', '1 254,5 €', '1255 €']) assert.match(written, sum);
    for (const written of ['1,154.50', '142.80', '12,545']) assert.doesNotMatch(written, sum);
  });

  it('a look: passed, failed, and not made when the browser did not start', () => {
    const t = task('countdown-build');
    const good = { data: { date: '2027-03-22' }, html: '<script>board.onData(function (d) {});</script>' };
    const looked = (look) => runChecks(t, { ...seen(t, { added: ['fresh'], fresh: good }), look });
    assert.equal(looked({ ok: true, words: '' }).passed, true);
    assert.equal(looked({ ok: false, words: 'at 390 px the tile scrolls sideways' }).failed, 'look: at 390 px the tile scrolls sideways');
    const notMade = looked({ ok: false, notMade: true, words: 'the browser did not start: no Chromium' });
    assert.deepEqual([notMade.passed, notMade.checks.at(-1)], [true, { check: 'look', ok: null, words: 'the browser did not start: no Chromium' }]);
  });

  it('a runtime error a browser reported is a new problem', () => {
    const t = task('countdown-build');
    const good = { data: { date: '2027-03-22' }, html: '<script>board.onData(function (d) {});</script>' };
    const error = [{ level: 'error', file: 'widgets/fresh/index.html', message: 'runtime error: TypeError: d is null' }];
    assert.equal(runChecks(t, seen(t, { added: ['fresh'], fresh: good, problems: error })).failed, 'no-problems: new problems: widgets/fresh/index.html: runtime error: TypeError: d is null');
  });
});
