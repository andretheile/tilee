# The harness of runner/test/lazy-database-pg.test.ts: it plays board-start's part for runner/exec/board-db
# (a socket pair, the runner's end) on a real PostgreSQL 17 in the workspace image, and the workspace's
# users work and quiet. It prints one line, SUMMARY <json>.

import json, os, pwd, select, signal, socket, struct, subprocess, sys, time

BOARD_DB = '/lazy/board-db'
VOL = '/var/lib/board/db'
SOCK = '/run/board/db/.s.PGSQL.5432'
LOG = '/tmp/boarddb.log'
out = {}

def drop(user):
    pw = pwd.getpwnam(user)
    os.setgroups(os.getgrouplist(user, pw.pw_gid))
    os.setresgid(pw.pw_gid, pw.pw_gid, pw.pw_gid)
    os.setresuid(pw.pw_uid, pw.pw_uid, pw.pw_uid)

def as_user(user, fn):
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        try:
            drop(user)
            res = fn()
        except BaseException as e:
            res = {'exception': repr(e)[:300]}
        os.write(w, json.dumps(res).encode())
        os._exit(0)
    os.close(w)
    data = b''
    while True:
        chunk = os.read(r, 65536)
        if not chunk:
            break
        data += chunk
    os.close(r)
    os.waitpid(pid, 0)
    return json.loads(data or b'null')

class PgErr(Exception):
    pass

def pg_run(user, db, statements, timeout=10, path=None, between=None):
    """
    Logs in as user (peer) and runs each statement; a list of {ok, rows} or {ok: False, error}.
    between(i), when given, is called before the i-th statement, in the same session.
    """
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    s.connect(path or SOCK)
    params = b'user\0' + user.encode() + b'\0database\0' + db.encode() + b'\0\0'
    s.sendall(struct.pack('!ii', 8 + len(params), 196608) + params)
    buf = [b'']
    def msg():
        while len(buf[0]) < 5:
            c = s.recv(65536)
            if not c:
                raise PgErr('closed')
            buf[0] += c
        kind, length = buf[0][0:1], struct.unpack('!i', buf[0][1:5])[0]
        while len(buf[0]) < 1 + length:
            c = s.recv(65536)
            if not c:
                raise PgErr('closed')
            buf[0] += c
        body, buf[0] = buf[0][5:1 + length], buf[0][1 + length:]
        return kind, body
    def until_ready():
        rows, err = [], None
        while True:
            k, b = msg()
            if k == b'D':
                n = struct.unpack('!h', b[:2])[0]
                at, row = 2, []
                for _ in range(n):
                    size = struct.unpack('!i', b[at:at + 4])[0]
                    at += 4
                    if size < 0:
                        row.append(None)
                    else:
                        row.append(b[at:at + size].decode('utf-8', 'replace'))
                        at += size
                rows.append(row)
            elif k == b'E':
                f = {p[:1]: p[1:].decode('utf-8', 'replace') for p in b.split(b'\0') if p}
                err = f.get(b'M', 'error')
            elif k == b'Z':
                return rows, err
    rows, err = until_ready()
    if err:
        raise PgErr(err)
    results = []
    for i, sql in enumerate(statements):
        if between:
            between(i)
        data = sql.encode() + b'\0'
        s.sendall(b'Q' + struct.pack('!i', 4 + len(data)) + data)
        rows, err = until_ready()
        results.append({'ok': err is None, 'rows': rows} if err is None else {'ok': False, 'error': err[:300]})
    s.sendall(b'X\0\0\0\4')
    s.close()
    return results

def try_pg(user, db, statements, path=None):
    try:
        return pg_run(user, db, statements, path=path)
    except (OSError, PgErr) as e:
        return {'connect_error': repr(e)[:200]}

def postgres_pids(names=('postgres',)):
    pids = []
    for name in os.listdir('/proc'):
        if name.isdigit():
            try:
                with open(f'/proc/{name}/comm') as f:
                    if f.read().strip() in names:
                        pids.append(int(name))
            except OSError:
                pass
    return pids

def pss_kb():
    total = 0
    for pid in postgres_pids():
        try:
            with open(f'/proc/{pid}/smaps_rollup') as f:
                for line in f:
                    if line.startswith('Pss:'):
                        total += int(line.split()[1])
        except OSError:
            pass
    return total

def volume_list():
    return sorted(os.listdir(VOL))

def du_kb():
    return int(subprocess.run(['du', '-sk', VOL], capture_output=True, text=True).stdout.split()[0])

def log_count(word):
    try:
        with open(LOG) as f:
            return sum(1 for line in f if word in line)
    except OSError:
        return 0

def reap():
    try:
        while os.waitpid(-1, os.WNOHANG)[0] > 0:
            pass
    except ChildProcessError:
        pass

class Sup:
    def __init__(self):
        mine, theirs = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        logfd = os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o666)
        os.chmod(LOG, 0o666)
        pid = os.fork()
        if pid == 0:
            mine.close()
            os.dup2(logfd, 2)
            drop('db')
            os.umask(0o077)
            os.chdir('/')
            fd = theirs.fileno()
            os.set_inheritable(fd, True)
            os.execve('/usr/bin/python3', ['/usr/bin/python3', '-I', BOARD_DB, 'serve', str(fd)], {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': '/', 'USER': 'db', 'LOGNAME': 'db'})
        os.close(logfd)
        theirs.close()
        self.pid, self.sock, self.buf, self.msgs, self.states = pid, mine, b'', [], []
        self.next_id = 100

    def read(self, timeout):
        r, _, _ = select.select([self.sock], [], [], timeout)
        if not r:
            return False
        data = self.sock.recv(65536)
        if not data:
            return False
        self.buf += data
        while b'\n' in self.buf:
            line, self.buf = self.buf.split(b'\n', 1)
            m = json.loads(line)
            if 'state' in m and 'id' not in m:
                self.states.append(m['state'])
            self.msgs.append(m)
        return True

    def first_state(self, timeout=30):
        end = time.monotonic() + timeout
        while not self.states and time.monotonic() < end:
            self.read(0.5)
        return self.states[-1] if self.states else None

    def settle(self, timeout=60):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.states and self.states[-1] != 'starting':
                return self.states[-1]
            self.read(0.5)
        return self.states[-1] if self.states else None

    def send(self, obj):
        self.next_id += 1
        obj = dict(obj, id=self.next_id)
        self.sock.sendall((json.dumps(obj) + '\n').encode())
        return self.next_id

    def answer(self, rid, timeout=300):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            for m in self.msgs:
                if m.get('id') == rid:
                    return m
            self.read(0.5)
        return None

    def ask(self, obj, timeout=300):
        return self.answer(self.send(obj), timeout)

    def stop(self):
        a = self.ask({'stop': True}, 30)
        try:
            os.waitpid(self.pid, 0)
        except ChildProcessError:
            pass
        return a

    def kill_all(self):
        pid = self.pid
        def k():
            os.kill(pid, signal.SIGKILL)
            for p in postgres_pids(('postgres', 'initdb')):
                try:
                    os.kill(p, signal.SIGKILL)
                except OSError:
                    pass
            return True
        as_user('db', k)
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass
        time.sleep(0.5)
        reap()


def _try_list(p):
    try:
        os.listdir(p)
        return 'listed'
    except OSError as e:
        return e.strerror

GUARD_AND_ROLES = ("select (select count(*) from pg_catalog.pg_event_trigger where evtname = 'board_guard')::text || ' ' || "
                   "(select count(*) from pg_catalog.pg_roles where rolname in ('board_rw', 'board_ro', 'work', 'script', 'job', 'quiet', 'runner', 'backup'))::text")
PLANT = 'ALTER DEFAULT PRIVILEGES FOR ROLE board_rw GRANT INSERT, UPDATE, DELETE ON TABLES TO board_ro'
ALONE_SOCK = '/run/board/db/.alone/.s.PGSQL.5432'

def racer(user, fn):
    """fn runs as user in a child process; the returned function collects what it returned."""
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        try:
            drop(user)
            res = fn()
        except BaseException as e:
            res = {'exception': repr(e)[:300]}
        os.write(w, json.dumps(res).encode())
        os._exit(0)
    os.close(w)
    def collect():
        data = b''
        while True:
            chunk = os.read(r, 65536)
            if not chunk:
                break
            data += chunk
        os.close(r)
        os.waitpid(pid, 0)
        return json.loads(data or b'null')
    return collect

def public_racer(stop_file):
    """Keeps trying the workspace's socket; at its first connection, what is there, and whether it can plant a default."""
    res = {'attempts': 0, 'errors': {}, 'connected': False}
    end = time.monotonic() + 120
    while time.monotonic() < end and not os.path.exists(stop_file):
        res['attempts'] += 1
        r = try_pg('work', 'board', [GUARD_AND_ROLES, PLANT])
        if isinstance(r, list) and r[0]['ok']:
            res['connected'] = True
            res['at_first_connection'] = r[0]['rows'][0][0]
            res['plant'] = r[1]
            return res
        key = (r['connect_error'] if isinstance(r, dict) else r[0]['error'])[:80]
        res['errors'][key] = res['errors'].get(key, 0) + 1
        time.sleep(0.002)
    return res

def alone_racer(stop_file):
    """Keeps trying the socket the server is set up on."""
    res = {'attempts': 0, 'errors': {}, 'connected': 0}
    end = time.monotonic() + 120
    while time.monotonic() < end and not os.path.exists(stop_file):
        res['attempts'] += 1
        r = try_pg('work', 'board', ['select 1'], path=ALONE_SOCK)
        if isinstance(r, list):
            res['connected'] += 1
        else:
            key = r['connect_error'][:80]
            res['errors'][key] = res['errors'].get(key, 0) + 1
        time.sleep(0.002)
    return res

def touch(p):
    open(p, 'w').close()

def held_session(go_file):
    """A session of quiet that is open before a drop and asks again after it, in the same session."""
    def wait(i):
        if i == 1:
            end = time.monotonic() + 60
            while not os.path.exists(go_file) and time.monotonic() < end:
                time.sleep(0.05)
    try:
        return pg_run('quiet', 'board', ['select 1', 'select n from kept'], timeout=90, between=wait)
    except (OSError, PgErr) as e:
        return {'error': repr(e)[:200]}

# ---------------------------------------------------------------- 1. a fresh start
sup = Sup()
out['start_state'] = sup.first_state()
time.sleep(1.5)
out['start_volume'] = as_user('db', volume_list)
out['start_postgres'] = len(postgres_pids())
out['work_connect_while_absent'] = as_user('work', lambda: try_pg('work', 'board', ['select 1']))
def plant_files():
    res = {}
    for name in ('.s.PGSQL.5432', 'x', '.control.sock', '.alone'):
        try:
            open('/run/board/db/' + name, 'w').close()
            res[name] = 'written'
        except OSError as e:
            res[name] = e.strerror
    return res
out['work_plant_in_socket_dir'] = as_user('work', plant_files)

# ---------------------------------------------------------------- 2. the first need while something of the workspace keeps trying
STOP = '/tmp/race1.stop'
pub = racer('work', lambda: public_racer(STOP))
alone = racer('work', lambda: alone_racer(STOP))
time.sleep(1.0)
t0 = time.time()
out['ensure_answer'] = sup.ask({'ensure': True})
out['ensure_seconds'] = round(time.time() - t0, 2)
out['states_after_ensure'] = list(sup.states)
time.sleep(3)
touch(STOP)
out['racer'] = pub()
out['alone_racer'] = alone()
out['alone_dir'] = as_user('db', lambda: oct(os.stat('/run/board/db/.alone').st_mode & 0o7777))
out['work_alone_dir'] = as_user('work', lambda: _try_list('/run/board/db/.alone'))
out['ready_volume_kb'] = as_user('db', du_kb)
out['ready_postgres'] = len(postgres_pids())
out['ready_postgres_pss_kb'] = as_user('db', pss_kb)
out['default_acl'] = as_user('db', lambda: try_pg('db', 'board', ["select coalesce(string_agg(defaclacl::text, ' '), '') from pg_catalog.pg_default_acl"]))
out['work_create_table_after'] = as_user('work', lambda: try_pg('work', 'board', ['create table after_race (x int)', 'drop table after_race']))

# ---------------------------------------------------------------- 3. three first needs at once (two from the runner, one by restore-database's way)
out['drop_before_concurrent'] = sup.ask({'drop_empty': True})
before = log_count('db.first-setup ')
a = sup.send({'ensure': True})
b = sup.send({'ensure': True})
ctl = subprocess.Popen(['/usr/bin/python3', '-c', 'import os,pwd,subprocess,sys; pw=pwd.getpwnam("db"); os.setgroups(os.getgrouplist("db", pw.pw_gid)); os.setresgid(pw.pw_gid,pw.pw_gid,pw.pw_gid); os.setresuid(pw.pw_uid,pw.pw_uid,pw.pw_uid); r=subprocess.run(["/usr/bin/python3","-I","/lazy/board-db","ensure"],capture_output=True,text=True); print(r.returncode, r.stdout.strip(), r.stderr.strip())'], stdout=subprocess.PIPE, text=True)
out['concurrent_a'] = sup.answer(a)
out['concurrent_b'] = sup.answer(b)
out['concurrent_control'] = ctl.communicate(timeout=300)[0].strip()
out['concurrent_first_setups'] = log_count('db.first-setup ') - before

# ---------------------------------------------------------------- 4. a drop is refused while a table is there; a wake with a database keeps it
out['work_create_kept'] = as_user('work', lambda: try_pg('work', 'board', ['create table kept (n int)', 'insert into kept values (42)']))
GO_HELD = '/tmp/held.go'
held = racer('quiet', lambda: held_session(GO_HELD))
time.sleep(1.0)
out['drop_with_table'] = sup.ask({'drop_empty': True})
touch(GO_HELD)
out['held_session'] = held()
out['state_after_refused_drop'] = sup.states[-1]
out['work_after_refused_drop'] = as_user('quiet', lambda: try_pg('quiet', 'board', ['select n from kept']))
before = log_count('db.first-setup ')
out['stop_with_db'] = sup.stop()
sup = Sup()
out['wake_with_db_state'] = sup.settle()
out['wake_with_db_first_setups'] = log_count('db.first-setup ') - before
out['wake_with_db_row'] = as_user('quiet', lambda: try_pg('quiet', 'board', ['select n from kept']))

# ---------------------------------------------------------------- 5. a wake without a database
as_user('work', lambda: try_pg('work', 'board', ['drop table kept']))
out['drop_after_drop_table'] = sup.ask({'drop_empty': True})
sup.stop()
sup = Sup()
out['wake_without_db_state'] = sup.first_state()
time.sleep(1)
out['wake_without_db_volume'] = as_user('db', volume_list)
out['wake_without_db_postgres'] = len(postgres_pids())

# ---------------------------------------------------------------- 6. cut off during initdb, then started again
rid = sup.send({'ensure': True})
seen = None
end = time.monotonic() + 60
while time.monotonic() < end:
    names = as_user('db', volume_list)
    if any(n.startswith('.17.init-') for n in names):
        seen = names
        break
    time.sleep(0.02)
out['cut_initdb_seen'] = seen
sup.kill_all()
sup = Sup()
out['cut_initdb_restart_state'] = sup.first_state()
time.sleep(1)
out['cut_initdb_restart_volume'] = as_user('db', volume_list)
out['cut_initdb_ensure'] = sup.ask({'ensure': True})

# ---------------------------------------------------------------- 7. cut off after the cluster was made, before its set-up was done; the next start, while something keeps trying
sup.ask({'drop_empty': True})
rid = sup.send({'ensure': True})
seen = None
end = time.monotonic() + 60
while time.monotonic() < end:
    if as_user('db', lambda: os.path.exists(VOL + '/17/PG_VERSION')):
        seen = True
        break
    time.sleep(0.01)
sup.kill_all()
out['cut_setup_seen_cluster'] = bool(seen)
out['cut_setup_guard_before_restart'] = log_count('db.database-made')
STOP2 = '/tmp/race2.stop'
pub = racer('work', lambda: public_racer(STOP2))
alone = racer('work', lambda: alone_racer(STOP2))
time.sleep(0.5)
sup = Sup()
out['cut_setup_restart_state'] = sup.settle()
time.sleep(3)
touch(STOP2)
out['cut_setup_racer'] = pub()
out['cut_setup_alone_racer'] = alone()
out['cut_setup_guard'] = as_user('db', lambda: try_pg('db', 'board', [GUARD_AND_ROLES]))
out['cut_setup_work_ddl'] = as_user('work', lambda: try_pg('work', 'board', ['create table t2 (x int)', 'drop table t2']))

# ---------------------------------------------------------------- 8. drops while the builder makes its first table: never a committed table lost
GO = '/tmp/late.go'
tries = []
for i in range(10):
    if sup.states[-1] != 'ready':
        sup.ask({'ensure': True})
    try:
        os.unlink(GO)
    except OSError:
        pass
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        drop('work')
        res = {'ok_at': None, 'tries': 0}
        end = time.monotonic() + 20
        while not os.path.exists(GO) and time.monotonic() < end:
            time.sleep(0.0005)
        while time.monotonic() < end:
            res['tries'] += 1
            x = try_pg('work', 'board', ['create table late (x int)', 'insert into late values (1)'])
            if isinstance(x, list) and x[0]['ok'] and x[1]['ok']:
                res['ok_at'] = time.time()
                break
            if isinstance(x, dict):
                res['err'] = x['connect_error'][:80]
                break
            res['err'] = x[0].get('error', '')[:80]
        os.write(w, json.dumps(res).encode())
        os._exit(0)
    os.close(w)
    time.sleep(0.3)
    touch(GO)
    time.sleep(0.003 * i)
    ans = sup.ask({'drop_empty': True})
    t_ans = time.time()
    data = b''
    while True:
        chunk = os.read(r, 65536)
        if not chunk:
            break
        data += chunk
    os.waitpid(pid, 0)
    rr = json.loads(data or b'null')
    still = None
    if sup.states[-1] == 'ready':
        still = as_user('quiet', lambda: try_pg('quiet', 'board', ["select count(*) from late"]))
        as_user('work', lambda: try_pg('work', 'board', ['drop table if exists late']))
    tries.append({'dropped': ans.get('dropped'), 'error': (ans.get('error') or '')[:120], 'racer_committed': rr.get('ok_at') is not None,
                  'racer_committed_before_answer': rr.get('ok_at') is not None and rr['ok_at'] < t_ans, 'kept': still, 'racer': rr})
out['drop_while_creating'] = tries

# ---------------------------------------------------------------- 9. a making that failed is tried again without a restart
if sup.states[-1] == 'ready':
    sup.ask({'drop_empty': True})
as_user('db', lambda: os.chmod(VOL, 0o500))
out['failed_ensure'] = sup.ask({'ensure': True})
out['state_after_failed'] = sup.states[-1]
as_user('db', lambda: os.chmod(VOL, 0o700))
# A need right after gets the last reason at once, and nothing is tried.
tries_before = log_count('db.first-setup ')
t0 = time.time()
out['soon_ensure'] = sup.ask({'ensure': True})
out['soon_ensure_seconds'] = round(time.time() - t0, 2)
out['soon_ensure_tries'] = log_count('db.first-setup ') - tries_before
time.sleep(61)
out['retried_ensure'] = sup.ask({'ensure': True})
out['state_after_retry'] = sup.states[-1]

# ---------------------------------------------------------------- 10. a drop that waits behind a making removes nothing
out['drop_before_race'] = sup.ask({'drop_empty': True})
rid = sup.send({'ensure': True})
time.sleep(0.2)
ctl = subprocess.Popen(['/usr/bin/python3', '-c', 'import os,pwd,subprocess,sys; pw=pwd.getpwnam("db"); os.setgroups(os.getgrouplist("db", pw.pw_gid)); os.setresgid(pw.pw_gid,pw.pw_gid,pw.pw_gid); os.setresuid(pw.pw_uid,pw.pw_uid,pw.pw_uid); r=subprocess.run(["/usr/bin/python3","-I","/lazy/board-db","drop-empty"],capture_output=True,text=True); print(r.returncode, r.stdout.strip(), r.stderr.strip())'], stdout=subprocess.PIPE, text=True)
out['race_ensure'] = sup.answer(rid)
out['race_drop'] = ctl.communicate(timeout=300)[0].strip()
out['race_state'] = sup.states[-1]
out['race_cluster'] = as_user('db', lambda: os.path.exists(VOL + '/17/PG_VERSION'))
sup.stop()

print('SUMMARY ' + json.dumps(out))
sys.stdout.flush()
