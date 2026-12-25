// The pictures of two labels side by side, for a person who is not told which is which (bench.mjs compare):
// for every task and repetition that both have, the tile on the board and opened, on a phone and on a computer.
// The order of the pairs and the side of each label are drawn by lot. The page has the pictures in it and says
// nothing of the labels; the key beside it does. The person sends back one line, which `verdicts` reads.

import { randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VIEWS = { phone: 'On a phone', 'phone-opened': 'On a phone, opened', desktop: 'On a computer', 'desktop-opened': 'On a computer, opened' };
const PAGE = fs.readFileSync(new URL('./compare.html', import.meta.url), 'utf8');

/** Fisher and Yates' way to an order in which each is as likely as any other. */
function shuffled(list) {
  const all = [...list];
  for (let at = all.length - 1; at > 0; at--) {
    const other = randomInt(at + 1);
    [all[at], all[other]] = [all[other], all[at]];
  }
  return all;
}

/** The pictures of a run, by view, as files; null when one is missing. */
function picturesOf(run, folder) {
  const files = Object.keys(VIEWS).map((view) => (run.look?.pictures ?? []).find((file) => file.endsWith(`-${run.rep}-${view}.png`)));
  return files.every(Boolean) ? files.map((file) => path.join(folder, file)) : null;
}

/** The runs of a label with a picture of every view, by task, each task's in the order of the files. */
function runsOf(label, results) {
  const runs = new Map();
  for (const { file, result } of results.filter(({ result }) => result.label === label)) {
    for (const run of result.results.filter(({ job, notRun }) => job === 'builder' && !notRun)) {
      runs.set(run.task, [...(runs.get(run.task) ?? []), picturesOf(run, path.dirname(file))]);
    }
  }
  return runs;
}

/**
 * The page and its key for the results of two labels, each `{ file, result }`. `messages` has what each task asked, by
 * its id. `left` out are pairs of which one has no tile to show: the table counts those as failed.
 */
export function compare(results, messages) {
  const labels = [...new Set(results.map(({ result }) => result.label))];
  if (labels.length !== 2) throw new Error(`the results are of ${labels.length} label(s), and two are compared: ${labels.join(', ')}`);
  const [one, other] = labels.map((label) => runsOf(label, results));
  let left = 0;
  const pairs = [];
  for (const [task, runs] of one) {
    for (const [at, pictures] of runs.entries()) {
      const against = other.get(task)?.[at];
      if (pictures && against) pairs.push({ task, rep: at + 1, pictures: [pictures, against] });
      else left += 1;
    }
  }
  if (pairs.length === 0) throw new Error('no task has pictures of both labels; run both with --look');
  const id = randomUUID().slice(0, 4);
  const drawn = shuffled(pairs).map((pair) => ({ ...pair, sides: shuffled([0, 1]) }));
  const shown = drawn.map(({ task, pictures, sides }) => ({
    asked: messages[task] ?? '',
    views: Object.values(VIEWS).map((name, view) => ({ name, sides: sides.map((side) => `data:image/png;base64,${fs.readFileSync(pictures[side][view]).toString('base64')}`) })),
  }));
  // `<` as its number, so that nothing in the data ends the script.
  const page = PAGE.replace('/* PAIRS */', () => `const ID = ${JSON.stringify(id)}; const PAIRS = ${JSON.stringify(shown).replaceAll('<', '\\u003c')};`);
  return { page, key: { id, labels, pairs: drawn.map(({ task, rep, sides }) => ({ task, rep, sides })) }, left };
}

/** What the person's line says (`<id>:` and for each pair L, R, = or - for none), for each label how often it was the better one. */
export function verdicts(key, line) {
  const [, id, answers] = /^\s*([0-9a-f]{4}):([LR=-]+)\s*$/i.exec(line) ?? [];
  if (!answers) throw new Error('the answer is a line such as "3f9a:LR=L", as the page writes it at its end');
  if (id !== key.id) throw new Error(`the answer is for the page ${id}, and this key is for ${key.id}`);
  if (answers.length !== key.pairs.length) throw new Error(`the answer has ${answers.length} choices for ${key.pairs.length} pairs`);
  const better = [0, 0];
  let same = 0;
  let open = 0;
  const pairs = key.pairs.map(({ task, rep, sides }, at) => {
    const side = { L: 0, R: 1 }[answers[at].toUpperCase()];
    if (side === undefined) {
      if (answers[at] === '=') same += 1;
      else open += 1;
      return { task, rep, better: answers[at] === '=' ? null : undefined };
    }
    better[sides[side]] += 1;
    return { task, rep, better: key.labels[sides[side]] };
  });
  return { better: Object.fromEntries(key.labels.map((label, at) => [label, better[at]])), same, open, chance: byChance(...better), pairs };
}

/** How likely a lead of this size or a greater one is, of either, when a coin decides. */
function byChance(one, other) {
  const all = one + other;
  let ways = 1;
  let atLeast = 0;
  for (let k = 0; k <= all; k++) {
    if (Math.abs(all - 2 * k) >= Math.abs(one - other)) atLeast += ways;
    ways = (ways * (all - k)) / (k + 1);
  }
  return atLeast / 2 ** all;
}
