#!/usr/bin/python3 -I
# Who runs as whom inside a workspace: the exec services, the client the runner starts a program
# through, and the front of the runner's socket for bin/board. Python 3 from the image, standard
# library only, because Node can neither pass a descriptor over a Unix socket nor ask a socket who
# is on its other end.
#
#   board_exec.py serve <user>                 one exec service (started by board-start, as <user>)
#   board_exec.py ask [--dir D] <user>         start the program that the request on fd 3 names, as
#                                              <user>, through that user's service, with this
#                                              process's fds 0, 1 and 2; exits as the program did
#   board_exec.py end-all [--dir D] <user>     ask the service of work or quiet to end every process
#                                              of its user
#   board_exec.py roots [--dir D] <user> <pid>...  tell the service of work or quiet which CLI
#                                              processes belong to the run whose commands it runs
#   board_exec.py bridged [--dir D] <user>     ask the service of work or quiet how many of Codex's
#                                              environments it started for the run it was last
#                                              told of
#   board_exec.py front <listen> <inner>       the runner's socket for bin/board: says who is asking
#   board_exec.py pty <cols> <rows> -- <program> [args...]
#                                              a pseudo-terminal for a guided sign-in, without a
#                                              shell (a CLI user may have none)
#   board_exec.py pipe <socket>                bin/board's and the runner's way to a socket under
#                                              /run/board: checks who set up the listener, then
#                                              copies its input there and the answers back
#   board_exec.py du <folder>                  what a folder takes on disk, as JSON,
#                                              without following a link and without recursion
#
# board-sh is this file too: installed as bash, sh and zsh in /opt/board/shim, it hands the command
# of a CLI whose commands run apart from its login to the `work` service in a builder run and to the
# `quiet` service in an assistant or routine run (shell_main below). So is board-codex-env, Codex's
# one environment, which has the same services start `codex exec-server` (bridge_main below).
#
# An exec service runs as its user and listens on /run/board/<user>/exec.sock. Two checks decide who
# may ask it: the socket's file permissions (the folder belongs to the user and to the group
# ask-<user>, mode 2750; the socket is 0660), and the user id of the peer (SO_PEERCRED), which must
# be one the service was told. A request is one line of JSON, `{"argv", "env", "cwd", "fds"}`, sent
# with its descriptors (SCM_RIGHTS): "fds" names the number each one becomes in the program, in the
# order they were sent; without it there are exactly three, which become the program's standard
# input, output and error. The runner's own requests pass three; board-sh passes every descriptor
# that is open in it, as a shell would leave them to the command.
# The service answers `{"pid"}` once the program runs (or `{"error", "message"}`), passes on
# `{"signal": "SIGTERM"}` lines to the program's process groups, and answers `{"exit": <code>}` at
# the end, negative for a signal. It starts the program in a session of its own, with the home and
# name of its user, umask 002 and the environment of the request without secrets, and it becomes a
# subreaper first: whatever the program starts stays below the service's handler, also a process
# that detaches itself, and all of it is ended when the program ends or the caller goes away.
#
# A user whose runs belong to different tiles (script, job, a connector's tile users; 'fresh' in its
# policy) keeps nothing from one run to the next: before a run starts while none of that user runs,
# the listener ends every process of the user and empties its home, and it removes what the user has
# in /tmp, /var/tmp and /dev/shm; it does the same whenever it ends every process of the user. A run
# is refused while a process of the user is left or the home could not be emptied; what could not be
# removed in /tmp, /var/tmp and /dev/shm is logged and refuses nothing, since another user may have
# put it into a folder of this one's. The run's temporary folder is in that home (TMPDIR), and
# Python's user site is off (PYTHONNOUSERSITE). So no file that one tile's
# script or job leaves (a .pth file, a ~/.gitconfig, a ~/.curlrc) is read by the next tile's run,
# which holds that tile's secrets. The runner runs the scripts one at a time and the jobs one at a
# time (ScriptSlot, Jobs), which is what keeps one run from meeting another of the same user.
#
# A third check for work and quiet, which a CLI user asks for an agent's commands: the runner tells
# their services which CLI processes belong to the run that is going (`{"control": "roots",
# "pids"}`: the builder run's for work, the assistant or routine run's for quiet), and a CLI user's
# request is taken only from a process that descends from one of them. Without it the commands of an
# assistant run could run as work, and so with the builder run's rights.
#
# Most services (work, quiet, script, job, intake, a connector's tile users, a project's users and its
# command users; board-start, KEEPERS) run with their user as the effective id only and a keeper's id
# as the real and saved one, so that no process of their user can signal, stop or trace them or their
# handlers; what they start is their user alone (spawn), and a child that is their user alone ends
# every process of it (end_everything_apart). A handler therefore outlives such an end, and one that
# was still reading its request when the end came could start the program after it. So every end is
# written into a pipe of its own (one per stretch between two ends, which every handler started in it
# holds), and a program is started only after it is its user alone and that pipe holds no end yet:
# a start that comes after an end is refused (ECANCELED), and one that came before is ended by it.
# The services of the CLIs' users and the mail helper's run with their user's ids.

import errno
import fcntl
import json
import os
import pwd
import re
import select
import signal
import socket
import struct
import sys
import time
from stat import S_ISDIR, S_IMODE

DIR = '/run/board'
MAX_REQUEST = 1 << 20
PR_SET_CHILD_SUBREAPER = 36
# At most this many descriptors in one request (the kernel takes 253 in one message).
MAX_FDS = 250
# The highest descriptor number a request may name for the program.
MAX_FD_NUMBER = 1023
# The runner may have `work` start git, and nothing else: the image's own git, by its full path.
GIT = '/usr/bin/git'
# The helper through which the runner changes and reads the repo, as work. Started by its full path
# only, like git.
HELPER = '/opt/board/runner/exec/board-repo'
# The writer of a file the user attached to a chat message, which the runner has work start by its
# full path, as the repo's helper, to put the file into the file space.
UPLOAD = '/opt/board/runner/exec/board-upload'
# The mail helper, the one program the runner may have `imap` start, by its full path.
MAIL = '/opt/board/runner/exec/board-mail'
# The command helper, the one program the runner may have a project's command user (projcmd<n>)
# start, by its full path.
COMMAND = '/opt/board/runner/exec/board-command'
# The helper that runs a tile's own reader of a file, the one program the runner may have `intake`
# start, by its full path.
INTAKE = '/opt/board/runner/exec/board-intake'
# The workspace's own command, the one program the runner may have `quiet` start, by its full path:
# it prints what an assistant's run begins with, by the rights that the assistant's own commands have.
BOARD = '/workspace/bin/board'
# How long ending every process of a user may take before it says what is left.
END_ALL_SECONDS = 10
# Codex's environment, which its bridge (board-codex-env) asks work or quiet to start: the image's
# Codex by its full path. `--exit-on-stdin-close` is not given: in 0.172.0 it demands --remote and
# --environment-id (seen in the program); the stdio server ends when its input closes.
CODEX = '/usr/local/bin/codex'
CODEX_EXEC_SERVER = [CODEX, 'exec-server', '--listen', 'stdio']
# How long the bridge waits for the runner to name the run's CLI process (the runner does that once
# the service has started the CLI, which Codex outruns: it starts its environment at once). Codex
# gives the environment initialize_timeout_sec (docker/codex/environments.toml) for this.
BRIDGE_WAIT_SECONDS = 15

# --------------------------------------------------------------------------- environment

# Never passed on, to anybody: the workspace token and a run's token.
ALWAYS_DROPPED = ('BOARD_TOKEN',)
# The vendors' own logins in the environment, and which CLI user may have which.
VENDOR = {
    'claude': re.compile(r'^(ANTHROPIC_[A-Z0-9_]*|CLAUDE_CODE_OAUTH_TOKEN)$'),
    'codex': re.compile(r'^(OPENAI_API_KEY|CODEX_API_KEY)$'),
    'grok': re.compile(r'^XAI_API_KEY$'),
    'agy': re.compile(r'^(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|AGY_ADC_AUTH)$'),
    # GitHub Copilot CLI's own variable for a login (it also takes GH_TOKEN and GITHUB_TOKEN, which
    # a widget's script may need for GitHub itself and are left to the rule below).
    'copilot': re.compile(r'^COPILOT_GITHUB_TOKEN$'),
    # None for OpenCode. Its keys are in its own login file (auth.json), and nothing puts a key into
    # its environment; the names its providers read (MISTRAL_API_KEY, OPENROUTER_API_KEY and the
    # like) stay a widget's own to use for its scripts.
}
ANY_VENDOR = re.compile('|'.join(f'(?:{v.pattern})' for v in VENDOR.values()))
# Names that look like a secret; dropped for the users that run an agent's commands.
SECRETISH = re.compile(r'(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIALS?|PRIVATE_KEY)$')
CLI_USERS = ('claude', 'codex', 'grok', 'agy', 'copilot', 'opencode')


def filter_env(service, env):
    """The request's environment without what `service` must never get."""
    out = {}
    for key, value in env.items():
        if not isinstance(key, str) or not isinstance(value, str) or not key or '=' in key or '\0' in key or '\0' in value:
            continue
        if key in ALWAYS_DROPPED:
            continue
        if ANY_VENDOR.match(key) and not (service in VENDOR and VENDOR[service].match(key)):
            continue
        if service in ('work', 'quiet') and SECRETISH.search(key):
            continue
        out[key] = value
    return out


# --------------------------------------------------------------------------- processes

def proc_stat(pid):
    """(state, ppid, pgid, sid) of a process from /proc, or None when it is gone."""
    try:
        with open(f'/proc/{pid}/stat', 'rb') as f:
            data = f.read().decode('utf-8', 'replace')
    except OSError:
        return None
    rest = data[data.rfind(')') + 2:].split()
    try:
        return rest[0], int(rest[1]), int(rest[2]), int(rest[3])
    except (IndexError, ValueError):
        return None


def all_pids():
    for name in os.listdir('/proc'):
        if name.isdigit():
            yield int(name)


def descendants(root):
    """Every living process below `root` (not `root` itself), by the parent links in /proc."""
    children = {}
    for pid in all_pids():
        st = proc_stat(pid)
        if st and st[0] != 'Z':
            children.setdefault(st[1], []).append(pid)
    out, todo = [], [root]
    while todo:
        for child in children.get(todo.pop(), []):
            if child not in out:
                out.append(child)
                todo.append(child)
    return out


def uid_of(pid):
    try:
        with open(f'/proc/{pid}/status') as f:
            for line in f:
                if line.startswith('Uid:'):
                    return [int(x) for x in line.split()[1:]]
    except (OSError, ValueError):
        return None
    return None


def reap(main_pid, status_box):
    """Collects every child that has ended; the main program's status goes into status_box."""
    while True:
        try:
            pid, status = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return False
        if pid == 0:
            return True
        if pid == main_pid and status_box[0] is None:
            status_box[0] = status


def kill_tree(root, sig=signal.SIGKILL, rounds=200):
    """Sends `sig` to everything below `root` until nothing is left (for SIGKILL) or once."""
    for _ in range(rounds):
        alive = descendants(root)
        if not alive:
            return
        for pid in alive:
            try:
                os.kill(pid, sig)
            except OSError:
                pass
        if sig != signal.SIGKILL:
            return
        try:
            while os.waitpid(-1, os.WNOHANG)[0] > 0:
                pass
        except ChildProcessError:
            pass
        time.sleep(0.005)


def signal_groups(root, sig):
    """Sends `sig` to every process group below `root`: the program's, and those its children made."""
    groups = set()
    for pid in descendants(root):
        st = proc_stat(pid)
        if st:
            groups.add(st[2])
    for pgid in groups:
        if pgid > 1 and pgid != os.getpgid(0):
            try:
                os.killpg(pgid, sig)
            except OSError:
                pass


def others_of_my_user():
    """
    The living processes of this process's user, this one aside (zombies are already ended): those
    whose real or saved user id is this process's effective one, which are those kill(-1) reaches.
    (A service with a keeper's id and its handlers have the service's user only as their effective
    id: they are not among that user's processes.)
    """
    me, mine = os.getpid(), os.geteuid()
    out = []
    for pid in all_pids():
        if pid == me:
            continue
        ids = uid_of(pid)
        st = proc_stat(pid)
        if ids and (ids[0] == mine or ids[2] == mine) and st and st[0] not in ('Z', 'X'):
            out.append(pid)
    return out


def reap_children():
    try:
        while os.waitpid(-1, os.WNOHANG)[0] > 0:
            pass
    except ChildProcessError:
        pass


def kill_every_one():
    """
    kill(-1, SIGKILL): every process this one may signal, this one aside. The kernel sends the signal
    to each it may and answers with the last refusal that is not EPERM: ESRCH for a process that ends
    meanwhile, and EACCES from a security module (Docker's AppArmor profile) for a process of this
    user that is not yet the container's own, such as a `docker exec --user <this user>` between its
    start and the exec of its command (seen ending the claude service). Either
    way the others got the signal; what is left is looked at by the caller and signalled again. So no
    answer of it ends the caller; the errno of a refusal is returned (0 for none), for the log.
    """
    try:
        os.kill(-1, signal.SIGKILL)
    except OSError as e:
        return e.errno or 0
    return 0


def failure_text(error):
    """
    What failed, for a log line: the exception with its errno's name and its file, the functions it
    came through (the last four) and the call that failed (its file, line and code).
    """
    import traceback
    name = errno.errorcode.get(getattr(error, 'errno', None) or 0)
    parts = [type(error).__name__ + (f' [{name}]' if name else '') + f': {getattr(error, "strerror", None) or error}']
    filename = getattr(error, 'filename', None)
    if filename:
        parts.append(f'on {filename}')
    frames = traceback.extract_tb(error.__traceback__) if error.__traceback__ else []
    if frames:
        last = frames[-1]
        parts.append(f'in {" > ".join(f.name for f in frames[-4:])}'
                     f' ({os.path.basename(last.filename)}:{last.lineno}: {(last.line or "").strip()[:120]})')
    return ' '.join(parts)


def end_everything(seconds=END_ALL_SECONDS, refused=None):
    """
    Ends every process of this user but this one, with one signal at once:
    kill(-1) reaches every process the caller may signal, which for a user without capabilities is
    every process of its own user, and a fork that races it does not complete. Called by a service's
    listener only (in the container, as the service's user). Returns (ended, left): how many there
    were, and how many are still there after `seconds`. A signal a security module refused (EACCES,
    see kill_every_one) is counted in the list `refused`, when one is given.
    """
    if os.getuid() == 0 or os.geteuid() == 0:
        raise RuntimeError('end_everything as root would end every process of the container')
    if os.getuid() != os.geteuid():
        return end_everything_apart(seconds)
    before = len(others_of_my_user())
    deadline = time.monotonic() + seconds
    while True:
        if kill_every_one() == errno.EACCES and refused is not None:
            refused.append(errno.EACCES)
        reap_children()
        left = others_of_my_user()
        if not left or time.monotonic() > deadline:
            return before, len(left)
        time.sleep(0.02)


def end_everything_apart(seconds):
    """
    A service with a keeper's id (a project's, its command user's, work's, quiet's, script's, job's,
    a connector's tile user's) runs with its user as its effective id only, and an id of its own
    (its keeper's, which no file and no other process has) as its real and saved one, so that no
    process of its user can signal or trace it, nor its handlers. kill(-1) from the service would
    reach those too (they share its real id); so a child that is the user alone sends it, which
    reaches the user's processes and nothing else. That child can be signalled by the user's
    processes: ended or stopped before its signal goes. So the service never waits for it without a
    bound: it watches the child (a stop too), ends a child that was stopped or took too long, and
    tries with a new one until the time is up. Returns (ended, left) as end_everything; left > 0 when
    the user's processes kept every child from its signal.
    """
    deadline = time.monotonic() + seconds
    before = len(others_of_my_user())
    while True:
        r, w = os.pipe()
        try:
            pid = os.fork()
        except OSError:
            os.close(r)
            os.close(w)
            if time.monotonic() > deadline:
                return before, len(others_of_my_user())
            time.sleep(0.05)
            continue
        if pid == 0:
            try:
                os.close(r)
                uid = os.geteuid()
                os.setresuid(uid, uid, uid)
                while True:
                    kill_every_one()
                    left = others_of_my_user()
                    if not left or time.monotonic() > deadline:
                        break
                    time.sleep(0.02)
                os.write(w, str(len(left)).encode())
            except BaseException:  # noqa: BLE001
                pass
            os._exit(0)
        os.close(w)
        got, reaped = _answer_of(pid, r, deadline)
        os.close(r)
        if not reaped:
            # Stopped, or not done in time: it goes (the service may signal it, it is the user alone).
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                os.waitpid(pid, 0)
            except ChildProcessError:
                pass
        if got.isdigit():
            return before, int(got)
        if time.monotonic() > deadline:
            return before, len(others_of_my_user())


def _answer_of(pid, r, deadline):
    """
    What the ending child wrote, read until it closes its end, it is stopped, it ended, or the time is
    up; never longer. Returns (what it wrote, whether it was collected).
    """
    got = b''
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            return got, False
        try:
            ready, _, _ = select.select([r], [], [], min(left, 0.01))
        except InterruptedError:
            continue
        if ready:
            chunk = os.read(r, 64)
            if chunk:
                got += chunk
                continue
            # Its end closed: it has ended, or is about to.
            try:
                done, _ = os.waitpid(pid, 0)
            except ChildProcessError:
                done = pid
            return got, bool(done)
        try:
            done, status = os.waitpid(pid, os.WNOHANG | os.WUNTRACED)
        except ChildProcessError:
            return got, True
        if done and os.WIFSTOPPED(status):
            return got, False
        if done:
            # It ended; what it wrote before is in the pipe still.
            while True:
                ready, _, _ = select.select([r], [], [], 0)
                if not ready:
                    break
                chunk = os.read(r, 64)
                if not chunk:
                    break
                got += chunk
            return got, True


def listener_uid(conn):
    """The user id of the process that set up the listening socket this connection reached."""
    if sys.platform == 'darwin':
        return struct.unpack_from('I', conn.getsockopt(0, 1, 76), 4)[0]
    return struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]


def bind_listener(path, mode=0o660, backlog=64):
    """A listening socket at `path`, made by this process (the start program, as root)."""
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old = os.umask(0o177)
    try:
        sock.bind(path)
    finally:
        os.umask(old)
    os.chmod(path, mode)
    sock.listen(backlog)
    return sock


def set_subreaper():
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), 'prctl(PR_SET_CHILD_SUBREAPER) failed')


def close_all_but(keep):
    """Closes every descriptor of this process except those in `keep`."""
    low = 0
    for fd in sorted(keep):
        if fd > low:
            os.closerange(low, fd)
        low = fd + 1
    os.closerange(low, 65536)


def spawn(argv, env, cwd, fds, targets=(0, 1, 2), ends=None):
    """
    Starts argv in a session of its own, with each descriptor of `fds` as the number at the same
    place in `targets`, and nothing else open. Raises OSError when it cannot start, ECANCELED when
    `ends` (the read end of the listener's pipe of ends, serve) holds an end: every process of the
    user was ended after the handler was started.
    """
    r, w = os.pipe2(os.O_CLOEXEC)
    pid = os.fork()
    if pid == 0:
        step = 'start'
        try:
            os.close(r)
            if os.getuid() != os.geteuid():
                # A service with a keeper's id has its user as its effective id only; what it
                # starts is that user and nothing else.
                step = 'setresuid'
                uid = os.geteuid()
                os.setresuid(uid, uid, uid)
            if ends is not None:
                # Only now, as the user alone, which an end's signal reaches: an end that comes
                # after this look ends the program; one that came before is in the pipe.
                step = 'start'
                if select.select([ends], [], [], 0)[0]:
                    raise OSError(errno.ECANCELED, 'every process of the user was ended meanwhile')
            os.setsid()
            # Every descriptor that is still needed moves above every number it may become, so that
            # no dup2 below overwrites one that comes later; the error pipe moves too.
            top = max([*targets, *fds, w]) + 1
            moved = [fcntl.fcntl(fd, fcntl.F_DUPFD, top) for fd in fds]
            w = fcntl.fcntl(w, fcntl.F_DUPFD_CLOEXEC, top)
            for target, fd in zip(targets, moved):
                os.dup2(fd, target, inheritable=True)
            close_all_but(set(targets) | {w})
            # Ignored signals stay ignored across exec: SIGPIPE and SIGXFSZ (Python's own) and
            # SIGCHLD (the listener's) must reach the program as they would from any shell.
            for sig in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGCHLD, signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT):
                signal.signal(sig, signal.SIG_DFL)
            signal.pthread_sigmask(signal.SIG_SETMASK, [])
            os.umask(0o002)
            step = 'chdir'
            os.chdir(cwd)
            step = 'exec'
            os.execvpe(argv[0], argv, env)
        except OSError as e:
            code = errno.errorcode.get(e.errno or 0, 'EIO')
            os.write(w, f'{code} {step}: {e.strerror or ""}'.encode())
        except BaseException:  # noqa: BLE001
            os.write(w, b'EIO start: the program could not be started')
        os._exit(127)
    os.close(w)
    chunks = []
    while True:
        chunk = os.read(r, 4096)
        if not chunk:
            break
        chunks.append(chunk)
    os.close(r)
    if chunks:
        os.waitpid(pid, 0)
        text = b''.join(chunks).decode('utf-8', 'replace')
        code, _, message = text.partition(' ')
        err = OSError(getattr(errno, code, errno.EIO), message)
        err.code_name = code
        raise err
    return pid


# --------------------------------------------------------------------------- a home of its own for every run

# The folders every user may write. What a user with 'fresh' has there is removed between its runs,
# as runner/exec/board-command does for a project's command user.
SHARED_TMP = ('/tmp', '/var/tmp', '/dev/shm')
# A run's temporary folder, made in the emptied home.
RUN_TMP = 'tmp'
# One clearing removes at most this many entries, and goes at most this many folders deep before it
# moves the folder below up to the top to take it apart there. A home that holds more is cleared
# further by the next try; until it is empty, no run starts.
CLEAR_MAX_ENTRIES = 500_000
CLEAR_MAX_DEPTH = 64
CLEAR_PASSES = 64
_OPEN_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def fresh_home():
    """The home of this service's user, which is emptied before each of its runs (tests set another)."""
    return pwd.getpwuid(os.geteuid()).pw_dir


def _count(budget):
    budget[0] -= 1
    if budget[0] < 0:
        raise OSError(errno.E2BIG, f'more than {CLEAR_MAX_ENTRIES} entries')


def _open_listing(parent, name):
    """
    The folder `name` in `parent`, opened without following a link, and the entries it holds, read a
    few at a time as they are walked (os.scandir on the descriptor), never all of them at once:
    (descriptor, entries). The caller closes both.
    """
    fd = os.open(name, _OPEN_DIR, dir_fd=parent)
    try:
        return fd, os.scandir(fd)
    except BaseException:
        os.close(fd)
        raise


def _remove(top, parent, name, budget):
    """
    Removes `name` in the folder `parent` and everything below it, without following a link and
    without recursion; a folder its user closed is opened first. A folder deeper than
    CLEAR_MAX_DEPTH moves up into `top` under a new name, for a later pass. Returns whether
    something moved up.

    Each entry is removed as soon as the walk has read it. That misses none: an entry removed from a
    folder after it was read changes nothing about which of the others a later read returns (POSIX
    leaves open only whether an entry added or removed meanwhile is returned itself), so each entry
    that was there when the folder was opened is returned once. What moves up into `top` meanwhile
    may be returned or not, which is why the caller makes another pass when something moved.
    """
    try:
        st = os.lstat(name, dir_fd=parent)
    except FileNotFoundError:
        return False
    _count(budget)
    if not S_ISDIR(st.st_mode):
        os.unlink(name, dir_fd=parent)
        return False
    moved = False
    os.chmod(name, 0o700, dir_fd=parent, follow_symlinks=False)
    stack = [(parent, name, *_open_listing(parent, name))]
    try:
        while stack:
            up, own, fd, entries = stack[-1]
            for found in entries:
                entry = found.name
                try:
                    est = os.lstat(entry, dir_fd=fd)
                except FileNotFoundError:
                    continue
                if not S_ISDIR(est.st_mode):
                    _count(budget)
                    os.unlink(entry, dir_fd=fd)
                    continue
                if len(stack) >= CLEAR_MAX_DEPTH:
                    os.rename(entry, f'.board-clear-{os.urandom(8).hex()}', src_dir_fd=fd, dst_dir_fd=top)
                    moved = True
                    continue
                _count(budget)
                os.chmod(entry, 0o700, dir_fd=fd, follow_symlinks=False)
                stack.append((fd, entry, *_open_listing(fd, entry)))
                break
            else:
                stack.pop()
                entries.close()
                os.close(fd)
                os.rmdir(own, dir_fd=up)
    finally:
        for _up, _own, fd, entries in stack:
            entries.close()
            os.close(fd)
    return moved


def _clear_folder(folder, uid, mine_only, budget):
    """
    Removes every entry in `folder` (with `mine_only`, every one that belongs to `uid`; another
    user's is passed and costs nothing of the budget), walking it as _remove walks a folder, and
    stops where the budget ends (E2BIG). Returns the problems.
    """
    try:
        fd = os.open(folder, _OPEN_DIR)
    except FileNotFoundError:
        return [] if mine_only else [f'{folder} is missing']
    except OSError as e:
        return [f'{folder}: {e.strerror or e}']
    problems = []
    try:
        if not mine_only:
            st = os.fstat(fd)
            if st.st_uid != uid:
                return [f'{folder} does not belong to uid {uid}']
            # Closed to everybody else again, whatever a run before made of it.
            if S_IMODE(st.st_mode) != 0o700:
                os.fchmod(fd, 0o700)
        for _ in range(CLEAR_PASSES):
            again = False
            problems = []
            with os.scandir(fd) as entries:
                for found in entries:
                    name = found.name
                    try:
                        if mine_only and os.lstat(name, dir_fd=fd).st_uid != uid:
                            continue
                        again = _remove(fd, fd, name, budget) or again
                    except FileNotFoundError:
                        pass
                    except OSError as e:
                        problems.append(f'{os.path.join(folder, name)}: {e.strerror or e}')
                        if e.errno == errno.E2BIG:
                            return problems
            if not again:
                return problems
        return problems or [f'{folder} still holds folders after {CLEAR_PASSES} passes']
    finally:
        os.close(fd)


def clear_leftovers(home, uid, shared=None):
    """
    Empties `home` (which stays, closed to everybody else) and removes every entry of `uid` in the
    folders every user may write (`shared`, SHARED_TMP by default). Called with no process of the
    user left. Returns (problems in the home, problems in the shared folders), each a list of text:
    a home that is not empty is a reason to refuse a run; a leftover in a shared folder is not, since
    another user may have put it into a folder of this one's, and the run's TMPDIR is in its home.
    """
    budget = [CLEAR_MAX_ENTRIES]
    in_home = _clear_folder(home, uid, False, budget)
    in_shared = []
    for folder in SHARED_TMP if shared is None else shared:
        in_shared += _clear_folder(folder, uid, True, budget)
    return in_home, in_shared


def run_tmp(home, uid):
    """The run's temporary folder in its home: made, or one there already that belongs to `uid` and is no link."""
    path = os.path.join(home, RUN_TMP)
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        st = os.lstat(path)
        if not S_ISDIR(st.st_mode) or st.st_uid != uid:
            raise OSError(errno.EEXIST, f'{path} is not a folder of uid {uid}')
    return path


# Node's compile cache of a CLI user's programs, below its home, which nobody else may enter.
# GitHub Copilot CLI turns the cache on at its start (module.enableCompileCache()), and Node keeps it
# in the temporary folder unless NODE_COMPILE_CACHE names another: a run's TMPDIR is the kind's
# folder that the CLI shares with its command user (/tmp/board/builder, /tmp/board/assistant), where
# the cache's folders are made writable for that group, so that a command could put a file of its own
# in place of an entry, which the CLI's Node would load at its next start as the compiled form of its
# own code. So every program a CLI user's service starts gets this folder, made 0700, for every CLI
# alike; a command never gets it (without_shim), and without it the cache is off.
COMPILE_CACHE = ('.cache', 'node-compile-cache')


def own_compile_cache(home, uid):
    """
    ~/.cache/node-compile-cache in `home`: each folder made (0700) where it is missing, none of them
    followed when it is a link, and the last one belonging to `uid` and closed to everybody else.
    None when that cannot be.
    """
    fd = None
    try:
        fd = os.open(home, _OPEN_DIR)
        for name in COMPILE_CACHE:
            try:
                os.mkdir(name, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
            inner = os.open(name, _OPEN_DIR, dir_fd=fd)
            os.close(fd)
            fd = inner
        st = os.fstat(fd)
        if st.st_uid != uid:
            return None
        if S_IMODE(st.st_mode) & 0o077:
            os.fchmod(fd, 0o700)
        return os.path.join(home, *COMPILE_CACHE)
    except OSError:
        return None
    finally:
        if fd is not None:
            os.close(fd)


# --------------------------------------------------------------------------- the service

def log(service, event, **fields):
    extra = ' '.join(f'{k}={v}' for k, v in fields.items())
    print(f'{time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())} info  exec.{event} service={service} {extra}'.rstrip(), flush=True)


def peer_uid(conn):
    pid, uid, gid = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    return pid, uid


def send(conn, obj):
    try:
        conn.sendall((json.dumps(obj) + '\n').encode())
    except OSError:
        pass


def chain_of(pid):
    """The process and its parents, nearest first, from /proc."""
    chain = []
    while pid > 1 and pid not in chain and len(chain) < 128:
        chain.append(pid)
        st = proc_stat(pid)
        if not st:
            break
        pid = st[1]
    return chain


def serve(service, policy, base=DIR, ready=None, listener=None):
    """
    Listens as `service`. policy: {'run': set of uids that may start programs, 'git': uids that may
    start git only, 'helper': uids that may start the repo's helper only, 'mail': uids that may start
    the mail helper only, 'command': uids that may start the command helper only, 'intake': uids that
    may start the helper of a tile's reader only, 'board': uids that may start the workspace's
    bin/board only, 'end-all': uids that may end every process of this user, 'roots': uids that name
    the processes a 'run' request must descend from (and with it, that the check applies),
    'idle-end': True to end every process of this user whenever its last handler has ended,
    'fresh': True to start every run with an empty home (the top of this file)}. `ready` is called once the socket listens.

    `listener` is the listening socket the start program set up as root; only
    with it does the service end processes with one signal to all of its user, and empty its home.
    Without it (tests on one machine, where every service is the developer) it binds its own socket
    in `base` and ends and removes nothing.
    """
    roots = [] if 'roots' in policy else None
    handed = listener is not None
    fresh = handed and bool(policy.get('fresh'))
    if listener is None:
        folder = os.path.join(base, service)
        listener = bind_listener(os.path.join(folder, 'exec.sock'))
    runner_like = set(policy.get('end-all', set()))
    handlers = set()
    dirty = False
    # A handler that started Codex's environment for the named run says so on this pipe; the count
    # starts again with every new list of roots, and the runner asks for it.
    notes_r, notes_w = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK) if roots is not None else (None, None)
    bridged = 0
    log(service, 'listening', handed=str(handed).lower())

    # What the last clearing could not remove from the home (None when it did not clear).
    home_left = [None]
    # The pipe of ends (the top of this file): every end writes a byte into the current one, which
    # nobody reads, and the next handlers get a new one. A handler keeps the read end of its own; its
    # program starts only while that holds nothing (spawn).
    ends = list(os.pipe2(os.O_CLOEXEC))

    def clear(why):
        """Empties the home and the user's entries in the shared folders; returns the home's problems."""
        try:
            in_home, in_shared = clear_leftovers(fresh_home(), os.geteuid())
        except Exception as e:  # noqa: BLE001
            in_home, in_shared = [failure_text(e)], []
        if in_home or in_shared:
            log(service, 'clear-incomplete', why=why, home=json.dumps('; '.join(in_home[:3])), shared=json.dumps('; '.join(in_shared[:3])))
        return in_home

    def end_now(why, by=None):
        # First the pipe, then the signal: a start that looks after this is refused, and one that
        # looked before is already its user's alone, which the signal reaches. Without a new pipe
        # (no descriptor left) the marked one stays, and every start is refused until an end has one.
        try:
            following = os.pipe2(os.O_CLOEXEC)
        except OSError:
            following = None
        os.write(ends[1], b'e')
        if following is not None:
            for fd in ends:
                os.close(fd)
            ends[:] = following
        refused = []
        try:
            ended, left = end_everything(refused=refused) if handed else (0, 0)
        except Exception as e:  # noqa: BLE001
            # An end that failed is said, and counts as one that left processes: the runner's end
            # then refuses what must not run beside them. The service goes on.
            log(service, 'end-failed', why=why, error=json.dumps(failure_text(e)))
            try:
                ended, left = 0, max(1, len(others_of_my_user()))
            except Exception:  # noqa: BLE001
                ended, left = 0, 1
        handlers.clear()
        if ended or left or refused or by is not None:
            log(service, 'ended-all', why=why, processes=ended, left=left, **({'by': by} if by is not None else {}),
                **({'refused': len(refused)} if refused else {}))
        # With nothing of the user left, nothing it left behind stays either (a run's files may hold
        # its secrets). The next run checks again before it starts.
        home_left[0] = clear(why) if fresh and not left else None
        return ended, left

    def fresh_start():
        """Before a run while none of the user runs: why it may not start (text), or None."""
        _ended, left = end_now('before-run')
        if left:
            return f'{left} processes of {service} are still there'
        problems = home_left[0]
        return f'what the last run left in its home could not be removed ({problems[0]})' if problems else None

    if fresh:
        # A service started anew (after the container's or its own end) finds what a run left.
        end_now('start')
    if ready:
        ready()

    me = os.getpid()
    while True:
        conn = uid = None
        try:
            # Handlers that ended are collected here; when the last one has, nothing of this user may
            # stay (for the CLI users and script).
            for pid in list(handlers):
                try:
                    done, _ = os.waitpid(pid, os.WNOHANG)
                except ChildProcessError:
                    done = pid
                if done:
                    handlers.discard(pid)
            # Every other child that ended is collected too: a project's handlers outlive the end of
            # every process of its user (they are not among them) after they were let go, and the
            # child that sent the signal is waited for where it was started.
            reap_children()
            if dirty and not handlers and policy.get('idle-end'):
                dirty = False
                end_now('idle')
            try:
                ready_now, _, _ = select.select([listener] + ([notes_r] if notes_r is not None else []), [], [], 0.5)
            except InterruptedError:
                continue
            if notes_r is not None and notes_r in ready_now:
                try:
                    bridged += len(os.read(notes_r, 4096))
                except BlockingIOError:
                    pass
            if listener not in ready_now:
                continue
            try:
                conn, _ = listener.accept()
            except (InterruptedError, BlockingIOError):
                continue
            try:
                peer, uid = peer_uid(conn)
            except OSError:
                conn.close()
                continue
            allowed = {kind for kind, uids in policy.items() if isinstance(uids, (set, frozenset, list, tuple)) and uid in uids}
            if not allowed:
                log(service, 'refused', uid=uid, reason='may-not-ask')
                send(conn, {'refused': f'uid {uid} may not ask the {service} service'})
                conn.close()
                continue
            early = None
            if 'roots' in allowed or uid in runner_like:
                # The runner's requests are read here, so that a change of the roots reaches every
                # handler started after it, and so that ending every process is done by this listener,
                # which the signal spares. The runner is quick; a stalled one is dropped.
                conn.settimeout(5)
                try:
                    early = read_request(conn)
                except OSError:
                    conn.close()
                    continue
                conn.settimeout(None)
                try:
                    msg = json.loads(early[0].decode('utf-8'))
                except (UnicodeDecodeError, ValueError):
                    msg = None
                control = msg.get('control') if isinstance(msg, dict) else None
                if control in ('roots', 'end-all', 'bridged'):
                    for fd in early[1]:
                        os.close(fd)
                    if control == 'roots' and 'roots' in allowed:
                        pids = msg.get('pids')
                        roots = [p for p in pids if isinstance(p, int) and p > 1][:64] if isinstance(pids, list) else []
                        bridged = 0
                        log(service, 'roots', pids=','.join(map(str, roots)) or 'none')
                        send(conn, {'roots': len(roots)})
                    elif control == 'bridged' and 'roots' in allowed:
                        # Notes that are on their way are read first.
                        try:
                            while True:
                                got = os.read(notes_r, 4096)
                                if not got:
                                    break
                                bridged += len(got)
                        except (BlockingIOError, TypeError):
                            pass
                        send(conn, {'bridged': bridged})
                    elif control == 'end-all' and 'end-all' in allowed:
                        ended, left = end_now('asked', by=uid)
                        dirty = False
                        send(conn, {'ended': ended, 'left': left})
                    else:
                        send(conn, {'refused': f'uid {uid} may not ask the {service} service for {control}'})
                    conn.close()
                    continue
            # A run while none of this user runs starts with nothing of the runs before (the top of
            # this file); here in the listener, before the handler exists, so that nothing of the
            # user is alive meanwhile.
            unfit = fresh_start() if fresh and not handlers else None
            if unfit:
                log(service, 'refused', uid=uid, reason=json.dumps(unfit))
                send(conn, {'refused': f'the {service} service did not start the run: {unfit}'})
                for fd in early[1] if early else []:
                    os.close(fd)
                conn.close()
                continue
            pid = os.fork()
            if pid == 0:
                listener.close()
                if notes_r is not None:
                    os.close(notes_r)
                os.close(ends[1])
                try:
                    handle(service, conn, uid, allowed, early, None if roots is None else (peer, list(roots)), notes_w, fresh, ends[0])
                except Exception as e:  # noqa: BLE001
                    log(service, 'handler-failed', uid=uid, error=json.dumps(failure_text(e)))
                    send(conn, {'refused': f'the {service} service failed: {e}'})
                os._exit(0)
            handlers.add(pid)
            dirty = True
            if early:
                for fd in early[1]:
                    os.close(fd)
            conn.close()
        except Exception as e:  # noqa: BLE001
            if os.getpid() != me:
                # A handler that failed before its own guard: it never goes on as the listener.
                os._exit(1)
            if conn is None:
                # The service's own listening failed (its socket, its select): it serves nobody any
                # more, and its end (and the runner's with it) is the way back.
                raise
            # One request that could not be taken fails alone: it is said, its caller gets a refusal as
            # from a handler that failed, and the service goes on, since a service that ends takes the
            # runner with it. The refusal is the caller's to read before anything else:
            # where the request is still unread at the close (Linux resets such a connection), the
            # reset comes after it.
            log(service, 'request-failed', uid=uid if uid is not None else 'unknown', error=json.dumps(failure_text(e)))
            send(conn, {'refused': f'the {service} service failed: {e}'})
            try:
                conn.close()
            except OSError:
                pass


def read_request(conn):
    buf, fds = b'', []
    while not buf.endswith(b'\n'):
        msg, got, _flags, _addr = socket.recv_fds(conn, 65536, MAX_FDS + 3)
        fds += got
        if not msg:
            break
        buf += msg
        if len(buf) > MAX_REQUEST or len(fds) > MAX_FDS:
            break
    return buf, fds


def valid_request(req):
    if not isinstance(req, dict):
        return 'the request is not an object'
    argv, env, cwd = req.get('argv'), req.get('env', {}), req.get('cwd')
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) and '\0' not in a for a in argv) or not argv[0]:
        return '"argv" must be a list of strings'
    if not isinstance(env, dict):
        return '"env" must be an object'
    if not isinstance(cwd, str) or not cwd.startswith('/') or '\0' in cwd:
        return '"cwd" must be an absolute path'
    targets = req.get('fds', [0, 1, 2])
    if (not isinstance(targets, list) or not 1 <= len(targets) <= MAX_FDS or len(set(targets)) != len(targets)
            or not all(type(t) is int and 0 <= t <= MAX_FD_NUMBER for t in targets)):
        return f'"fds" must be a list of distinct descriptor numbers from 0 to {MAX_FD_NUMBER}'
    return None


def may_start(allowed, argv0):
    """
    Whether a caller with these rights may have the service start `argv0`: anything with "run",
    with "git" only the image's git by its full path (not a program of that name elsewhere), with
    "helper" only the repo's helper by its full path, and the writer of attached files, with
    "mail" only the mail helper by its full path, with "command" only the command helper by its full
    path, with "intake" only the helper of a tile's reader by its full path, and with "board" only
    the workspace's bin/board by its full path.
    """
    return ('run' in allowed or ('git' in allowed and argv0 == GIT) or ('helper' in allowed and argv0 in (HELPER, UPLOAD))
            or ('mail' in allowed and argv0 == MAIL) or ('command' in allowed and argv0 == COMMAND)
            or ('intake' in allowed and argv0 == INTAKE) or ('board' in allowed and argv0 == BOARD))


def is_exec_server(argv):
    """The request is the one Codex's bridge makes, the image's Codex as its environment."""
    return list(argv) == CODEX_EXEC_SERVER


def handle(service, conn, uid, allowed, early=None, roots=None, notes=None, fresh=False, ends=None):
    me = pwd.getpwuid(os.geteuid())
    raw, fds = early if early else read_request(conn)
    try:
        req = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        req = None
    if isinstance(req, dict) and req.get('control') in ('end-all', 'roots', 'bridged'):
        # Only the listener carries these out, for a caller it read them from itself.
        for fd in fds:
            os.close(fd)
        send(conn, {'refused': f'uid {uid} may not ask the {service} service for {req.get("control")}'})
        return
    problem = valid_request(req)
    targets = req.get('fds', [0, 1, 2]) if not problem else []
    if not problem and len(fds) != len(targets):
        problem = 'a request carries one descriptor for each number in "fds" (exactly three without it)'
    if not problem and not may_start(allowed, req['argv'][0]):
        # The runner asks work for the image's git and nothing else.
        only = MAIL if 'mail' in allowed else COMMAND if 'command' in allowed else INTAKE if 'intake' in allowed else BOARD if 'board' in allowed else None
        problem = (f'uid {uid} may start only {only} as {service}, not {req["argv"][0][:200]}' if only
                   else f'uid {uid} may start only {GIT} as {service}, not {req["argv"][0][:200]} (nor anything but {HELPER}, the repo\'s helper, and {UPLOAD})')
    reason = None
    if not problem and 'run' in allowed and roots is not None:
        peer, pids = roots
        if not set(chain_of(peer)) & set(pids):
            problem = f'the asking process does not belong to the run whose commands {service} runs'
            # Codex's bridge may ask before the runner has named the run's CLI process, and waits
            # for it on this reason (and only this one).
            reason = 'not-in-run'
    if problem:
        for fd in fds:
            os.close(fd)
        log(service, 'refused', uid=uid, reason=json.dumps(problem))
        send(conn, {'refused': problem, **({'reason': reason} if reason else {})})
        return
    env = filter_env(service, req.get('env', {}))
    env.update(HOME=me.pw_dir, USER=me.pw_name, LOGNAME=me.pw_name)
    if service in CLI_USERS:
        # Node's compile cache in the CLI user's own home, never in the shared TMPDIR; off where
        # that folder cannot be had (COMPILE_CACHE).
        cache = own_compile_cache(me.pw_dir, os.geteuid())
        if cache:
            env['NODE_COMPILE_CACHE'] = cache
        else:
            env.pop('NODE_COMPILE_CACHE', None)
            env['NODE_DISABLE_COMPILE_CACHE'] = '1'
    if fresh:
        # The emptied home, its temporary folder in it, and no user site: even a .pth file that got
        # there is not loaded.
        try:
            home = fresh_home()
            env.update(HOME=home, TMPDIR=run_tmp(home, os.geteuid()), PYTHONNOUSERSITE='1')
        except OSError as e:
            for fd in fds:
                os.close(fd)
            log(service, 'refused', uid=uid, reason=json.dumps(f'no temporary folder: {e.strerror or e}'))
            send(conn, {'refused': f'the {service} service did not start the run: no temporary folder ({e.strerror or e})'})
            return
    set_subreaper()
    try:
        pid = spawn(req['argv'], env, req['cwd'], fds, targets, ends)
    except OSError as e:
        for fd in fds:
            os.close(fd)
        send(conn, {'error': getattr(e, 'code_name', errno.errorcode.get(e.errno or 0, 'EIO')), 'message': str(e.strerror or e)})
        return
    for fd in fds:
        os.close(fd)
    if roots is not None and notes is not None and is_exec_server(req['argv']):
        # The listener counts the environments started for the run it was told of.
        try:
            os.write(notes, b'b')
        except OSError:
            pass
    send(conn, {'pid': pid})
    supervise(conn, pid)


def supervise(conn, pid):
    status = [None]
    pidfd = os.pidfd_open(pid)
    buf = b''
    caller_gone = False
    try:
        while status[0] is None:
            ready, _, _ = select.select([conn, pidfd], [], [], 1.0)
            if conn in ready:
                try:
                    data = conn.recv(4096)
                except OSError:
                    data = b''
                if not data:
                    caller_gone = True
                    break
                buf += data
                while b'\n' in buf:
                    line, buf = buf.split(b'\n', 1)
                    try:
                        msg = json.loads(line)
                        sig = getattr(signal, msg.get('signal', ''), None) if isinstance(msg, dict) else None
                    except ValueError:
                        sig = None
                    if isinstance(sig, signal.Signals) and sig.name.startswith('SIG') and not sig.name.startswith('SIG_'):
                        signal_groups(os.getpid(), sig)
            reap(pid, status)
    finally:
        # The program ended, or the caller went away: nothing it started may stay behind.
        kill_tree(os.getpid())
        if status[0] is None:
            try:
                _, status[0] = os.waitpid(pid, 0)
            except ChildProcessError:
                status[0] = 0
        reap(pid, status)
        os.close(pidfd)
    if not caller_gone:
        send(conn, {'exit': os.waitstatus_to_exitcode(status[0])})


# --------------------------------------------------------------------------- the client

# The database server makes its own socket, in a folder of its user that nobody else may
# write; a client checks that the listener is db's.
DB_DIR = os.path.join(DIR, 'db')


def expected_listener(path):
    """
    Who must have set up the listener at `path`: the start program, as root, for every socket under
    /run/board but the database's, which the server (db) set up; elsewhere (tests on one machine)
    the owner of its folder.
    """
    if path.startswith(DB_DIR + '/'):
        return pwd.getpwnam('db').pw_uid
    if path.startswith(DIR + '/'):
        return 0
    return os.stat(os.path.dirname(path)).st_uid


def connect_checked(path, expect_uid=None, what=None):
    """Connects to `path` and refuses, before sending anything, a listener that someone else set up."""
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(path)
        want = expected_listener(path) if expect_uid is None else expect_uid
        got = listener_uid(s)
    except BaseException:
        s.close()
        raise
    if got != want:
        s.close()
        raise OSError(errno.EPERM, f'the listener of {what or path} was not set up by the start program (it belongs to uid {got})')
    return s


def connect(base, service, expect_uid=None):
    return connect_checked(os.path.join(base, service, 'exec.sock'), expect_uid, f'the {service} service')


def report(obj):
    try:
        os.write(3, (json.dumps(obj) + '\n').encode())
    except OSError:
        pass


def ask(base, service):
    raw = b''
    while not raw.endswith(b'\n'):
        chunk = os.read(3, 65536)
        if not chunk:
            break
        raw += chunk
        if len(raw) > MAX_REQUEST:
            break
    return talk(base, service, raw, [0, 1, 2], report)


def talk(base, service, raw, fds, tell):
    """
    Sends the request `raw` with the descriptors `fds` to the service, passes this process's
    signals on to the program, and ends as the program did. `tell` hears {"started": pid} and
    {"error", "message"}. Returns the exit code (125 when the service cannot be reached or goes
    away, 126 when it refuses, 127 when the program is not there).
    """
    try:
        s = connect(base, service)
    except OSError as e:
        detail = e.strerror if e.errno == errno.EPERM and e.strerror else errno.errorcode.get(e.errno or 0, e)
        tell({'error': 'ESERVICE', 'message': f'the {service} service cannot be reached ({detail})'})
        return 125
    socket.send_fds(s, [raw if raw.endswith(b'\n') else raw + b'\n'], list(fds))
    report = tell

    def forward(signum, _frame):
        send(s, {'signal': signal.Signals(signum).name})

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT, signal.SIGUSR1, signal.SIGUSR2, signal.SIGWINCH):
        signal.signal(sig, forward)
    buf = b''
    while True:
        try:
            data = s.recv(4096)
        except InterruptedError:
            continue
        except OSError:
            data = b''
        if not data:
            report({'error': 'ESERVICE', 'message': f'the {service} service went away'})
            return 125
        buf += data
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if 'pid' in msg:
                report({'started': msg['pid']})
            elif 'error' in msg or 'refused' in msg:
                code = msg.get('error') or 'EACCES'
                report({'error': code, 'message': msg.get('message') or msg.get('refused') or '', **({'reason': msg['reason']} if isinstance(msg.get('reason'), str) else {})})
                return 127 if code == 'ENOENT' else 126
            elif 'exit' in msg:
                code = int(msg['exit'])
                if code >= 0:
                    return code
                # Ended by a signal: so does this process, so that its caller sees the same.
                try:
                    signal.signal(-code, signal.SIG_DFL)
                except (OSError, ValueError):
                    pass
                os.kill(os.getpid(), -code)
                return 128 - code


def set_roots(base, service, pids):
    try:
        s = connect(base, service)
        s.sendall((json.dumps({'control': 'roots', 'pids': [int(p) for p in pids]}) + '\n').encode())
        line = s.makefile('rb').readline()
        msg = json.loads(line) if line else {}
    except (OSError, ValueError) as e:
        print(f'roots {service}: {e}', file=sys.stderr)
        return 1
    if 'roots' in msg:
        return 0
    print(f'roots {service}: {msg.get("refused", "no answer")}', file=sys.stderr)
    return 1


def bridged(base, service):
    """How many environments the service started for the run it was last told of."""
    try:
        s = connect(base, service)
        s.sendall(b'{"control": "bridged"}\n')
        line = s.makefile('rb').readline()
        msg = json.loads(line) if line else {}
    except (OSError, ValueError) as e:
        print(f'bridged {service}: {e}', file=sys.stderr)
        return 1
    if isinstance(msg.get('bridged'), int):
        print(json.dumps({'bridged': msg['bridged']}))
        return 0
    print(f'bridged {service}: {msg.get("refused", "no answer")}', file=sys.stderr)
    return 1


# How long a client waits for the service's end of every process of its user (which itself gives up
# after END_ALL_SECONDS), before it says so and ends.
END_ALL_WAIT_SECONDS = END_ALL_SECONDS + 20


def end_all(base, service):
    try:
        s = connect(base, service)
        s.settimeout(END_ALL_WAIT_SECONDS)
        s.sendall(b'{"control": "end-all"}\n')
        line = s.makefile('rb').readline()
        msg = json.loads(line) if line else {}
    except (OSError, ValueError) as e:
        print(f'end-all {service}: {e}', file=sys.stderr)
        return 1
    if 'ended' in msg:
        print(json.dumps(msg))
        return 0 if not msg.get('left') else 4
    print(f'end-all {service}: {msg.get("refused", "no answer")}', file=sys.stderr)
    return 1


def pipe(path):
    """
    bin/board's way to the runner: connects to the runner's socket, checks
    that the start program set it up, and then copies this process's input to it and its answers to
    this process's output, until both sides are done.
    """
    try:
        s = connect_checked(path, what="the runner's socket")
    except OSError as e:
        print(f'board-pipe: {e.strerror or e}', file=sys.stderr)
        return 3
    open_ = {0: s}
    while open_ or s:
        watch = [s] + ([0] if 0 in open_ else [])
        ready, _, _ = select.select(watch, [], [], 300)
        if not ready:
            return 1
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                del open_[0]
                try:
                    s.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
            else:
                s.sendall(data)
        if s in ready:
            try:
                data = s.recv(65536)
            except OSError:
                data = b''
            if not data:
                return 0
            os.write(1, data)
    return 0


# --------------------------------------------------------------------------- the front of bin/board's socket

def peer_info(conn):
    """Who is on the other end: user id, process id, its session and its chain of parents."""
    if sys.platform == 'darwin':
        # Development machines: LOCAL_PEERCRED (struct xucred) and LOCAL_PEERPID, at SOL_LOCAL (0).
        cred = conn.getsockopt(0, 1, 76)
        uid = struct.unpack_from('I', cred, 4)[0]
        gid = struct.unpack_from('I', cred, 12)[0]
        pid = struct.unpack('i', conn.getsockopt(0, 2, 4))[0]
        import subprocess
        out = subprocess.run(['ps', '-A', '-o', 'pid=,ppid='], capture_output=True, text=True).stdout
        parents = {}
        for line in out.splitlines():
            parts = line.split()
            if len(parts) == 2:
                parents[int(parts[0])] = int(parts[1])
        chain, current = [], pid
        while current > 1 and current not in chain and len(chain) < 128:
            chain.append(current)
            current = parents.get(current, 0)
        try:
            sid = os.getsid(pid)
        except OSError:
            sid = 0
        return {'uid': uid, 'gid': gid, 'pid': pid, 'sid': sid, 'chain': chain}
    pid, uid, gid = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    chain, current, sid = [], pid, 0
    while current > 1 and current not in chain and len(chain) < 128:
        st = proc_stat(current)
        if not st:
            break
        if current == pid:
            sid = st[3]
        chain.append(current)
        current = st[1]
    return {'uid': uid, 'gid': gid, 'pid': pid, 'sid': sid, 'chain': chain}


def relay(a, b):
    """Copies bytes both ways until both sides are done."""
    open_ = {a: b, b: a}
    while open_:
        ready, _, _ = select.select(list(open_), [], [], 300)
        if not ready:
            return
        for src in ready:
            try:
                data = src.recv(65536)
            except OSError:
                data = b''
            dst = open_.get(src)
            if dst is None:
                continue
            if not data:
                try:
                    dst.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
                del open_[src]
                continue
            try:
                dst.sendall(data)
            except OSError:
                return


def front(listen, inner):
    # In a container the start program set up the listening socket as root
    # and handed it over ("fd:<n>"); on one machine the front makes its own.
    if listen.startswith('fd:'):
        server = socket.socket(fileno=int(listen[3:]))
    else:
        server = bind_listener(listen, backlog=128)
    signal.signal(signal.SIGCHLD, signal.SIG_IGN)
    print('ready', flush=True)
    while True:
        # The runner holds this process's standard input; when it goes, so does this.
        ready, _, _ = select.select([server, sys.stdin], [], [])
        if sys.stdin in ready and not os.read(0, 1):
            os._exit(0)
        if server not in ready:
            continue
        conn, _ = server.accept()
        # Who is asking is read now, while the caller waits for its answer and is surely alive.
        try:
            info = peer_info(conn)
        except OSError:
            conn.close()
            continue
        if os.fork() == 0:
            server.close()
            try:
                up = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                up.connect(inner)
                up.sendall((json.dumps(info) + '\n').encode())
                relay(conn, up)
            except OSError:
                pass
            os._exit(0)
        conn.close()


# --------------------------------------------------------------------------- board-sh

# The folder board-sh is installed in, as bash, sh and zsh; it comes first on the search path of a
# CLI whose commands run apart from its login, and that CLI user's shell is its bash.
SHIM_DIR = '/opt/board/shim'
# The CLI users whose commands board-sh hands over. Every other user (work, quiet, the CLIs whose
# shim is not built yet, an administrator) that starts it gets the real shell of the same name.
# Codex too; its commands go through its environment (the bridge below), and a shell that Codex
# would start by itself is handed over in the same way, never run as codex.
# Copilot too; GitHub Copilot CLI starts each command as `<its bash> --norc --noprofile -c
# <command>`, its bash being this program (COPILOT_BASH_PATH).
# Agy too; the Antigravity CLI starts each command as `<the first bash on its search path> -c
# <command>` on a pseudo-terminal of its own (seen with 1.5.17).
# OpenCode too; its bash tool starts each command as `$SHELL -c <command>` (seen with 1.19.6), and
# SHELL is board-sh.
# Grok Build too; its shell tool runs `bash -O extglob -ilc <script>` once to read the shell's state
# and then each command as `bash -O extglob -c <script>`, the bash of SHELL when its name is bash
# (seen with 2.0.15), and SHELL is board-sh.
HANDED_OVER = ('claude', 'codex', 'copilot', 'agy', 'opencode', 'grok')
# What a CLI gives its commands of its own and no command may have, for any CLI:
# the Antigravity CLI's address and token of its loopback server, its ids, its folders (seen with
# 1.5.17: ten ANTIGRAVITY_ variables, and every AGY_ variable it was given);
# OpenCode's, which it hands every command it starts (OPENCODE_PID, and every OPENCODE_ variable the
# runner gave it, its rules among them); Grok Build's, which gives every command of its shell tool
# GROK_ variables (its launcher's and permission settings among them) and CURSOR_ ones of the agent
# harness it is built on (CURSOR_AGENT, CURSOR_API_ENDPOINT and more; seen with 2.0.15).
CLI_OWN_PREFIXES = ('ANTIGRAVITY_', 'AGY_', 'OPENCODE_', 'GROK_', 'CURSOR_')
# And what a CLI user's service gives every CLI: its compile cache of Node in the CLI's home
# (COMPILE_CACHE), which no command may use, and whose folder its user cannot enter anyway.
CLI_OWN_NAMES = ('NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE')
# The users whose CLI may use the bridge.
BRIDGED = ('codex',)
# The kind of run (BOARD_RUN_MODE, which the runner gives the CLI) and the user its commands run as.
SERVICE_OF_MODE = {'builder': 'work', 'assistant': 'quiet'}


def real_shell(name):
    """The real shell that board-sh stands for under `name`; zsh is bash where the image has no zsh."""
    if name == 'sh':
        return '/bin/sh'
    if name == 'zsh' and os.path.exists('/bin/zsh'):
        return '/bin/zsh'
    return '/bin/bash'


def cli_homes():
    """The homes of the CLI users, as the user list names them (those that exist)."""
    homes = []
    for name in CLI_USERS:
        try:
            homes.append(os.path.normpath(pwd.getpwnam(name).pw_dir))
        except KeyError:
            pass
    return homes


def in_folder(p, folder):
    return p == folder or p.startswith(folder.rstrip('/') + '/')


def without_shim(env, shim_dir, homes=None):
    """
    The environment a command gets: the shim's folder off the search path, and every entry that lies
    in a CLI's home (the Antigravity CLI puts its own ~/.gemini/antigravity-cli/bin first),
    and no variable of a CLI's own (CLI_OWN_PREFIXES, CLI_OWN_NAMES).
    """
    homes = cli_homes() if homes is None else homes
    out = {k: v for k, v in env.items() if not k.startswith(CLI_OWN_PREFIXES) and k not in CLI_OWN_NAMES}
    if 'PATH' in out:
        def keep(p):
            if not p:
                return False
            n = os.path.normpath(p)
            return n not in (shim_dir, SHIM_DIR) and not any(in_folder(n, h) for h in homes)
        out['PATH'] = ':'.join(p for p in out['PATH'].split(':') if keep(p))
    return out


# Grok Build hands its shell three more descriptors than the standard ones: 3 (the shell's state in),
# 4 (its state out) and 5 (the command), each one end of a socket pair its runtime made for this one
# command (Node's pipes are socket pairs; seen with 2.0.15). Without them every command fails at
# first. They reach the command, for grok only, and only when each is a pair's unnamed end whose
# other end a process of grok's own made (the kernel's credentials of the peer): no socket that is
# bound or connected to a name, such as a service's or its runtime's own socket, and no pair another
# user handed in.
OWN_PAIRS = {'grok': (3, 4, 5)}


def is_unnamed_pair(fd, uid=None):
    """Whether fd is a Unix socket with no name on either end, as one end of a socket pair is, whose
    peer is the user uid (this process's own when None)."""
    try:
        s = socket.socket(fileno=os.dup(fd))
    except OSError:
        return False
    try:
        if not (s.family == socket.AF_UNIX and s.getsockname() in ('', b'') and s.getpeername() in ('', b'')):
            return False
        _pid, peer, _gid = struct.unpack('3i', s.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
        return peer == (os.getuid() if uid is None else uid)
    except (OSError, AttributeError):
        return False
    finally:
        s.close()


def stat_is_socket(fd):
    try:
        import stat as stat_module
        return stat_module.S_ISSOCK(os.fstat(fd).st_mode)
    except OSError:
        return True


def on_proc(fd):
    """
    The descriptor is open on something in /proc (the Antigravity CLI leaves its own
    folder there and the map of its memory open in every command, seen with 1.5.17), or cannot be
    looked at. A command never gets such a descriptor, for any CLI.
    """
    try:
        st = os.fstat(fd)
    except OSError:
        return True
    try:
        if st.st_dev == os.stat('/proc').st_dev:
            return True
    except OSError:
        pass
    try:
        target = os.readlink(f'/proc/self/fd/{fd}')
    except OSError:
        return False
    return target == '/proc' or target.startswith('/proc/')


def open_fds():
    """Every descriptor open in this process, in order."""
    fds = []
    for name in os.listdir('/proc/self/fd') if os.path.isdir('/proc/self/fd') else os.listdir('/dev/fd'):
        try:
            fd = int(name)
            os.fstat(fd)  # the folder's own descriptor is gone by now
        except (ValueError, OSError):
            continue
        fds.append(fd)
    return sorted(fds)


def version_text(name):
    try:
        with open(os.path.join(SHIM_DIR, 'VERSION')) as f:
            first = f.readline().strip()
    except OSError:
        first = ''
    return f'{first or name} (board-sh: commands run as work or quiet)\n'


def shell_main(argv, base=DIR):
    """
    board-sh, called as a shell (`bash -c '<command>'`, `bash -c -l '<command>'`). For a CLI user
    whose commands run apart from its login it never starts a shell itself: it hands the whole call,
    with the arguments unchanged, to the work service (builder run) or the quiet service (assistant
    or routine run), with every open descriptor, the environment (the service drops the secrets) and
    the working folder, and ends as the command did. Asked for its version it answers by itself.
    """
    name = os.path.basename(argv[0]) if argv else 'bash'
    shim_dir = os.path.dirname(os.path.abspath(argv[0])) if argv else SHIM_DIR
    real = real_shell(name)
    if len(argv) > 1 and argv[1] == '--version':
        sys.stdout.write(version_text(name))
        sys.stdout.flush()
        return 0
    env = without_shim(os.environ, shim_dir)
    env['SHELL'] = real
    try:
        user = pwd.getpwuid(os.getuid()).pw_name
    except KeyError:
        user = str(os.getuid())
    if user not in HANDED_OVER:
        try:
            os.execve(real, [real, *argv[1:]], env)
        except OSError as e:
            sys.stderr.write(f'board-sh: {real}: {e.strerror}\n')
            return 126
    mode = os.environ.get('BOARD_RUN_MODE', '')
    service = SERVICE_OF_MODE.get(mode)
    if not service:
        sys.stderr.write(f'board-sh: the commands of {user} run only in a run of the board\'s chat or a routine, which this is not. '
                         'For a terminal in the workspace as work: scripts/ws <handle> on a server; on your own computer, '
                         'docker compose -f compose.workspace.yaml exec --user work --workdir /workspace workspace bash.\n')
        return 126
    fds = open_fds()
    for fd in (0, 1, 2):
        # A closed standard descriptor reaches the command as /dev/null; so does one that is open on
        # something in /proc.
        if fd not in fds or on_proc(fd):
            opened = os.open('/dev/null', os.O_RDWR)
            if opened != fd:
                os.dup2(opened, fd)
                os.close(opened)
            fds = sorted({*fds, fd})
    # No socket reaches a command beyond the standard three (which are the CLI's own pipes to it). A
    # CLI that leaves one open (its connection to the runner, its API, an MCP server) does not hand
    # it to work or quiet, nor anything open in /proc. Grok Build's own pairs (OWN_PAIRS) alone do.
    pairs = OWN_PAIRS.get(user, ())
    fds = [fd for fd in fds if fd <= 2 or (fd in pairs and is_unnamed_pair(fd)) or not (stat_is_socket(fd) or on_proc(fd))][:MAX_FDS]
    try:
        cwd = os.getcwd()
    except OSError:
        cwd = '/'
    request = json.dumps({'argv': [real, *argv[1:]], 'env': env, 'cwd': cwd, 'fds': fds}).encode() + b'\n'

    def tell(msg):
        if 'error' in msg:
            sys.stderr.write(f'board-sh: the command was not run as {service}: {msg.get("message") or msg["error"]}\n')
            sys.stderr.flush()

    return talk(base, service, request, fds, tell)


# --------------------------------------------------------------------------- Codex's environment

def bridge_main(argv, base=DIR, wait_seconds=BRIDGE_WAIT_SECONDS):
    """
    board-codex-env, the one environment of Codex (docker/codex/environments.toml): Codex starts it
    without a shell and speaks its exec-server protocol over its standard input and output. It hands
    those, with its standard error, to the work service in a builder run and to the quiet service in
    an assistant or routine run, which starts the image's Codex as `codex exec-server` there; every
    command and file tool of Codex then acts as that user. It refuses outside a run and for any user
    but Codex's. When the runner has not yet named the run's CLI process (it does so once the CLI has
    started, and Codex starts its environment at once), it asks again for up to `wait_seconds`.
    """
    try:
        user = pwd.getpwuid(os.getuid()).pw_name
    except KeyError:
        user = str(os.getuid())
    if user not in BRIDGED:
        sys.stderr.write(f'board-codex-env: only the user of Codex may start its environment, not {user}.\n')
        return 126
    service = SERVICE_OF_MODE.get(os.environ.get('BOARD_RUN_MODE', ''))
    if not service:
        sys.stderr.write('board-codex-env: Codex\'s environment runs only in a run of the board\'s chat or a routine, which this is not.\n')
        return 126
    env = without_shim(os.environ, SHIM_DIR)
    env['SHELL'] = '/bin/bash'
    try:
        cwd = os.getcwd()
    except OSError:
        cwd = '/'
    request = json.dumps({'argv': CODEX_EXEC_SERVER, 'env': env, 'cwd': cwd}).encode() + b'\n'
    deadline = time.monotonic() + wait_seconds
    while True:
        heard = {}

        def tell(msg):
            heard.update(msg)

        code = talk(base, service, request, [0, 1, 2], tell)
        if code == 126 and heard.get('reason') == 'not-in-run' and time.monotonic() < deadline:
            time.sleep(0.1)
            continue
        if 'error' in heard:
            sys.stderr.write(f'board-codex-env: the environment was not started as {service}: {heard.get("message") or heard["error"]}\n')
        return code


# --------------------------------------------------------------------------- the sign-in's terminal

def pty_main(cols, rows, argv):
    """
    Runs `argv` in a new pseudo-terminal of `cols` x `rows`, without echo of what is typed into it,
    and without a shell: what this process reads on its input goes to the terminal, and what the
    program prints there comes out on this process's output. Ends as the program did (128 + n for
    a signal), or with 1 and a line starting `board-pty:` when the terminal cannot be made.
    """
    import pty
    import termios
    try:
        pid, master = pty.fork()
    except OSError as e:
        sys.stderr.write(f'board-pty: no pseudo-terminal: {e.strerror}\n')
        return 1
    if pid == 0:
        try:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            attrs = termios.tcgetattr(0)
            attrs[3] &= ~termios.ECHO
            termios.tcsetattr(0, termios.TCSANOW, attrs)
        except OSError:
            pass
        for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_DFL)
        try:
            os.execvp(argv[0], argv)
        except OSError as e:
            os.write(2, f'board-pty: {argv[0]}: {e.strerror}\n'.encode())
        os._exit(127)
    inputs = [0, master]
    while master in inputs:
        try:
            ready, _, _ = select.select(inputs, [], [])
        except InterruptedError:
            continue
        if 0 in ready:
            data = os.read(0, 4096)
            if not data:
                inputs.remove(0)
            else:
                try:
                    os.write(master, data)
                except OSError:
                    pass
        if master in ready:
            try:
                data = os.read(master, 65536)
            except OSError:  # EIO: the program and every holder of the terminal are gone
                data = b''
            if not data:
                inputs.remove(master)
            else:
                try:
                    os.write(1, data)
                except OSError:
                    pass
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
    return code if code >= 0 else 128 - code


# --------------------------------------------------------------------------- what the file space takes

# Like the preparing step, a walk without recursion that gives up below this depth and after this
# many entries, and says so.
DU_MAX_DEPTH = 256
DU_MAX_ENTRIES = 2_000_000


def disk_use(top, max_entries=DU_MAX_ENTRIES, max_depth=DU_MAX_DEPTH):
    """
    What `top` takes on disk: the blocks of every entry below it, each inode once, never following a
    link. A folder that cannot be listed is named in `unreadable`: what is in it is not counted, and
    the runner counts the workspace as over its allowance until it can look in.

    Only an entry with more than one name (a hard link) can be met twice, so only those are
    remembered; a folder has no second name. Remembering every entry would take about 300 MB at the
    2 million entries the walk allows.
    """
    linked = set()
    total = entries = 0
    unreadable, examples = 0, []
    truncated = None
    try:
        st = os.lstat(top)
    except OSError as e:
        return {'bytes': 0, 'entries': 0, 'unreadable': 1, 'examples': [top], 'truncated': f'{top}: {e.strerror}'}
    total += st.st_blocks * 512
    stack = [(top, 0)]
    while stack and truncated is None:
        folder, depth = stack.pop()
        try:
            it = os.scandir(folder)
        except OSError:
            unreadable += 1
            if len(examples) < 5:
                examples.append(folder)
            continue
        with it:
            for entry in it:
                entries += 1
                if entries > max_entries:
                    truncated = f'more than {max_entries} entries (the last one looked at: {entry.path})'
                    break
                try:
                    est = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                folder_here = S_ISDIR(est.st_mode)
                if est.st_nlink > 1 and not folder_here:
                    key = (est.st_dev, est.st_ino)
                    if key in linked:
                        continue
                    linked.add(key)
                total += est.st_blocks * 512
                if folder_here:
                    if depth + 1 >= max_depth:
                        truncated = f'too deep: {entry.path} is more than {max_depth} folders below {top}'
                        break
                    stack.append((entry.path, depth + 1))
    return {'bytes': total, 'entries': entries, 'unreadable': unreadable, 'examples': examples, 'truncated': truncated}


def main(argv):
    base = DIR
    args = list(argv)
    if len(args) >= 3 and args[1] == '--dir':
        base = args[2]
        del args[1:3]
    if len(args) == 2 and args[0] == 'ask':
        return ask(base, args[1])
    if len(args) == 2 and args[0] == 'end-all':
        return end_all(base, args[1])
    if len(args) >= 2 and args[0] == 'roots':
        return set_roots(base, args[1], args[2:])
    if len(args) == 2 and args[0] == 'bridged':
        return bridged(base, args[1])
    if len(args) == 3 and args[0] == 'front':
        front(args[1], args[2])
        return 0
    if len(args) == 2 and args[0] == 'pipe':
        return pipe(args[1])
    if len(args) == 2 and args[0] == 'du':
        print(json.dumps(disk_use(args[1])))
        return 0
    if len(args) >= 5 and args[0] == 'pty' and args[3] == '--':
        return pty_main(int(args[1]), int(args[2]), args[4:])
    print(__doc__ or 'usage: board_exec.py ask|end-all|front ...', file=sys.stderr)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
