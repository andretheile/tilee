// A job's one question: `ask` in a job of widget.json, which the person answers where the job is
// started. The answer reaches the job's script as the environment variable BOARD_JOB_INPUT. The hub,
// the page and the runner all import this one file (the workspace package @tilee/rules), so that
// they read a question and check an answer alike, and a job's digest holds the question as both
// write it.
//
//   { "label": "How far back", "type": "choice", "default": "730",
//     "choices": [{ "value": "365", "label": "The last year" }, { "value": "730", "label": "The last two years" }] }
//   { "label": "From which day", "type": "date", "min": "2010-01-01", "max": "today", "default": "2024-01-01" }
//
// - `choice`: 2 to 8 choices, each a `value` (1 to 64 of A-Z a-z 0-9 . _ -) and a `label`, values
//   each once; `default`, optional, one of the values.
// - `date`: a calendar day YYYY-MM-DD that exists. `min` and `max`, optional, each a day or `today`
//   (the person's day as the page knows it; the hub and the runner, which do not know the person's
//   zone, take today in UTC with a day of slack either way). `default`, optional, a day within them.
// - A `label` is plain text of 1 to 80 characters, with no control or direction characters; it is
//   the tile author's text, shown as text only.
// - Nothing else: a key a question does not have is a fault.

/** The most characters of a question's or a choice's label. */
export const ASK_LABEL_MAX = 80;
/** A choice question has this many choices, at least and at most. */
export const ASK_CHOICES_MIN = 2;
export const ASK_CHOICES_MAX = 8;
/** A choice's value, which the script gets as it is. */
export const ASK_VALUE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** The hub and the runner take today in UTC, and this many days of slack either way. */
export const ASK_TODAY_SLACK_DAYS = 1;

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/**
 * What a label may not hold. Not CONTROL_OR_BIDI (rules/text.ts), which the other checks of a text
 * in one line use: this one lets U+061C, U+2028 and U+2029 through, as bin/board's ASK_NOT_TEXT does.
 * Whether that is meant is not known (an open question of the code review, Q6); it stays as it is.
 */
const NOT_TEXT = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/;

export interface JobAskChoice {
  value: string;
  label: string;
}

export type JobAsk =
  | { type: 'choice'; label: string; choices: JobAskChoice[]; default?: string }
  | { type: 'date'; label: string; min?: string; max?: string; default?: string };

/** What is wrong with a question: the field, under the job, and the rule it breaks. */
export interface JobAskProblem {
  field: string;
  rule: string;
}

/** Why an answer is not taken. */
export type JobAskRefusal = 'missing' | 'not_asked' | 'not_a_choice' | 'not_a_day' | 'too_early' | 'too_late';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A calendar day YYYY-MM-DD that exists. */
export function isDay(text: unknown): text is string {
  if (typeof text !== 'string') return false;
  const m = DAY_PATTERN.exec(text);
  if (!m) return false;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return at.getUTCFullYear() === Number(m[1]) && at.getUTCMonth() === Number(m[2]) - 1 && at.getUTCDate() === Number(m[3]);
}

/** The day `days` after `day` (before, for a negative number). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Today in UTC, as the hub and the runner take it. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function labelProblem(raw: unknown, field: string): JobAskProblem | null {
  if (typeof raw !== 'string' || !raw.trim()) return { field, rule: 'must be a short text' };
  if ([...raw.trim()].length > ASK_LABEL_MAX) return { field, rule: `must be at most ${ASK_LABEL_MAX} characters` };
  if (NOT_TEXT.test(raw)) return { field, rule: 'must be plain text, without control or direction characters' };
  return null;
}

function unknownKey(raw: Record<string, unknown>, allowed: readonly string[], field: string): JobAskProblem | null {
  const extra = Object.keys(raw).find((k) => !allowed.includes(k));
  return extra === undefined ? null : { field, rule: `has "${extra.slice(0, 40)}", which a question of this type does not have (it takes ${allowed.map((k) => `"${k}"`).join(', ')})` };
}

/**
 * A job's `ask` as widget.json has it: the question, with its labels trimmed, or what is wrong with
 * it. The field of a problem is under the job, such as `ask.choices`.
 */
export function readAsk(raw: unknown): { ask: JobAsk } | { problem: JobAskProblem } {
  const fail = (field: string, rule: string) => ({ problem: { field, rule } });
  if (!isObject(raw)) return fail('ask', 'must be one question, { "label", "type": "choice" or "date", … }');
  const label = labelProblem(raw.label, 'ask.label');
  if (raw.type === 'choice') {
    const extra = unknownKey(raw, ['label', 'type', 'choices', 'default'], 'ask');
    if (extra) return { problem: extra };
    if (label) return { problem: label };
    const list = raw.choices;
    if (!Array.isArray(list) || list.length < ASK_CHOICES_MIN || list.length > ASK_CHOICES_MAX) {
      return fail('ask.choices', `must be ${ASK_CHOICES_MIN} to ${ASK_CHOICES_MAX} choices, each { "value", "label" }`);
    }
    const choices: JobAskChoice[] = [];
    for (const [i, choice] of list.entries()) {
      const field = `ask.choices[${i}]`;
      if (!isObject(choice)) return fail(field, 'must be { "value", "label" }');
      const more = unknownKey(choice, ['value', 'label'], field);
      if (more) return { problem: more };
      if (typeof choice.value !== 'string' || !ASK_VALUE_PATTERN.test(choice.value)) return fail(`${field}.value`, 'must be 1 to 64 letters, digits, ".", "_" or "-"');
      if (choices.some((c) => c.value === choice.value)) return fail(`${field}.value`, `is "${choice.value}" a second time`);
      const bad = labelProblem(choice.label, `${field}.label`);
      if (bad) return { problem: bad };
      choices.push({ value: choice.value, label: (choice.label as string).trim() });
    }
    if (raw.default !== undefined && !choices.some((c) => c.value === raw.default)) return fail('ask.default', 'must be one of the choices\' values');
    return { ask: { type: 'choice', label: (raw.label as string).trim(), choices, ...(raw.default !== undefined ? { default: raw.default as string } : {}) } };
  }
  if (raw.type === 'date') {
    const extra = unknownKey(raw, ['label', 'type', 'min', 'max', 'default'], 'ask');
    if (extra) return { problem: extra };
    if (label) return { problem: label };
    for (const key of ['min', 'max'] as const) {
      if (raw[key] !== undefined && raw[key] !== 'today' && !isDay(raw[key])) return fail(`ask.${key}`, 'must be a day, such as "2020-01-01", or "today"');
    }
    const min = raw.min as string | undefined;
    const max = raw.max as string | undefined;
    if (isDay(min) && isDay(max) && min > max) return fail('ask.min', 'must not be after "max"');
    if (raw.default !== undefined) {
      if (!isDay(raw.default)) return fail('ask.default', 'must be a day, such as "2024-01-01"');
      if ((isDay(min) && raw.default < min) || (isDay(max) && raw.default > max)) return fail('ask.default', 'must be within "min" and "max"');
    }
    return {
      ask: {
        type: 'date',
        label: (raw.label as string).trim(),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(raw.default !== undefined ? { default: raw.default as string } : {}),
      },
    };
  }
  return fail('ask.type', 'must be "choice" or "date"');
}

/** The first and the last day a date question takes, with `today` as given and `slack` days either way of it. */
export function askDays(ask: Extract<JobAsk, { type: 'date' }>, today: string, slack: number): { min: string | null; max: string | null } {
  const day = (bound: string | undefined, sign: number) => (bound === undefined ? null : bound === 'today' ? addDays(today, sign * slack) : bound);
  return { min: day(ask.min, -1), max: day(ask.max, 1) };
}

/**
 * Whether `input` answers the job's question: null when it does (and when a job that asks nothing
 * gets none), else why not. `today` and `slack`: see askDays.
 */
export function checkAnswer(ask: JobAsk | undefined, input: unknown, today: string, slack: number): JobAskRefusal | null {
  if (!ask) return input === undefined ? null : 'not_asked';
  if (input === undefined || input === '') return 'missing';
  if (typeof input !== 'string') return ask.type === 'choice' ? 'not_a_choice' : 'not_a_day';
  if (ask.type === 'choice') return ask.choices.some((c) => c.value === input) ? null : 'not_a_choice';
  if (!isDay(input)) return 'not_a_day';
  const { min, max } = askDays(ask, today, slack);
  if (min !== null && input < min) return 'too_early';
  if (max !== null && input > max) return 'too_late';
  return null;
}

/** The question as a job's digest holds it: its keys in order, so that the hub and the runner write the same text. */
export function askDigestPart(ask: JobAsk): Record<string, unknown> {
  if (ask.type === 'choice') {
    return {
      choices: ask.choices.map((c) => ({ label: c.label, value: c.value })),
      ...(ask.default !== undefined ? { default: ask.default } : {}),
      label: ask.label,
      type: 'choice',
    };
  }
  return {
    ...(ask.default !== undefined ? { default: ask.default } : {}),
    label: ask.label,
    ...(ask.max !== undefined ? { max: ask.max } : {}),
    ...(ask.min !== undefined ? { min: ask.min } : {}),
    type: 'date',
  };
}
