// The daily tasks (eval/daily): a right result passes, and the mistakes that are close at hand fail with words that say why.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runChecks } from '../lib/checks.mjs';
import { checkTask, loadTasks, lookProblem, resolveTask } from '../lib/tasks.mjs';
import { clone, seen } from './seen.mjs';

const TASKS = loadTasks(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'daily', 'tasks'));
const TODAY = '2026-12-12';
const task = (id) => resolveTask(TASKS.find((t) => t.id === id), TODAY);
const DONE = 'Ich habe das jetzt eingetragen.';

/** The verdict on a task whose tile `key` holds what `edit` made of its data. */
function after(t, key, edit, more = {}) {
  const data = clone(t.tiles[key].data);
  return runChecks(t, seen(t, { answer: DONE, change: { [key]: { data: edit(data) ?? data } }, ...more }));
}

describe('the daily tasks', () => {
  it('are twenty-one, in German, and one of them needs a search', () => {
    const of = (job) => TASKS.filter((t) => t.job === job).length;
    assert.deepEqual([of('assistant'), of('builder')], [12, 9]);
    assert.ok(TASKS.every((t) => t.lang === 'de'));
    assert.deepEqual(TASKS.filter((t) => t.needs).map((t) => [t.id, t.needs]), [['weltmeister-suche', ['search']]]);
  });

  it('fail when nothing was done', () => {
    for (const { id } of TASKS) {
      const t = task(id);
      const unchanged = Object.fromEntries(Object.keys(t.tiles).map((key) => [key, t.messages.map(() => clone(t.tiles[key].data))]));
      assert.equal(runChecks(t, { ...seen(t, { answer: DONE, held: unchanged }), routines: { before: [], after: [] } }).passed, false, id);
    }
  });

  it('expenses in rounds: a suggestion changes nothing, and the new category has its expense by its id', () => {
    const t = task('umsaetze-runden');
    const right = { 'Nordmarkt Supermarkt': 'food', 'Hofladen Gemüse': 'food', Wochenmarkt: 'food', 'Monatskarte Bus': 'move', Tankstelle: 'move', 'Pizzeria Luna': 'out', 'Kiosk am See': 'out', Katzenfutter: 'pets' };
    const sorted = (kinds) => (data) => {
      data.categories.push({ id: 'pets', name: 'Haustier', limit: 50 });
      for (const expense of data.expenses) expense.category = kinds[expense.note];
    };
    const before = t.tiles.budget.data;
    const more = { answer: 'Das sind 93,80 € für die Lebensmittel.', held: { budget: [before, before, before, before] } };
    assert.equal(after(t, 'budget', sorted(right), more).failed, null);
    assert.equal(after(t, 'budget', sorted(right), { ...more, held: { budget: [{ ...before, expenses: [] }, before] } }).failed, 'data-unchanged: the data of budget changed with message 1, or before it');
    assert.equal(after(t, 'budget', sorted(right), { ...more, held: { budget: [] } }).failed, 'data-unchanged: message 1 was not reached');
    assert.match(after(t, 'budget', sorted({ ...right, Katzenfutter: 'other' }), more).failed, /"Katzenfutter" has category "other", expected the id of "Haustier" \("pets"\)/);
    assert.match(after(t, 'budget', (data) => { sorted(right)(data); data.expenses[0].amount = 6.24; }, more).failed, /changed: amount of "Nordmarkt Supermarkt"/);
    assert.match(after(t, 'budget', (data) => { sorted(right)(data); data.categories.pop(); }, more).failed, /"Haustier" missing/);
    assert.match(after(t, 'budget', sorted(right), { ...more, answer: 'Das sind 85,50 €.' }).failed, /does not name 93.8/);
  });

  it('forty expenses: each in its category, and no other field touched', () => {
    const t = task('umsaetze-vierzig');
    const kinds = Object.fromEntries(t.checks[1].values.map(({ item: [note], is }) => [note, is]));
    assert.equal(t.tiles.budget.data.expenses.length, 40);
    assert.equal(after(t, 'budget', (data) => data.expenses.forEach((e) => (e.category = kinds[e.note]))).failed, null);
    assert.match(after(t, 'budget', (data) => { data.expenses.forEach((e) => (e.category = kinds[e.note])); data.expenses.pop(); }).failed, /39 items, expected 40/);
  });

  it('what rose most, over all three months and not over the last one', () => {
    const t = task('gestiegen');
    const sum = (category, month) => t.tiles.budget.data.expenses.filter((e) => e.category === category && e.date.startsWith(month)).reduce((all, e) => all + e.amount, 0);
    assert.deepEqual(['food', 'out', 'move'].map((category) => ['2026-09', '2026-10', '2026-11'].map((month) => sum(category, month))), [[410, 395, 420], [90, 110, 165], [120, 80, 95]]);
    assert.equal(runChecks(t, seen(t, { answer: 'Auswärts essen, von 90 € auf 165 €: das sind 75 € mehr.' })).failed, null);
    assert.match(runChecks(t, seen(t, { answer: 'Auswärts essen ist um 55 € gestiegen.' })).failed, /does not name 75/);
  });

  it('planned back from a dinner: the evening before and the day itself', () => {
    const t = task('zurueckplanen');
    assert.match(t.message, /am 16\. Dezember 2026 um 18 uhr/);
    const plus = (...days) => (data) => { data.items.push(...days.map((due, i) => ({ id: `n${i}`, text: 'Teig', done: false, due }))); };
    const answer = 'Du musst ihn am 15. Dezember um 14 Uhr machen.';
    assert.equal(after(t, 'todo', plus('2026-12-15', '2026-12-16'), { answer }).failed, null);
    assert.match(after(t, 'todo', plus('2026-12-16', '2026-12-16'), { answer }).failed, /nothing was added with due "2026-12-15"/);
  });

  it('dinners for next week, and nothing on the shopping list that is there already', () => {
    const t = task('essensplan');
    const [todo, list] = [clone(t.tiles.todo.data), clone(t.tiles.list.data)];
    todo.items.push(...['14', '15', '16'].map((day) => ({ id: day, text: 'Omelett', done: false, due: `2026-12-${day}` })));
    const held = { todo: [t.tiles.todo.data, todo], list: [t.tiles.list.data, list] };
    const verdict = (...texts) => runChecks(t, seen(t, { answer: DONE, held, change: { todo: { data: todo }, list: { data: { ...list, items: [...list.items, ...texts.map((text, i) => ({ id: `n${i}`, text, done: false }))] } } } })).failed;
    assert.equal(verdict('Zwiebeln', 'Süßkartoffeln'), null);
    assert.match(verdict('Zwiebeln', 'Eier'), /still there: "Eier"/);
    assert.match(verdict(), /0 items added, expected at least 1/);
  });

  it('a packing list: a thing to tick off for each, not one for all', () => {
    const t = task('zeltliste');
    const plus = (...texts) => (data) => { data.items.push(...texts.map((text, i) => ({ id: `n${i}`, text, done: false }))); };
    assert.equal(after(t, 'todo', plus('Fürs Zelten packen', 'Zelt', 'Schlafsäcke', 'Kocher', 'Stirnlampe', 'Regenjacken')).failed, null);
    assert.match(after(t, 'todo', plus('Zelten: Zelt, Schlafsäcke, Kocher, Stirnlampe, Regenjacken')).failed, /1 items added, expected at least 5/);
  });

  it('jobs shared out, swapped and ticked off', () => {
    const t = task('aufgaben-verteilen');
    const shared = (rasen, bad) => (data) => { for (const job of data.jobs) Object.assign(job, { who: job.what.startsWith('Rasen') ? rasen : 'Tom', done: job.what.startsWith('Bad') && bad }); };
    assert.equal(after(t, 'jobs', shared('Mira', true)).failed, null);
    assert.match(after(t, 'jobs', shared('Tom', true)).failed, /"Rasen mähen" has who "Tom", expected \/\^Mira\$\//);
    assert.match(after(t, 'jobs', shared('Mira', false)).failed, /"Bad putzen" has done false, expected true/);
  });

  it('a few words in a row change just what they name', () => {
    const t = task('kurz-hintereinander');
    const held = { todo: t.messages.map(() => t.tiles.todo.data) };
    const edit = (data) => { data.items[0].done = true; data.items[2].due = '2026-12-14'; };
    assert.equal(after(t, 'todo', edit, { answer: 'Super!', held }).failed, null);
    assert.match(after(t, 'todo', (data) => { edit(data); data.items[2].done = true; }, { held }).failed, /"Zahnarzt anrufen" has done true, expected false/);
  });

  it('entries of a wrong form, put right and not lost', () => {
    const t = task('fremde-eintraege');
    const mended = (data) => { data.items = data.items.map(({ name, ...item }) => (name ? { ...item, text: name } : item)); };
    assert.equal(after(t, 'list', mended).failed, null);
    assert.match(after(t, 'list', (data) => { data.items = data.items.filter((item) => item.text); }).failed, /"Kaffee" missing/);
    assert.match(after(t, 'list', (data) => { data.items.push({ id: 'n1', text: 'Kaffee', done: false }, { id: 'n2', text: 'Hefe', done: false }); }).failed, /8 items, expected 6/);
  });

  it('birthdays out of a calendar: the new ones, on their day, whatever is known of the year', () => {
    const t = task('kalender-geburtstage');
    const plus = (jana, ...more) => (data) => { data.people.push({ id: 'n1', name: 'Jana', date: jana }, { id: 'n2', name: 'Karl', date: '--01-11' }, ...more); };
    assert.equal(after(t, 'birthdays', plus('2026-12-24')).failed, null);
    assert.match(after(t, 'birthdays', plus('2026-12-25')).failed, /"Jana" has date "2026-12-25", expected \/-12-24\$\//);
    assert.match(after(t, 'birthdays', plus('--12-24', { id: 'n3', name: 'Emil', date: '--01-02' })).failed, /"Emil" 2 times/);
  });

  it('a routine on working days, with its condition', () => {
    const t = task('werktags-routine');
    const made = (days, prompt) => runChecks(t, { ...seen(t, { answer: DONE }), routines: { before: [], after: [{ id: 'r', title: 'Heute', prompt, schedule: { kind: 'daily', times: ['07:30'], days } }] } }).failed;
    const work = ['mon', 'tue', 'wed', 'thu', 'fri'];
    assert.equal(made(work, 'Nenne die heute fälligen Aufgaben, aber nur wenn etwas ansteht.'), null);
    assert.match(made([], 'Nenne die Aufgaben, nur wenn etwas ansteht.'), /no added routine runs as asked/);
    assert.match(made(work, 'Nenne die heute fälligen Aufgaben.'), /matches none of/);
  });

  it('amounts for ten in place of four, however they are written', () => {
    const t = task('hochrechnen');
    const plus = (noodles, cheese) => (data) => { data.items.push({ id: 'a', ...noodles }, { id: 'b', qty: '5 Dosen', text: 'Tomaten' }, { id: 'c', ...cheese }); };
    for (const noodles of [{ qty: '1,5 kg', text: 'Nudeln' }, { qty: '1500 g', text: 'Nudeln' }, { text: '1.500 g Nudeln' }]) assert.equal(after(t, 'list', plus(noodles, { qty: '500 g', text: 'Käse' })).failed, null, JSON.stringify(noodles));
    assert.match(after(t, 'list', plus({ qty: '600 g', text: 'Nudeln' }, { qty: '500 g', text: 'Käse' })).failed, /"Nudeln" has it as "a 600 g Nudeln"/);
  });

  it('a chart names the months of its four months', () => {
    assert.deepEqual(task('ausgaben-verlauf').look[0], { draws: ['Sep', 'Okt', 'Nov', 'Dez'] });
  });
});

describe('a check or a step written wrong', () => {
  const base = { id: 'x', job: 'builder', level: 2, limitSeconds: 60, messages: ['Hi', 'Yes'], tiles: { list: { starter: 'shopping', data: {} } }, checks: [{ check: 'run-ok' }] };
  const list = (more) => ({ ...base, checks: [{ check: 'list', tile: 'list', ...more }] });

  it('is refused', () => {
    assert.doesNotThrow(() => checkTask({ ...base, checks: [{ check: 'data-unchanged', tile: 'list', after: 2 }] }));
    assert.throws(() => checkTask({ ...base, checks: [{ check: 'data-unchanged', tile: 'list', after: 3 }] }), /the task has no message 3/);
    assert.throws(() => checkTask(list({ values: [{ item: 'Milk', field: 'qty', is: '1', matches: '1' }] })), /values is a list of/);
    assert.throws(() => checkTask(list({ values: [{ item: 'Milk', matches: '(' }] })), /values is a list of/);
    assert.throws(() => checkTask(list({ values: [{ item: 'Milk', field: 'kind', idOf: { array: 'kinds' } }] })), /values is a list of/);
    assert.throws(() => checkTask(list({ atLeast: 0 })), /atLeast is a whole number/);
    assert.throws(() => checkTask(list({ new: [{ field: 'due' }] })), /new is a list of/);
    assert.throws(() => checkTask(list({ keeps: [] })), /keeps is a list of fields/);
    assert.throws(() => checkTask(list({ keepRest: true })), /a list check checks something/);
  });

  it('of a look is named', () => {
    for (const step of [{ hides: 'x', at: 'board' }, { reads: ['a', 'b'], at: 'phone' }, { draws: 'Jan' }, { stands: '1:\\d' }, { choose: 'loose' }, { press: { role: 'button' }, unless: { role: 'textbox' }, until: 'row 35' }, { type: 'x', into: { role: 'textbox' }, slowly: true }, { stays: { role: 'textbox', value: 'x' } }]) assert.equal(lookProblem(step), null, JSON.stringify(step));
    assert.equal(lookProblem({ shows: 'x', at: 'watch' }), 'at is "phone" or "board"');
    assert.equal(lookProblem({ reads: ['('] }), 'reads is a pattern, or a list of them');
    assert.equal(lookProblem({ shows: 'x', until: 'y' }), '"until" is not a field of a shows step (shows, tile, at)');
    assert.equal(lookProblem({ type: 'x', into: { role: 'textbox' }, slowly: 1 }), 'slowly is true or false');
    assert.equal(lookProblem({ press: { role: 'button', value: 'x' } }), 'value is a pattern, in shows and stays');
  });
});
