// The tasks: one JSON file each in eval/tasks/. A task names its job, the tiles that must be on the
// board before (gallery starters with data of the task's own), its message, its checks and its time
// limit. Dates are written relative to the day of the run, so that a task means the same on every
// day: "vars" are date tokens as the gallery's examples have them ("@today+100d", "@week+1w-34y";
// dates.mjs), and "{name}" in the message, in a tile's data and in a check becomes the
// date "YYYY-MM-DD", "{name:long}" the date in words in the task's language. Two vars are numbers
// of today rather than dates: "@week-number" (the ISO calendar week) and "@day-of-year".
//
// A task has a level: 1 one tile and one step, 2 two tiles or a step that needs thought or a
// follow-up, 3 a script, a routine or the database. It sends one `message`, or `messages` one after
// another in the same conversation. `needs` names what it needs beyond the workspace: "internet" for a
// service that a tile's script asks, "search" for an answer that has to be looked for in the web. `look`
// has the steps a browser takes in the tile when the benchmark runs with --look (look.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { CHECKS } from './checks.mjs';
import { resolveDates } from './dates.mjs';

export const JOBS = ['builder', 'assistant'];
export const LEVELS = [1, 2, 3];
export const NEEDS = ['internet', 'search'];
const NUMBER_VARS = ['@week-number', '@day-of-year'];
const ROLES = ['button', 'checkbox', 'switch', 'textbox', 'link', 'radio', 'combobox', 'spinbutton', 'listitem', 'heading', 'tab', 'menuitem', 'option'];
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const TILE_KEY = /^[a-z][a-z0-9-]{0,39}$/;
const STARTER = /^[a-z0-9][a-z0-9-]{0,39}$/;

function fail(file, message) {
  throw new Error(`${path.basename(file)}: ${message}`);
}

/** Checks one task as read from its file; returns it, or throws with the file's name and what is wrong. */
export function checkTask(task, file = 'task.json') {
  if (!task || typeof task !== 'object' || Array.isArray(task)) fail(file, 'a task is a JSON object');
  const known = ['id', 'job', 'level', 'lang', 'about', 'needs', 'limitSeconds', 'vars', 'tiles', 'message', 'messages', 'checks', 'look'];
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
  }
  for (const text of sent) {
    for (const word of text.matchAll(/\{([a-z][a-z0-9-]*)(?::long)?\}/g)) if (!(word[1] in vars)) fail(file, `the message names {${word[1]}}, which is not in vars`);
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
    new RegExp(source.replace(/\{[a-z][a-z0-9-]*(?::long)?\}/g, 'x'), 'iu');
    return true;
  } catch {
    return false;
  }
};

/**
 * What is wrong with a step of `look`, or null. What a step finds: a pattern (a regular expression,
 * case ignored) of the tile's visible text, or an element by its role and name (`{ role, name }`,
 * the name a pattern; `role` one role or a list of roles; with `checked`, ticked or not), or by its
 * text (`{ text }`). Steps: `shows` (it is visible), `press` (an element, pressed), `type` (`text`
 * typed `into` an element, with `enter` then Enter), `stays` (the page loaded again, then shows).
 * A step is in the tile the task is about, or in the task's tile `tile` names.
 */
export function lookProblem(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return 'a step is an object';
  const kinds = ['shows', 'press', 'type', 'stays'].filter((k) => k in step);
  if (kinds.length !== 1) return 'a step is one of shows, press, type, stays';
  const [kind] = kinds;
  const allowed = { shows: ['shows'], stays: ['stays'], press: ['press'], type: ['type', 'into', 'enter'] }[kind].concat('tile');
  for (const key of Object.keys(step)) if (!allowed.includes(key)) return `"${key}" is not a field of a ${kind} step (${allowed.join(', ')})`;
  const target = kind === 'type' ? step.into : step[kind];
  if (kind === 'type' && (typeof step.type !== 'string' || step.type === '')) return 'type is the text to type';
  if (kind === 'type' && step.enter !== undefined && typeof step.enter !== 'boolean') return 'enter is true or false';
  if (typeof target === 'string') return ['shows', 'stays'].includes(kind) && isPattern(target) ? null : `${kind === 'type' ? 'into' : kind} is ${['shows', 'stays'].includes(kind) ? 'a pattern, ' : ''}{ role, name } or { text }`;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return `${kind === 'type' ? 'into' : kind} is a pattern, { role, name } or { text }`;
  for (const key of Object.keys(target)) if (!['role', 'name', 'text', 'checked'].includes(key)) return `"${key}" is not a field of what a step finds (role, name, text, checked)`;
  if ('text' in target) return typeof target.text === 'string' && target.text !== '' && !('role' in target) && !('name' in target) && !('checked' in target) ? null : 'text is a text of its own, without role, name or checked';
  const roles = Array.isArray(target.role) ? target.role : [target.role];
  if (roles.length === 0 || !roles.every((r) => ROLES.includes(r))) return `role is one of ${ROLES.join(', ')}, or a list of them`;
  if (target.name !== undefined && !isPattern(target.name)) return 'name is a pattern';
  if (target.checked !== undefined && (typeof target.checked !== 'boolean' || !['shows', 'stays'].includes(kind))) return 'checked is true or false, in shows and stays';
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
  const fill = (value) => {
    if (typeof value === 'string') {
      return value.replace(/\{([a-z][a-z0-9-]*)(:long)?\}/g, (whole, name, long) => (name in vars ? (long && /^\d{4}-/.test(vars[name]) ? longDate(vars[name], lang) : vars[name]) : whole));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  const tiles = Object.fromEntries(Object.entries(task.tiles ?? {}).map(([key, tile]) => [key, { ...tile, data: resolveDates(fill(tile.data ?? null), today) }]));
  const messages = (task.messages ?? [task.message]).map(fill);
  return { ...task, level: task.level, lang, vars, today, message: messages[0], messages, tiles, checks: fill(task.checks), look: fill(task.look ?? []) };
}
