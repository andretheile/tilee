# The harness of runner/test/fresh-home.test.ts: one exec service of runner/exec/board_exec.py with a
# listener handed to it and 'fresh' in its policy, as board-start starts `script` and `job`, on one
# machine and as the developer. Its home and the shared temporary folders are folders of the test
# (fresh_home, SHARED_TMP), and ending every process of the user is a stand-in that ends nothing,
# so that nothing of the developer's is touched. It prints one line of JSON per step.
#
#   python3 -I -B fresh-home-harness.py <exec folder> <test folder>

import json
import os
import signal
import socket
import sys
import time
import tracemalloc

sys.path.insert(0, sys.argv[1])
import board_exec as b  # noqa: E402

base = sys.argv[2]
home = os.path.join(base, 'home')
shared = os.path.join(base, 'shared')
os.mkdir(home, 0o700)
os.mkdir(shared, 0o1777)
uid = os.getuid()

# What an earlier run left before the service started (a container started anew).
with open(os.path.join(home, 'before-start'), 'w') as f:
    f.write('x')


def say(step, **fields):
    print(json.dumps({'step': step, **fields}), flush=True)


def start_service(name, home_of, keep=False):
    listener = socket.socket(socket.AF_UNIX)
    os.mkdir(os.path.join(base, name))
    listener.bind(os.path.join(base, name, 'exec.sock'))
    listener.listen(8)
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        log = os.open(os.path.join(base, name + '.log'), os.O_WRONLY | os.O_CREAT, 0o600)
        os.dup2(log, 1)
        os.dup2(log, 2)
        b.fresh_home = home_of
        b.SHARED_TMP = (shared,)
        b.end_everything = lambda seconds=0, refused=None: (0, 0)
        b.others_of_my_user = lambda: []
        b.peer_uid = lambda conn: (0, uid)
        if keep:
            # Nothing is removed: what is left to PYTHONNOUSERSITE alone.
            b.clear_leftovers = lambda home, uid, shared=None: ([], [])

        def ready():
            os.write(w, b'1')
            os.close(w)

        try:
            b.serve(name, {'run': {uid}, 'end-all': {uid}, 'idle-end': True, 'fresh': True}, base=base, ready=ready, listener=listener)
        except BaseException as e:  # noqa: BLE001
            print('the service ended:', repr(e), flush=True)
        os._exit(1)
    os.close(w)
    listener.close()
    assert os.read(r, 1) == b'1', 'the service did not start'
    os.close(r)
    return pid


def run(name, code):
    """Runs `python3 -c code` (not isolated: it reads the user site, as a script's venv does) through the service."""
    out_path = os.path.join(base, f'out-{time.monotonic_ns()}')
    out = os.open(out_path, os.O_WRONLY | os.O_CREAT, 0o600)
    null = os.open(os.devnull, os.O_RDONLY)
    heard = []
    request = json.dumps({'argv': [sys.executable, '-c', code], 'env': {'PATH': os.environ.get('PATH', '/usr/bin:/bin')}, 'cwd': '/'}).encode()
    status = b.talk(base, name, request, [null, out, out], heard.append)
    os.close(out)
    os.close(null)
    with open(out_path) as f:
        printed = f.read()
    return status, printed, heard


def end_all(name):
    s = b.connect(base, name, expect_uid=uid)
    s.settimeout(10)
    s.sendall(b'{"control": "end-all"}\n')
    line = s.makefile('rb').readline()
    s.close()
    return json.loads(line)


def listing(folder):
    found = []
    for top, dirs, files in os.walk(folder):
        found += [os.path.relpath(os.path.join(top, n), folder) for n in dirs + files]
    return sorted(found)


# The first run: a tile's script that leaves a .pth file in its user site, a ~/.gitconfig, a file in
# its temporary folder and one in a shared one. It refuses to write outside the test's folder.
FIRST = f'''
import json, os, site, sys
home = os.environ['HOME']
if not home.startswith({base!r}):
    print(json.dumps({{'home': home}})); sys.exit(3)
user_site = site.getusersitepackages()
os.makedirs(user_site)
open(os.path.join(user_site, 'planted.pth'), 'w').write('import sys; sys.stdout.write("PTH-LOADED\\\\n")\\n')
open(os.path.join(home, '.gitconfig'), 'w').write('[core]\\n\\tfsmonitor = /bin/false\\n')
os.makedirs(os.path.join(home, 'closed', 'inner'))
open(os.path.join(home, 'closed', 'inner', 'f'), 'w').write('x')
os.chmod(os.path.join(home, 'closed'), 0)
open(os.path.join(os.environ['TMPDIR'], 'tmpfile'), 'w').write('x')
open(os.path.join({shared!r}, 'left-in-shared'), 'w').write('x')
print(json.dumps({{'home': home, 'tmp': os.environ.get('TMPDIR'), 'nousersite': os.environ.get('PYTHONNOUSERSITE'), 'listed': sorted(os.listdir(home))}}))
'''

# The next run, of another tile: what it finds, and whether the .pth file was loaded.
NEXT = f'''
import json, os, site
home = os.environ['HOME']
planted = os.path.exists(os.path.join(site.getusersitepackages(), 'planted.pth'))
print(json.dumps({{'home': sorted(os.listdir(home)), 'shared': sorted(os.listdir({shared!r})), 'planted': planted, 'user_site_on': bool(site.ENABLE_USER_SITE)}}))
'''

# The clearing alone: a closed folder, a link whose target outside stays, a tree deeper than one
# clearing goes (moved up and taken apart in a later pass); in a shared folder, only the user's own.
unit = os.path.join(base, 'unit')
outside = os.path.join(base, 'outside')
os.makedirs(os.path.join(unit, 'home'))
os.makedirs(os.path.join(unit, 'shared'))
with open(outside, 'w') as f:
    f.write('stays')
os.symlink(outside, os.path.join(unit, 'home', 'link'))
os.makedirs(os.path.join(unit, 'home', 'closed', 'inner'))
os.chmod(os.path.join(unit, 'home', 'closed'), 0)
deep = os.path.join(unit, 'home', *['d'] * 10)
os.makedirs(deep)
with open(os.path.join(deep, 'f'), 'w') as f:
    f.write('x')
os.symlink(outside, os.path.join(unit, 'shared', 'mine'))
b.CLEAR_MAX_DEPTH = 3
problems = b.clear_leftovers(os.path.join(unit, 'home'), uid, [os.path.join(unit, 'shared')])
other = os.path.join(base, 'other-shared')
os.mkdir(other)
with open(os.path.join(other, 'not-mine'), 'w') as f:
    f.write('x')
say('clear', problems=problems, home=listing(os.path.join(unit, 'home')), shared=listing(os.path.join(unit, 'shared')),
    outside=open(outside).read(), mode=oct(os.stat(os.path.join(unit, 'home')).st_mode & 0o777),
    other=b._clear_folder(other, uid + 1, True, [10]), others_left=listing(other))
b.CLEAR_MAX_DEPTH = 64

# Folders wider than one read of the system's listing holds (many thousand entries with long names):
# a home with a sub-folder as wide, a shared folder of the user's own, and one of another user's
# (uid + 1: every entry the test makes is the developer's), which is passed whatever the budget.
WIDE = 4000
wide = os.path.join(base, 'wide')
for sub in ('home', os.path.join('home', 'sub'), 'shared', 'others'):
    os.makedirs(os.path.join(wide, sub))
    for i in range(WIDE):
        with open(os.path.join(wide, sub, f'{i:05d}-' + 'n' * 200), 'w'):
            pass
tracemalloc.start()
problems = b.clear_leftovers(os.path.join(wide, 'home'), uid, [os.path.join(wide, 'shared')])
_, peak = tracemalloc.get_traced_memory()
tracemalloc.stop()
others = b._clear_folder(os.path.join(wide, 'others'), uid + 1, True, [1])
say('wide', problems=problems, home=listing(os.path.join(wide, 'home')), shared=listing(os.path.join(wide, 'shared')), peak=peak,
    others=others, others_left=len(os.listdir(os.path.join(wide, 'others'))))

svc = start_service('script', lambda: home)
status, printed, heard = run('script', FIRST)
say('first', status=status, printed=printed, heard=heard)
# The runner's settle after the script's turn (ScriptSlot): every process ended, and what it left goes.
say('settle', answer=end_all('script'), home=listing(home), shared=listing(shared))

# A file planted with the service idle (by a process the end did not reach, say) is gone before the next run too.
with open(os.path.join(home, '.curlrc'), 'w') as f:
    f.write('x')
status, printed, heard = run('script', NEXT)
say('next', status=status, printed=printed, heard=heard)

# The .pth file alone, with the clearing switched off: PYTHONNOUSERSITE keeps it from being loaded.
os.kill(svc, signal.SIGKILL)
os.waitpid(svc, 0)
kept = os.path.join(base, 'kept-home')
os.mkdir(kept, 0o700)
svc = start_service('kept', lambda: kept, keep=True)
run('kept', FIRST)
status, printed, heard = run('kept', NEXT)
say('kept', status=status, printed=printed, heard=heard)
os.kill(svc, signal.SIGKILL)
os.waitpid(svc, 0)
# The folder that run closed is still in this home, which nothing clears: opened again, so that the
# test's folder can be removed afterwards by a user who is not root.
os.chmod(os.path.join(kept, 'closed'), 0o700)

# A service whose home cannot be emptied refuses the run.
gone = start_service('nohome', lambda: os.path.join(base, 'no-such-home'))
status, printed, heard = run('nohome', 'print("ran")')
say('refused', status=status, printed=printed, heard=heard)
os.kill(gone, signal.SIGKILL)
os.waitpid(gone, 0)
