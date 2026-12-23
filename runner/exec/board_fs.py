#!/usr/bin/python3 -IB
# The file helpers that the image's scripts in runner/exec share: the flags a folder is opened with
# (never through a symbolic link), the refusal a script reports, a look at a name without following
# it, the removal of a folder without recursion and without following a link, a free name for what
# is moved aside (free_name), memory/ of the repo made the runner's again where another user put a
# folder of theirs in its place (keep_memory), the sets of notes in it, of which a run finds only its
# own open (settle_notes), and whether a path is a mount point. A script imports it from its own
# folder, as it imports board_home.py:
#
#   sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
#   from board_fs import DIR_FLAGS, Refused  # noqa: E402
#
# It imports nothing but Python's own modules, so that every script still starts under `python3 -I`.

import errno
import os
import re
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
# memory/ and memory/tiles/: the group memory passes through and looks, and only the runner makes,
# renames or removes anything there, so that no run can put one tile's notes in another's place.
MEMORY_MODE = 0o2750
# The sets of notes: memory/board/, and memory/tiles/<key>/ per tile's or folder's chat.
NOTES_BOARD = 'board'
NOTES_TILES = 'tiles'
NOTES_KEY = re.compile(r'[a-z0-9][a-z0-9-]{0,39}')
# A set that the run going now may use, and every other one: then only the runner gets past it.
NOTES_OPEN = 0o2770
NOTES_CLOSED = 0o2700


def keep_memory(repo, owner, group):
    """
    Makes memory/ in the repo (`repo`, a descriptor of it) the folder of the assistant's notes: a
    folder of `owner` (the runner) and `group` (memory), mode 2750. The repo's owner, work, may not
    enter it, but may rename what is in the repo and make a folder of its own by that name; it cannot
    move memory/ into another folder (that would change memory/ itself), nor make a folder of
    `owner`. So:

      - memory/ of `owner` gets its group and mode, through its descriptor, and stays;
      - anything else by that name (a file, a link, a folder of another user) is moved aside, as
        memory.not-a-folder-<time> or memory.not-the-runners-<time>, and is neither entered nor
        taken over: what is in it may have been written or read by that user;
      - then the one folder of `owner` and `group` in the repo's top level, which is memory/ under
        another name, gets its name back; with none, or more than one, a new empty one is made, and
        those there are closed to everyone but `owner`.

    Every step goes through descriptors and is checked to be what was looked at: a user who renames
    meanwhile makes it fail with Refused, and never gets a folder of theirs under the name. Returns
    what it did: {'aside', 'restored' (names or None), 'made', 'mode' (bools), 'others' (the
    folders of `owner` and `group` left where they are, when there were several)}.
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
        for name in done['others']:
            _close(repo, name, owner)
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


def _settle_memory(fd, st, group, mode=MEMORY_MODE):
    """Gives a folder of the notes (its descriptor and status) its group and mode; whether anything changed."""
    changed = False
    if st.st_gid != group:
        os.fchown(fd, -1, group)
        changed = True
    if stat.S_IMODE(os.fstat(fd).st_mode) != mode:
        os.fchmod(fd, mode)
        changed = True
    return changed


def _close(parent, name, owner):
    """Closes the folder `name` of `owner` in `parent` to everyone else; what is no such folder any more stays."""
    fd = os.open(name, DIR_FLAGS, dir_fd=parent)
    try:
        if os.fstat(fd).st_uid == owner:
            os.fchmod(fd, NOTES_CLOSED)
    finally:
        os.close(fd)


def _owners_folder(parent, name, owner):
    """A descriptor of the folder `name` of `owner` in `parent`; None when it is missing or anything else."""
    st = lstat_at(parent, name)
    if st is None or not stat.S_ISDIR(st.st_mode) or st.st_uid != owner:
        return None
    fd = os.open(name, DIR_FLAGS, dir_fd=parent)
    if os.fstat(fd).st_uid != owner:
        os.close(fd)
        raise Refused('EAGAIN', f'{name} changed while the notes were being put in order')
    return fd


def _notes_folder(parent, name, owner, group):
    """
    A descriptor of the folder `name` of `owner` in `parent`, a folder that only `owner` can write.
    Made, closed, when it is missing; anything else by that name gets a free name beside it first.
    """
    fd = _owners_folder(parent, name, owner)
    if fd is not None:
        return fd
    if lstat_at(parent, name) is not None:
        os.rename(name, free_name(parent, name), src_dir_fd=parent, dst_dir_fd=parent)
    os.mkdir(name, 0o700, dir_fd=parent)
    fd = os.open(name, DIR_FLAGS, dir_fd=parent)
    os.fchown(fd, owner, group)
    os.fchmod(fd, NOTES_CLOSED)
    return fd


def settle_notes(memory, owner, group, run=None):
    """
    Puts the notes in memory/ in order (`memory`, a descriptor of it as keep_memory leaves it: a
    folder of `owner`, the runner, in which nobody else can make, rename or remove anything), and
    opens those of one run.

      - memory/board/ holds the notes of the board's chat, memory/tiles/<key>/ those of the chat of
        that tile or folder. Each is a folder of `owner` and `group`: 2770 while a run may use it,
        2700 otherwise, when the kernel lets nobody but `owner` into it, whatever path they know.
      - Everything else in memory/, and in memory/tiles/, moves whole into memory/board/: the notes
        from before there were sets, whichever chat wrote them. Nothing is entered, overwritten or
        removed; a name that is taken gets a number. One rename per entry: stopped half-way, the rest
        moves the next time. A folder of another user that its group may not write can be moved only
        with root's rights (board-prep has them): it stays, and is named in `stuck`.

    `run` says which sets are open afterwards: {'own': None (the board's) or a key, 'read': 'all' or
    a list of keys, 'make': keys whose sets are made too when they are missing (for the board's chat,
    which cannot make one itself)}, its own set made like them; 'closed' closes every one; None (the volumes
    are being prepared, perhaps beside a running workspace) leaves each as open as it is. What is to be
    closed is closed first. Returns {'moved' (how many entries), 'stuck' (names)}.
    """
    key, make = None, []
    if isinstance(run, dict):
        key, read, make = run.get('own'), run.get('read'), run.get('make', [])
        if not isinstance(make, list):
            raise Refused('EINVAL', 'the sets to make are a list of keys')
        for k in [key] * (key is not None) + (read if isinstance(read, list) else []) + make:
            if not isinstance(k, str) or not NOTES_KEY.fullmatch(k):
                raise Refused('EINVAL', f'not the key of a tile or folder: {k!r:.80}')
        if read != 'all' and not isinstance(read, list):
            raise Refused('EINVAL', 'a run\'s notes need "read": "all" or a list of keys')
    elif run not in (None, 'closed'):
        raise Refused('EINVAL', f'not the notes of a run: {run!r:.80}')

    def wanted(name, now):
        """The mode of the set of `name` (None: the board's), which has the mode `now`."""
        if run is None:
            return NOTES_OPEN if now == NOTES_OPEN else NOTES_CLOSED
        if run == 'closed':
            return NOTES_CLOSED
        return NOTES_OPEN if read == 'all' or name == key or (name is not None and name in read) else NOTES_CLOSED

    def settle(name, only_closing):
        """Gives one set its mode; with `only_closing` only one that is to be closed."""
        fd = os.dup(board) if name is None else _owners_folder(tiles, name, owner)
        if fd is None:
            raise Refused('EAGAIN', f'the notes of {name} changed while they were being put in order')
        try:
            st = os.fstat(fd)
            mode = wanted_modes.setdefault(name, wanted(name, stat.S_IMODE(st.st_mode)))
            # memory/board/ is closed too while something moves into it, so that no name is taken meanwhile.
            if mode == NOTES_CLOSED or (only_closing and name is None and strays):
                _settle_memory(fd, st, group, NOTES_CLOSED)
            elif not only_closing:
                _settle_memory(fd, st, group, mode)
        finally:
            os.close(fd)

    wanted_modes = {}
    moved, stuck = 0, []
    board = _notes_folder(memory, NOTES_BOARD, owner, group)
    tiles = None
    try:
        tiles = _notes_folder(memory, NOTES_TILES, owner, group)
        _settle_memory(tiles, os.fstat(tiles), group)
        for k in [key] * (key is not None) + make:
            os.close(_notes_folder(tiles, k, owner, group))
        sets = [None]
        strays = [(memory, name) for name in sorted(os.listdir(memory)) if name not in (NOTES_BOARD, NOTES_TILES)]
        for name in sorted(os.listdir(tiles)):
            st = lstat_at(tiles, name)
            if NOTES_KEY.fullmatch(name) and stat.S_ISDIR(st.st_mode) and st.st_uid == owner:
                sets.append(name)
            else:
                strays.append((tiles, name))
        for name in sets:
            settle(name, only_closing=True)
        for parent, name in strays:
            try:
                os.rename(name, free_name(board, name), src_dir_fd=parent, dst_dir_fd=board)
                moved += 1
            except OSError as e:
                if e.errno not in (errno.EACCES, errno.EPERM):
                    raise
                stuck.append(name)
        # What could not be moved lies open to every run that gets into memory/.
        if stuck and isinstance(run, dict) and read != 'all':
            raise Refused('EACCES', f'{", ".join(stuck[:5])} in memory/ could not be moved to memory/{NOTES_BOARD}/; making the workspace\'s container again moves it')
        for name in sets:
            settle(name, only_closing=False)
    finally:
        os.close(board)
        if tiles is not None:
            os.close(tiles)
    return {'moved': moved, 'stuck': stuck}


def mounted(path):
    """Whether `path` is a mount point of this process's mount namespace."""
    try:
        with open('/proc/self/mountinfo') as f:
            return any(len(line.split()) > 4 and line.split()[4] == path for line in f)
    except OSError:
        return False
