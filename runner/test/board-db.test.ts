// runner/exec/board-db without a server: the notice board.sql sends when
// it closes a database's functions once is read by the supervisor's small client and named in its
// log as db.functions-closed, so that whoever looks after a workspace sees which functions a widget's
// query may now be refused; what it says of the projects' schemas (db.project-owner); the projects'
// schemas by name, whoever owns them; the runner's request "slot"; and the slot's settings put on again
// when its users' sessions are ended. The real PostgreSQL is in crates/workspace/tests/machine
// and runner/test/slot-roles-pg.test.ts.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNNER_DIR } from './helpers.ts';

const BOARD_DB = path.join(RUNNER_DIR, 'exec', 'board-db');
const POSTGRES_DIR = path.join(RUNNER_DIR, '..', 'docker', 'postgres');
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
    // A server that answers each query by the first pattern of `answers` found in it, and remembers
    // what it was asked, by database.
    'asked = []',
    'answers = []',
    'class FakePg:',
    '    def __init__(self, database="postgres", timeout=10, path=None):',
    '        self.database, self.notices = database, []',
    '    def query(self, sql):',
    '        asked.append((self.database, sql.strip().split("\\n")[0][:120]))',
    '        for pattern, rows in answers:',
    '            if pattern in sql:',
    '                return rows',
    '        return []',
    '    def close(self): pass',
    '    def __enter__(self): return self',
    '    def __exit__(self, *_): self.close()',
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

describe('board-db and the projects\' schemas and slots', () => {
  it('names in its log what board.sql did to a project\'s schema, or could not do', () => {
    const res = withBoardDb('m.report_notices(["board-project-owner coach|12 objects given to proj_coach; 3 functions made to run with the project\'s rights", "board-project-owner tides|left as it was, and its project is not bound until this is mended: x"])');
    const lines = res.stderr.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/info {2}db\.project-owner schema=coach did="12 objects given to proj_coach; 3 functions made/);
    expect(lines[1]).toMatch(/db\.project-owner schema=tides did="left as it was/);
  });

  it('takes every schema with a project\'s name for a project\'s, whoever owns it', () => {
    const res = withBoardDb([
      'answers.append(("pg_namespace", [["Odd"], ["board"], ["coach"], ["information_schema"], ["pg_temp_3"], ["pg_toast"], ["public"], ["tides"]]))',
      'print(m.project_schema_names(FakePg("board")))',
      'print(any("nspowner" in q or "board_rw" in q for _, q in asked))',
    ].join('\n'));
    expect(res.stderr).toBe('');
    expect(res.stdout.trim().split('\n')).toEqual(["['coach', 'tides']", 'False']);
  });

  it('binds a slot as asked and ends both of its users\' sessions only when the binding changed, and the sessions of a slot it took the schema from', () => {
    const res = withBoardDb([
      'm.Pg = FakePg',
      'w = m.Watchdog()',
      'ended = []',
      'w.end_sessions = lambda user: ended.append(user)',
      'print(w.slot({"slot": 5, "schema": "coach"}), w.slot({"slot": 1, "schema": "Coach"}), w.slot("coach"))',
      'answers[:] = [("from board.slots", [["coach"]]), ("board.bind_slot(1, \'coach\')", [[\'{"slot": 1, "schema": "coach", "bound": true, "moved": null}\']])]',
      'print(w.slot({"slot": 1, "schema": "coach"}), ended)',
      'answers[:] = [("from board.slots", []), ("board.bind_slot(2, \'coach\')", [[\'{"slot": 2, "schema": "coach", "bound": true, "moved": 1}\']])]',
      'print(w.slot({"slot": 2, "schema": "coach"})["bound"], ended)',
      'ended.clear()',
      'answers[:] = [("from board.slots", [["tides"]]), ("board.bind_slot(3, null)", [[\'{"slot": 3, "schema": null, "bound": false}\']])]',
      'print(w.slot({"slot": 3, "schema": None})["bound"], ended)',
      'print([q for d, q in asked if "bind_slot" in q])',
    ].join('\n'));
    expect(res.stderr).not.toMatch(/Traceback/);
    const lines = res.stdout.trim().split('\n');
    expect(lines[0]).toBe("{'refused': \"a slot 1 to 4 and a project's name or null\"} {'refused': \"a slot 1 to 4 and a project's name or null\"} {'refused': \"a slot 1 to 4 and a project's name or null\"}");
    expect(lines[1]).toBe("{'slot': 1, 'schema': 'coach', 'bound': True, 'moved': None} []");
    expect(lines[2]).toBe("True ['project2', 'projcmd2', 'project1', 'projcmd1']");
    expect(lines[3]).toBe("False ['project3', 'projcmd3']");
    expect(lines[4]).toBe('["select board.bind_slot(1, \'coach\')::text", "select board.bind_slot(2, \'coach\')::text", \'select board.bind_slot(3, null)::text\']');
  });

  it('after it ended a slot user\'s sessions, applies roles.sql and then puts the slot\'s settings on again; for another user only roles.sql', () => {
    const res = withBoardDb([
      `m.CONF = ${JSON.stringify(POSTGRES_DIR)}`,
      'm.Pg = FakePg',
      'w = m.Watchdog()',
      'answers[:] = [("pg_terminate_backend", [["1"]]), ("count(*)", [["0"]])]',
      'print(w.end_sessions("projcmd2"))',
      'print([(d, q) for d, q in asked if "slot_settings" in q or "The roles of a workspace" in q])',
      'asked.clear()',
      'print(w.end_sessions("project4"), w.end_sessions("work"))',
      'print([(d, q) for d, q in asked if "slot_settings" in q])',
    ].join('\n'));
    expect(res.stderr).not.toMatch(/Traceback/);
    const lines = res.stdout.trim().split('\n');
    expect(lines[0]).toBe("{'ended': 1, 'left': 0}");
    expect(lines[1]).toBe("[('postgres', \"-- The roles of a workspace's database, run by runner/exec/board-db as\"), ('board', 'select board.slot_settings(2)')]");
    expect(lines[3]).toBe("[('board', 'select board.slot_settings(4)')]");
  });
});
