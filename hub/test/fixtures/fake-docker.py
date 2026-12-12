#!/usr/bin/env python3
# A stand-in for `docker`, for the tests of scripts/export-workspace and scripts/import-workspace on
# a machine without Docker (archive-scripts.test.ts). Volumes are folders; `docker run` runs what the
# scripts run in their containers on those folders (the image's users and --with-chown are left out:
# the machine has neither); `docker exec` of the hub runs its admin CLI from source; the workspace's
# own database is played (board-db's `cluster` is the real code, on the folder). Every call is
# logged in order. The state is a JSON file: containers, networks, labels, and what should fail.
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time

# board-db is loaded as a module from the repository: no bytecode is written beside it.
sys.dont_write_bytecode = True
ROOT = os.environ['FAKE_ROOT']
REPO = os.environ['REPO']
STATE = os.path.join(ROOT, 'state.json')


def load():
    with open(STATE) as f:
        return json.load(f)


def save(s):
    with open(STATE, 'w') as f:
        json.dump(s, f)


def vol(name):
    return os.path.join(ROOT, 'volumes', name)


a = sys.argv[1:]
with open(os.path.join(ROOT, 'log.txt'), 'a') as f:
    f.write(json.dumps(a) + '\n')
s = load()
s.setdefault('containers', {})
s.setdefault('networks', {})
s.setdefault('volumeLabels', {})


def board_db_cluster(volume_dir):
    path = os.path.join(REPO, 'runner/exec/board-db')
    loader = importlib.machinery.SourceFileLoader('board_db', path)
    spec = importlib.util.spec_from_loader('board_db', loader)
    m = importlib.util.module_from_spec(spec)
    loader.exec_module(m)
    m.VOLUME = volume_dir
    m.CLUSTER = os.path.join(volume_dir, m.MAJOR)
    m.check_volume = lambda: None
    return m.cluster_state()


def fmt_value(fmt, obj, kind):
    labels = obj.get('labels', {})
    m = re.search(r'index \.(?:Config\.)?Labels "([^"]+)"', fmt)
    if m:
        return labels.get(m.group(1), '')
    if 'State.Running' in fmt:
        return 'true' if obj.get('running') else 'false'
    if 'StopTimeout' in fmt:
        return '30'
    if 'ExitCode' in fmt:
        return '0'
    if 'StartedAt' in fmt:
        return obj.get('startedAt', '0001-01-01T00:00:00Z')
    if '.Name' in fmt:
        return '/' + obj.get('name', '')
    if 'NetworkSettings.Networks' in fmt:
        return '\n'.join(obj.get('networks', []))
    if 'IPAM.Config' in fmt:
        return obj.get('subnet', '')
    if '.Containers' in fmt:
        return ''
    # Docker names its default runtime (runc) on a container made without one.
    if 'HostConfig.Runtime' in fmt:
        return obj.get('runtime') or 'runc'
    return ''


if a[0] == 'info':
    # Whether it can limit a container's memory, as `docker info --format '{{.MemoryLimit}}'` says.
    if '{{.MemoryLimit}}' in a:
        print('true')
        sys.exit(0)
    # The runtimes Docker has, as `docker info --format '{{range $k, $_ := .Runtimes}}...'` lists them.
    print('\n'.join(s.get('runtimes', ['runc'])))
    sys.exit(0)
if a[:2] in (['container', 'inspect'], ['inspect']) or (a[0] == 'inspect'):
    fmt = a[a.index('-f') + 1] if '-f' in a else ''
    # A read of the runtime that Docker answers with an error, as a daemon that times out once.
    if 'HostConfig.Runtime' in fmt and s.get('failRuntimeReads', 0) > 0:
        s['failRuntimeReads'] -= 1
        save(s)
        print('Error response from daemon: context deadline exceeded', file=sys.stderr)
        sys.exit(1)
    name = a[-1]
    c = s['containers'].get(name)
    if c is None:
        sys.exit(1)
    print(fmt_value(fmt, {**c, 'name': name}, 'container'))
    sys.exit(0)
if a[:2] == ['image', 'inspect']:
    sys.exit(0)
if a[:2] == ['volume', 'inspect']:
    name = a[-1]
    if not os.path.isdir(vol(name)):
        sys.exit(1)
    if '-f' in a:
        print(fmt_value(a[a.index('-f') + 1], {'labels': s['volumeLabels'].get(name, {})}, 'volume'))
    sys.exit(0)
if a[:2] == ['volume', 'ls']:
    print('\n'.join(sorted(os.listdir(os.path.join(ROOT, 'volumes')))))
    sys.exit(0)
if a[:2] == ['volume', 'create']:
    name = a[-1]
    labels = {}
    for i, x in enumerate(a):
        if x == '--label':
            k, _, v = a[i + 1].partition('=')
            labels[k] = v
    os.makedirs(vol(name), exist_ok=True)
    s['volumeLabels'][name] = labels
    save(s)
    print(name)
    sys.exit(0)
if a[:2] == ['volume', 'rm']:
    # Slow, as a large volume is: time for an interruption while it runs.
    time.sleep(s.get('slowVolumeRm', 0))
    name = a[-1]
    if not os.path.isdir(vol(name)):
        sys.exit(1)
    shutil.rmtree(vol(name))
    s['volumeLabels'].pop(name, None)
    save(s)
    sys.exit(0)
if a[0] == 'network':
    if a[1] == 'ls':
        sys.exit(0)
    name = a[-1]
    if a[1] == 'inspect':
        n = s['networks'].get(name)
        if n is None:
            sys.exit(1)
        if '-f' in a:
            print(fmt_value(a[a.index('-f') + 1], n, 'network'))
        sys.exit(0)
    if a[1] == 'create':
        if s.get('networkCreateFails'):
            print('fake docker: no networks on this machine', file=sys.stderr)
            sys.exit(1)
        labels = {}
        subnet = ''
        for i, x in enumerate(a):
            if x == '--label':
                k, _, v = a[i + 1].partition('=')
                labels[k] = v
            if x == '--subnet':
                subnet = a[i + 1]
        s['networks'][name] = {'labels': labels, 'subnet': subnet}
        save(s)
        sys.exit(0)
    if a[1] == 'connect':
        hub = a[-1]
        s['containers'].setdefault(hub, {}).setdefault('networks', []).append(a[-2])
        save(s)
        sys.exit(0)
    if a[1] in ('disconnect',):
        sys.exit(0)
    if a[1] == 'rm':
        s['networks'].pop(name, None)
        save(s)
        sys.exit(0)
    sys.exit(1)
if a[0] in ('stop', 'start'):
    if a[0] == 'stop':
        time.sleep(s.get('slowStop', 0))
    name = a[-1]
    if name not in s['containers']:
        sys.exit(1)
    s['containers'][name]['running'] = a[0] == 'start'
    if a[0] == 'start':
        s['containers'][name]['startedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S.000000000Z', time.gmtime())
    save(s)
    sys.exit(0)
if a[0] == 'rm':
    s['containers'].pop(a[-1], None)
    save(s)
    sys.exit(0)
if a[0] == 'logs':
    c = s['containers'].get(a[-1])
    if c and c.get('running') and s.get('runnerConnects', True):
        print('2026-12-03T10:00:00Z info  triggers.connected')
    sys.exit(0)
if a[0] == 'exec':
    i = 1
    while a[i].startswith('-'):
        i += 1 if a[i] in ('-i', '--interactive') else 2
    name, cmd = a[i], a[i + 1:]
    c = s['containers'].get(name)
    if not c or not c.get('running'):
        print('fake docker: not running', file=sys.stderr)
        sys.exit(1)
    if name == os.environ.get('BOARD_HUB_CONTAINER', 'board-hub'):
        cmd = [os.path.join(REPO, 'hub/src/admin.ts') if x == 'hub/dist/admin.js' else x for x in cmd]
        sys.exit(subprocess.run(cmd, env={**os.environ, 'DATA_DIR': os.environ['HUB_DATA'], 'MODE': 'server'}).returncode)
    db = vol(f'{name}-db')
    if cmd[-1] == 'cluster' and cmd[-2].endswith('board-db'):
        print(json.dumps(board_db_cluster(db)))
        sys.exit(0)
    if cmd[0] == 'pg_dump':
        sys.stdout.buffer.write(b'PGDMP\x01\x0e\x00 a fake dump, taken while the workspace ran')
        sys.exit(0)
    if cmd[:2] == ['cat', '/run/board/db/state.json']:
        print('{"state": "ready", "message": ""}')
        sys.exit(0)
    sys.exit(1)
if a[0] == 'run':
    i, mounts, entry, opts = 1, {}, None, {}
    flags = ('--rm', '-i', '--interactive', '--detach', '-d', '--read-only', '--init')
    while a[i].startswith('-'):
        opt = a[i]
        if opt in flags:
            opts[opt] = True
            i += 1
            continue
        val = a[i + 1]
        i += 2
        if opt == '--entrypoint':
            entry = val
        elif opt == '--mount':
            kv = dict(p.split('=', 1) for p in val.split(',') if '=' in p)
            if kv['type'] == 'volume':
                src = vol(kv['source']) if 'source' in kv else os.path.join(ROOT, 'anonymous')
                os.makedirs(src, exist_ok=True)
            else:
                src = kv['source']
            mounts[kv['target']] = src
        elif opt in ('--volume', '-v'):
            src, dst = val.split(':')[:2]
            mounts[dst] = vol(src)
            os.makedirs(vol(src), exist_ok=True)
        elif opt == '--name':
            opts['name'] = val
        elif opt == '--label':
            k, _, v = val.partition('=')
            opts.setdefault('labels', {})[k] = v
        elif opt == '--network':
            opts['network'] = val
        elif opt == '--runtime':
            opts['runtime'] = val
    image, args = a[i], a[i + 1:]
    if opts.get('--detach') or opts.get('-d'):
        failing = s.get('failStarts', 0)
        if failing:
            s['failStarts'] = failing - 1
            save(s)
            print('fake docker: the container could not be started', file=sys.stderr)
            sys.exit(125)
        s['containers'][opts['name']] = {'running': True, 'labels': opts.get('labels', {}), 'networks': [opts.get('network')],
                                         'runtime': opts.get('runtime', 'runc'),
                                         'startedAt': time.strftime('%Y-%m-%dT%H:%M:%S.000000000Z', time.gmtime())}
        save(s)
        print('0' * 64)
        sys.exit(0)
    targets = sorted(mounts, key=len, reverse=True)
    pat = re.compile('(' + '|'.join(re.escape(t) for t in targets) + r')(?=/|$)') if targets else None
    mapped = [pat.sub(lambda m: mounts[m.group(1)], x) if pat else x for x in args]
    if entry == '/usr/bin/timeout':
        mapped = mapped[3:]
        entry = mapped[0]
        mapped = mapped[1:]
    if entry == '/usr/bin/python3':
        if mapped[-1] == 'dump' and mapped[-2].endswith('board-db'):
            state = board_db_cluster(mounts['/var/lib/board/db'])
            if state['state'] == 'none':
                print('board-db: the volume holds no database yet', file=sys.stderr)
                sys.exit(3)
            if state['state'] != 'cluster':
                print(f"board-db: {state['message']}", file=sys.stderr)
                sys.exit(2)
            sys.stdout.buffer.write(b'PGDMP\x01\x0e\x00 a fake dump of the board database, by its own server')
            print('board-db: database-bytes 7654321', file=sys.stderr)
            sys.exit(0)
        if mapped[-1] == 'cluster' and mapped[-2].endswith('board-db'):
            print(json.dumps(board_db_cluster(mounts['/var/lib/board/db'])))
            sys.exit(0)
        if any(x.endswith('board-prep') for x in mapped):
            token = sys.stdin.readline().strip()
            home = mounts['/home']
            os.makedirs(os.path.join(home, 'runner/.board'), exist_ok=True)
            if token:
                with open(os.path.join(home, 'runner/.board/workspace-token'), 'w') as f:
                    f.write(token + '\n')
            sys.exit(0)
        if 'measure-dump' in mapped:
            # The dumps here are stand-ins, which no pg_restore reads.
            print(json.dumps({'bytes': 7654321, 'entries': 1}))
            sys.exit(0)
        tool = [os.path.join(REPO, 'scripts/archive-tool.py') if x == '/opt/board-archive/archive-tool.py' else x for x in mapped]
        tool = [x for x in tool if x != '--with-chown']
        sys.exit(subprocess.run(['python3'] + tool).returncode)
    if entry == 'du':
        total = []
        for p in mapped[2:]:
            n = 0
            for d, _, files in os.walk(p):
                for f in files:
                    try:
                        n += os.lstat(os.path.join(d, f)).st_size
                    except OSError:
                        pass
            total.append(f'{n}\t{p}')
        print('\n'.join(total))
        sys.exit(0)
    if entry == 'df':
        print('Filesystem 1-blocks Used Available Capacity Mounted on')
        print(f"fake 1000000000000 0 {s.get('freeBytes', 500 * 1024 ** 3)} 0% /probe")
        sys.exit(0)
    if entry == 'cp':
        src, dst = mapped[-2].rstrip('.'), mapped[-1]
        # A copy into this volume fails half-way, as a full disk makes it.
        if s.get('failCopyTo') and dst.rstrip('/').endswith('/' + s['failCopyTo']):
            os.makedirs(os.path.join(dst, 'half'), exist_ok=True)
            print('cp: error writing: No space left on device', file=sys.stderr)
            sys.exit(1)
        shutil.copytree(src, dst, symlinks=True, dirs_exist_ok=True)
        sys.exit(0)
    if entry == 'sh':
        sys.exit(subprocess.run(['sh'] + mapped).returncode)
    print(f'fake docker: unknown entrypoint {entry}', file=sys.stderr)
    sys.exit(1)
print('fake docker: unknown command ' + ' '.join(a), file=sys.stderr)
sys.exit(1)
