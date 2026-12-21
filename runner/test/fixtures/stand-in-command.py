# A stand-in of runner/exec/board-command for the tests on one machine, where there is no projcmd<n>
# (the real helper runs as nothing else). It speaks the helper's protocol: one JSON request on
# standard input, one JSON answer on standard output. It runs <slot>/env/bin/<program> with the slot
# environment's Python, with exactly the given environment plus HOME and TMPDIR (a folder of its own),
# standard input /dev/null, within timeout_s; the output cut at 256 KB, the error output's last 8 KB.
# It also writes the request it got to the file named by its second argument, for the test to read.
#
#   python3 -I stand-in-command.py <slot folder> <request file>

import json
import os
import signal
import subprocess
import sys
import tempfile
import time

slot, record = sys.argv[1], sys.argv[2]
req = json.loads(sys.stdin.read())
with open(record, 'a') as f:
    f.write(json.dumps(req) + '\n')
program = req['program']
script = os.path.join(slot, 'env', 'bin', program)
if '/' in program or not os.path.isfile(script):
    print(json.dumps({'ok': False, 'code': 'no_program', 'error': f'the environment has no program {program}'}))
    sys.exit(1)
folder = tempfile.mkdtemp(prefix='projcmd-')
env = dict(req.get('env', {}), HOME=folder, TMPDIR=folder)
started = time.monotonic()
p = subprocess.Popen([os.path.join(slot, 'env', 'bin', 'python'), '-I', '-B', script, *req.get('args', [])], env=env, cwd=folder,
                     stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
timed_out = False
try:
    out, err = p.communicate(timeout=req.get('timeout_s', 30))
except subprocess.TimeoutExpired:
    timed_out = True
    os.killpg(p.pid, signal.SIGKILL)
    out, err = p.communicate()
code = p.returncode
print(json.dumps({
    'ok': True,
    'exit': code if code >= 0 else None,
    'signal': signal.Signals(-code).name if code < 0 else None,
    'timedOut': timed_out,
    'ms': int((time.monotonic() - started) * 1000),
    'stdout': out[:256 * 1024].decode('utf-8', 'replace'),
    'cut': len(out) > 256 * 1024,
    'stderrTail': err[-8 * 1024:].decode('utf-8', 'replace'),
    'left': 0,
}))
