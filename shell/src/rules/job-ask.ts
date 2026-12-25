// A job's one question, `ask` in a job of widget.json, which the person answers where the job is started: a
// choice of a few, or a calendar day, whose `min` and `max` may be `today`. The page says what is wrong with
// an answer before it is sent; the server and the runner check it again (crates/rules/src/jobs.rs), where a
// question itself is checked too. docs/test-vectors/job-ask.json holds the cases for both.

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

interface JobAskChoice {
  value: string;
  label: string;
}

export type JobAsk =
  | { type: 'choice'; label: string; choices: JobAskChoice[]; default?: string }
  | { type: 'date'; label: string; min?: string; max?: string; default?: string };

/** Why an answer is not taken. */
export type JobAskRefusal = 'missing' | 'not_asked' | 'not_a_choice' | 'not_a_day' | 'too_early' | 'too_late';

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
