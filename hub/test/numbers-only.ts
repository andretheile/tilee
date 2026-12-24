// Setup of every test file: a statement that is asked for an account by its handle, where the account's
// number belongs, fails the test. SQLite itself says nothing then: it finds no row, and what a person is
// not shown for that reason looks like what they may not see. So it does in a test that counts what is
// left of somebody.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { afterEach } from 'vitest';

/** Columns that hold an account's number, in the hub's database and in an account's data file. */
const NUMBERS = 'user_id|owner_id|person_id|manager_id|account_id|created_by|made_by|used_by|offered_by_id|author_id|approved_by|asked_by|sent_by|by_id|changed_by|acting_as';
const COMPARED = new RegExp(`\\b(${NUMBERS})\\s*(?:=|<>|!=|IS NOT|IS)\\s*(\\?\\d*)`, 'gi');
const WRITTEN_OUT = new RegExp(`\\b(${NUMBERS})\\s*(?:=|<>|!=|IS NOT|IS)\\s*'([^']*)'`, 'gi');
const ID_OF_USERS = /\b(?:FROM|UPDATE)\s+users\b(?:\s+SET\b[^;]*?)?\s+WHERE\s+(id)\s*=\s*(\?\d*)/gi;

const found: string[] = [];
const onPurpose = new Set<string>();

/** For a test that asks for what is no account's number, to see that it finds nobody. */
export function askedOnPurpose(...values: string[]): void {
  for (const value of values) onPurpose.add(value);
}

/** Which of a statement's parameters, counted from 0, are the number of an account. */
function numbersOf(sql: string): { at: number; column: string }[] {
  // Texts in quotes may hold a question mark; they keep their length.
  const plain = sql.replace(/'[^']*'/g, (text) => ' '.repeat(text.length));
  const out: { at: number; column: string }[] = [];
  for (const pattern of [COMPARED, ID_OF_USERS]) {
    for (const match of plain.matchAll(pattern)) {
      const [whole, column, parameter] = match as unknown as [string, string, string];
      const before = plain.slice(0, match.index + whole.length - parameter.length);
      out.push({ at: parameter.length > 1 ? Number(parameter.slice(1)) - 1 : (before.match(/\?/g) ?? []).length, column });
    }
  }
  return out;
}

/** Whether `value` can be an account's number: 15 digits, or the 0 that is nobody's; or the one user of a board on a person's own computer. */
const isNumber = (value: string): boolean => /^\d*$/.test(value) || value === 'local' || onPurpose.has(value);

function wrong(column: string, value: string, sql: string): void {
  const from = new Error().stack?.split('\n').slice(3, 8).join('\n') ?? '';
  found.push(`${column} is asked for "${value}", which is no number of an account: ${sql.replace(/\s+/g, ' ').slice(0, 200)}\n${from}`);
}

const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string, ...options: []): StatementSync {
  const statement = prepare.call(this, sql, ...options);
  for (const [, column, value] of sql.matchAll(WRITTEN_OUT)) if (!isNumber(value!)) wrong(column!, value!, sql);
  const numbers = numbersOf(sql);
  if (numbers.length === 0) return statement;
  for (const name of ['run', 'get', 'all', 'iterate'] as const) {
    const method = statement[name] as (...args: unknown[]) => unknown;
    Object.defineProperty(statement, name, {
      configurable: true,
      value: (...args: unknown[]) => {
        for (const { at, column } of numbers) {
          const value = args[at];
          if (typeof value === 'string' && !isNumber(value)) wrong(column, value, sql);
        }
        return method.apply(statement, args);
      },
    });
  }
  return statement;
};

afterEach(() => {
  const all = found.splice(0);
  if (all.length > 0) throw new Error(all[0]);
});
