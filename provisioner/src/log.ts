// One line per event on stdout, as the runner writes them: `<ISO time> <level> <event> key=value ...`.
// The log names every job with handle, type, steps and outcome, and never a token;
// every value passes through redact() on its way out, whatever it holds.

import { redact } from './checks.ts';

type Level = 'info' | 'warn' | 'error';
export type Fields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

/** At most this many characters of one value: text from another program is never logged at length. */
const VALUE_LIMIT = 600;

function formatValue(value: string | number | boolean | null): string {
  if (typeof value !== 'string') return String(value);
  let text = redact(value);
  if (text.length > VALUE_LIMIT) text = `${text.slice(0, VALUE_LIMIT)}…`;
  // Quote anything that would make the line ambiguous; JSON escapes newlines, so a value never
  // spreads over two lines.
  return /^[\w./:@+-]+$/.test(text) ? text : JSON.stringify(text);
}

export function formatLine(level: Level, event: string, fields: Fields = {}, now = new Date()): string {
  let line = `${now.toISOString()} ${level.padEnd(5)} ${event}`;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    line += ` ${key}=${formatValue(value)}`;
  }
  return line;
}

export function createLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Logger {
  const at = (level: Level) => (event: string, fields?: Fields) => write(formatLine(level, event, fields));
  return { info: at('info'), warn: at('warn'), error: at('error') };
}

/** Short text of an unknown error, for a log field. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** How many lines a hub can cause are written in a minute, in all. */
export const HUB_LINES_PER_MINUTE = 60;

/**
 * The lines that a hub can cause without limit (a job that is not valid, one refused at the door,
 * another copy of a job, a report the hub refused, the stream's comings and goings) go through
 * this: at most `perMinute` of them a minute in all, then one line a minute says how many more
 * there were. What a job that runs does is never among them, so the day's limits bound it, and the
 * state keeps the removals and deletions whatever the log keeps.
 */
export class LimitedLog implements Logger {
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly perMinute: number;
  private minuteFrom = Number.NEGATIVE_INFINITY;
  private written = 0;
  private dropped = 0;
  private droppedSince = 0;

  constructor(log: Logger, now: () => number, perMinute = HUB_LINES_PER_MINUTE) {
    this.log = log;
    this.now = now;
    this.perMinute = perMinute;
  }

  info(event: string, fields?: Fields): void {
    this.write('info', event, fields);
  }
  warn(event: string, fields?: Fields): void {
    this.write('warn', event, fields);
  }
  error(event: string, fields?: Fields): void {
    this.write('error', event, fields);
  }

  /** Ends a minute that is over, with the line about what was left out; also called by the clock, so that the line comes when nothing more does. */
  roll(now = this.now()): void {
    if (now - this.minuteFrom < 60_000) return;
    if (this.dropped > 0) {
      this.log.warn('log.limited', { dropped: this.dropped, since: new Date(this.droppedSince).toISOString(), message: `lines a hub can cause, beyond ${this.perMinute} a minute, were left out` });
    }
    this.minuteFrom = now;
    this.written = 0;
    this.dropped = 0;
  }

  private write(level: Level, event: string, fields?: Fields): void {
    const now = this.now();
    this.roll(now);
    if (this.written < this.perMinute) {
      this.written++;
      this.log[level](event, fields);
      return;
    }
    if (this.dropped === 0) this.droppedSince = now;
    this.dropped++;
  }
}
