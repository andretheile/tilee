#!/usr/bin/python3 -IB
# The file helpers that the image's scripts in runner/exec share: the flags a folder is opened with
# (never through a symbolic link), the refusal a script reports, a look at a name without following
# it, the removal of a folder without recursion and without following a link, a free name for what
# is moved aside (free_name), memory/ of the repo made the runner's again where another user put a
# folder of theirs in its place (keep_memory), and whether a path is a mount point. A script imports
# it from its own folder, as it imports board_home.py:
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


def free_name(parent, base):
    """
    The first of `base`, `base`-2 to `base`-999 that names nothing in the folder `parent`, for what
    is moved aside there. Refused when every one is taken: a rename onto a taken name would replace
    what has it, or fail halfway.
    """
    for name in (base, *(f'{base}-{n}' for n in range(2, 1000))):
        if lstat_at(parent, name) is None:
            return name
    raise Refused('EEXIST', f'{base} and {base}-2 to {base}-999 are all taken; remove those that are no longer needed')


MEMORY = 'memory'
MEMORY_MODE = 0o2770


def keep_memory(repo, owner, group):
    """
    Makes memory/ in the repo (`repo`, a descriptor of it) the folder of the assistant's notes: a
    folder of `owner` (the runner) and `group` (memory), mode 2770. The repo's owner, work, may not
    enter it, but may rename what is in the repo and make a folder of its own by that name; it cannot
    move memory/ into another folder (that would change memory/ itself), nor make a folder of
    `owner`. So:

      - memory/ of `owner` gets its group and mode, through its descriptor, and stays;
      - anything else by that name (a file, a link, a folder of another user) is moved aside, as
        memory.not-a-folder-<time> or memory.not-the-runners-<time>, and is neither entered nor
        taken over: what is in it may have been written or read by that user;
      - then the one folder of `owner` and `group` in the repo's top level, which is memory/ under
        another name, gets its name back; with none, or more than one, a new empty one is made.

    Every step goes through descriptors and is checked to be what was looked at: a user who renames
    meanwhile makes it fail with Refused, and never gets a folder of theirs under the name. Returns
    what it did: {'aside', 'restored' (names or None), 'made', 'mode' (bools), 'others' (the
    folders of `owner` and `group` left as they are, when there were several)}.
    """
    done = {'aside': None, 'restored': None, 'made': False, 'mode': False, 'others': []}
    try:
        fd = os.open(MEMORY, DIR_FLAGS, dir_fd=repo)
    except OSError:
        fd = None  # missing, a link, or not a folder
    if fd is not None:
        try:
            st = os.fstat(fd)
            if st.st_uid == owner:
                done['mode'] = _settle_memory(fd, st, group)
                return done
        finally:
            os.close(fd)
    st = lstat_at(repo, MEMORY)
    if st is not None:
        kind = 'not-the-runners' if stat.S_ISDIR(st.st_mode) else 'not-a-folder'
        aside = free_name(repo, f'{MEMORY}.{kind}-{int(st.st_mtime)}')
        os.rename(MEMORY, aside, src_dir_fd=repo, dst_dir_fd=repo)
        done['aside'] = aside
    own = []
    for name in sorted(os.listdir(repo)):
        if name == MEMORY:
            continue
        found = lstat_at(repo, name)
        if found is not None and stat.S_ISDIR(found.st_mode) and found.st_uid == owner and found.st_gid == group:
            own.append((name, found))
    if len(own) == 1:
        name, found = own[0]
        fd = os.open(name, DIR_FLAGS, dir_fd=repo)
        try:
            made = os.fstat(fd)
            if (made.st_dev, made.st_ino) != (found.st_dev, found.st_ino) or made.st_uid != owner:
                raise Refused('EAGAIN', f'{name} changed while memory/ was being put back')
            os.rename(name, MEMORY, src_dir_fd=repo, dst_dir_fd=repo)
        finally:
            os.close(fd)
        done['restored'] = name
    else:
        done['others'] = [name for name, _ in own]
        # Closed to everyone until it has its group and mode.
        os.mkdir(MEMORY, 0o700, dir_fd=repo)
        fd = os.open(MEMORY, DIR_FLAGS, dir_fd=repo)
        try:
            made = os.fstat(fd)
            # A folder this process did not make (another user's, put in its place meanwhile) is not taken.
            if made.st_uid != os.geteuid():
                raise Refused('EAGAIN', 'memory/ changed while it was being made')
            os.fchown(fd, owner, group)
            os.fchmod(fd, MEMORY_MODE)
        finally:
            os.close(fd)
        done['made'] = True
    # What the name holds now is the folder that was put there.
    fd = os.open(MEMORY, DIR_FLAGS, dir_fd=repo)
    try:
        now = os.fstat(fd)
        if (now.st_dev, now.st_ino) != (made.st_dev, made.st_ino) or now.st_uid != owner:
            raise Refused('EAGAIN', 'memory/ changed while it was being put right')
        _settle_memory(fd, now, group)
    finally:
        os.close(fd)
    return done


def _settle_memory(fd, st, group):
    """Gives memory/ (its descriptor and status) its group and mode; whether anything changed."""
    changed = False
    if st.st_gid != group:
        os.fchown(fd, -1, group)
        changed = True
    if stat.S_IMODE(os.fstat(fd).st_mode) != MEMORY_MODE:
        os.fchmod(fd, MEMORY_MODE)
        changed = True
    return changed


def mounted(path):
    """Whether `path` is a mount point of this process's mount namespace."""
    try:
        with open('/proc/self/mountinfo') as f:
            return any(len(line.split()) > 4 and line.split()[4] == path for line in f)
    except OSError:
        return False
