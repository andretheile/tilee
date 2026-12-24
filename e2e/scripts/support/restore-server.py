#!/usr/bin/env python3
# A stand-in for docker and, inside the workspace's container, for psql, pg_restore and pg_dump, so
# that scripts/restore-database and scripts/backup run whole without a server. Which one it is comes
# from the name it is called by (links in a folder on PATH). `docker exec` runs the command here,
# with these stand-ins on PATH; board-db's own commands are played. State and a log of what was
# asked: files in $FAKE_STATE.
#
#   schemas-now   the projects' schemas board-db names, one per line
#   toc           what `pg_restore --list` says of the dump
#   schema-fails  board-db schema fails for every name
#   tables-now    "<project> <tables>" lines: the tables each project has now
#   slot          the slot that holds the project (--project)
#   dependents    what depends on the project's schema (--project)
#   restore-fails pg_restore fails, as when a run made a table meanwhile
#   put-back-fails  the transaction that puts the schema set aside back fails (--project)
#   lend-fails    lending restore a project's owner role fails
#   restore-temp  written: the temp_file_limit a loan gives restore
#   log           one line per thing asked
import os
import re
import subprocess
import sys

S = os.environ['FAKE_STATE']
me = os.path.basename(sys.argv[0])
args = sys.argv[1:]


def log(line):
    with open(os.path.join(S, 'log'), 'a') as f:
        f.write(line + '\n')


def read(name, default=''):
    p = os.path.join(S, name)
    return open(p).read() if os.path.exists(p) else default


def option(prefix):
    for i, a in enumerate(args):
        if a == '-v' and i + 1 < len(args) and args[i + 1].startswith(prefix + '='):
            return args[i + 1][len(prefix) + 1:]
    return None


if me == 'docker':
    if args[:2] == ['container', 'inspect']:
        fmt = args[3] if args[2] == '-f' else ''
        name = args[-1]
        if name == 'board-hub':
            print('false')
        elif fmt == '{{.State.Running}}':
            print('true')
        elif 'Config.Env' in fmt:
            print('BOARD_ALLOWANCE=100000000')
        sys.exit(0)
    if args[:2] == ['volume', 'inspect']:
        sys.exit(0)
    if args[0] == 'exec':
        i = 1
        while args[i].startswith('-'):
            i += 1 if args[i] in ('-i', '--interactive') else 2
        cmd = args[i + 1:]
        if 'board-db-presence' in cmd:
            print('present')
            sys.exit(0)
        if len(cmd) >= 4 and cmd[2].endswith('/board-db'):
            if cmd[3] == 'schemas':
                sys.stdout.write(read('schemas-now'))
                sys.exit(0)
            if cmd[3] == 'schema':
                log('board-db schema ' + cmd[4])
                if os.path.exists(os.path.join(S, 'schema-fails')):
                    print('board-db: the schema could not be made (stand-in)', file=sys.stderr)
                    sys.exit(1)
                sys.exit(0)
            sys.exit(0)
        sys.exit(subprocess.run(cmd).returncode)
    print('fake docker: ' + ' '.join(args), file=sys.stderr)
    sys.exit(2)

if me == 'pg_dump':
    log('pg_dump ' + ' '.join(args))
    sys.stdout.write('PGDMP a stand-in dump')
    sys.exit(0)

if me == 'pg_restore':
    if '--list' in args:
        toc = read('toc').splitlines()
        wanted = [a[len('--schema='):] for a in args if a.startswith('--schema=')]
        if not wanted:
            print('\n'.join(toc))
            sys.exit(0)
        # As pg_restore selects: the entries in one of the schemas, never a schema's own entry.
        entry = re.compile(r'^[0-9]+; [0-9]+ [0-9]+ (TABLE DATA|SEQUENCE SET|MATERIALIZED VIEW|[A-Z]+) (\S+) ')
        for line in toc:
            m = entry.match(line)
            if line.startswith(';') or (m and m.group(2) in wanted and not (m.group(1) == 'ACL' and '--no-privileges' in args)):
                print(line)
        sys.exit(0)
    used = [a[len('--use-list='):] for a in args if a.startswith('--use-list=')]
    who = next((a for a in args if a.startswith('--role=')), '--username=backup')
    with open(os.path.join(S, 'restored-list'), 'a') as f:
        f.write(''.join(f'{who[2:]}: {line}\n' for line in open(used[0]).read().splitlines()))
    sys.stdin.buffer.read()
    log('pg_restore ' + ' '.join(a for a in args if not a.startswith('--use-list=')))
    if os.path.exists(os.path.join(S, 'restore-fails')):
        print('pg_restore: error: could not execute query: ERROR:  relation "runs" already exists', file=sys.stderr)
        sys.exit(1)
    sys.exit(0)

if me == 'psql':
    who = next((a[len('--username='):] for a in args if a.startswith('--username=')), 'db')
    commands = [args[i + 1] for i, a in enumerate(args) if a == '-c']
    query = '\n'.join(commands) if commands else sys.stdin.read()
    # As the real psql: a -c is sent as it is, without its variables put in.
    if any(re.search(r":'[a-z_]+'|:\"[a-z_]+\"", c) for c in commands):
        print('ERROR:  syntax error at or near ":"', file=sys.stderr)
        sys.exit(3)
    if who == 'restore':
        if 'session_user' in query:
            print('restore restore 0')
        sys.exit(0)
    if who == 'backup':
        if 'session_user' in query:
            print('backup board_rw')
        elif 'pg_stat_activity' in query:
            print('0')
        elif 'string_agg' in query:
            print('counts of ' + (option('schemas') or ''))
        elif 'large objects' in query:
            print('0 large objects; 8 kB in all')
        elif 'The tables of each project' in query:
            log('tables of ' + (option('schemas') or ''))
            sys.stdout.write(read('tables-now'))
        elif 'board_restore_functions' in query:
            log('functions of public')
            print('f')
            print('opened 2 of 3')
        sys.exit(0)
    if 'lend_restore(:' in query:
        log('lend ' + (option('name') or ''))
        with open(os.path.join(S, 'restore-temp'), 'w') as f:
            f.write(option('kb') or '')
        if os.path.exists(os.path.join(S, 'lend-fails')):
            print('ERROR:  the loan failed (stand-in)', file=sys.stderr)
            sys.exit(3)
    elif 'lend_restore(null)' in query:
        log('lend back')
    elif 'DROP SCHEMA %I' in query:
        log('remove schemas=' + (option('schemas') or ''))
    elif 'RENAME TO :"aside"' in query:
        log('set aside ' + (option('name') or '') + ' slot=' + (option('slot') or ''))
    elif 'RENAME TO :"name"' in query:
        log('put aside back ' + (option('aside') or ''))
        if os.path.exists(os.path.join(S, 'put-back-fails')):
            print('ERROR:  canceling statement due to lock timeout', file=sys.stderr)
            sys.exit(3)
    elif 'backup IN DATABASE board RESET ALL' in query and 'temp_file_limit' in query:
        log('unlimit')
    elif 'DROP SCHEMA :"aside"' in query:
        log('drop aside ' + (option('aside') or ''))
    elif 'DROP SCHEMA IF EXISTS :"name"' in query:
        log('drop ' + (option('name') or ''))
    elif 'board.slots' in query:
        sys.stdout.write(read('slot'))
    elif '-before-restore' in query:
        pass
    elif 'pg_pend' in query or 'pg_depend' in query:
        sys.stdout.write(read('dependents'))
    elif 'pg_ls_tmpdir' in query:
        print('1000 0')
    elif 'pg_database_size' in query:
        print('1000 -1')
    elif 'count(' in query:
        print('0')
    sys.exit(0)

sys.exit(2)
