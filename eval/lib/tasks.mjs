// The tasks: one JSON file each in eval/tasks/. A task names its job, the tiles that must be on the
// board before (gallery starters with data of the task's own), its message, its checks and its time
// limit. Dates are written relative to the day of the run, so that a task means the same on every
// day: "vars" are date tokens as the gallery's examples have them ("@today+100d", "@week+1w-34y";
// dates.mjs), and "{name}" in the message, in a tile's data and in a check becomes the
// date "YYYY-MM-DD", "{name:long}" the date in words in the task's language, "{name:day}" its "MM-DD" and
// "{name:month}" the first three letters of its month. Two vars are numbers
// of today rather than dates: "@week-number" (the ISO calendar week) and "@day-of-year".
//
// A task has a level: 1 one tile and one step, 2 two tiles or a step that needs thought or a
// follow-up, 3 a script, a routine or the database. It sends one `message`, or `messages` one after
// another in the same conversation. `needs` names what it needs beyond the workspace: "internet" for a
// service that a tile's script asks, "search" for an answer that has to be looked for in the web. `look`
// has the steps a browser takes in the tile when the benchmark runs with --look (look.mjs). With
// `takesOver` the person says yes to what the run proposes for a tile, before the checks.

import fs from 'node:fs';
import path from 'node:path';
import { CHECKS } from './checks.mjs';
import { resolveDates } from './dates.mjs';

export const JOBS = ['builder', 'assistant'];
export const LEVELS = [1, 2, 3];
export const NEEDS = ['internet', 'search'];
const NUMBER_VARS = ['@week-number', '@day-of-year'];
const ROLES = ['button', 'checkbox', 'switch', 'textbox', 'link', 'radio', 'combobox', 'spinbutton', 'slider', 'listitem', 'heading', 'tab', 'menuitem', 'option'];
/** A var in a text, and how it is written there. */
const VAR = /\{([a-z][a-z0-9-]*)(?::(long|day|month))?\}/g;
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const TILE_KEY = /^[a-z][a-z0-9-]{0,39}$/;
const STARTER = /^[a-z0-9][a-z0-9-]{0,39}$/;

function fail(file, message) {
  throw new Error(`${path.basename(file)}: ${message}`);
}

/** Checks one task as read from its file; returns it, or throws with the file's name and what is wrong. */
export function checkTask(task, file = 'task.json') {
  if (!task || typeof task !== 'object' || Array.isArray(task)) fail(file, 'a task is a JSON object');
  const known = ['id', 'job', 'level', 'lang', 'about', 'needs', 'limitSeconds', 'vars', 'tiles', 'message', 'messages', 'takesOver', 'checks', 'look'];
  for (const key of Object.keys(task)) if (!known.includes(key)) fail(file, `"${key}" is not a field of a task (${known.join(', ')})`);
  if (typeof task.id !== 'string' || !ID.test(task.id)) fail(file, 'id is lowercase letters, digits and "-"');
  if (path.basename(file) !== 'task.json' && path.basename(file, '.json') !== task.id) fail(file, `the file is named after its id: ${task.id}.json`);
  if (!JOBS.includes(task.job)) fail(file, `job is ${JOBS.join(' or ')}`);
  if (!LEVELS.includes(task.level)) fail(file, `level is ${LEVELS.join(', ')}`);
  if (task.needs !== undefined && !(Array.isArray(task.needs) && task.needs.every((n) => NEEDS.includes(n)))) fail(file, `needs is a list of ${NEEDS.join(', ')}`);
  if (task.lang !== undefined && !['en', 'de'].includes(task.lang)) fail(file, 'lang is "en" or "de"');
  if (!Number.isInteger(task.limitSeconds) || task.limitSeconds < 10 || task.limitSeconds > 3600) fail(file, 'limitSeconds is a whole number from 10 to 3600');
  if ((task.message === undefined) === (task.messages === undefined)) fail(file, 'a task has message or messages, not both');
  const sent = task.messages ?? [task.message];
  if (!Array.isArray(sent) || sent.length === 0 || sent.length > 5 || !sent.every((m) => typeof m === 'string' && m.trim())) {
    fail(file, task.messages ? 'messages is a list of one to five texts sent one after another' : 'message is the text sent to the agent');
  }
  if (task.takesOver !== undefined && task.takesOver !== true) fail(file, 'takesOver is true, or left out');
  const vars = task.vars ?? {};
  for (const [name, token] of Object.entries(vars)) {
    if (!TILE_KEY.test(name) || typeof token !== 'string' || !token.startsWith('@')) fail(file, `vars.${name} is a date token such as "@today+3d", or ${NUMBER_VARS.join(' or ')}`);
  }
  const tiles = task.tiles ?? {};
  for (const [key, tile] of Object.entries(tiles)) {
    if (!TILE_KEY.test(key) || key === 'new') fail(file, `tiles: "${key}" is a short lowercase name, and not "new"`);
    if (!tile || typeof tile.starter !== 'string' || !STARTER.test(tile.starter)) fail(file, `tiles.${key}.starter is the name of a gallery starter`);
    for (const k of Object.keys(tile)) if (!['starter', 'data'].includes(k)) fail(file, `tiles.${key}.${k} is not known (starter, data)`);
  }
  if (!Array.isArray(task.checks) || task.checks.length === 0) fail(file, 'checks is a list of at least one check');
  for (const [i, check] of task.checks.entries()) {
    const kind = CHECKS[check?.check];
    if (!kind) fail(file, `checks[${i}]: "${check?.check}" is not a check (${Object.keys(CHECKS).join(', ')})`);
    if (check.tile !== undefined && check.tile !== 'new' && !(check.tile in tiles)) fail(file, `checks[${i}]: tile "${check.tile}" is neither one of the task's tiles nor "new"`);
    const problem = kind.problem?.(check);
    if (problem) fail(file, `checks[${i}] (${check.check}): ${problem}`);
    if (check.after > sent.length) fail(file, `checks[${i}] (${check.check}): the task has no message ${check.after}`);
  }
  for (const text of sent) {
    for (const word of text.matchAll(VAR)) if (!(word[1] in vars)) fail(file, `the message names {${word[1]}}, which is not in vars`);
  }
  if (task.look !== undefined) {
    if (task.job !== 'builder') fail(file, 'look is for builder tasks');
    if (!Array.isArray(task.look)) fail(file, 'look is a list of steps');
    for (const [i, step] of task.look.entries()) {
      const problem = lookProblem(step);
      if (problem) fail(file, `look[${i}]: ${problem}`);
      if (step.tile !== undefined && step.tile !== 'new' && !(step.tile in tiles)) fail(file, `look[${i}]: tile "${step.tile}" is neither one of the task's tiles nor "new"`);
    }
  }
  return task;
}

/** A regular expression, once its {vars} are filled. */
const isPattern = (source) => {
  if (typeof source !== 'string' || source === '') return false;
  try {
    new RegExp(source.replace(VAR, 'x'), 'iu');
    return true;
  } catch {
    return false;
  }
};

const isPatterns = (value) => isPattern(value) || (Array.isArray(value) && value.length > 0 && value.every(isPattern));

/** The kinds of a step, each with the fields it has beside `tile` and `at`. */
const STEPS = { shows: [], hides: [], stays: [], reads: [], draws: [], stands: [], press: ['unless', 'until'], type: ['into', 'enter', 'slowly'], choose: [] };

/**
 * What is wrong with a step of `look`, or null. What a step finds: a pattern (a regular expression,
 * case ignored) of the tile's visible text, or an element by its role and name (`{ role, name }`,
 * the name a pattern; `role` one role or a list of roles; with `checked`, ticked or not; with `value`,
 * a field that holds what the pattern finds), or by its text (`{ text }`). Steps:
 *   shows   it is visible;                    hides   it is not;
 *   stays   the page loaded again, then shows;
 *   reads   each of these patterns is in a text that a person can read without swiping sideways;
 *   draws   a drawing of some size, and each of these patterns in the tile's text (not asked of a canvas);
 *   stands  what the pattern finds is there, and the same three seconds later;
 *   press   an element, pressed: not when the tile shows `unless`, and again until it shows `until`;
 *   type    `text` typed `into` an element, with `enter` then Enter, with `slowly` key by key behind what is there;
 *   choose  the choice this pattern names, whether it is a button, a tab, a radio button or an option.
 * A step is in the tile the task is about, or in the task's tile `tile` names, opened on a desktop;
 * `at` "phone" is the opened tile on a phone, `at` "board" the tile at rest on the board.
 */
export function lookProblem(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return 'a step is an object';
  const kinds = Object.keys(STEPS).filter((k) => k in step);
  if (kinds.length !== 1) return `a step is one of ${Object.keys(STEPS).join(', ')}`;
  const [kind] = kinds;
  const allowed = [kind, ...STEPS[kind], 'tile', 'at'];
  for (const key of Object.keys(step)) if (!allowed.includes(key)) return `"${key}" is not a field of a ${kind} step (${allowed.join(', ')})`;
  if (step.at !== undefined && !['phone', 'board'].includes(step.at)) return 'at is "phone" or "board"';
  if (kind === 'reads' || kind === 'draws') return isPatterns(step[kind]) ? null : `${kind} is a pattern, or a list of them`;
  if (kind === 'stands' || kind === 'choose') return isPattern(step[kind]) ? null : `${kind} is a pattern`;
  if (kind === 'type' && (typeof step.type !== 'string' || step.type === '')) return 'type is the text to type';
  for (const key of ['enter', 'slowly']) if (step[key] !== undefined && typeof step[key] !== 'boolean') return `${key} is true or false`;
  if (step.until !== undefined && !isPattern(step.until)) return 'until is a pattern';
  const patterns = ['shows', 'hides', 'stays'];
  if (step.unless !== undefined) {
    const problem = targetProblem(step.unless, 'unless', true);
    if (problem) return problem;
  }
  return kind === 'type' ? targetProblem(step.into, 'into', false) : targetProblem(step[kind], kind, patterns.includes(kind));
}

/** What is wrong with what a step finds; `isLooked`: it is only looked at, so it may be a pattern, and its state counts. */
function targetProblem(target, what, isLooked) {
  if (typeof target === 'string') return isLooked && isPattern(target) ? null : `${what} is ${isLooked ? 'a pattern, ' : ''}{ role, name } or { text }`;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return `${what} is a pattern, { role, name } or { text }`;
  for (const key of Object.keys(target)) if (!['role', 'name', 'text', 'checked', 'value'].includes(key)) return `"${key}" is not a field of what a step finds (role, name, text, checked, value)`;
  if ('text' in target) return typeof target.text === 'string' && target.text !== '' && Object.keys(target).length === 1 ? null : 'text is a text of its own, without role, name or checked';
  const roles = Array.isArray(target.role) ? target.role : [target.role];
  if (roles.length === 0 || !roles.every((r) => ROLES.includes(r))) return `role is one of ${ROLES.join(', ')}, or a list of them`;
  if (target.name !== undefined && !isPattern(target.name)) return 'name is a pattern';
  if (target.checked !== undefined && (typeof target.checked !== 'boolean' || !isLooked)) return 'checked is true or false, in shows and stays';
  if (target.value !== undefined && !(isLooked && isPattern(target.value))) return 'value is a pattern, in shows and stays';
  return null;
}

/** Every task of a folder, by id. */
export function loadTasks(dir) {
  const tasks = [];
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const file = path.join(dir, name);
    let task;
    try {
      task = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      fail(file, `not JSON: ${error.message}`);
    }
    tasks.push(checkTask(task, file));
  }
  return tasks;
}

/** A date "YYYY-MM-DD" in words, as a person writes it in that language. */
function longDate(date, lang = 'en') {
  return new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * The task as it is run on `today` ("YYYY-MM-DD", in the account's time zone): its vars made dates,
 * and every "{name}" and date token in its message, tiles' data and checks replaced.
 */
/** The ISO calendar week and the day of the year of `today` ("YYYY-MM-DD"). */
export function dayNumbers(today) {
  const day = new Date(`${today}T00:00:00Z`);
  const dayOfYear = Math.round((day - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  // The week's Thursday decides the year the week belongs to.
  const thursday = new Date(day);
  thursday.setUTCDate(day.getUTCDate() + 3 - ((day.getUTCDay() + 6) % 7));
  const week = Math.floor((thursday - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86_400_000 / 7) + 1;
  return { week, dayOfYear };
}

export function resolveTask(task, today) {
  const numbers = dayNumbers(today);
  const raw = task.vars ?? {};
  const dated = Object.fromEntries(Object.entries(raw).filter(([, token]) => !NUMBER_VARS.includes(token)));
  const vars = {
    ...resolveDates(dated, today),
    ...Object.fromEntries(Object.entries(raw).filter(([, token]) => NUMBER_VARS.includes(token)).map(([name, token]) => [name, String(token === '@week-number' ? numbers.week : numbers.dayOfYear)])),
  };
  const lang = task.lang ?? 'en';
  const written = {
    long: (date) => longDate(date, lang),
    day: (date) => date.slice(5),
    month: (date) => new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`)).slice(0, 3),
  };
  const fill = (value) => {
    if (typeof value === 'string') {
      return value.replace(VAR, (whole, name, form) => (name in vars ? (form && /^\d{4}-/.test(vars[name]) ? written[form](vars[name]) : vars[name]) : whole));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  const tiles = Object.fromEntries(Object.entries(task.tiles ?? {}).map(([key, tile]) => [key, { ...tile, data: resolveDates(fill(tile.data ?? null), today) }]));
  const messages = (task.messages ?? [task.message]).map(fill);
  return { ...task, level: task.level, lang, vars, today, message: messages[0], messages, tiles, checks: fill(task.checks), look: fill(task.look ?? []) };
}
