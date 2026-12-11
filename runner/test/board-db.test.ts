// runner/exec/board-db without a server: the notice board.sql sends when
// it closes a database's functions once is read by the supervisor's small client and named in its
// log as db.functions-closed, so that whoever looks after a workspace sees which functions a widget's
// query may now be refused. The real PostgreSQL is in hub/test/sql-shape-pg.test.ts.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const BOARD_DB = path.join(RUNNER_DIR, 'exec', 'board-db');
const python = process.env.BOARD_PYTHON ?? 'python3';

/** Runs `code` with board-db loaded as the module `m`; what it printed to stdout and stderr. */
function withBoardDb(code: string): { status: number | null; stdout: string; stderr: string } {
  const prelude = [
    'import importlib.machinery, importlib.util, socket, struct, sys',
    'loader = importlib.machinery.SourceFileLoader("boarddb", sys.argv[1])',
    'spec = importlib.util.spec_from_loader("boarddb", loader)',
    'm = importlib.util.module_from_spec(spec)',
    'loader.exec_module(m)',
    'def message(kind, body):',
    '    return kind + struct.pack("!i", 4 + len(body)) + body',
    'def notice(text):',
    '    return message(b"N", b"SNOTICE\\0VNOTICE\\0C00000\\0M" + text.encode() + b"\\0\\0")',
    'def client(answer):',
    '    ours, theirs = socket.socketpair()',
    '    theirs.sendall(answer)',
    '    pg = m.Pg.__new__(m.Pg)',
    '    pg.sock, pg.buf, pg.notices = ours, b"", []',
    '    return pg',
  ].join('\n');
  const res = spawnSync(python, ['-I', '-B', '-c', `${prelude}\n${code}`, BOARD_DB], { encoding: 'utf8', timeout: 20_000 });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe('board-db and the functions board.sql closes once', () => {
  it('its client keeps the notices of a query beside its rows', () => {
    const res = withBoardDb([
      'pg = client(notice("board-functions-closed 2|public.km(numeric), public.run_any(text)") + message(b"C", b"DO\\0") + message(b"Z", b"I"))',
      'rows = pg.result()',
      'print(rows, pg.notices)',
    ].join('\n'));
    expect(res.stderr).toBe('');
    expect(res.stdout.trim()).toBe("[] ['board-functions-closed 2|public.km(numeric), public.run_any(text)']");
  });

  it('names the closed functions in its log, once per notice, and nothing for another notice', () => {
    const res = withBoardDb([
      'm.report_notices(["board-functions-closed 2|public.km(numeric), public.run_any(text)", "relation \\"x\\" already exists, skipping"])',
    ].join('\n'));
    const lines = res.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/info {2}db\.functions-closed count=2 functions="public\.km\(numeric\), public\.run_any\(text\)" note=/);
    expect(lines[0]).toContain('GRANT EXECUTE');
  });
});
