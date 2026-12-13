#!/usr/bin/python3 -IB
# The file helpers that the image's scripts in runner/exec share: the flags a folder is opened with
# (never through a symbolic link), the refusal a script reports, a look at a name without following
# it, the removal of a folder without recursion and without following a link, and whether a path is
# a mount point. A script imports it from its own folder, as it imports board_home.py:
#
#   sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
#   from board_fs import DIR_FLAGS, Refused  # noqa: E402
#
# It imports nothing but Python's own modules, so that every script still starts under `python3 -I`.

import os
import stat

DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
# What remove_tree takes apart at most: folders deep, and entries in all.
MAX_DEPTH = 256
MAX_ENTRIES = 200_000


class Refused(Exception):
    """
    What a script refuses, with its text: Refused(text), or Refused(code, text) where the script's
    caller reads a code too (an errno name such as 'ELOOP'). str() is the text either way.
    """

    def __init__(self, *args):
        self.code, self.message = (None, *args) if len(args) == 1 else args
        super().__init__(self.message)


def lstat_at(parent, name):
    """The status of `name` in the folder `parent`, a link's own; None when there is none."""
    try:
        return os.lstat(name, dir_fd=parent)
    except FileNotFoundError:
        return None


def remove_tree(parent, name):
    """Removes the folder `name` in `parent` and everything in it, without recursion or links."""
    top = os.open(name, DIR_FLAGS, dir_fd=parent)
    stack = [(top, iter(sorted(os.listdir(top))), name)]
    count = 0
    while stack:
        fd, entries, _ = stack[-1]
        descended = False
        for entry in entries:
            count += 1
            if count > MAX_ENTRIES:
                raise Refused('E2BIG', f'{name} holds more than {MAX_ENTRIES} entries')
            st = lstat_at(fd, entry)
            if st is None:
                continue
            if stat.S_ISDIR(st.st_mode):
                if len(stack) >= MAX_DEPTH:
                    raise Refused('ELOOP', f'{name} is more than {MAX_DEPTH} folders deep')
                child = os.open(entry, DIR_FLAGS, dir_fd=fd)
                stack.append((child, iter(sorted(os.listdir(child))), entry))
                descended = True
                break
            os.unlink(entry, dir_fd=fd)
        if descended:
            continue
        fd, _, own = stack.pop()
        os.close(fd)
        os.rmdir(own, dir_fd=stack[-1][0] if stack else parent)


def mounted(path):
    """Whether `path` is a mount point of this process's mount namespace."""
    try:
        with open('/proc/self/mountinfo') as f:
            return any(len(line.split()) > 4 and line.split()[4] == path for line in f)
    except OSError:
        return False
