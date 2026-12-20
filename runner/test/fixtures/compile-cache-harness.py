# The harness of runner/test/compile-cache.test.ts: requests to the handler of
# runner/exec/board_exec.py, as the service of a CLI user and as work's, on one machine and as the
# developer. The service's user is looked up through pwd, which the harness answers with a home that
# is a folder of the test; the program it starts is the Node that runs the test, which turns its
# compile cache on as GitHub Copilot CLI does at its start. It prints one line of JSON per step.
#
#   python3 -I -B compile-cache-harness.py <exec folder> <test folder> <node>

import json
import os
import socket
import sys
import types

sys.path.insert(0, sys.argv[1])
import board_exec as b  # noqa: E402

base = sys.argv[2]
node = sys.argv[3]
uid = os.getuid()
# The kind's temporary folder, which a CLI shares with its command user.
shared = os.path.join(base, 'shared')
os.mkdir(shared, 0o3770)

# What Node does with its compile cache, and where the program was told to keep it.
NODE = '''
const m = require('node:module');
const r = m.enableCompileCache();
const names = Object.fromEntries(Object.entries(m.constants.compileCacheStatus).map(([k, v]) => [v, k]));
console.log(JSON.stringify({ status: names[r.status], directory: r.directory ?? null, cache: process.env.NODE_COMPILE_CACHE ?? null, disabled: process.env.NODE_DISABLE_COMPILE_CACHE ?? null }));
'''
# What a command sees of the variables.
PY = "import json, os; print(json.dumps({k: os.environ.get(k) for k in ('NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE', 'TMPDIR')}))"


def say(step, **fields):
    print(json.dumps({'step': step, **fields}), flush=True)


def handle(service, home, env, argv):
    """One request to the handler as `service` whose user's home is `home`; what the program printed, and what the service said."""
    out_path = os.path.join(base, f'out-{service}-{os.path.basename(home)}')
    a, c = socket.socketpair()
    pid = os.fork()
    if pid == 0:
        try:
            a.close()
            real = b.pwd
            b.pwd = types.SimpleNamespace(getpwuid=lambda _uid: types.SimpleNamespace(pw_dir=home, pw_name=service), getpwnam=real.getpwnam)
            null = os.open(os.devnull, os.O_RDONLY)
            out = os.open(out_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            raw = json.dumps({'argv': argv, 'env': env, 'cwd': '/'}).encode()
            b.handle(service, c, uid, {'run'}, early=(raw, [null, out, os.dup(out)]))
        finally:
            os._exit(0)
    c.close()
    heard = [json.loads(line) for line in a.makefile('rb')]
    a.close()
    os.waitpid(pid, 0)
    with open(out_path) as f:
        printed = f.read()
    return printed, heard


def listing(folder):
    found = []
    for top, dirs, files in os.walk(folder):
        found += [os.path.relpath(os.path.join(top, n), folder) for n in dirs + files]
    return sorted(found)


def mode_of(p):
    return oct(os.lstat(p).st_mode & 0o7777)


# A CLI's run, as chat.ts starts it: TMPDIR is the shared folder. A NODE_COMPILE_CACHE in the
# request (the runner sends none) does not decide where the cache goes.
home = os.path.join(base, 'copilot')
os.mkdir(home, 0o700)
env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'TMPDIR': shared, 'NODE_COMPILE_CACHE': shared}
printed, heard = handle('copilot', home, env, [node, '-e', NODE])
cache = os.path.join(home, '.cache', 'node-compile-cache')
say('cli', printed=printed, heard=heard, home=home, shared=listing(shared), cache_mode=mode_of(cache) if os.path.lexists(cache) else None,
    cache=listing(cache) if os.path.isdir(cache) else None)

# A home whose ~/.cache is a link to a folder elsewhere: the cache is off, and nothing goes there.
linked = os.path.join(base, 'linked')
outside = os.path.join(base, 'outside')
os.mkdir(linked, 0o700)
os.mkdir(outside, 0o700)
os.symlink(outside, os.path.join(linked, '.cache'))
printed, heard = handle('copilot', linked, env, [node, '-e', NODE])
say('linked', printed=printed, heard=heard, shared=listing(shared), outside=listing(outside))

# A command of that run, as board-sh hands it to work: the CLI's environment without the CLI's own.
cli_env = {**env, 'NODE_COMPILE_CACHE': cache, 'NODE_DISABLE_COMPILE_CACHE': '1'}
work = os.path.join(base, 'work')
os.mkdir(work, 0o700)
printed, heard = handle('work', work, b.without_shim(cli_env, b.SHIM_DIR, []), [sys.executable, '-I', '-c', PY])
say('command', printed=printed, heard=heard, work=listing(work))
