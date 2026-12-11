#!/usr/bin/python3 -IB
# What the image's login programs share: board-agy-login for
# the Antigravity CLI and board-copilot-login for GitHub Copilot CLI. Each is started by the runner
# through its CLI user's service, by its full path, so it runs as that user, in its home; each knows
# the one file in which its CLI keeps its login and how a login looks there.
#
#   <program> status [--home <folder>]     whether the file holds what a login needs
#   <program> sign-out [--home <folder>]   removes that one file
#
# It prints one line of JSON, and nothing of the file's content, ever:
#
#   status    {"state": "signed-in", "stamp": "<16 hex digits>"}    stamp: of the file's inode, time
#                                                                    and size, so that the runner can
#                                                                    tell this login from a later one
#             {"state": "signed-out", "why": "<a fixed word>"}
#             {"state": "unknown", "why": "<a fixed word>"}          a form the runner does not know
#   sign-out  {"removed": true | false}                              false: there was nothing to remove
#
# and exits 0, or says why not on stderr and exits 3. It follows no symbolic link: each folder is
# opened with O_NOFOLLOW from a descriptor of the one above, and the file with O_NOFOLLOW too. A link
# where a folder on the way or the file itself should be is a form the runner does not know
# ("unknown", why "link"); a sign-out removes such a link itself (never its target), so that the CLI
# no longer finds a login by that path. A sign-out removes nothing else: not the folders, not the
# CLI's other files. --home is for the tests on one machine; the runner passes none.

import hashlib
import json
import os
import pwd
import stat
import sys

DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


class Refused(Exception):
    pass


class Login:
    """
    One CLI's login file: the folders below the home, the file, its largest size, and `decide`, which
    takes the file's bytes and answers {"state": "signed-in"} or a state with a fixed `why`. `decide`
    must keep nothing of what it read and never put any of it into its answer.
    """

    def __init__(self, program, folders, file, max_bytes, decide):
        self.program = program
        self.folders = tuple(folders)
        self.file = file
        self.max_bytes = max_bytes
        self.decide = decide


def lstat_at(parent, name):
    try:
        return os.lstat(name, dir_fd=parent)
    except FileNotFoundError:
        return None


def walk(home, folders):
    """
    The folder that holds the file, as a descriptor, or a reason why there is none: ('missing', name)
    when a folder on the way is not there, ('link', name) when it is a link, ('not-a-folder', name).
    """
    try:
        fd = os.open(home, DIR_FLAGS)
    except OSError as e:
        raise Refused(f'the home {home} cannot be opened as a folder without following a link ({e.strerror})')
    for name in folders:
        st = lstat_at(fd, name)
        if st is None:
            os.close(fd)
            return None, ('missing', name)
        if stat.S_ISLNK(st.st_mode):
            return fd, ('link', name)
        if not stat.S_ISDIR(st.st_mode):
            os.close(fd)
            return None, ('not-a-folder', name)
        try:
            child = os.open(name, DIR_FLAGS, dir_fd=fd)
        except OSError:
            os.close(fd)
            return None, ('unreadable', name)
        os.close(fd)
        fd = child
    return fd, None


def status(login, home):
    folder, problem = walk(home, login.folders)
    if problem:
        if folder is not None:
            os.close(folder)
        kind = problem[0]
        if kind == 'missing':
            return {'state': 'signed-out', 'why': 'no-file'}
        if kind == 'link':
            return {'state': 'unknown', 'why': 'link'}
        if kind == 'not-a-folder':
            return {'state': 'unknown', 'why': 'not-a-folder'}
        return {'state': 'unknown', 'why': 'unreadable'}
    try:
        st = lstat_at(folder, login.file)
        if st is None:
            return {'state': 'signed-out', 'why': 'no-file'}
        if stat.S_ISLNK(st.st_mode):
            return {'state': 'unknown', 'why': 'link'}
        if not stat.S_ISREG(st.st_mode):
            return {'state': 'unknown', 'why': 'not-a-file'}
        try:
            fd = os.open(login.file, FILE_FLAGS, dir_fd=folder)
        except OSError:
            return {'state': 'unknown', 'why': 'unreadable'}
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                return {'state': 'unknown', 'why': 'not-a-file'}
            if st.st_uid != os.getuid():
                return {'state': 'unknown', 'why': 'not-own'}
            if st.st_size > login.max_bytes:
                return {'state': 'unknown', 'why': 'too-big'}
            chunks, size = [], 0
            while True:
                chunk = os.read(fd, 8192)
                if not chunk:
                    break
                size += len(chunk)
                if size > login.max_bytes:
                    return {'state': 'unknown', 'why': 'too-big'}
                chunks.append(chunk)
        finally:
            os.close(fd)
    finally:
        os.close(folder)
    data = b''.join(chunks)
    chunks = None
    try:
        answer = login.decide(data)
    finally:
        data = None
    if answer.get('state') != 'signed-in':
        return answer
    stamp = hashlib.sha256(f'{st.st_dev}:{st.st_ino}:{st.st_mtime_ns}:{st.st_size}'.encode()).hexdigest()[:16]
    return {'state': 'signed-in', 'stamp': stamp}


def sign_out(login, home):
    folder, problem = walk(home, login.folders)
    if problem:
        kind, name = problem
        if kind == 'link':
            # The link itself goes, never what it points to: then no login is found by this path.
            try:
                os.unlink(name, dir_fd=folder)
            finally:
                os.close(folder)
            return {'removed': True}
        if kind == 'missing':
            return {'removed': False}
        raise Refused(f'{name} on the way to the login is not a folder; an administrator has to look at it')
    try:
        st = lstat_at(folder, login.file)
        if st is None:
            return {'removed': False}
        if stat.S_ISDIR(st.st_mode):
            raise Refused(f'{login.file} is a folder, not a login; an administrator has to look at it')
        # A link is removed as itself; its target stays untouched.
        os.unlink(login.file, dir_fd=folder)
        return {'removed': True}
    finally:
        os.close(folder)


def json_object(data):
    """The file's bytes as a JSON object, or the `why` of a form the runner does not know."""
    try:
        value = json.loads(data.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        return None, 'not-json'
    if not isinstance(value, dict):
        return None, 'not-an-object'
    return value, None


def main(login, argv):
    args = list(argv)
    if not args or args[0] not in ('status', 'sign-out'):
        print(f'{login.program}: status or sign-out, please', file=sys.stderr)
        return 2
    what = args.pop(0)
    home = None
    while args:
        flag = args.pop(0)
        if flag == '--home' and args:
            home = args.pop(0)
        else:
            print(f'{login.program}: unknown argument {flag!r}', file=sys.stderr)
            return 2
    if home is None:
        home = pwd.getpwuid(os.getuid()).pw_dir
    try:
        print(json.dumps(status(login, home) if what == 'status' else sign_out(login, home)))
        return 0
    except (Refused, OSError) as e:
        print(f'{login.program}: {e}', file=sys.stderr)
        return 3
