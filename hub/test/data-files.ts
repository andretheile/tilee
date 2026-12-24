// An account's data file as another process has it. The store opens these files with the SQLite that its
// Rust carries, and two SQLites in one process undo each other's locks (docs/rust.md), so a test never
// opens one itself.

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

const OPEN = "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);";
const node = (script: string, file: string, ...rest: string[]) => ['--disable-warning=ExperimentalWarning', '-e', OPEN + script, file, ...rest];
const answer = (script: string, file: string, ...rest: string[]): unknown =>
  JSON.parse(execFileSync(process.execPath, node(`process.stdout.write(JSON.stringify(${script}));`, file, ...rest), { encoding: 'utf8', maxBuffer: 1024 ** 3 }));

export const dataFile = (dataDir: string, account: string): string => path.join(dataDir, 'users', account, 'data.sqlite');

/** What another process reads there with this SQL. */
export function rowsIn<T>(dataDir: string, account: string, sql: string): T[] {
  return answer('db.prepare(process.argv[2]).all()', dataFile(dataDir, account), sql) as T[];
}

/** Every row of every table of a file, by table. */
export function everyRow(file: string): Record<string, unknown[]> {
  const tables = `db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()`;
  return answer(`Object.fromEntries(${tables}.map(({ name }) => [name, db.prepare('SELECT * FROM "' + name + '"').all()]))`, file) as Record<string, unknown[]>;
}

/** How many last answers of queries are kept for an account, how many of them for its own questions, and their bytes. */
export function keptAnswers(dataDir: string, account: string): { count: number; owner: number; bytes: number } {
  return rowsIn<{ count: number; owner: number; bytes: number }>(dataDir, account, "SELECT COUNT(*) AS count, COALESCE(SUM(asker = 'owner'), 0) AS owner, COALESCE(SUM(size), 0) AS bytes FROM answers")[0]!;
}

/** Another process that reads the file, and keeps what it saw of it until it lets go. */
export async function readerOf(dataDir: string, account: string): Promise<{ letGo(): Promise<void> }> {
  const script = "db.exec('BEGIN'); db.prepare('SELECT COUNT(*) FROM tiles').get(); process.stdout.write('reading'); process.stdin.resume().on('end', () => db.close());";
  const child = spawn(process.execPath, node(script, dataFile(dataDir, account)), { stdio: ['pipe', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  return {
    async letGo() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, 'exit');
    },
  };
}
