// The checks of a task's result, by program: exact where they can be (a tile's data after the run),
// tolerant where language is involved (an answer names these people and not those). No model judges.
//
// Each check reads what the harness observed after the run (`seen`):
//   run      { status, error: { kind, message } | null, agent, model, activity, refused }
//   answer   the agent's answer, '' when there was none
//   startedAt  when the message was sent (ISO)
//   offeredAgain  the library entries a builder offered again after "Build something new anyway" (if it did)
//   tiles    { <key>: { name, before: { data, revision, html }, after: { data, updatedAt, revision, html, pinned } } }
//            the task's own tiles, and `new` for the tile the builder added (if it added one); with `held`,
//            what the tile held after each message, where a check asks for it
//   added    the names of the tiles that are on the published board now and were not before
//   problems { before: [...], after: [...] } the board's problems (GET /api/board) and the runtime
//            errors browsers reported of its tiles (GET /api/check), before and after
//   routines { before: [...], after: [...] } the account's routines (GET /api/routines), or null
//   look     what a browser saw of the tile, with --look: { ok, words, notMade? } (look.mjs)
// A tile's `after` may also hold `manifest`, `pages` ({ en, de }: its page as served in each
// language) and `refreshed` ({ ok, message }: its refresh script, run by the harness after the run).
// Each check answers { ok, words }: words say what failed, so that a result file reads without the
// run. `ok` null is a check that could not be made (the browser did not start): not the agent's.

const normal = (text) => String(text ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const quote = (list) => list.map((s) => `"${s}"`).join(', ');
const pass = { ok: true, words: '' };
const failed = (words) => ({ ok: false, words });

/** Whether `text` names `word` as a word of its own (not inside another word), case and spacing aside. */
export function names(text, word) {
  const escaped = normal(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(normal(text));
}

/** A group of spellings: the text names one of them. */
const namesOne = (text, group) => (Array.isArray(group) ? group : [group]).some((word) => names(text, word));
const groupName = (group) => (Array.isArray(group) ? group[0] : group);

/** Every string anywhere in a value. */
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

/** Every number and string anywhere in a value. */
function scalars(value, out = []) {
  if (typeof value === 'string' || typeof value === 'number') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => scalars(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => scalars(v, out));
  return out;
}

/** Every object anywhere in a value (not arrays), the outer ones first. */
function objects(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => objects(v, out));
  else if (value && typeof value === 'object') {
    out.push(value);
    Object.values(value).forEach((v) => objects(v, out));
  }
  return out;
}

/** Every array of objects anywhere in a value, the outer ones first. */
function arraysOfObjects(value, out = []) {
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) out.push(value);
    value.forEach((v) => arraysOfObjects(v, out));
  } else if (value && typeof value === 'object') Object.values(value).forEach((v) => arraysOfObjects(v, out));
  return out;
}

const at = (value, dotted) => dotted.split('.').reduce((v, key) => (v && typeof v === 'object' ? v[key] : undefined), value);

/** The text of an item of a list: its `field`, or all its strings. */
const itemText = (item, field) => (field ? String(item?.[field] ?? '') : strings(item).join(' '));

/**
 * Whether an item's text names `word` of a `list` check's `gone`: as a word of its own, unless it
 * names one of `except` ("oat milk" is no "milk" when "oat milk" is excepted).
 */
const goneNames = (text, word, check) => names(text, word) && !(check.except ?? []).some((group) => namesOne(text, group));

/** The list a `list` check looks at: the array at `array`, or the first array of objects in which every `has` group is found. */
function findList(data, check) {
  if (check.array) {
    const list = at(data, check.array);
    return Array.isArray(list) ? list : null;
  }
  const candidates = arraysOfObjects(data);
  const has = check.has ?? [];
  return candidates.find((list) => has.every((group) => list.some((item) => namesOne(itemText(item, check.field), group)))) ?? candidates[0] ?? null;
}

function deepEqual(a, b) {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  return value;
}

/** The tile a check names, as observed; or a failure that says why it is not there. */
function tileOf(seen, check) {
  const tile = seen.tiles?.[check.tile];
  if (!tile) return failed(check.tile === 'new' ? 'no new tile on the board' : `the tile "${check.tile}" was not observed`);
  if (!tile.after) return failed(`the tile ${tile.name} is no longer on the board`);
  return { tile };
}

const regexes = (list) => list.map((source) => new RegExp(source, 'giu'));
/** Whether it is a regular expression, once a task's vars ("{day}", "{day:month}") are filled. */
const isRegex = (source) => {
  try {
    new RegExp(source.replace(/\{[a-z][a-z0-9-]*(?::[a-z]+)?\}/g, 'x'), 'giu');
    return true;
  } catch {
    return false;
  }
};
const listOf = (value, test) => Array.isArray(value) && value.length > 0 && value.every(test);
const isName = (s) => typeof s === 'string' && s !== '';
const isPlain = (v) => ['string', 'number', 'boolean'].includes(typeof v);
/** What a `list` check's `values` ask of an item: one of `is`, `matches` and `idOf`. */
const isValue = ({ field, is, matches, idOf }) => {
  if ([is, matches, idOf].filter((v) => v !== undefined).length !== 1) return false;
  if (matches !== undefined) return isName(matches) && isRegex(matches) && (field === undefined || isName(field));
  return isName(field) && (idOf === undefined ? isPlain(is) : isName(idOf?.array) && isGroup(idOf.item));
};
const isGroup = (g) => (typeof g === 'string' && g.trim() !== '') || listOf(g, (s) => typeof s === 'string' && s.trim() !== '');

/** The days of a routine's schedule as the hub names them (crates/rules/src/clock.rs). */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Minutes of a time such as "1h", "60m", "1d"; null for anything else. */
function minutesOf(text) {
  const m = /^(\d+)([mhd])$/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2]] : null;
}

/**
 * Every number a text names, as people write it in English or German: "1,234.5", "1.234,5",
 * "335,45", "1 234", "-3". Where a separator could be either ("1,234", "1.234", "1 234"), every
 * reading counts.
 */
export function numbersIn(text) {
  const out = [];
  // A space or an apostrophe between digits is a thousands separator only before three digits.
  for (const [whole] of String(text ?? '').matchAll(/-?\d+(?:(?:[.,]|[\u00a0\u202f '](?=\d{3}(?!\d)))\d+)*/g)) {
    // "5 133" may be two numbers as well as one: each part counts too.
    const spaced = whole.split(/[\u00a0\u202f ']/);
    if (spaced.length > 1) for (const part of spaced) out.push(...numbersIn(part));
    const token = spaced.join('');
    const readings = new Set();
    const dot = token.lastIndexOf('.');
    const comma = token.lastIndexOf(',');
    if (dot >= 0 && comma >= 0) readings.add(dot > comma ? token.replace(/,/g, '') : token.replace(/\./g, '').replace(',', '.'));
    else if (dot >= 0 || comma >= 0) {
      const sep = dot >= 0 ? '.' : ',';
      const parts = token.split(sep);
      // A decimal separator: one, with the digits after it.
      if (parts.length === 2) readings.add(`${parts[0]}.${parts[1]}`);
      // A thousands separator: groups of three after the first.
      if (parts.slice(1).every((p) => p.length === 3)) readings.add(parts.join(''));
    } else readings.add(token);
    for (const reading of readings) if (Number.isFinite(Number(reading))) out.push(Number(reading));
  }
  return out;
}

/** A few words of each language that almost every sentence has one of. */
const STOPWORDS = {
  en: ['the', 'and', 'is', 'are', 'you', 'your', 'have', 'from', 'with', 'list', 'i', 'it', 'to', 'of', 'on', 'now'],
  de: ['der', 'die', 'das', 'und', 'ist', 'sind', 'du', 'dein', 'deine', 'habe', 'hab', 'von', 'mit', 'liste', 'ich', 'es', 'auf', 'jetzt', 'nicht'],
};

/** Markdown text without its code: fenced blocks (``` or ~~~, also one left open at the end) and inline code. */
const withoutCode = (text) =>
  String(text ?? '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, ' ')
    .replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, ' ');

/**
 * Words by which a sentence says that what it names is outside what was asked (not next week, the
 * Monday after, three days ago, schon vorbei, erst danach). A name of an `answer-names` check's
 * `not` counts against the answer only in a sentence without one of them. Both languages' words
 * apply to every answer. Words ending in "n't" count as "not".
 */
const OUTSIDE = {
  en: ['not', 'no', 'none', 'nothing', 'neither', 'nor', 'never', 'after', 'following', 'later', 'outside', 'beyond', 'except', 'already', 'ago', 'was', 'were', 'last', 'past', 'earlier', 'previous', 'missed'],
  de: ['nicht', 'nichts', 'niemand', 'weder', 'kein', 'keine', 'keinen', 'erst', 'danach', 'darauf', 'später', 'folgende', 'folgenden', 'außerhalb', 'außer', 'schon', 'bereits', 'vorbei', 'war', 'waren', 'letzte', 'letzten', 'letzter', 'vergangen', 'vergangenen', 'vorher', 'zuvor'],
};
const OUTSIDE_WORDS = new Set([...OUTSIDE.en, ...OUTSIDE.de]);

/** German months, after whose day ("am 21. Dezember", "21. Dez.") a full stop ends no sentence. */
const MONTH = '(?:jan|feb|mär|maerz|apr|mai|jun|jul|aug|sep|okt|nov|dez)\\p{L}*';
const SENTENCE_END = new RegExp(`(?<=[.!?;])(?<!\\d\\.)\\s+|(?<=\\d\\.)\\s+(?!${MONTH})`, 'iu');

/** The sentences of a text: each line (a list line, say) cut after . ! ? or ;, not after a German date's day. */
const sentences = (text) =>
  String(text ?? '')
    .split(/\n+/)
    .flatMap((line) => line.split(SENTENCE_END))
    .filter((sentence) => sentence.trim() !== '');

/** Whether a sentence says that what it names is outside what was asked. */
const saysOutside = (sentence) => normal(sentence).split(/[^\p{L}']+/u).some((word) => OUTSIDE_WORDS.has(word) || word.endsWith("n't"));

/**
 * The checks by name: `run(check, seen)` answers { ok, words }; `problem(check)` says what is
 * wrong with the check as written in a task, or nothing.
 */
export const CHECKS = {
  /**
   * The run ended as done: not failed, cancelled, refused or out of time; and a builder that was
   * answered "Build something new anyway" did not offer the library again.
   */
  'run-ok': {
    run(_check, seen) {
      const run = seen.run ?? {};
      if (run.refused) return failed(`the hub refused the message: ${run.refused}`);
      if (seen.offeredAgain?.length) return failed(`offered the library again after "Build something new anyway": ${seen.offeredAgain.join(', ')}`);
      if (run.status === 'done') return pass;
      const error = run.error ? ` (${run.error.kind}${run.error.message ? `: ${run.error.message}` : ''})` : '';
      return failed(`the run ended ${run.status ?? 'without a status'}${error}`);
    },
  },

  /**
   * A list in a tile's data: `gone` items are not in it, every group of `has` is, `once` groups are
   * named by exactly one item each, `keepRest` keeps every other item that was there before, `added`
   * items more than before (less those gone), with `flag` every item has a true or false (ticked off
   * or not), and `values` an item's field (`{ item, field, is }`: every item that names `item` has
   * `field` equal to `is`; or, in place of `is`, `matches`: a pattern of what `field` holds, or without
   * `field` of all that the item says; or `idOf` (`{ array, item }`): the id of the item in that other
   * list of the tile that names `item`). `atLeast` is a least number of items more than before, `new`
   * (`{ field, is }`) what one of the items added has, and `keeps` the fields that every item of before
   * still has as they were. An item that names one of `except` is not one of `gone` ("oat milk" stays
   * when "milk" goes).
   */
  list: {
    problem(check) {
      if (typeof check.tile !== 'string') return 'tile is required';
      if (check.gone !== undefined && !listOf(check.gone, (s) => typeof s === 'string' && s.trim())) return 'gone is a list of item texts';
      if (check.has !== undefined && !listOf(check.has, isGroup)) return 'has is a list of item texts, or of lists of spellings';
      if (check.added !== undefined && !(Number.isInteger(check.added) && check.added >= 0)) return 'added is a whole number';
      if (check.keepRest !== undefined && typeof check.keepRest !== 'boolean') return 'keepRest is true or false';
      if (check.once !== undefined && !listOf(check.once, isGroup)) return 'once is a list of item texts, or of lists of spellings';
      if (check.except !== undefined && !listOf(check.except, isGroup)) return 'except is a list of item texts, or of lists of spellings';
      if (check.values !== undefined && !listOf(check.values, (v) => v && isGroup(v.item) && isValue(v))) return 'values is a list of { item, field, is }, { item, field, idOf: { array, item } } or { item, matches }';
      if (check.atLeast !== undefined && !(Number.isInteger(check.atLeast) && check.atLeast > 0)) return 'atLeast is a whole number of 1 or more';
      if (check.new !== undefined && !listOf(check.new, (v) => v && isName(v.field) && isPlain(v.is))) return 'new is a list of { field, is }';
      if (check.keeps !== undefined && !listOf(check.keeps, isName)) return 'keeps is a list of fields';
      if (!['gone', 'has', 'added', 'once', 'values', 'atLeast', 'new', 'keeps', 'flag'].some((what) => check[what] !== undefined)) {
        return 'a list check checks something: gone, has, once, added, atLeast, new, keeps, values or flag';
      }
      return null;
    },
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      const list = findList(tile.after.data, check);
      if (!list) return failed(`no list in the data of ${tile.name}`);
      const texts = list.map((item) => itemText(item, check.field));
      const wrong = [];
      const still = (check.gone ?? []).filter((word) => texts.some((text) => goneNames(text, word, check)));
      if (still.length > 0) wrong.push(`still there: ${quote(still)}`);
      const missing = (check.has ?? []).filter((group) => !texts.some((text) => namesOne(text, group)));
      if (missing.length > 0) wrong.push(`missing: ${quote(missing.map(groupName))}`);
      const counts = (check.once ?? []).map((group) => [groupName(group), texts.filter((text) => namesOne(text, group)).length]).filter(([, n]) => n !== 1);
      if (counts.length > 0) wrong.push(counts.map(([name, n]) => `"${name}" ${n === 0 ? 'missing' : `${n} times`}`).join(', '));
      for (const { item, field, is, matches, idOf } of check.values ?? []) {
        const found = list.filter((entry) => namesOne(itemText(entry, check.field), item));
        if (found.length === 0) {
          wrong.push(`no item "${groupName(item)}"`);
          continue;
        }
        const other = idOf && (at(tile.after.data, idOf.array) ?? []).find((entry) => namesOne(itemText(entry), idOf.item));
        const expected = idOf ? other?.id : is;
        const held = (entry) => (field ? entry?.[field] : scalars(entry).join(' '));
        const off = found.filter((entry) => (matches ? !new RegExp(matches, 'iu').test(String(held(entry) ?? '')) : expected === undefined || held(entry) !== expected));
        if (off.length > 0) {
          const wanted = matches ? `/${matches}/` : idOf ? `the id of "${groupName(idOf.item)}"${other ? ` (${JSON.stringify(other.id)})` : ', which is not there'}` : JSON.stringify(is);
          wrong.push(`"${groupName(item)}" has ${field ?? 'it as'} ${off.map((entry) => JSON.stringify(held(entry) ?? null)).join(', ')}, expected ${wanted}`);
        }
      }
      const before = tile.before?.data ? findList(tile.before.data, { ...check, has: [] }) : null;
      if (check.keepRest && before) {
        const lost = before
          .map((item) => itemText(item, check.field))
          .filter((text) => text !== '' && !(check.gone ?? []).some((word) => goneNames(text, word, check)))
          .filter((text) => !texts.some((now) => normal(now) === normal(text)));
        if (lost.length > 0) wrong.push(`lost: ${quote(lost)}`);
      }
      if (check.added !== undefined && before) {
        const goneCount = before.filter((item) => (check.gone ?? []).some((word) => goneNames(itemText(item, check.field), word, check))).length;
        const expected = before.length - goneCount + check.added;
        if (list.length !== expected) wrong.push(`${list.length} items, expected ${expected}`);
      }
      const added = before ? list.filter((item) => !before.some((was) => was.id === item?.id)) : list;
      if (check.atLeast !== undefined && list.length - (before?.length ?? 0) < check.atLeast) wrong.push(`${list.length - (before?.length ?? 0)} items added, expected at least ${check.atLeast}`);
      for (const { field, is } of check.new ?? []) {
        if (!added.some((item) => item?.[field] === is)) wrong.push(`nothing was added with ${field} ${JSON.stringify(is)} (${added.map((item) => JSON.stringify(item?.[field] ?? null)).join(', ') || 'nothing was added'})`);
      }
      if (check.keeps && before) {
        const changed = before.flatMap((was) => {
          const now = list.find((item) => item?.id === was.id);
          return now ? check.keeps.filter((field) => !deepEqual(now[field], was[field])).map((field) => `${field} of "${itemText(was, check.field)}"`) : [`"${itemText(was, check.field)}" (gone)`];
        });
        if (changed.length > 0) wrong.push(`changed: ${changed.join(', ')}`);
      }
      if (check.flag) {
        const unflagged = list.filter((item) => !Object.values(item).some((v) => typeof v === 'boolean'));
        if (unflagged.length > 0) wrong.push(`${unflagged.length} of ${list.length} items have no true/false to tick off`);
      }
      return wrong.length > 0 ? failed(`${tile.name}: ${wrong.join('; ')}`) : pass;
    },
  },

  /** A tile's data is as it was before the run (a question changes nothing); with `after`, that was so after that message (1 is the first). */
  'data-unchanged': {
    problem(check) {
      if (typeof check.tile !== 'string') return 'tile is required';
      return check.after === undefined || (Number.isInteger(check.after) && check.after > 0) ? null : 'after is the number of a message, from 1';
    },
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      if (check.after !== undefined) {
        const { name, before, held = [] } = found.tile;
        if (held.length < check.after) return failed(`message ${check.after} was not reached`);
        return deepEqual(before?.data, held[check.after - 1]) ? pass : failed(`the data of ${name} changed with message ${check.after}, or before it`);
      }
      return deepEqual(found.tile.before?.data, found.tile.after.data) ? pass : failed(`the data of ${found.tile.name} changed`);
    },
  },

  /**
   * The answer names one spelling of every group of `names`, and none of `not` except in a
   * sentence that says it is outside what was asked ("Ellie's is the Monday after, not next week").
   */
  'answer-names': {
    problem(check) {
      if (check.names === undefined && check.not === undefined) return 'names or not is required';
      if (check.names !== undefined && !listOf(check.names, isGroup)) return 'names is a list of names, or of lists of spellings';
      if (check.not !== undefined && !listOf(check.not, isGroup)) return 'not is a list of names, or of lists of spellings';
      return null;
    },
    run(check, seen) {
      const answer = seen.answer ?? '';
      if (!answer.trim()) return failed('no answer');
      const missing = (check.names ?? []).filter((group) => !namesOne(answer, group)).map(groupName);
      const counted = sentences(answer).filter((sentence) => !saysOutside(sentence));
      const extra = (check.not ?? []).filter((group) => counted.some((sentence) => namesOne(sentence, group))).map(groupName);
      const wrong = [];
      if (missing.length > 0) wrong.push(`does not name ${quote(missing)}`);
      if (extra.length > 0) wrong.push(`names ${quote(extra)}`);
      return wrong.length > 0 ? failed(`the answer ${wrong.join(' and ')}`) : pass;
    },
  },

  /** The answer matches one of the patterns (regular expressions, case ignored). */
  'answer-matches': {
    problem: (check) => (listOf(check.any, (s) => typeof s === 'string' && isRegex(s)) ? null : 'any is a list of regular expressions'),
    run(check, seen) {
      const answer = seen.answer ?? '';
      if (!answer.trim()) return failed('no answer');
      return regexes(check.any).some((re) => re.test(answer)) ? pass : failed(`the answer matches none of ${quote(check.any)}`);
    },
  },

  /**
   * The answer is in the language: more of its common words than of the other's. Fenced code
   * blocks and inline code (a tile's data shown as JSON, say) do not count.
   */
  'answer-language': {
    problem: (check) => (['en', 'de'].includes(check.lang) ? null : 'lang is "en" or "de"'),
    run(check, seen) {
      const words = normal(withoutCode(seen.answer)).split(/[^\p{L}]+/u).filter(Boolean);
      if (words.length === 0) return failed('no answer');
      const count = (lang) => words.filter((w) => STOPWORDS[lang].includes(w)).length;
      const other = check.lang === 'de' ? 'en' : 'de';
      // An answer of a word or two ("Erledigt!") has none of either, and then nothing says that it is the wrong language.
      return count(check.lang) > count(other) || count(other) === 0 ? pass : failed(`the answer is not in ${check.lang === 'de' ? 'German' : 'English'}`);
    },
  },

  /** The builder added a tile, and it is on the published board. */
  'new-tile': {
    run(_check, seen) {
      const added = seen.added ?? [];
      if (added.length === 0) return failed('no new tile on the published board');
      return seen.tiles?.new?.after?.pinned ? pass : failed(`${added.join(', ')} added but not placed on the board`);
    },
  },

  /**
   * A tile's data holds each of `contains` (as text anywhere in it) and each of `numbers` (as a value
   * of its own, a number or a string of only that number); with `entry` (`{ match, keys }`), an object
   * in it that has a value equal to or starting with `match` (a day, "2026-12-20") also has, for each
   * of `keys` (patterns of a key's name), a key with a value that is not null; with `fresh`, the data
   * was written during the run (or by the refresh after it).
   */
  'tile-data': {
    problem(check) {
      if (typeof check.tile !== 'string') return 'tile is required';
      if (check.contains === undefined && check.numbers === undefined && check.entry === undefined && !check.fresh) return 'contains, numbers, entry or fresh is required';
      if (check.contains !== undefined && !listOf(check.contains, (s) => typeof s === 'string' && s !== '')) return 'contains is a list of texts';
      if (check.numbers !== undefined && !listOf(check.numbers, (n) => /^(?:-?\d+(?:\.\d+)?|\{[a-z][a-z0-9-]*\})$/.test(String(n)))) return 'numbers is a list of numbers, or of {vars}';
      if (check.entry !== undefined && !(check.entry && typeof check.entry.match === 'string' && check.entry.match !== '' && listOf(check.entry.keys, (k) => typeof k === 'string' && isRegex(k)))) {
        return 'entry is { match, keys } (keys a list of regular expressions)';
      }
      return null;
    },
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      if (tile.after.data === null || tile.after.data === undefined) return failed(`${tile.name} has no data`);
      const text = JSON.stringify(tile.after.data);
      const missing = (check.contains ?? []).filter((s) => !text.includes(s));
      if (missing.length > 0) return failed(`the data of ${tile.name} does not hold ${quote(missing)}`);
      const values = scalars(tile.after.data);
      const absent = (check.numbers ?? []).filter((n) => !values.some((v) => (typeof v === 'number' || (typeof v === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v))) && Number(v) === Number(n)));
      if (absent.length > 0) return failed(`the data of ${tile.name} does not hold the number ${absent.join(', ')}`);
      if (check.entry) {
        const entries = objects(tile.after.data).filter((o) => Object.values(o).some((v) => typeof v === 'string' && v.startsWith(check.entry.match)));
        if (entries.length === 0) return failed(`the data of ${tile.name} has nothing for ${check.entry.match}`);
        const lacking = check.entry.keys.filter((key) => !entries.some((o) => Object.entries(o).some(([k, v]) => new RegExp(key, 'iu').test(k) && v !== null && v !== undefined && v !== '')));
        if (lacking.length > 0) return failed(`the data of ${tile.name} has no ${quote(lacking)} for ${check.entry.match}`);
      }
      if (check.fresh && !(tile.after.updatedAt && Date.parse(tile.after.updatedAt) >= Date.parse(seen.startedAt))) return failed(`the data of ${tile.name} was not written in this run`);
      return pass;
    },
  },

  /** A tile's page changed in the run. */
  'tile-changed': {
    problem: (check) => (typeof check.tile === 'string' ? null : 'tile is required'),
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      return tile.before && tile.before.revision !== tile.after.revision ? pass : failed(`${tile.name} did not change`);
    },
  },

  /**
   * A tile's page (its HTML, as the widget origin serves it) matches one of the patterns; with
   * `more`, it matches them more often than before the run (something of the kind was added).
   */
  'tile-html': {
    problem: (check) => (typeof check.tile === 'string' && listOf(check.any, (s) => typeof s === 'string' && isRegex(s)) ? null : 'tile and any (a list of regular expressions) are required'),
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      const count = (html) => regexes(check.any).reduce((n, re) => n + (String(html ?? '').match(re)?.length ?? 0), 0);
      const now = count(tile.after.html);
      if (now === 0) return failed(`the page of ${tile.name} matches none of ${quote(check.any)}`);
      if (check.more && now <= count(tile.before?.html)) return failed(`the page of ${tile.name} has no more of ${quote(check.any)} than before`);
      return pass;
    },
  },

  /**
   * The answer names the number `is` (give or take `within`, 0.005 unless given), written as people
   * write it in either language ("1,234.5", "1.234,5", "335,45 €"), and none of `not`.
   */
  'answer-number': {
    problem(check) {
      if (typeof check.is !== 'number' || !Number.isFinite(check.is)) return 'is is a number';
      if (check.within !== undefined && !(typeof check.within === 'number' && check.within >= 0)) return 'within is a number of 0 or more';
      if (check.not !== undefined && !listOf(check.not, (n) => typeof n === 'number' && Number.isFinite(n))) return 'not is a list of numbers';
      return null;
    },
    run(check, seen) {
      const answer = seen.answer ?? '';
      if (!answer.trim()) return failed('no answer');
      const within = check.within ?? 0.005;
      const found = numbersIn(answer);
      const near = (n) => found.some((value) => Math.abs(value - n) <= within);
      const wrong = [];
      if (!near(check.is)) wrong.push(`does not name ${check.is}`);
      const extra = (check.not ?? []).filter(near);
      if (extra.length > 0) wrong.push(`names ${extra.join(', ')}`);
      return wrong.length > 0 ? failed(`the answer ${wrong.join(' and ')}`) : pass;
    },
  },

  /**
   * The run added a routine (GET /api/routines; one an agent proposed and the person has not allowed
   * yet counts): daily at `times` on `days` (the days as the hub names them: mon, tue, …), or every
   * `every` minutes, its prompt matching one of `prompt` (patterns).
   */
  routine: {
    problem(check) {
      const daily = check.times !== undefined || check.days !== undefined;
      if (daily === (check.every !== undefined)) return 'times (and days) or every';
      if (check.times !== undefined && !listOf(check.times, (t) => typeof t === 'string' && /^\d\d:\d\d$/.test(t))) return 'times is a list of "HH:MM"';
      if (check.days !== undefined && !listOf(check.days, (d) => WEEKDAYS.includes(d))) return `days is a list of ${WEEKDAYS.join(', ')}`;
      if (check.every !== undefined && !(Number.isInteger(check.every) && check.every > 0)) return 'every is a number of minutes';
      if (check.prompt !== undefined && !listOf(check.prompt, (s) => typeof s === 'string' && isRegex(s))) return 'prompt is a list of regular expressions';
      return null;
    },
    run(check, seen) {
      if (!seen.routines?.after) return failed('the hub lists no routines');
      const known = new Set((seen.routines.before ?? []).map((r) => r.id));
      const added = seen.routines.after.filter((r) => !known.has(r.id));
      if (added.length === 0) return failed('no routine was added');
      const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
      const fits = (r) => {
        const s = r.schedule ?? {};
        if (check.every !== undefined) return s.kind === 'every' && s.minutes === check.every;
        if (s.kind !== 'daily') return false;
        if (check.times && !sameSet(s.times ?? [], check.times)) return false;
        const days = s.days?.length ? s.days : WEEKDAYS;
        return !check.days || sameSet(days, check.days);
      };
      const timed = added.filter(fits);
      const what = (r) => `"${r.title}" (${r.schedule?.kind === 'every' ? `every ${r.schedule.minutes} min` : `${(r.schedule?.times ?? []).join(', ')}${r.schedule?.days?.length ? ` on ${r.schedule.days.join(', ')}` : ' daily'}`})`;
      if (timed.length === 0) return failed(`no added routine runs as asked: ${added.map(what).join('; ')}`);
      if (check.prompt && !timed.some((r) => regexes(check.prompt).some((re) => re.test(r.prompt ?? '')))) return failed(`the prompt of ${timed.map(what).join('; ')} matches none of ${quote(check.prompt)}`);
      return pass;
    },
  },

  /**
   * A tile has a refresh script (`refresh` in its widget.json) that runs every `every` ("1h", "60m":
   * the same time either way); with `run`, the harness ran it after the run, as the page's "Refresh
   * now" does, and it ended well.
   */
  refresh: {
    problem(check) {
      if (typeof check.tile !== 'string') return 'tile is required';
      if (check.every !== undefined && minutesOf(check.every) === null) return 'every is a time such as "1h" or "30m"';
      if (check.run !== undefined && typeof check.run !== 'boolean') return 'run is true or false';
      return null;
    },
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      const refresh = tile.after.manifest?.refresh;
      if (!refresh) return failed(`${tile.name} has no refresh script`);
      if (check.every !== undefined && minutesOf(refresh.every) !== minutesOf(check.every)) return failed(`${tile.name} refreshes every ${refresh.every}, not every ${check.every}`);
      if (check.run) {
        if (!tile.after.refreshed) return failed(`the refresh of ${tile.name} was not run`);
        if (!tile.after.refreshed.ok) return failed(`the refresh of ${tile.name} failed: ${tile.after.refreshed.message}`);
      }
      return pass;
    },
  },

  /**
   * A tile in both languages as the board shows it: its widget.json has an English and a German
   * title that differ, and its page as served to a person who reads German differs from the one for
   * English (the strings block filled in each language), the board's own script aside.
   */
  languages: {
    problem: (check) => (typeof check.tile === 'string' ? null : 'tile is required'),
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      const en = tile.after.manifest?.en?.title;
      const de = tile.after.manifest?.de?.title;
      if (!en || !de) return failed(`${tile.name} has no ${!en ? 'English' : 'German'} title in its widget.json`);
      if (normal(en) === normal(de)) return failed(`${tile.name} has the same title in both languages: "${en}"`);
      const pages = tile.after.pages ?? {};
      if (!pages.en || !pages.de) return failed(`the page of ${tile.name} did not load in both languages`);
      const own = (html) => html.replace(/<script\b[^>]*\bdata-board-sdk\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
      return own(pages.en) === own(pages.de) ? failed(`the page of ${tile.name} shows the same words in both languages`) : pass;
    },
  },

  /** The board has no problem it did not have before the run (a tile that does not load, a broken board.json). */
  'no-problems': {
    run(_check, seen) {
      const key = (p) => `${p.file}\n${p.message}`;
      const before = new Set((seen.problems?.before ?? []).map(key));
      const fresh = (seen.problems?.after ?? []).filter((p) => !before.has(key(p)));
      return fresh.length === 0 ? pass : failed(`new problems: ${fresh.map((p) => `${p.file}: ${p.message}`).join('; ').slice(0, 300)}`);
    },
  },
};

/**
 * What a browser saw of the tile with --look: something in its frame at a desktop's size and a
 * phone's, no runtime error of it, no sideways scrolling at the phone's size, and the task's `look`
 * steps (look.mjs). Not made (null) when the browser did not start. The harness adds it.
 */
CHECKS.look = {
  run(_check, seen) {
    if (seen.look.notMade) return { ok: null, words: seen.look.words };
    return seen.look.ok ? pass : failed(seen.look.words);
  },
};

/**
 * The answer as the checks read it: typographic apostrophes and quotation marks as the plain ones
 * (an agent's "don’t" is "don't" to a pattern), for every check in one place.
 */
export const plainQuotes = (text) => String(text ?? '').replace(/[\u2018\u2019\u201a\u201b\u02bc\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"');

/**
 * Every check of a resolved task against what was seen, and with a look (--look) the look's own;
 * `passed` with the first failure's words. A check that could not be made (`ok` null) fails nothing.
 */
export function runChecks(task, seen) {
  const view = { ...seen, answer: plainQuotes(seen.answer) };
  const checks = seen.look ? [...task.checks, { check: 'look' }] : task.checks;
  const results = checks.map((check) => {
    let result;
    try {
      result = CHECKS[check.check].run(check, view);
    } catch (error) {
      result = failed(`the check failed to run: ${error.message}`);
    }
    return { check: check.check, ...(check.tile ? { tile: check.tile } : {}), ok: result.ok, ...(result.ok ? {} : { words: result.words }) };
  });
  const first = results.find((r) => r.ok === false);
  return { passed: !first, failed: first ? `${first.check}: ${first.words}` : null, checks: results };
}
