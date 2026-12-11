#!/usr/bin/python3 -IB
# What the image's programs that set a CLI's home before every run share: board-codex-home for
# Codex, board-copilot-home for GitHub Copilot CLI and board-agy-home for the Antigravity CLI (whose
# files lie in several folders: prepare_plan). The runner has the CLI user's service start one by
# its full path, so it runs as that user. It writes the CLI's own settings with the fixed content of
# the image, removes what would make the CLI run a program or send its login elsewhere, and never
# opens the CLI's login.
#
# It follows no symbolic link: every folder is opened with O_NOFOLLOW from a descriptor of the one
# above, a file is written under a random name first and then renamed over the old one, and what is
# removed is unlinked, or taken apart without recursion and without following a link. The CLI's own
# folder in the home that is not a real folder (a link left by an earlier run, whose commands ran as
# the CLI's user) is refused, and the run with it.
#
# For a CLI whose "Check" names a stand-in for its login (board-agy-home), the program makes the
# stand-in when it is given `--standin <line>` (a run of the check), and removes it otherwise (every
# other run, and after the check): a file `board-check-standin` in the login's folder, written as
# the CLI's user, with the login's mode (0600 without a login of the CLI's own), holding that line.
# The login itself is only looked at (lstat), never opened, never followed.

import json
import os
import pwd
import re
import stat
import sys

DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
MAX_DEPTH = 256
MAX_ENTRIES = 200_000
# The stand-in's name, and what its line may be (the runner's random hex).
STANDIN = 'board-check-standin'
STANDIN_LINE = re.compile(r'^[A-Za-z0-9_-]{16,128}$')


class Refused(Exception):
    pass


def lstat_at(parent, name):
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
                raise Refused(f'{name} holds more than {MAX_ENTRIES} entries')
            st = lstat_at(fd, entry)
            if st is None:
                continue
            if stat.S_ISDIR(st.st_mode):
                if len(stack) >= MAX_DEPTH:
                    raise Refused(f'{name} is more than {MAX_DEPTH} folders deep')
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


def remove(parent, name):
    """Removes `name` in `parent`, whatever it is; a link is removed, never followed. True if it was there."""
    st = lstat_at(parent, name)
    if st is None:
        return False
    if stat.S_ISDIR(st.st_mode):
        remove_tree(parent, name)
    else:
        os.unlink(name, dir_fd=parent)
    return True


def remove_path(home_fd, rel):
    """
    Removes `rel` (a path below the home, such as `.cache/copilot/pkg`), whatever it is. A link on the
    way is removed itself, never followed: below the CLI's home only the CLI's user puts anything, so
    a link there leads nowhere the CLI must reach. True if anything was removed.
    """
    parts = [p for p in rel.split('/') if p]
    fd = os.dup(home_fd)
    try:
        for part in parts[:-1]:
            st = lstat_at(fd, part)
            if st is None:
                return False
            if not stat.S_ISDIR(st.st_mode):
                os.unlink(part, dir_fd=fd)
                return True
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        return remove(fd, parts[-1])
    finally:
        os.close(fd)


def write_at(parent, name, data, mode=0o600):
    tmp = f'.{name}.board-{os.urandom(8).hex()}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=parent)
    try:
        try:
            view = memoryview(data)
            while view:
                view = view[os.write(fd, view):]
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        st = lstat_at(parent, name)
        if st is not None and stat.S_ISDIR(st.st_mode):
            remove_tree(parent, name)
        # A rename replaces the name itself: a link of that name is replaced, its target untouched.
        os.rename(tmp, name, src_dir_fd=parent, dst_dir_fd=parent)
    except BaseException:
        try:
            os.unlink(tmp, dir_fd=parent)
        except OSError:
            pass
        raise


def prepare(home, folder, source, written, removed, removed_in_home=(), label='this CLI'):
    """
    Writes `written` (names of files in `source`) into ~/<folder>, made when missing (mode 0700, and
    closed again when it is open to others), removes `removed` there and `removed_in_home` (paths
    below the home), and answers {"written": [...], "removed": [...]}. `label` names the CLI in a
    refusal.
    """
    contents = {}
    for name in written:
        with open(os.path.join(source, name), 'rb') as f:
            contents[name] = f.read()
    home_fd = os.open(home, DIR_FLAGS)
    try:
        st = lstat_at(home_fd, folder)
        if st is None:
            os.mkdir(folder, 0o700, dir_fd=home_fd)
        elif not stat.S_ISDIR(st.st_mode):
            raise Refused(f'{home}/{folder} is not a folder ({"a link" if stat.S_ISLNK(st.st_mode) else "another kind of file"}); '
                          f'an administrator has to look at it before {label} runs here again')
        own = os.open(folder, DIR_FLAGS, dir_fd=home_fd)
        try:
            if stat.S_IMODE(os.fstat(own).st_mode) & 0o077:
                os.fchmod(own, 0o700)
            done_written, done_removed = [], []
            for name in written:
                write_at(own, name, contents[name])
                done_written.append(name)
            for name in removed:
                if remove(own, name):
                    done_removed.append(name)
        finally:
            os.close(own)
        for rel in removed_in_home:
            if remove_path(home_fd, rel):
                done_removed.append(f'~/{rel}')
        return {'written': done_written, 'removed': done_removed}
    finally:
        os.close(home_fd)


def open_folder(home_fd, rel, home, label):
    """
    Opens ~/<rel> (several parts, such as `.gemini/config/agents`) part by part, without following a
    link, making a missing part (mode 0700) and closing one that is open to others. A part that is
    not a real folder is refused, and the run with it. Returns the descriptor.
    """
    fd = os.dup(home_fd)
    done = []
    try:
        for part in [p for p in rel.split('/') if p]:
            done.append(part)
            st = lstat_at(fd, part)
            if st is None:
                os.mkdir(part, 0o700, dir_fd=fd)
            elif not stat.S_ISDIR(st.st_mode):
                raise Refused(f'{home}/{"/".join(done)} is not a folder ({"a link" if stat.S_ISLNK(st.st_mode) else "another kind of file"}); '
                              f'an administrator has to look at it before {label} runs here again')
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
            if stat.S_IMODE(os.fstat(fd).st_mode) & 0o077:
                os.fchmod(fd, 0o700)
        return fd
    except BaseException:
        os.close(fd)
        raise


def stand_in(own, login, line):
    """
    In the login's folder (`own`, a descriptor), the stand-in for the login with
    `line`, or (line None) no stand-in. Its mode is the login's when the login is a regular file of
    this user (lstat: never opened, never followed), else 0600; the stand-in is this user's. Answers
    "made", "removed" or "none".
    """
    if line is None:
        return 'removed' if remove(own, STANDIN) else 'none'
    st = lstat_at(own, login)
    mode = stat.S_IMODE(st.st_mode) & 0o777 if st is not None and stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() else 0o600
    write_at(own, STANDIN, (line + '\n').encode(), mode)
    return 'made'


def prepare_plan(home, source, plan, label='this CLI', standin=None):
    """
    A CLI whose own files lie in several folders of its home. `plan` is a list of
    (folder below the home, {name in that folder: file in `source`}, removed names, only), in order;
    with `only`, everything else in that folder is removed too, so that it holds exactly the written
    files. Answers {"written": [...], "removed": [...]}, each a path below the home.
    `standin` is (the login's path below the home, the stand-in's line or None), and the
    answer has "standIn": made, removed or none.
    """
    contents = {}
    for _, files, _, _ in plan:
        for name, src in files.items():
            with open(os.path.join(source, src), 'rb') as f:
                contents[src] = f.read()
    home_fd = os.open(home, DIR_FLAGS)
    done_written, done_removed = [], []
    try:
        for folder, files, removed, only in plan:
            own = open_folder(home_fd, folder, home, label)
            try:
                if only:
                    for name in sorted(os.listdir(own)):
                        if name not in files and remove(own, name):
                            done_removed.append(f'{folder}/{name}')
                for name, src in files.items():
                    write_at(own, name, contents[src])
                    done_written.append(f'{folder}/{name}')
                for name in removed:
                    if remove(own, name):
                        done_removed.append(f'{folder}/{name}')
            finally:
                os.close(own)
        answer = {'written': done_written, 'removed': done_removed}
        if standin is not None:
            login, line = standin
            own = open_folder(home_fd, os.path.dirname(login), home, label)
            try:
                answer['standIn'] = stand_in(own, os.path.basename(login), line)
            finally:
                os.close(own)
        return answer
    finally:
        os.close(home_fd)


def parse_args(program, argv, source, standin=False):
    home = None
    line = None
    args = list(argv)
    while args:
        flag = args.pop(0)
        if flag in ('--home', '--source') and args:
            value = args.pop(0)
            if flag == '--home':
                home = value
            else:
                source = value
        elif flag == '--standin' and standin and args:
            line = args.pop(0)
            if not STANDIN_LINE.match(line):
                raise Refused('the stand-in\'s line is 16 to 128 letters, digits, "_" or "-"')
        else:
            raise Refused(f'unknown argument {flag!r}')
    if home is None:
        home = pwd.getpwuid(os.getuid()).pw_dir
    return home, source, line


def main_plan(program, argv, source, plan, label='this CLI', login=None):
    """`login`: the login's path below the home, for a CLI whose check names a stand-in."""
    try:
        home, source, line = parse_args(program, argv, source, standin=login is not None)
    except Refused as e:
        print(f'{program}: {e}', file=sys.stderr)
        return 2
    try:
        print(json.dumps(prepare_plan(home, source, plan, label, (login, line) if login is not None else None)))
        return 0
    except (Refused, OSError) as e:
        print(f'{program}: {e}', file=sys.stderr)
        return 3


def main(program, argv, folder, source, written, removed, removed_in_home=(), label='this CLI'):
    home = None
    args = list(argv)
    while args:
        flag = args.pop(0)
        if flag in ('--home', '--source') and args:
            value = args.pop(0)
            if flag == '--home':
                home = value
            else:
                source = value
        else:
            print(f'{program}: unknown argument {flag!r}', file=sys.stderr)
            return 2
    if home is None:
        home = pwd.getpwuid(os.getuid()).pw_dir
    try:
        print(json.dumps(prepare(home, folder, source, written, removed, removed_in_home, label)))
        return 0
    except (Refused, OSError) as e:
        print(f'{program}: {e}', file=sys.stderr)
        return 3
