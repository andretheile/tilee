// The services whose own user cannot stop them, on one machine. In a workspace the services of a
// project's users, of its command users, of work, quiet, script and job, and of a connector's tile
// users run with their user as the effective id only and a keeper's id as the real and saved one
// (runner/exec/board-start, KEEPERS), so that no process of their user can signal, stop or trace
// them; the containers' tests try that for real (containers.test.ts, connector-container.test.ts).
// Here: which service board-start starts so, and that such a service's handler, which an end of every
// process of its user does not reach, starts no program once that end has come (the pipe of ends,
// runner/exec/board_exec.py).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXEC_SCRIPT } from '../src/exec.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

describe('board-start gives a keeper\'s id to every service but a CLI user\'s and the mail helper\'s', () => {
  it('work, quiet, script, job and home1 to home4 are kept with ids of their own and not started again; the projects\' as before; the CLI users\' and imap\'s as their user', () => {
    // start_services, loaded as a module with what would switch user or run a service replaced by
    // stand-ins that say what they were asked: nothing here runs as root or forks.
    const r = spawnSync('python3', ['-I', '-B', '-c', [
      'import importlib.machinery, importlib.util, json, os',
      `l = importlib.machinery.SourceFileLoader('board_start', ${JSON.stringify(path.join(RUNNER_DIR, 'exec', 'board-start'))})`,
      "s = importlib.util.spec_from_loader('board_start', l); m = importlib.util.module_from_spec(s); l.exec_module(m)",
      'class Ended(Exception):',
      '    pass',
      'class Sock:',
      '    def close(self):',
      '        pass',
      'calls = []',
      "m.drop_to_kept = lambda user: calls.append(['kept', user, m.KEEPERS[user]])",
      "m.drop_to = lambda user: calls.append(['own', user])",
      'def keep(service, *args):',
      "    calls.append(['started-again', service])",
      '    raise Ended()',
      'def serve(service, *args, **kwargs):',
      "    calls.append(['serve', service])",
      '    raise Ended()',
      'm.keep_project_service = keep',
      'm.board_exec.serve = serve',
      'def leave(code):',
      '    raise Ended()',
      'os.fork, os._exit, os.chdir = (lambda: 0), leave, (lambda path: None)',
      'out = {}',
      "for service in ('work', 'quiet', 'script', 'job', 'home1', 'home4', 'project1', 'projcmd2', 'intake', 'claude', 'grok', 'imap'):",
      '    calls.clear()',
      '    try:',
      "        m.start_services({service: Sock(), 'runner': Sock()}, (service,), {service: {}})",
      '    except Ended:',
      '        pass',
      '    out[service] = list(calls)',
      "out['keepers'] = m.KEEPERS",
      'print(json.dumps(out))',
    ].join('\n')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    const kept = (user: string, id: number) => [['kept', user, id], ['serve', user]];
    expect(out.work).toEqual(kept('work', 1341));
    expect(out.quiet).toEqual(kept('quiet', 1342));
    expect(out.script).toEqual(kept('script', 1343));
    expect(out.job).toEqual(kept('job', 1344));
    expect(out.home1).toEqual(kept('home1', 1345));
    expect(out.home4).toEqual(kept('home4', 1348));
    // A project's service, its command user's and that of a tile's reader of a file have a keeper that starts them again.
    expect(out.project1).toEqual([['kept', 'project1', 1301], ['started-again', 'project1']]);
    expect(out.projcmd2).toEqual([['kept', 'projcmd2', 1322], ['started-again', 'projcmd2']]);
    expect(out.intake).toEqual([['kept', 'intake', 1325], ['started-again', 'intake']]);
    for (const user of ['claude', 'grok', 'imap']) expect(out[user], user).toEqual([['own', user], ['serve', user]]);
    // Every keeper's id is its own: no two services share one, and none is an id of the image's users
    // (1001 to 1015, 1201 to 1204, 1221 to 1224, 1401 to 1404; the image's build checks the same).
    const ids = Object.values(out.keepers as Record<string, number>);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id >= 1001 && id <= 1015 || id >= 1201 && id <= 1224 || id >= 1401 && id <= 1404, String(id)).toBe(false);
  });
});

describe('a handler started before an end of every process of its user', () => {
  it('starts no program after that end (ECANCELED), and a request after the end runs', () => {
    // One service, as on one machine (its own socket), asked by two stand-in users: one that may run
    // programs, whose request is read by its handler, and one that may end every process (the
    // runner). The first request is half sent, so that its handler waits for the rest; then the end
    // comes; then the rest. A kept service's handler outlives the end (its real id is the keeper's),
    // so without the pipe of ends it would start the program after it.
    const dir = tmpDir('kept-ends-');
    const r = spawnSync('python3', ['-I', '-B', '-c', [
      'import json, os, signal, socket, sys, time',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(EXEC_SCRIPT))})`,
      'import board_exec as b',
      'base = sys.argv[1]',
      "os.mkdir(os.path.join(base, 'svc'))",
      'RUN, END = 70001, 70002',
      'order = iter([RUN, END, RUN])',
      'pid = os.fork()',
      'if pid == 0:',
      "    out = os.open(os.path.join(base, 'svc.log'), os.O_WRONLY | os.O_CREAT, 0o600); os.dup2(out, 1); os.dup2(out, 2)",
      '    b.peer_uid = lambda conn: (0, next(order))',
      '    try:',
      "        b.serve('svc', {'run': {RUN}, 'end-all': {END}}, base=base)",
      '    finally:',
      '        os._exit(1)',
      "path = os.path.join(base, 'svc', 'exec.sock')",
      'for _ in range(200):',
      '    if os.path.exists(path):',
      '        break',
      '    time.sleep(0.02)',
      'def answers(s):',
      "    got = s.makefile('rb')",
      '    out = []',
      '    for line in got:',
      '        out.append(json.loads(line))',
      "        if 'pid' not in out[-1]:",
      '            break',
      '    return out',
      "request = json.dumps({'argv': [sys.executable, '-c', 'pass'], 'env': {}, 'cwd': '/'}).encode() + b'\\n'",
      'null = [os.open(os.devnull, os.O_RDWR) for _ in range(3)]',
      'first = b.connect(base, "svc", expect_uid=os.getuid()); first.settimeout(10)',
      'first.sendall(request[:10])',
      // The listener has taken the first connection and started its handler before it takes the next.
      'time.sleep(0.5)',
      'end = b.connect(base, "svc", expect_uid=os.getuid()); end.settimeout(10)',
      'end.sendall(b\'{"control": "end-all"}\\n\')',
      "ended = json.loads(end.makefile('rb').readline())",
      'socket.send_fds(first, [request[10:]], null)',
      'late = answers(first)',
      'after = b.connect(base, "svc", expect_uid=os.getuid()); after.settimeout(10)',
      'socket.send_fds(after, [request], null)',
      'fine = answers(after)',
      'os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)',
      "print(json.dumps({'ended': ended, 'late': late, 'after': fine}))",
    ].join('\n'), dir], { encoding: 'utf8', timeout: 60_000 });
    expect(r.stderr).toBe('');
    const log = () => fs.readFileSync(path.join(dir, 'svc.log'), 'utf8');
    const got = JSON.parse(r.stdout) as { ended: unknown; late: Array<Record<string, unknown>>; after: Array<Record<string, unknown>> };
    expect(got.ended, log()).toEqual({ ended: 0, left: 0 });
    expect(got.late, log()).toEqual([{ error: 'ECANCELED', message: 'start: every process of the user was ended meanwhile' }]);
    expect(got.after[0], log()).toMatchObject({ pid: expect.any(Number) });
    expect(got.after.at(-1), log()).toEqual({ exit: 0 });
  });

  it('refuses every start after an end that could not make a new pipe, until an end that can', () => {
    // The listener's second pipe cannot be made (as with no descriptor left): the end still counts,
    // and the marked pipe stays, so nothing starts until the next end has a new one.
    const dir = tmpDir('kept-ends-full-');
    const r = spawnSync('python3', ['-I', '-B', '-c', [
      'import json, os, signal, sys, time',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(EXEC_SCRIPT))})`,
      'import board_exec as b',
      'base = sys.argv[1]',
      "os.mkdir(os.path.join(base, 'svc'))",
      'RUN, END = 70001, 70002',
      'order = iter([END, RUN, END, RUN])',
      'pid = os.fork()',
      'if pid == 0:',
      "    out = os.open(os.path.join(base, 'svc.log'), os.O_WRONLY | os.O_CREAT, 0o600); os.dup2(out, 1); os.dup2(out, 2)",
      '    b.peer_uid = lambda conn: (0, next(order))',
      '    made = [0]',
      '    real = os.pipe2',
      '    def pipe2(flags):',
      '        made[0] += 1',
      '        if made[0] == 2:',
      "            raise OSError(24, 'Too many open files')",
      '        return real(flags)',
      '    os.pipe2 = pipe2',
      '    try:',
      "        b.serve('svc', {'run': {RUN}, 'end-all': {END}}, base=base)",
      '    finally:',
      '        os._exit(1)',
      "path = os.path.join(base, 'svc', 'exec.sock')",
      'for _ in range(200):',
      '    if os.path.exists(path):',
      '        break',
      '    time.sleep(0.02)',
      'def end():',
      '    s = b.connect(base, "svc", expect_uid=os.getuid()); s.settimeout(10)',
      '    s.sendall(b\'{"control": "end-all"}\\n\')',
      "    return json.loads(s.makefile('rb').readline())",
      'def run():',
      '    s = b.connect(base, "svc", expect_uid=os.getuid()); s.settimeout(10)',
      "    request = json.dumps({'argv': [sys.executable, '-c', 'pass'], 'env': {}, 'cwd': '/'}).encode() + b'\\n'",
      '    null = [os.open(os.devnull, os.O_RDWR) for _ in range(3)]',
      '    import socket',
      '    socket.send_fds(s, [request], null)',
      "    got = s.makefile('rb')",
      '    out = []',
      '    for line in got:',
      '        out.append(json.loads(line))',
      "        if 'pid' not in out[-1]:",
      '            break',
      '    return out',
      'first_end = end()',
      'refused = run()',
      'second_end = end()',
      'fine = run()',
      'os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)',
      "print(json.dumps({'first': first_end, 'refused': refused, 'second': second_end, 'fine': fine}))",
    ].join('\n'), dir], { encoding: 'utf8', timeout: 60_000 });
    expect(r.stderr).toBe('');
    const log = () => fs.readFileSync(path.join(dir, 'svc.log'), 'utf8');
    const got = JSON.parse(r.stdout) as { first: unknown; refused: unknown; second: unknown; fine: Array<Record<string, unknown>> };
    expect(got.first, log()).toEqual({ ended: 0, left: 0 });
    expect(got.refused, log()).toEqual([{ error: 'ECANCELED', message: 'start: every process of the user was ended meanwhile' }]);
    expect(got.second, log()).toEqual({ ended: 0, left: 0 });
    expect(got.fine[0], log()).toMatchObject({ pid: expect.any(Number) });
    expect(got.fine.at(-1), log()).toEqual({ exit: 0 });
  });
});
