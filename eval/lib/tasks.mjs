// The tasks: one JSON file each in eval/tasks/. A task names its job, the tiles that must be on the
// board before (gallery starters with data of the task's own), its message, its checks and its time
// limit. Dates are written relative to the day of the run, so that a task means the same on every
// day: "vars" are date tokens as the gallery's examples have them ("@today+100d", "@week+1w-34y";
// gallery/render.mjs), and "{name}" in the message, in a tile's data and in a check becomes the
// date "YYYY-MM-DD", "{name:long}" the date in words in the task's language.

import fs from 'node:fs';
import path from 'node:path';
import { resolveDates } from '../../gallery/render.mjs';
import { CHECKS } from './checks.mjs';

export const JOBS = ['builder', 'assistant'];
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const TILE_KEY = /^[a-z][a-z0-9-]{0,39}$/;
const STARTER = /^[a-z0-9][a-z0-9-]{0,39}$/;

function fail(file, message) {
  throw new Error(`${path.basename(file)}: ${message}`);
}

/** Checks one task as read from its file; returns it, or throws with the file's name and what is wrong. */
export function checkTask(task, file = 'task.json') {
  if (!task || typeof task !== 'object' || Array.isArray(task)) fail(file, 'a task is a JSON object');
  const known = ['id', 'job', 'lang', 'about', 'limitSeconds', 'vars', 'tiles', 'message', 'checks'];
  for (const key of Object.keys(task)) if (!known.includes(key)) fail(file, `"${key}" is not a field of a task (${known.join(', ')})`);
  if (typeof task.id !== 'string' || !ID.test(task.id)) fail(file, 'id is lowercase letters, digits and "-"');
  if (path.basename(file) !== 'task.json' && path.basename(file, '.json') !== task.id) fail(file, `the file is named after its id: ${task.id}.json`);
  if (!JOBS.includes(task.job)) fail(file, `job is ${JOBS.join(' or ')}`);
  if (task.lang !== undefined && !['en', 'de'].includes(task.lang)) fail(file, 'lang is "en" or "de"');
  if (!Number.isInteger(task.limitSeconds) || task.limitSeconds < 10 || task.limitSeconds > 3600) fail(file, 'limitSeconds is a whole number from 10 to 3600');
  if (typeof task.message !== 'string' || !task.message.trim()) fail(file, 'message is the text sent to the agent');
  const vars = task.vars ?? {};
  for (const [name, token] of Object.entries(vars)) {
    if (!TILE_KEY.test(name) || typeof token !== 'string' || !token.startsWith('@')) fail(file, `vars.${name} is a date token such as "@today+3d"`);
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
  for (const word of task.message.matchAll(/\{([a-z][a-z0-9-]*)(?::long)?\}/g)) if (!(word[1] in vars)) fail(file, `the message names {${word[1]}}, which is not in vars`);
  return task;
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
export function longDate(date, lang = 'en') {
  return new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * The task as it is run on `today` ("YYYY-MM-DD", in the account's time zone): its vars made dates,
 * and every "{name}" and date token in its message, tiles' data and checks replaced.
 */
export function resolveTask(task, today) {
  const vars = resolveDates(task.vars ?? {}, { today });
  const lang = task.lang ?? 'en';
  const fill = (value) => {
    if (typeof value === 'string') {
      return value.replace(/\{([a-z][a-z0-9-]*)(:long)?\}/g, (whole, name, long) => (name in vars ? (long ? longDate(vars[name], lang) : vars[name]) : whole));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  const tiles = Object.fromEntries(Object.entries(task.tiles ?? {}).map(([key, tile]) => [key, { ...tile, data: resolveDates(fill(tile.data ?? null), { today }) }]));
  return { ...task, lang, vars, today, message: fill(task.message), tiles, checks: fill(task.checks) };
}
