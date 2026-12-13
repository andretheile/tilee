// The checks of a task's result, by program: exact where they can be (a tile's data after the run),
// tolerant where language is involved (an answer names these people and not those). No model judges.
//
// Each check reads what the harness observed after the run (`seen`):
//   run      { status, error: { kind, message } | null, agent, model, activity, refused }
//   answer   the agent's answer, '' when there was none
//   startedAt  when the message was sent (ISO)
//   offeredAgain  the library entries a builder offered again after "Build something new anyway" (if it did)
//   tiles    { <key>: { name, before: { data, revision, html }, after: { data, updatedAt, revision, html, pinned } } }
//            the task's own tiles, and `new` for the tile the builder added (if it added one)
//   added    the names of the tiles that are on the published board now and were not before
//   problems { before: [...], after: [...] } the board's problems (GET /api/board), before and after
// and answers { ok, words }: words say what failed, so that a result file reads without the run.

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
const isRegex = (source) => {
  try {
    new RegExp(source, 'giu');
    return true;
  } catch {
    return false;
  }
};
const listOf = (value, test) => Array.isArray(value) && value.length > 0 && value.every(test);
const isGroup = (g) => (typeof g === 'string' && g.trim() !== '') || listOf(g, (s) => typeof s === 'string' && s.trim() !== '');

/** A few words of each language that almost every sentence has one of. */
const STOPWORDS = {
  en: ['the', 'and', 'is', 'are', 'you', 'your', 'have', 'from', 'with', 'list', 'i', 'it', 'to', 'of', 'on', 'now'],
  de: ['der', 'die', 'das', 'und', 'ist', 'sind', 'du', 'dein', 'deine', 'habe', 'hab', 'von', 'mit', 'liste', 'ich', 'es', 'auf', 'jetzt', 'nicht'],
};

/** Markdown text without its code: fenced blocks (``` or ~~~, also one left open at the end) and inline code. */
export const withoutCode = (text) =>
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
export const sentences = (text) =>
  String(text ?? '')
    .split(/\n+/)
    .flatMap((line) => line.split(SENTENCE_END))
    .filter((sentence) => sentence.trim() !== '');

/** Whether a sentence says that what it names is outside what was asked. */
export const saysOutside = (sentence) => normal(sentence).split(/[^\p{L}']+/u).some((word) => OUTSIDE_WORDS.has(word) || word.endsWith("n't"));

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
   * A list in a tile's data: `gone` items are not in it, every group of `has` is, `keepRest` keeps
   * every other item that was there before, `added` items more than before (less those gone), and
   * with `flag` every item has a true or false (ticked off or not).
   */
  list: {
    problem(check) {
      if (typeof check.tile !== 'string') return 'tile is required';
      if (check.gone !== undefined && !listOf(check.gone, (s) => typeof s === 'string' && s.trim())) return 'gone is a list of item texts';
      if (check.has !== undefined && !listOf(check.has, isGroup)) return 'has is a list of item texts, or of lists of spellings';
      if (check.added !== undefined && !(Number.isInteger(check.added) && check.added >= 0)) return 'added is a whole number';
      if (check.keepRest !== undefined && typeof check.keepRest !== 'boolean') return 'keepRest is true or false';
      if (check.gone === undefined && check.has === undefined && check.added === undefined && !check.flag) return 'a list check checks something: gone, has, added or flag';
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
      const still = (check.gone ?? []).filter((word) => texts.some((text) => names(text, word)));
      if (still.length > 0) wrong.push(`still there: ${quote(still)}`);
      const missing = (check.has ?? []).filter((group) => !texts.some((text) => namesOne(text, group)));
      if (missing.length > 0) wrong.push(`missing: ${quote(missing.map(groupName))}`);
      const before = tile.before?.data ? findList(tile.before.data, { ...check, has: [] }) : null;
      if (check.keepRest && before) {
        const lost = before
          .map((item) => itemText(item, check.field))
          .filter((text) => !(check.gone ?? []).some((word) => names(text, word)))
          .filter((text) => !texts.some((now) => normal(now) === normal(text)));
        if (lost.length > 0) wrong.push(`lost: ${quote(lost)}`);
      }
      if (check.added !== undefined && before) {
        const goneCount = before.filter((item) => (check.gone ?? []).some((word) => names(itemText(item, check.field), word))).length;
        const expected = before.length - goneCount + check.added;
        if (list.length !== expected) wrong.push(`${list.length} items, expected ${expected}`);
      }
      if (check.flag) {
        const unflagged = list.filter((item) => !Object.values(item).some((v) => typeof v === 'boolean'));
        if (unflagged.length > 0) wrong.push(`${unflagged.length} of ${list.length} items have no true/false to tick off`);
      }
      return wrong.length > 0 ? failed(`${tile.name}: ${wrong.join('; ')}`) : pass;
    },
  },

  /** A tile's data is as it was before the run (a question changes nothing). */
  'data-unchanged': {
    problem: (check) => (typeof check.tile === 'string' ? null : 'tile is required'),
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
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
      return count(check.lang) > count(other) ? pass : failed(`the answer is not in ${check.lang === 'de' ? 'German' : 'English'}`);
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

  /** A tile's data holds each of `contains` (as text anywhere in it); with `fresh`, written during the run. */
  'tile-data': {
    problem: (check) => (typeof check.tile === 'string' && listOf(check.contains, (s) => typeof s === 'string' && s !== '') ? null : 'tile and contains (a list of texts) are required'),
    run(check, seen) {
      const found = tileOf(seen, check);
      if (!found.tile) return found;
      const { tile } = found;
      if (tile.after.data === null || tile.after.data === undefined) return failed(`${tile.name} has no data`);
      const text = JSON.stringify(tile.after.data);
      const missing = check.contains.filter((s) => !text.includes(s));
      if (missing.length > 0) return failed(`the data of ${tile.name} does not hold ${quote(missing)}`);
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
 * The answer as the checks read it: typographic apostrophes and quotation marks as the plain ones
 * (an agent's "don’t" is "don't" to a pattern), for every check in one place.
 */
export const plainQuotes = (text) => String(text ?? '').replace(/[\u2018\u2019\u201a\u201b\u02bc\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"');

/** Every check of a resolved task against what was seen; `passed` with the first failure's words. */
export function runChecks(task, seen) {
  const view = { ...seen, answer: plainQuotes(seen.answer) };
  const results = task.checks.map((check) => {
    let result;
    try {
      result = CHECKS[check.check].run(check, view);
    } catch (error) {
      result = failed(`the check failed to run: ${error.message}`);
    }
    return { check: check.check, ...(check.tile ? { tile: check.tile } : {}), ok: result.ok, ...(result.ok ? {} : { words: result.words }) };
  });
  const first = results.find((r) => !r.ok);
  return { passed: !first, failed: first ? `${first.check}: ${first.words}` : null, checks: results };
}
