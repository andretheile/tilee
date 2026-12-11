// One line per event on stdout: `<ISO time> <level> <event> key=value ...`.

type Level = 'info' | 'warn' | 'error';
export type Fields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

function formatValue(value: string | number | boolean | null): string {
  if (typeof value !== 'string') return String(value);
  // Quote anything that would make the line ambiguous; JSON escapes newlines, so a value never
  // spreads over two lines.
  return /^[\w./:@+-]+$/.test(value) ? value : JSON.stringify(value);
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
