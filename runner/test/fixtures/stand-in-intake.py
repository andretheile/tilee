# A stand-in of runner/exec/board-intake for the tests on one machine, where there is no user `intake`
# (the real helper runs as nothing else). It speaks the helper's protocol, one JSON request on standard
# input and one JSON answer on standard output, and runs the tile's script without any fence: what the
# fence holds is the container test's (intake-container.test.ts).
#
#   python3 -I stand-in-intake.py <workspace> <what stands for /files> <request file>

import json
import os
import signal
import subprocess
import sys
import time

workspace, files, record = sys.argv[1:4]
req = json.loads(sys.stdin.read())
with open(record, 'a') as f:
    f.write(json.dumps(req) + '\n')
path = req['file'].replace('/files/', files + '/', 1) if req['file'].startswith('/files/') else req['file']
if not os.path.isfile(path):
    print(json.dumps({'ok': False, 'code': 'no_file', 'error': 'the file cannot be opened (ENOENT)'}))
    sys.exit(1)
folder = os.path.join(workspace, 'widgets', req['widget'])
started = time.monotonic()
p = subprocess.Popen([os.path.join(folder, req['script']), *req['args']], env=req['env'], cwd=folder,
                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
timed_out = False
try:
    # A file that begins with "slow" has a second, so that a test need not wait for a minute.
    out, err = p.communicate(json.dumps({**req['input'], 'file': path}).encode(), timeout=1 if b'slow' in open(path, 'rb').read(4) else req['timeout_s'])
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
    'stdout': out[:1024 * 1024].decode('utf-8', 'replace'),
    'cut': len(out) > 1024 * 1024,
    'stderrTail': err[-8 * 1024:].decode('utf-8', 'replace'),
    'left': 0,
}))
