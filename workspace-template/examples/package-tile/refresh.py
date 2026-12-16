#!/usr/bin/env python3
# Refresh script of the scaffold for a tile around a package from PyPI (manual/package-tiles.md).
# example-sync is made up; copy this folder to widgets/<name>/ and fill the settings below from the
# package's contract, example_sync/contract.toml, which you read as data. connect.py and job.py import
# the settings and the helpers from here.
#
# It runs as the project's own user, with the package's commands first on PATH, at most 60 seconds:
# the migrations, one pass of the sync within its budget, then a few rows of the package's views (the
# contract's [database] views), read with SQL and stored as the tile's data with the set-up steps it
# already had. Before the first sign-in it does nothing. When the package says the sign-in is gone, it
# takes the sign-in step back; when it is busy (an import runs) or rate limited, the tile keeps its data
# and the refresh ends without failure.
#
# The sign-in is a secret, never a file of the file space, the database or the tile's data: before a
# command, the files the contract marks persistent go from the secret into a private folder of this
# run, and when the run ends, whatever its outcome, what the program changed there is stored back as the
# secret (bin/board secret update), unless the program said the sign-in is gone. The runner keeps that
# update whatever the run's outcome. The other files of that folder live for the run only. Nothing
# here prints a secret or anything the program says: only its own sentences.

import base64
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path

# ---- Settings, from the package's contract (example_sync/contract.toml) ----------------------------

# [secrets] env: what the sign-in reads, entered by the person as secrets of the same names.
SIGNIN_ENV = ['EXAMPLE_EMAIL', 'EXAMPLE_PASSWORD']
# [disk] token_dir_env, and the files of [secrets] outputs in it that are `persistent = true`: kept as
# this secret, which every script of the tile gets.
TOKEN_DIR_ENV = 'EXAMPLE_TOKEN_DIR'
PERSISTENT = ['session.json']
SESSION_SECRET = 'EXAMPLE_SESSION'
# [database] env, and [disk] data_dir_env: the folder for files that are no secret.
DATABASE_ENV = 'EXAMPLE_DATABASE_URL'
DATA_DIR_ENV = 'EXAMPLE_DATA_DIR'
# [settings] optional: fixed values for the variables you set; the rest keep the package's defaults.
EXTRA_ENV = {'EXAMPLE_NO_DOTENV': '1'}
# [settings] optional, the one of type iana_timezone: it gets the user's time zone, which the workspace
# gives every script as BOARD_TIME_ZONE. None when the package reads none.
TIME_ZONE_ENV = 'EXAMPLE_TZ'
# [database] migrate, and [commands].
MIGRATE = ['example', 'db', 'migrate', '--json']
LOGIN_START = ['example', 'login', '--json']
LOGIN_CODE = ['example', 'login', '--code', '-', '--json']
SYNC_ONCE = ['example', 'sync', 'once', '--budget-s', '25', '--json']
JOBS = {'import': ['example', 'sync', 'backfill', '--since', '{since}', '--json']}


def fill(answer):
    """What the tile fills into a job's places, from the person's answer to the job's question (widget.json,
    `ask`), which the job gets as BOARD_JOB_INPUT: here how many days back the import goes."""
    if answer is None:
        raise Failed('the job got no answer to its question (BOARD_JOB_INPUT): start it on the tile')
    if not answer.isdigit() or not 1 <= int(answer) <= 36500:
        raise Failed(f'the answer to the job\'s question is {answer[:20]!r}, not a number of days (BOARD_JOB_INPUT)')
    return {'since': (date.today() - timedelta(days=int(answer))).isoformat()}

# [commands] login_code_pattern, and what the page asks for when a code is needed.
CODE_PATTERN = r'^[0-9]{6}$'
CODE_LABEL = 'The code Example sent you'
# [commands] sync_once_budget_s; the overrun is for the one request under way when the budget ends (a
# package that keeps a reserve inside its budget ends well before it). Together: the sync's time.
SYNC_BUDGET_S, SYNC_OVERRUN_S = 25, 10
# [commands.exit_codes], the same for every command. None for an outcome the package does not have.
OK = 0
CODE_NEEDED = 3     # the sign-in waits for its code, also after a wrong one
NOT_FINISHED = 3    # an import stopped before its end; run again, it goes on
SIGNIN_NEEDED = 4   # the saved sign-in is gone or rejected
BUSY = 5            # another run of the package holds its lock
RATE_LIMITED = 75   # the service limits requests; try later
# What the tile shows: a few rows of the contract's views, never raw samples or a personal column
# ([database.view_columns]). Each row: label, value.
QUERY = """
    select to_char(day, 'YYYY-MM-DD') as label, items as value
    from daily where day > current_date - 28 order by day desc limit 28
"""
HEADLINE = "select coalesce(sum(items), 0) || ' items in four weeks' from daily where day > current_date - 28"
# The set-up steps (widget.json, "setup") that the scripts mark as done.
STEP_SIGNIN = 'signin'
STEP_JOBS = {'import': 'import'}

# ---- The tile's way to the board ----------------------------------------------------------------------

HERE = Path(__file__).resolve().parent
WIDGET = HERE.name
BOARD = str(HERE.parent.parent / 'bin' / 'board')
# A secret's value: at most 8 KB of text.
SECRET_MAX_BYTES = 8 * 1024
# A refresh's 60 seconds: the migrations, the sync, reading the views, bin/board, and 5 to spare. A
# migration that needs longer than MIGRATE_S runs in the sign-in or the job, which give it 60 seconds.
REFRESH_S, MIGRATE_S, READ_S, BOARD_S = 60, 10, 5, 5

# Stopped at its time (SIGTERM), a script still ends its run: the private folder goes.
signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))


class Failed(Exception):
    """A sentence of this script's own, for the person or the builder; never what a program printed."""


def board(*args, value=None):
    """bin/board, with `value` on stdin; its output is not passed on. Raises Failed when it refuses."""
    result = subprocess.run(['node', BOARD, *args], input=value, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise Failed(f'bin/board {args[0]} {args[1]} did not work (exit {result.returncode})')
    return result.stdout


def read_data():
    try:
        return json.loads(board('data', 'get', WIDGET))
    except (Failed, ValueError):
        return None


def steps_done(data):
    """The set-up steps the tile's data says are done: an object of ids to true, else none."""
    setup = data.get('setup') if isinstance(data, dict) else None
    if not isinstance(setup, dict) or not all(value is True for value in setup.values()):
        return {}
    return dict(setup)


def mark(step, done=True):
    """Marks a set-up step done (or not) in the tile's data, keeping the rest of it."""
    data = read_data()
    data = data if isinstance(data, dict) else {}
    setup = steps_done(data)
    if done:
        setup[step] = True
    else:
        setup.pop(step, None)
    data['setup'] = setup
    board('data', 'set', WIDGET, '-', value=json.dumps(data))


# ---- The sign-in's folder, its persistent files kept as a secret ----------------------------------


def pack(folder):
    """The persistent files as one text: JSON of each file's name and its bytes in base64; empty for none."""
    files = {}
    for name in PERSISTENT:
        path = folder / name
        if path.is_file() and not path.is_symlink():
            files[name] = base64.b64encode(path.read_bytes()).decode('ascii')
    return json.dumps({'v': 1, 'files': files}, separators=(',', ':'), sort_keys=True) if files else ''


def unpack(value, folder):
    """Writes what pack() made into `folder`. A value that is not one is left out: the sign-in is then gone."""
    try:
        files = json.loads(value)['files']
    except (ValueError, KeyError, TypeError):
        return
    if not isinstance(files, dict):
        return
    for name in PERSISTENT:
        content = files.get(name)
        if not isinstance(content, str):
            continue
        try:
            (folder / name).write_bytes(base64.b64decode(content, validate=True))
        except ValueError:
            continue
        (folder / name).chmod(0o600)


class Run:
    """
    The program's environment for one run: the sign-in's folder, the database's address, the fixed
    settings, the user's time zone, and (not for the sign-in) the tile's folder in the file space. At its end the sign-in's
    files are kept, unless it is the sign-in's own run (connect.py keeps them itself) or `signed_out`.
    """

    def __init__(self, signin=False):
        # A run of the sign-in gets the e-mail address and the password and starts from an empty folder.
        self.signin = signin
        self.signed_out = False
        self.private = Path(tempfile.mkdtemp(prefix='run-'))  # mode 0700, in the project's own TMPDIR
        self.tokens = self.private / 'tokens'
        self.tokens.mkdir(mode=0o700)
        self.env = {**os.environ, **EXTRA_ENV}
        if TIME_ZONE_ENV and os.environ.get('BOARD_TIME_ZONE'):
            self.env[TIME_ZONE_ENV] = os.environ['BOARD_TIME_ZONE']
        self.before = '' if signin else self.env.get(SESSION_SECRET, '')
        for name in [SESSION_SECRET, *SIGNIN_ENV]:
            self.env.pop(name, None)
        if signin:
            self.env.update({name: os.environ[name] for name in SIGNIN_ENV if os.environ.get(name)})
        else:
            unpack(self.before, self.tokens)
            self.env[DATA_DIR_ENV] = str(files_folder())
        self.env[TOKEN_DIR_ENV] = str(self.tokens)
        self.env[DATABASE_ENV] = database_address()

    def __enter__(self):
        return self

    def __exit__(self, failure, *_):
        try:
            if not self.signin and not self.signed_out:
                self.keep()
        except Failed:
            if failure is None:
                raise
        finally:
            shutil.rmtree(self.private, ignore_errors=True)

    def command(self, argv, timeout, fill=None, stdin=None):
        """
        Runs one of the package's commands, its places filled, with `stdin` (text) on its stdin or nothing;
        returns its exit code. What it prints stays here.
        """
        argv = [part.format_map(fill) for part in argv] if fill else argv
        given = {'input': stdin} if stdin is not None else {'stdin': subprocess.DEVNULL}
        try:
            return subprocess.run(argv, env=self.env, capture_output=True, text=True, timeout=max(1, timeout), **given).returncode
        except FileNotFoundError:
            raise Failed(f'the command {argv[0]} is not there: is the project set up?') from None
        except subprocess.TimeoutExpired:
            raise Failed(f'{argv[0]} took longer than {int(timeout)} seconds') from None

    def migrate(self, timeout=60):
        if self.command(MIGRATE, timeout) != OK:
            raise Failed('the migrations of example-sync failed')

    def keep(self):
        """Stores the persistent files back as the secret when they changed; returns whether there are any."""
        now = pack(self.tokens)
        if now and now != self.before:
            if len(now.encode('utf-8')) > SECRET_MAX_BYTES:
                raise Failed('what example-sync keeps of the sign-in is larger than a secret may be (8 KB)')
            board('secret', 'update', SESSION_SECRET, value=now)
        return bool(now)


def database_address():
    """The workspace's database, as a libpq address, with the project's schema alone on its search path: the
    project reaches nothing else of the database, not the schema public."""
    host = os.environ.get('PGHOST', '/run/board/db').replace('/', '%2F')
    database = os.environ.get('PGDATABASE', 'board')
    schema = os.environ.get('PROJECT_SCHEMA', 'public')
    return f'postgresql:///{database}?host={host}&options=-csearch_path%3D{schema}'


def files_folder():
    """The tile's folder in the file space, for files that are no secret; it counts toward the allowance."""
    folder = Path(os.environ.get('BOARD_FILES', '/files')) / WIDGET
    folder.mkdir(mode=0o2770, exist_ok=True)
    return folder


def shown():
    """What the tile shows, read from the package's views. psycopg finds the database by itself."""
    try:
        import psycopg  # in the image, and in the project's environment when the package needs it

        with psycopg.connect(connect_timeout=READ_S) as db:
            headline = db.execute(HEADLINE).fetchone()
            rows = db.execute(QUERY).fetchall()
    except Exception:  # noqa: BLE001 - its text may quote the database; the sentence below is enough
        raise Failed('the views of example-sync could not be read') from None
    return {
        'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'headline': str(headline[0]) if headline else '',
        'rows': [{'label': str(label), 'value': value if isinstance(value, (int, float)) else str(value)} for label, value in rows],
    }


# ---- One refresh ---------------------------------------------------------------------------------


def main():
    if MIGRATE_S + SYNC_BUDGET_S + SYNC_OVERRUN_S + READ_S + BOARD_S > REFRESH_S - 5:
        raise Failed(f'the sync of {SYNC_BUDGET_S} + {SYNC_OVERRUN_S} seconds does not fit into a refresh (manual/package-tiles.md)')
    if not os.environ.get(SESSION_SECRET):
        # Not signed in yet: the tile's set-up card asks for it.
        return
    with Run() as run:
        run.migrate(MIGRATE_S)
        answer = run.command(SYNC_ONCE, SYNC_BUDGET_S + SYNC_OVERRUN_S)
        if answer == SIGNIN_NEEDED:
            run.signed_out = True
            mark(STEP_SIGNIN, False)
            raise Failed('Example wants a new sign-in: sign in again on the tile')
        if answer in (BUSY, RATE_LIMITED):
            # The tile keeps its data and its time; the next refresh tries again.
            print(f'{WIDGET}: Example is busy or limits requests right now; the tile keeps its data', file=sys.stderr)
            return
        if answer != OK:
            raise Failed('one pass of example-sync failed')
        data = shown()
        data['setup'] = steps_done(read_data())
        board('data', 'set', WIDGET, '-', value=json.dumps(data))


if __name__ == '__main__':
    try:
        main()
    except Failed as failure:
        # The tile keeps its last data and says that the refresh failed.
        print(f'{WIDGET} refresh failed: {failure}', file=sys.stderr)
        sys.exit(1)
