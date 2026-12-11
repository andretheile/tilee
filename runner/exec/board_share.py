#!/usr/bin/python3 -IB
# What a CLI's own file tools wrote, made writable for the group. The Antigravity CLI makes a new
# file, and a new folder, that only its own user can write, whatever the umask (seen with 1.5.17:
# mode 644 and 755). With its commands handed to work and quiet, a command of the same run could
# then not change such a file in place or put anything into such a folder, nor could another agent's
# tools, a script or a job. This program, started as that CLI's user by its service
# (board-agy-share, by its full path), gives the group its right to write, and a folder the
# set-group-id mark (so that what is made in it keeps its group), for what that user owns in the
# repo and in the temporary folders of the two kinds of run.
#
#   board-agy-share --path <absolute path> [--path ...]   the named paths, and their folders up to the top
#   board-agy-share --all                                 everything below the tops
#   (--top <folder>, repeated: other tops, for the tests on one machine; the runner passes none)
#
# It takes nothing from a run but paths, and trusts nothing it finds there: work, which may change
# the repo and the builder's temporary folder at the same time, is assumed hostile.
#
#   - Every part of a path is opened from the descriptor of the folder above, without following a
#     link (O_NOFOLLOW); a link is never changed and never followed, also not a link in place of a
#     folder on the way.
#   - What is changed is the entry that was opened: it is looked at with lstat, opened without
#     following a link, and only when the opened descriptor is still the same entry (device and inode)
#     is its mode changed, through that descriptor (fchmod). A path swapped in between is left alone.
#   - Only regular files and folders, only those of this program's own user, only on the top's file
#     system, and only those whose group is the group of the folder they are in (what the CLI makes
#     in the repo gets the repo's group by the folder's mark; a file brought in from its home has its
#     own group). A regular file with more than one name (a hard link: work could make one to a file of
#     the CLI's elsewhere) is left alone.
#   - Nothing in or below a folder named .git, anywhere.
#   - The folder of a top itself is never changed; a named path outside every top is refused.
#   - A tree deeper than 256 folders or with more than two million entries is given up, and says so.
#
# Prints {"changed": <n>, "skipped": {<why>: <n>, ...}} and exits 0, or says why not and exits 2 (a
# wrong argument) or 3.

import errno
import json
import os
import stat
import sys

TOPS = ('/workspace', '/tmp/board/builder', '/tmp/board/assistant')
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC
MAX_DEPTH = 256
MAX_ENTRIES = 2_000_000
GIT = '.git'


class Refused(Exception):
    pass


def lstat_at(parent, name):
    try:
        return os.lstat(name, dir_fd=parent)
    except FileNotFoundError:
        return None


def open_entry(parent, name):
    """
    The entry `name` in the folder `parent`, opened without following a link: (descriptor, stat) or
    (None, why). The descriptor is the entry lstat saw, or nothing is opened.
    """
    st = lstat_at(parent, name)
    if st is None:
        return None, 'missing'
    if stat.S_ISLNK(st.st_mode):
        return None, 'link'
    if stat.S_ISDIR(st.st_mode):
        flags = DIR_FLAGS
    elif stat.S_ISREG(st.st_mode):
        flags = FILE_FLAGS
    else:
        return None, 'other-kind'
    try:
        fd = os.open(name, flags, dir_fd=parent)
    except OSError as e:
        return None, 'link' if e.errno == errno.ELOOP else 'unopenable'  # a link put there meanwhile
    now = os.fstat(fd)
    if (now.st_dev, now.st_ino) != (st.st_dev, st.st_ino) or stat.S_IFMT(now.st_mode) != stat.S_IFMT(st.st_mode):
        os.close(fd)
        return None, 'swapped'
    return fd, now


def share(fd, st, parent_gid, dev, me):
    """Gives the group write (and a folder the set-group-id mark) to the entry open on `fd`, if it may."""
    if st.st_uid != me:
        return 'not-own'
    if st.st_dev != dev:
        return 'other-file-system'
    if st.st_gid != parent_gid:
        return 'other-group'
    mode = stat.S_IMODE(st.st_mode)
    if stat.S_ISREG(st.st_mode):
        if st.st_nlink != 1:
            return 'hard-link'
        want = mode | stat.S_IWGRP
    elif stat.S_ISDIR(st.st_mode):
        want = mode | stat.S_IWGRP | stat.S_ISGID
    else:
        return 'other-kind'
    if want == mode:
        return 'as-is'
    os.fchmod(fd, want)
    return 'changed'


class Tally:
    def __init__(self):
        self.changed = 0
        self.skipped = {}
        self.entries = 0

    def note(self, why):
        if why == 'changed':
            self.changed += 1
        else:
            self.skipped[why] = self.skipped.get(why, 0) + 1

    def count(self):
        self.entries += 1
        if self.entries > MAX_ENTRIES:
            raise Refused(f'more than {MAX_ENTRIES} entries')

    def answer(self):
        return {'changed': self.changed, 'skipped': dict(sorted(self.skipped.items()))}


def open_top(top):
    fd = os.open(top, DIR_FLAGS)
    return fd, os.fstat(fd)


def share_all(top, me, tally):
    """Everything below `top`, without recursion, links or .git."""
    top_fd, top_st = open_top(top)
    stack = [(top_fd, top_st.st_gid, iter(sorted(os.listdir(top_fd))))]
    try:
        while stack:
            fd, gid, entries = stack[-1]
            descended = False
            for name in entries:
                tally.count()
                if name == GIT:
                    tally.note('git')
                    continue
                child, st = open_entry(fd, name)
                if child is None:
                    tally.note(st)
                    continue
                keep = False
                try:
                    tally.note(share(child, st, gid, top_st.st_dev, me))
                    if stat.S_ISDIR(st.st_mode) and st.st_dev == top_st.st_dev:
                        if len(stack) >= MAX_DEPTH:
                            raise Refused(f'{top} is more than {MAX_DEPTH} folders deep')
                        stack.append((child, st.st_gid, iter(sorted(os.listdir(child)))))
                        keep = descended = True
                finally:
                    if not keep:
                        os.close(child)
                if descended:
                    break
            if descended:
                continue
            fd, _, _ = stack.pop()
            os.close(fd)
    finally:
        for fd, _, _ in stack:
            os.close(fd)


def top_of(path, tops):
    """The top a named path lies below, and its parts below it; refused when it lies below none."""
    if not path.startswith('/') or '\0' in path:
        raise Refused(f'{path!r} is not an absolute path')
    clean = os.path.normpath(path)
    for top in tops:
        t = os.path.normpath(top)
        if clean.startswith(t.rstrip('/') + '/'):
            return t, [p for p in clean[len(t):].split('/') if p]
    raise Refused(f'{path!r} is not in the repo or a temporary folder of a run')


def share_path(path, tops, me, tally):
    """The named path and every folder on the way to it below its top, each as it is opened."""
    top, parts = top_of(path, tops)
    if GIT in parts:
        tally.note('git')
        return
    fd, top_st = open_top(top)
    gid = top_st.st_gid
    try:
        for i, name in enumerate(parts):
            child, st = open_entry(fd, name)
            if child is None:
                tally.note(st)
                return
            tally.note(share(child, st, gid, top_st.st_dev, me))
            last = i == len(parts) - 1
            if last or not stat.S_ISDIR(st.st_mode) or st.st_dev != top_st.st_dev:
                os.close(child)
                if not last:
                    tally.note('not-a-folder' if not stat.S_ISDIR(st.st_mode) else 'other-file-system')
                return
            os.close(fd)
            fd, gid = child, st.st_gid
    finally:
        os.close(fd)


def main(program, argv, tops=TOPS):
    paths, every, given_tops = [], False, []
    args = list(argv)
    while args:
        flag = args.pop(0)
        if flag == '--all':
            every = True
        elif flag in ('--path', '--top') and args:
            (paths if flag == '--path' else given_tops).append(args.pop(0))
        else:
            print(f'{program}: unknown argument {flag!r}', file=sys.stderr)
            return 2
    if every == bool(paths):
        print(f'{program}: name paths with --path, or --all', file=sys.stderr)
        return 2
    tops = tuple(given_tops) or tops
    me = os.getuid()
    tally = Tally()
    try:
        if every:
            for top in tops:
                if os.path.isdir(top):
                    share_all(top, me, tally)
        else:
            for path in paths:
                try:
                    share_path(path, tops, me, tally)
                except FileNotFoundError:
                    tally.note('missing')
        print(json.dumps(tally.answer()))
        return 0
    except (Refused, OSError) as e:
        print(f'{program}: {e}', file=sys.stderr)
        return 3
