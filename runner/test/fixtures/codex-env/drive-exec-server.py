#!/usr/bin/python3 -I
# Drives Codex's environment through its bridge without any model, for
# runner/test/containers.test.ts: run as the user codex, it starts the bridge as Codex would (no
# shell, its standard input and output as the protocol's), and speaks the real exec-server's JSON-RPC
# to whatever the bridge connected it to.
#
#   drive-exec-server.py <request JSON>
#
# The request: {"mode": "builder" | "assistant" | "", "bridge": "<path>", "pidFile": "<path>",
# "write": "<path>", "read": ["<path>", ...], "hold": "<path>"}. It writes its own process id to
# pidFile (the test names it to the service as the run's CLI process), starts the bridge with
# BOARD_RUN_MODE = mode, and prints one JSON line per answer: initialize (the environment's user's
# home and shell), the write, each read (ok, or the error's message, never what was read). With
# "hold" it then waits until that file exists (so the test can look at the processes) before it
# closes the protocol, and prints the bridge's exit code.

import base64
import json
import os
import subprocess
import sys
import time

req = json.loads(sys.argv[1])
with open(req['pidFile'], 'w') as f:
    f.write(str(os.getpid()))
env = {'PATH': '/opt/board/shim:/usr/local/bin:/usr/bin:/bin', 'HOME': '/home/codex', 'LANG': 'C.UTF-8'}
if req.get('mode'):
    env['BOARD_RUN_MODE'] = req['mode']
p = subprocess.Popen([req['bridge']], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd='/workspace')


def say(obj):
    print(json.dumps(obj), flush=True)


def call(i, method, params):
    p.stdin.write((json.dumps({'jsonrpc': '2.0', 'id': i, 'method': method, 'params': params}) + '\n').encode())
    p.stdin.flush()
    while True:
        line = p.stdout.readline()
        if not line:
            return None
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get('id') == i:
            return msg


def uri(path):
    return 'file://' + path


init = call(1, 'initialize', {'clientName': 'board-container-test'})
if init is None:
    say({'step': 'initialize', 'ok': False})
else:
    info = (init.get('result') or {}).get('environmentInfo') or {}
    say({'step': 'initialize', 'ok': 'result' in init, 'home': info.get('userHomeDir'), 'shell': (info.get('shell') or {}).get('path')})
    p.stdin.write(b'{"jsonrpc": "2.0", "method": "initialized"}\n')
    p.stdin.flush()
    n = 2
    if req.get('write'):
        r = call(n, 'fs/writeFile', {'path': uri(req['write']), 'dataBase64': base64.b64encode(b'written by the environment\n').decode(), 'sandbox': None})
        say({'step': 'write', 'path': req['write'], 'ok': bool(r and 'result' in r), 'error': (r or {}).get('error', {}).get('message')})
        n += 1
    for path in req.get('read', []):
        r = call(n, 'fs/readFile', {'path': uri(path), 'sandbox': None})
        say({'step': 'read', 'path': path, 'ok': bool(r and 'result' in r), 'error': (r or {}).get('error', {}).get('message')})
        n += 1
    if req.get('hold'):
        say({'step': 'holding'})
        deadline = time.monotonic() + 60
        while not os.path.exists(req['hold']) and time.monotonic() < deadline:
            time.sleep(0.1)
p.stdin.close()
try:
    code = p.wait(timeout=30)
except subprocess.TimeoutExpired:
    p.kill()
    code = 'did not end'
say({'step': 'end', 'bridge': code, 'stderr': p.stderr.read().decode('utf-8', 'replace')[-500:]})
