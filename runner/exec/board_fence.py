# What the runner's helpers for fenced programs share (board-command, board-intake): a program of a
# user of its own, started in a session of its own, held to its time and its limits, read up to a
# bound, and nothing of it left when it has ended. Who may run what, and what that user reaches, is
# the helpers' and the start program's (board-start) to say.

import errno
import os
import re
import resource
import select
import signal
import stat
import time
import unicodedata

# The folders every user may write: what the user left there is removed too, before and after.
SHARED = ('/tmp', '/var/tmp', '/dev/shm')
STDERR_TAIL = 8 * 1024
# After the program's own end, what it printed last is read for this long at most.
DRAIN_SECONDS = 1.0
ANSI = re.compile(r'\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[@-Z\\-_])')


class Refused(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def clean(data):
    """Text for the runner: UTF-8, without escape sequences and without control or format characters but newline and tab."""
    text = ANSI.sub('', data.decode('utf-8', 'replace'))
    return ''.join(ch for ch in text if ch in '\n\t' or unicodedata.category(ch) not in ('Cc', 'Cf', 'Cs', 'Co'))


def own_folder(path, uid):
    """A folder of `uid`, not a link."""
    try:
        st = os.lstat(path)
    except OSError as e:
        raise Refused('bad_slot', f'{path} cannot be looked at ({e.strerror})')
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != uid:
        raise Refused('bad_slot', f'{path} is not a folder of uid {uid}')


def empty(folder):
    """Removes everything in `folder` (its own), without following a link; folders the program closed are opened first."""
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for name in os.listdir(fd):
            remove_in(fd, name)
    finally:
        os.close(fd)


def remove_in(dir_fd, name):
    try:
        st = os.lstat(name, dir_fd=dir_fd)
    except FileNotFoundError:
        return
    if not stat.S_ISDIR(st.st_mode):
        os.unlink(name, dir_fd=dir_fd)
        return
    os.chmod(name, 0o700, dir_fd=dir_fd, follow_symlinks=False)
    sub = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dir_fd)
    try:
        for child in os.listdir(sub):
            remove_in(sub, child)
    finally:
        os.close(sub)
    os.rmdir(name, dir_fd=dir_fd)


def sweep(uid):
    """Removes what `uid` has in the folders every user may write."""
    for folder in SHARED:
        try:
            fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except OSError:
            continue
        try:
            for name in os.listdir(fd):
                try:
                    if os.lstat(name, dir_fd=fd).st_uid == uid:
                        remove_in(fd, name)
                except OSError:
                    pass
        finally:
            os.close(fd)


def end_my_processes(seconds=5):
    """Ends every other process of this user (kill(-1)); returns how many are left after `seconds`."""
    me, uid = os.getpid(), os.getuid()
    deadline = time.monotonic() + seconds
    while True:
        try:
            os.kill(-1, signal.SIGKILL)
        except OSError:
            pass
        try:
            while os.waitpid(-1, os.WNOHANG)[0] > 0:
                pass
        except ChildProcessError:
            pass
        left = 0
        for name in os.listdir('/proc'):
            if not name.isdigit() or int(name) == me:
                continue
            try:
                with open(f'/proc/{name}/status') as f:
                    fields = dict(line.split(':', 1) for line in f if ':' in line)
                ids = [int(x) for x in fields['Uid'].split()]
                state = fields['State'].split()[0]
            except (OSError, KeyError, ValueError, IndexError):
                continue
            if (ids[0] == uid or ids[2] == uid) and state not in ('Z', 'X'):
                left += 1
        if not left or time.monotonic() > deadline:
            return left
        time.sleep(0.02)


def run_program(name, argv, env, folder, timeout, limits, stdout_max, stdin=None, before=None):
    """
    Runs `argv` with exactly `env`, in `folder` (its user's own, emptied before and after, as is what
    the user has in the folders every user may write), for at most `timeout` seconds and under
    `limits`; `stdin` is a descriptor, /dev/null without it. `before` is called in the new process
    just before the program takes its place, and an OSError of it keeps the program from starting.
    When the program has ended or its time is up, every process of the user is ended.
    """
    uid = os.getuid()
    empty(folder)
    sweep(uid)
    out_r, out_w = os.pipe()
    err_r, err_w = os.pipe()
    fail_r, fail_w = os.pipe2(os.O_CLOEXEC)
    started = time.monotonic()
    pid = os.fork()
    if pid == 0:
        try:
            os.setsid()
            os.dup2(os.open('/dev/null', os.O_RDONLY) if stdin is None else stdin, 0)
            os.dup2(out_w, 1)
            os.dup2(err_w, 2)
            os.closerange(3, fail_w)
            os.closerange(fail_w + 1, 65536)
            for sig in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGCHLD, signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                signal.signal(sig, signal.SIG_DFL)
            resource.setrlimit(resource.RLIMIT_CPU, (timeout, timeout + 1))
            for kind, value in limits:
                resource.setrlimit(kind, (value, value))
            os.umask(0o077)
            os.chdir(folder)
            if before:
                before()
            os.execve(argv[0], argv, env)
        except OSError as e:
            os.write(fail_w, f'{errno.errorcode.get(e.errno or 0, "EIO")} {e.strerror or ""}'.encode())
        except BaseException:  # noqa: BLE001
            os.write(fail_w, b'EIO the program could not be started')
        os._exit(127)
    for fd in (out_w, err_w, fail_w):
        os.close(fd)
    failed = os.read(fail_r, 4096).decode('utf-8', 'replace')
    os.close(fail_r)

    out, err, cut = bytearray(), bytearray(), False
    open_fds = [out_r, err_r]
    status = None
    timed_out = False
    deadline = started + timeout
    drain_until = None
    while True:
        now = time.monotonic()
        if drain_until is None:
            done, st_ = os.waitpid(pid, os.WNOHANG)
            if done:
                status = st_
            elif now >= deadline:
                timed_out = True
            if done or timed_out:
                # What the program left behind (a detached child that holds the pipes) ends now; what
                # is still in the pipes is read for a moment.
                end_my_processes()
                drain_until = now + DRAIN_SECONDS
        if drain_until is not None and (not open_fds or now >= drain_until):
            break
        if not open_fds:
            time.sleep(0.05)
            continue
        ready, _, _ = select.select(open_fds, [], [], 0.05)
        for fd in ready:
            chunk = os.read(fd, 65536)
            if not chunk:
                open_fds.remove(fd)
                continue
            if fd == out_r:
                room = stdout_max - len(out)
                if len(chunk) > room:
                    cut = True
                out += chunk[:max(room, 0)]
            else:
                err += chunk
                del err[:max(0, len(err) - STDERR_TAIL)]
    for fd in open_fds:
        os.close(fd)
    if status is None:
        try:
            _, status = os.waitpid(pid, 0)
        except ChildProcessError:
            status = None
    left = end_my_processes()
    ms = int((time.monotonic() - started) * 1000)
    empty(folder)
    sweep(uid)
    if failed:
        code, _, message = failed.partition(' ')
        raise Refused('not_started', f'{name} could not be started ({code}: {message})')
    code = os.waitstatus_to_exitcode(status) if status is not None else None
    return {
        'ok': True,
        'exit': code if code is not None and code >= 0 else None,
        'signal': signal.Signals(-code).name if code is not None and code < 0 else None,
        'timedOut': timed_out,
        'ms': ms,
        'stdout': bytes(out),
        'cut': cut,
        'stderrTail': clean(bytes(err)),
        'left': left,
    }
