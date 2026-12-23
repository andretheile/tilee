#!/usr/bin/env python3
"""
A workspace as one archive: the packer, the checker and the
extractor of scripts/export-workspace and scripts/import-workspace. Python's standard library only;
always run as `python3 -I`. Everything that reads what an archive holds runs in a short-lived
container with a memory and a time limit (the scripts start it so), never on the host.

  pack-part --part repo|home|files --source DIR --output FILE --allowance N [--exclude PATH]... [--live] [--owner UID:GID]
      One part of a volume, a gzip-compressed tar, in name order. It refuses, naming the file, what
      an import refuses: a symbolic link that leaves its part, a hard link, a device, a FIFO, a name
      an import does not take, more than an import takes. A socket is left out and named. It reads
      through descriptors and never through a link: an entry that is not what was listed by the time
      it is opened (a folder a running workspace's user swapped for a link) is named as changed with
      --live and refused without. Prints a line of JSON: what it holds, what it left out, what
      changed while it was read (with --live).
  pack-manifest --parts-dir DIR --manifest FILE --output FILE
      The manifest as the archive will hold it, with every part's SHA-256 (the hub then signs it).
  pack --parts-dir DIR --manifest-file FILE [--mac FILE] --output FILE|-
      The archive: manifest.json, manifest.mac, then the parts in their fixed order, each checked
      against the manifest again as it is written.
  seal  /  unseal --output FILE|-
      age with its batchpass plugin: the passphrase is the first line of standard input, handed to
      age on a pipe (AGE_PASSPHRASE_FD), never an argument, the environment or a file; the rest of
      standard input is the archive. unseal says one and the same sentence for every failure to open
      (exit code 4) and keeps no byte of what it opened then.
  check --archive FILE|- --allowance N --hub-json-max N [--extract-dir DIR] [--clear]
      Reads an archive as hostile, as a stream: the manifest first, every checksum, every member of
      every part (names, kinds, links, sizes, order), and nothing kept per member. With
      --extract-dir, the parts are written there for the extraction. Prints a line of JSON: the
      manifest and what was measured.
  extract --part repo|home|files --archive FILE --target DIR --allowance N [--with-chown] [--skip-home USER]...
      Puts one checked part into an empty volume: owners and modes set here, never taken from the
      archive; nothing is ever written through a link.
  measure-dump --dump FILE --max N
      Whether this image's pg_restore reads the dump, how large it unpacks (its SQL, counted as
      it streams, stopped beyond N), and which projects' schemas it holds (as scripts/restore-database
      takes them: a schema of the dump under a project's name, whatever owner the dump names).

Formats: a part is a POSIX tar (pax), gzip-compressed, of the volume's
entries below its root, in name order (by bytes, segment by segment), without the root itself. In
the file space's part the kept originals come first: `kept/`, then `kept/.kept.jsonl`
(their ledger, with each one's SHA-256) and `kept/<widget>/<name>`, nothing else below `kept/` (no
link, no `.incoming/`), and the export takes them only from the runner's own folder; the import gives
them the runner's owner and the modes the preparing step and the runner give them. The files
attached to chat messages, `uploads/` and below, it gives work's owner and the modes
runner/exec/board-upload gives them, so that script and job only read them.
Its only members are files, folders and symbolic links, and the pax records path, linkpath, size
and mtime. The archive is a tar of manifest.json and the parts, in this order: manifest.json,
manifest.mac, hub.json, repo.tar.gz, home.tar.gz (only in an encrypted archive), files.tar.gz,
database.dump; encrypted, it is that tar in age's format (age-encryption.org/v1).
"""

import argparse
import datetime
import errno
import grp
import gzip
import hashlib
import json
import os
import pwd
import re
import stat
import subprocess
import sys
import zlib

ARCHIVE_VERSION = 1
BLOCK = 512
CHUNK = 1 << 20
# An extended header (pax) is read only up to this size; a larger one is refused before it is read.
HEADER_RECORD_MAX = 64 * 1024
NAME_BYTES_MAX = 4096
SEGMENT_BYTES_MAX = 255
DEPTH_MAX = 256
# Entries of one part, at most: no limit of the product, a bound on the time an archive can take.
ENTRIES_MAX = 2_000_000
MANIFEST_MAX = 1024 * 1024
# What may follow the end of a tar: zeros (a record's padding), at most this many.
TRAILER_MAX = 1024 * 1024
# How pack-part opens what it reads: never through a symbolic link, and a file never waiting (for a
# FIFO put in its place, or a lease someone holds on it).
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC

HANDLE_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,39}$')
SERVER_RE = re.compile(r'^[0-9a-f]{32}$')
SHA256_RE = re.compile(r'^[0-9a-f]{64}$')
TIME_RE = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$')
ORDER = ('manifest.json', 'manifest.mac', 'hub.json', 'repo.tar.gz', 'home.tar.gz', 'files.tar.gz', 'database.dump')
REQUIRED = ('hub.json', 'repo.tar.gz')
# What a manifest.mac says: this server's MAC of the manifest's exact bytes, its algorithm, and
# where its key comes from (the hub's secret, for archives alone); the hub checks it, not this tool.
MAC_ALGORITHM = 'HMAC-SHA256'
MAC_KEY = 'hub-secret/workspace-archives-v1'
MAC_RE = re.compile(r'^[0-9a-f]{64}$')
# The pax records an export writes; any other is refused.
PAX_KEYS = ('path', 'linkpath', 'size', 'mtime')
# A file's time, at most (the year 2242): what an octal field of 11 digits holds.
MTIME_MAX = 0o77777777777
# Characters a terminal may act on: C0 and C1 controls, and the marks and overrides of direction.
UNSHOWABLE = re.compile('[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]')
# The one sentence for every failure to open an encrypted archive.
NOT_OPENED = 'the archive could not be opened: the passphrase is wrong, or the archive was changed, cut off or damaged'
AGE_HEADER = b'age-encryption.org/v1\n'
PART_OF = {'repo.tar.gz': 'repo', 'home.tar.gz': 'home', 'files.tar.gz': 'files'}
# Where each part is mounted in a workspace: a symbolic link may name its part absolutely.
MOUNTS = {'repo': '/workspace', 'home': '/home', 'files': '/files'}
HOME_USERS = ('runner', 'claude', 'codex', 'grok', 'agy', 'copilot', 'opencode', 'work', 'quiet', 'script', 'job')
# Homes of users that earlier images had (`cursor`, the Cursor CLI's): an archive made then may hold
# one; it is taken as checked and left out of the volume.
GONE_HOME_USERS = ('cursor',)
FORBIDDEN_HOME = ('runner/.board/workspace-token', 'runner/.board/mail.json')


class Refused(Exception):
    pass


def fail(message):
    print(f'archive-tool: {message}', file=sys.stderr)
    sys.exit(1)


def shown(name):
    """A name as it may be shown: what the terminal could take for a command is escaped."""
    return json.dumps(name, ensure_ascii=True)[1:-1]


# --------------------------------------------------------------------------- names and links

def check_name(raw, part):
    """The clean relative path of a member, or None for the part's root; refuses anything else."""
    if '\x00' in raw:
        raise Refused(f'{part}: a name with a NUL byte')
    if any(ord(c) < 32 or ord(c) == 127 for c in raw):
        raise Refused(f'{part}: a name with a control character: {shown(raw)}')
    if raw.startswith('/'):
        raise Refused(f'{part}: an absolute name: {shown(raw)}')
    name = raw
    while name.startswith('./'):
        name = name[2:]
    name = name.rstrip('/')
    if name in ('', '.'):
        return None
    encoded = name.encode('utf-8', 'surrogateescape')
    if len(encoded) > NAME_BYTES_MAX:
        raise Refused(f'{part}: a name longer than {NAME_BYTES_MAX} bytes: {shown(name[:200])}…')
    segments = name.split('/')
    if len(segments) > DEPTH_MAX:
        raise Refused(f'{part}: deeper than {DEPTH_MAX} folders: {shown(name[:200])}…')
    for seg in segments:
        if seg in ('', '.', '..'):
            raise Refused(f'{part}: a name that is not a plain path: {shown(name)}')
        if len(seg.encode('utf-8', 'surrogateescape')) > SEGMENT_BYTES_MAX:
            raise Refused(f'{part}: a name with a part longer than {SEGMENT_BYTES_MAX} bytes: {shown(name)}')
    if part == 'home':
        if segments[0] not in HOME_USERS and segments[0] not in GONE_HOME_USERS:
            raise Refused(f'home: {shown(segments[0])} is not the home of a user of the workspace')
        if name in FORBIDDEN_HOME or any(name.startswith(f + '/') for f in FORBIDDEN_HOME):
            raise Refused(f'home: {shown(name)} is never in an archive')
    return name


def order_key(name, part=None):
    segs = tuple(seg.encode('utf-8', 'surrogateescape') for seg in name.split('/'))
    # In the file space, the kept originals first.
    if part == 'files':
        return (0 if segs[0] == KEPT_TOP else 1,) + segs
    return segs


# The folder of kept originals in the file space, and what may be in it.
KEPT_TOP = b'kept'
KEPT_LEDGER = '.kept.jsonl'
KEPT_WIDGET = re.compile(r'^[a-z0-9][a-z0-9-]{0,39}$')
KEPT_NAME = re.compile(r'^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]{0,179}$')


def kept_problem(name, kind):
    """Why a member below kept/ of the file space is not one of the kept originals, or None."""
    segs = name.split('/')
    if segs[0] != 'kept':
        return None
    shape = (len(segs) == 1 and kind == 'dir') \
        or (len(segs) == 2 and segs[1] == KEPT_LEDGER and kind == 'file') \
        or (len(segs) == 2 and kind == 'dir' and KEPT_WIDGET.match(segs[1])) \
        or (len(segs) == 3 and kind == 'file' and KEPT_WIDGET.match(segs[1]) and KEPT_NAME.match(segs[2]))
    if shape:
        return None
    return f'files: {shown(name)} is not one of the kept originals (those are kept/<widget>/<name> and kept/{KEPT_LEDGER}, files and folders only)'


def _inside(mount, depth, target):
    """Whether `target`, the target of a link `depth` folders below `mount`, stays below `mount`.

    Accepted: a relative target whose `..` come only at its start and do not climb above `mount`, and
    an absolute one that is `mount` or below it, without any `..` or `.`.
    """
    if target.startswith('/'):
        if not (target == mount or target.startswith(mount + '/')):
            return False
        segs = [s for s in target[len(mount):].split('/') if s != '']
        return all(s not in ('.', '..') for s in segs)
    segs = [s for s in target.split('/') if s not in ('', '.')]
    climbs = 0
    while climbs < len(segs) and segs[climbs] == '..':
        climbs += 1
    if any(s == '..' for s in segs[climbs:]):
        return False
    return climbs <= depth


def link_problem(part, name, target):
    """None when a symbolic link at `name` that points to `target` may be in the part, else why not.

    A link stays inside its part, and in a home inside its own user's home (one user's home linked
    into another's would undo the separation of the users); the runner's home takes none at
    all. Every link a path may pass through is held to the same rule, so that following links never
    leaves where it began. Each case has its own sentence.
    """
    if not target or '\x00' in target or any(ord(c) < 32 or ord(c) == 127 for c in target) \
            or len(target.encode('utf-8', 'surrogateescape')) > NAME_BYTES_MAX:
        return f'{part}: the symbolic link {shown(name)} has a target no export writes'
    depth = len(name.split('/')) - 1
    if part != 'home':
        if _inside(MOUNTS[part], depth, target):
            return None
        return (f'{part}: the symbolic link {shown(name)} points out of its part ({shown(target)}); an archive takes no '
                'such link: remove it, or what made it (a tool installed with uv, say), and export again')
    user = name.split('/', 1)[0]
    if user == 'runner':
        return (f'home: {shown(name)} is a symbolic link ({shown(target)}), and the runner\'s home takes none: what the '
                'runner keeps there becomes its own arguments and paths. Remove it and export again')
    if _inside(f'{MOUNTS[part]}/{user}', depth - 1, target):
        return None
    if _inside(MOUNTS[part], depth, target):
        return (f'home: the symbolic link {shown(name)} points out of the home of {user}, into another user\'s home or to '
                f'the homes themselves ({shown(target)}); a link in a home stays in its own user\'s home, which the workspace '
                'keeps apart from the others. Remove it and export again')
    return (f'home: the symbolic link {shown(name)} points out of the homes ({shown(target)}); an archive takes no such '
            'link: remove it, or what made it (a tool installed in a home with uv, say), and export again')


# What of the runner's own state in its home becomes an argument of a program. The agents'
# session ids (runner/src/sessions.ts) go to the agent's CLI (--resume <id>, exec resume <id>): each
# must be one, as the hub's own are (hub/src/workspace-archive.ts), never anything an option could be:
# the runner's own rule (runner/src/sessions.ts, SESSION_ID), at most 128.
# Its jobs (jobs.json) are taken only with ids of their pattern by the runner itself, and nothing else
# there is an argument or a path.
RUNNER_SESSIONS = 'runner/.board-runner/sessions.json'
RUNNER_SESSIONS_MAX = 1 << 20
SESSION_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}')


def check_runner_sessions(data):
    """The session ids of runner/.board-runner/sessions.json, as the runner would read them."""
    try:
        v = json.loads(data.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return  # the runner reads nothing of it, and starts fresh sessions
    if not isinstance(v, dict) or v.get('version') != 1 or not isinstance(v.get('conversations'), dict):
        return  # the same
    for entry in v['conversations'].values():
        agents = entry.get('agents') if isinstance(entry, dict) else None
        for sid in (agents.values() if isinstance(agents, dict) else []):
            if isinstance(sid, str) and sid and not SESSION_ID.fullmatch(sid):
                raise Refused(f'home: {RUNNER_SESSIONS} holds a session id that is not one ({shown(sid)[:80]}); the runner '
                              'would give it to an agent\'s program as an argument')


# --------------------------------------------------------------------------- the tar reader

def parse_number(field):
    if field and field[0] & 0x80:
        if field[0] & 0x40:
            raise Refused('a negative number in a header')
        value = field[0] & 0x3F
        for b in field[1:]:
            value = (value << 8) | b
        return value
    text = field.split(b'\x00', 1)[0].strip(b' ')
    if not text:
        return 0
    if any(c not in b'01234567' for c in text):
        raise Refused('a header with a number that is not one')
    return int(text, 8)


def parse_pax(data):
    records = {}
    at = 0
    while at < len(data):
        space = data.find(b' ', at)
        if space < 0:
            raise Refused('a damaged extended header')
        try:
            length = int(data[at:space])
        except ValueError:
            raise Refused('a damaged extended header')
        if length <= space - at + 1 or at + length > len(data) or data[at + length - 1:at + length] != b'\n':
            raise Refused('a damaged extended header')
        key, eq, value = data[space + 1:at + length - 1].partition(b'=')
        if not eq:
            raise Refused('a damaged extended header')
        records[key.decode('ascii', 'replace')] = value
        at += length
    return records


class Member:
    __slots__ = ('name', 'kind', 'size', 'mode', 'mtime', 'linkname')

    def __init__(self, name, kind, size, mode, mtime, linkname):
        self.name, self.kind, self.size, self.mode, self.mtime, self.linkname = name, kind, size, mode, mtime, linkname


class TarReader:
    """A tar read as a stream; each header is looked at before anything of its size is read."""

    def __init__(self, stream, what):
        self.stream = stream
        self.what = what
        self.left = 0
        self.pad = 0

    def exact(self, n):
        parts = []
        while n > 0:
            chunk = self.stream.read(min(n, CHUNK))
            if not chunk:
                raise Refused(f'{self.what}: it ends in the middle')
            parts.append(chunk)
            n -= len(chunk)
        return b''.join(parts)

    def read(self, n):
        """Up to n bytes of the current member's data."""
        n = min(n, self.left)
        if n <= 0:
            return b''
        data = self.stream.read(n)
        if not data:
            raise Refused(f'{self.what}: it ends in the middle of a file')
        self.left -= len(data)
        return data

    def skip_rest(self):
        while self.left > 0:
            self.read(CHUNK)
        if self.pad:
            self.exact(self.pad)
            self.pad = 0

    def members(self):
        pax = None
        while True:
            self.skip_rest()
            block = self.exact(BLOCK)
            if block == bytes(BLOCK):
                if self.exact(BLOCK) != bytes(BLOCK):
                    raise Refused(f'{self.what}: a damaged end')
                trailer = 0
                while True:
                    chunk = self.stream.read(CHUNK)
                    if not chunk:
                        return
                    trailer += len(chunk)
                    if chunk.count(0) != len(chunk) or trailer > TRAILER_MAX:
                        raise Refused(f'{self.what}: something after its end')
            stored = parse_number(block[148:156])
            computed = sum(block[:148]) + 8 * 32 + sum(block[156:])
            if stored != computed:
                raise Refused(f'{self.what}: a damaged header')
            kind = block[156:157]
            size = parse_number(block[124:136])
            if kind == b'x':
                if size > HEADER_RECORD_MAX:
                    raise Refused(f'{self.what}: an extended header of {size} bytes (at most {HEADER_RECORD_MAX} are read)')
                if pax is not None:
                    raise Refused(f'{self.what}: two extended headers for one member')
                data = self.exact(size)
                self.exact(-size % BLOCK)
                pax = parse_pax(data)
                continue
            if kind == b'g':
                raise Refused(f'{self.what}: a global extended header, which an export never writes')
            if kind in (b'L', b'K'):
                raise Refused(f'{self.what}: a GNU long name, which an export never writes')
            name = block[0:100].split(b'\x00', 1)[0]
            if block[257:263] == b'ustar\x00':
                prefix = block[345:500].split(b'\x00', 1)[0]
                if prefix:
                    name = prefix + b'/' + name
            linkname = block[157:257].split(b'\x00', 1)[0]
            mode = parse_number(block[100:108])
            mtime = parse_number(block[136:148])
            if pax is not None:
                unknown = [k for k in pax if k not in PAX_KEYS]
                if unknown:
                    raise Refused(f'{self.what}: an extended header record an export never writes ({shown(unknown[0][:40])})')
                if 'path' in pax:
                    name = pax['path']
                if 'linkpath' in pax:
                    linkname = pax['linkpath']
                if 'size' in pax:
                    try:
                        size = int(pax['size'])
                    except ValueError:
                        raise Refused(f'{self.what}: a damaged extended header')
                if 'mtime' in pax:
                    if not re.fullmatch(rb'\d{1,11}(\.\d{1,9})?', pax['mtime']):
                        raise Refused(f'{self.what}: a time that is no time ({shown(pax["mtime"][:20].decode("ascii", "replace"))})')
                    mtime = int(pax['mtime'].split(b'.')[0])
                pax = None
            if size < 0:
                raise Refused(f'{self.what}: a negative size')
            if not 0 <= mtime <= MTIME_MAX:
                raise Refused(f'{self.what}: a time that is no time')
            text = name.decode('utf-8', 'surrogateescape')
            link = linkname.decode('utf-8', 'surrogateescape')
            if kind in (b'0', b'\x00', b'7'):
                kind = 'file'
            elif kind == b'5':
                kind, size = 'dir', 0
            elif kind == b'2':
                kind, size = 'symlink', 0
            elif kind == b'1':
                raise Refused(f'{self.what}: a hard link: {shown(text)}')
            elif kind in (b'3', b'4'):
                raise Refused(f'{self.what}: a device: {shown(text)}')
            elif kind == b'6':
                raise Refused(f'{self.what}: a FIFO: {shown(text)}')
            else:
                raise Refused(f'{self.what}: an entry of a kind an export never writes ({kind!r}): {shown(text)}')
            self.left = size
            self.pad = -size % BLOCK
            yield Member(text, kind, size, mode, mtime, link)


# --------------------------------------------------------------------------- a part, entry by entry

class PartRules:
    """What every member of a part must be; shared by check and extract."""

    def __init__(self, part, max_bytes):
        self.part = part
        self.max_bytes = max_bytes
        self.bytes = 0
        self.entries = 0
        self.previous = None
        # The last member that is not a folder: nothing may come below it.
        self.leaf = None

    def member(self, m):
        name = check_name(m.name, self.part)
        if name is None:
            if m.kind != 'dir':
                raise Refused(f'{self.part}: its root is not a folder')
            return None
        self.entries += 1
        if self.entries > ENTRIES_MAX:
            raise Refused(f'{self.part}: more than {ENTRIES_MAX} entries')
        key = order_key(name, self.part)
        if self.previous is not None and key <= self.previous:
            raise Refused(f'{self.part}: {shown(name)} is out of name order, or there twice')
        self.previous = key
        if self.leaf is not None and name.startswith(self.leaf + '/'):
            raise Refused(f'{self.part}: {shown(name)} lies below a file or a link')
        self.leaf = None if m.kind == 'dir' else name
        if self.part == 'home' and '/' not in name and m.kind != 'dir':
            raise Refused(f'home: {shown(name)} is not a folder')
        if self.part == 'files':
            problem = kept_problem(name, m.kind)
            if problem:
                raise Refused(problem)
        if m.kind == 'symlink':
            problem = link_problem(self.part, name, m.linkname)
            if problem:
                raise Refused(problem)
        if m.kind == 'file':
            self.bytes += m.size
            if self.bytes > self.max_bytes:
                raise Refused(f'{self.part}: more than {self.max_bytes} bytes (the allowance)')
        return name


# --------------------------------------------------------------------------- the tar writer

def pax_record(key, value):
    body = f' {key}='.encode() + value + b'\n'
    length = len(body) + 1
    while len(str(length).encode()) + len(body) != length:
        length = len(str(length).encode()) + len(body)
    return str(length).encode() + body


def header_block(name, kind, size, mode, mtime, linkname=b''):
    h = bytearray(BLOCK)
    h[0:len(name)] = name[:100]
    h[100:108] = b'%07o\x00' % (mode & 0o7777)
    h[108:116] = b'0000000\x00'
    h[116:124] = b'0000000\x00'
    h[124:136] = b'%011o\x00' % size
    h[136:148] = b'%011o\x00' % max(0, min(mtime, 0o77777777777))
    h[148:156] = b' ' * 8
    h[156:157] = kind
    h[157:157 + len(linkname[:100])] = linkname[:100]
    h[257:263] = b'ustar\x00'
    h[263:265] = b'00'
    checksum = sum(h)
    h[148:156] = b'%06o\x00 ' % checksum
    return bytes(h)


def write_header(out, name, kind, size, mode, mtime, linkname=b''):
    records = b''
    plain = name.isascii() and len(name) <= 100
    if not plain:
        records += pax_record('path', name)
    if linkname and not (linkname.isascii() and len(linkname) <= 100):
        records += pax_record('linkpath', linkname)
    if size > 0o77777777777:
        records += pax_record('size', str(size).encode())
    if records:
        out.write(header_block(b'PaxHeaders/x', b'x', len(records), 0o644, 0))
        out.write(records + bytes(-len(records) % BLOCK))
    out.write(header_block(name if plain else b'pax-named', kind, size if size <= 0o77777777777 else 0, mode, mtime,
                           linkname if linkname.isascii() and len(linkname) <= 100 else b''))


def same(opened, listed):
    """Whether what was opened is the entry that was listed: the same kind, file system and inode."""
    return (opened.st_dev, opened.st_ino, stat.S_IFMT(opened.st_mode)) == (listed.st_dev, listed.st_ino, stat.S_IFMT(listed.st_mode))


def kept_owner(folder):
    """
    /files/kept is taken only when it is the runner's own folder, which the preparing step made. A
    folder of that name of the workspace's own (one the preparing step has not moved aside yet) would
    come back as kept originals, which it never was. `folder` is a descriptor of the part's root.
    """
    st = os.stat(KEPT_TOP, dir_fd=folder, follow_symlinks=False)
    if not stat.S_ISDIR(st.st_mode):
        raise Refused('files: kept is not a folder; it is not the folder of kept originals. Recreate the workspace first (scripts/add-workspace <handle> --recreate moves it aside)')
    try:
        runner = pwd.getpwnam('runner').pw_uid
    except KeyError:
        return  # a machine without the image's users (tests of the tool alone)
    if st.st_uid != runner:
        raise Refused('files: kept is not the runner\'s folder of kept originals but a folder of the workspace\'s own. Recreate the workspace first (scripts/add-workspace <handle> --recreate moves it aside, unchanged), then export')


def cmd_pack_part(args):
    part = args.part
    source = os.path.abspath(args.source)
    rules = PartRules(part, args.allowance)
    excludes = set(args.exclude or [])
    summary = {'part': part, 'bytes': 0, 'entries': 0, 'excluded': [], 'leftOut': [], 'changed': []}
    try:
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except OSError as e:
        fail(f'cannot write {args.output}: {e.strerror}')
    raw = os.fdopen(fd, 'wb')
    out = gzip.GzipFile(fileobj=raw, mode='wb', compresslevel=6, mtime=0)

    def excluded(rel):
        if rel in excludes:
            return True
        segs = rel.split('/')
        # "*/<rest>": the same path in every home (or every top-level folder).
        return len(segs) > 1 and f'*/{"/".join(segs[1:])}' in excludes

    def changed(rel):
        """
        An entry that is not what was listed by the time it is opened: with --live it is named as
        changed and left out; without, the workspace was to be stopped, and the part is refused.
        """
        if not args.live:
            raise Refused(f'{part}: {shown(rel)} changed while it was read; stop the workspace, or give --live')
        summary['changed'].append(rel)

    def walk(rel_dir, folder):
        """
        The part below the folder open as `folder`. Everything is read through descriptors: a folder
        is opened in its parent without following a link, checked to be the folder that was listed,
        and listed through that descriptor, a file is opened in its folder without following a link
        and checked to be the file that was listed, and a folder on another file system is left
        out. A workspace that runs meanwhile (--live) and swaps a folder of a user's own for a link
        to the volume's root cannot bring what is excluded into the part under another name.
        """
        # Names as bytes, in the order the listing by path gave them.
        names = sorted(os.fsencode(n) for n in os.listdir(folder))
        if part == 'files' and not rel_dir and KEPT_TOP in names:
            # The kept originals first, and only from the runner's own folder.
            names = [KEPT_TOP] + [n for n in names if n != KEPT_TOP]
            kept_owner(folder)
        for raw_name in names:
            name = raw_name.decode('utf-8', 'surrogateescape')
            rel = f'{rel_dir}/{name}' if rel_dir else name
            if excluded(rel):
                summary['excluded'].append(rel)
                continue
            if part == 'files' and rel == 'kept/.incoming':
                # What a copy that was cut off left: never one of the kept originals.
                summary['excluded'].append(rel)
                continue
            if part == 'home' and not rel_dir and name not in HOME_USERS:
                # The layout's own entries (the marker, a migration's leftovers) go unnamed.
                if name not in ('.board-homes', '.agent-old', 'lost+found') and not name.startswith('.board-delete-'):
                    summary['leftOut'].append(rel)
                continue
            try:
                st = os.stat(raw_name, dir_fd=folder, follow_symlinks=False)
            except FileNotFoundError:
                if args.live:
                    summary['changed'].append(rel)
                    continue
                raise
            mode = st.st_mode
            if stat.S_ISSOCK(mode):
                summary['leftOut'].append(rel)
                continue
            if stat.S_ISFIFO(mode):
                raise Refused(f'{part}: a FIFO, which an archive does not take: {shown(rel)}')
            if stat.S_ISCHR(mode) or stat.S_ISBLK(mode):
                raise Refused(f'{part}: a device, which an archive does not take: {shown(rel)}')
            encoded = rel.encode('utf-8', 'surrogateescape')
            mtime = int(st.st_mtime)
            if stat.S_ISDIR(mode):
                if st.st_dev != device:
                    # Another file system mounted here: not the volume's.
                    summary['leftOut'].append(rel)
                    continue
                rules.member(Member(rel, 'dir', 0, mode, mtime, ''))
                write_header(out, encoded + b'/', b'5', 0, stat.S_IMODE(mode), mtime)
                try:
                    child = os.open(raw_name, DIR_FLAGS, dir_fd=folder)
                except OSError as e:
                    if e.errno not in (errno.ENOENT, errno.ELOOP, errno.ENOTDIR):
                        raise
                    changed(rel)
                    continue
                try:
                    if not same(os.fstat(child), st):
                        changed(rel)
                        continue
                    walk(rel, child)
                finally:
                    os.close(child)
            elif stat.S_ISLNK(mode):
                try:
                    target = os.readlink(raw_name, dir_fd=folder).decode('utf-8', 'surrogateescape')
                except OSError as e:
                    if e.errno not in (errno.ENOENT, errno.EINVAL):
                        raise
                    # Gone, or no link any more.
                    changed(rel)
                    continue
                rules.member(Member(rel, 'symlink', 0, mode, mtime, target))
                write_header(out, encoded, b'2', 0, 0o777, mtime, target.encode('utf-8', 'surrogateescape'))
            elif stat.S_ISREG(mode):
                if st.st_nlink > 1:
                    raise Refused(f'{part}: a hard link, which an archive does not take: {shown(rel)} has {st.st_nlink} names; copy it (cp --remove-destination) or remove the others')
                size = st.st_size
                rules.member(Member(rel, 'file', size, mode, mtime, ''))
                try:
                    fd = os.open(raw_name, FILE_FLAGS, dir_fd=folder)
                except FileNotFoundError:
                    if args.live:
                        summary['changed'].append(rel)
                        continue
                    raise
                except OSError as e:
                    if e.errno not in (errno.ELOOP, errno.EWOULDBLOCK, errno.ENXIO):
                        raise
                    # A link, or a FIFO or socket, in its place by now (or a lease held on it).
                    changed(rel)
                    continue
                if not same(os.fstat(fd), st):
                    os.close(fd)
                    changed(rel)
                    continue
                with open(fd, 'rb', buffering=0) as f:
                    write_header(out, encoded, b'0', size, stat.S_IMODE(mode), mtime)
                    left = size
                    while left > 0:
                        chunk = f.read(min(CHUNK, left))
                        if not chunk:
                            break
                        out.write(chunk)
                        left -= len(chunk)
                    if left > 0:
                        # It became shorter while it was read (only with --live): filled with zeros.
                        if not args.live:
                            raise Refused(f'{part}: {shown(rel)} changed while it was read; stop the workspace, or give --live')
                        while left > 0:
                            out.write(bytes(min(left, CHUNK)))
                            left -= min(left, CHUNK)
                        summary['changed'].append(rel)
                    elif os.fstat(f.fileno()).st_size != size or os.fstat(f.fileno()).st_mtime_ns != st.st_mtime_ns:
                        if not args.live:
                            raise Refused(f'{part}: {shown(rel)} changed while it was read; stop the workspace, or give --live')
                        summary['changed'].append(rel)
                    out.write(bytes(-size % BLOCK))
            else:
                raise Refused(f'{part}: an entry of a kind an archive does not take: {shown(rel)}')

    try:
        root = os.open(source, DIR_FLAGS)
        device = os.fstat(root).st_dev
        try:
            walk('', root)
        finally:
            os.close(root)
        out.write(bytes(2 * BLOCK))
        out.close()
        if args.owner:
            uid, _, gid = args.owner.partition(':')
            os.fchown(raw.fileno(), int(uid), int(gid))
        raw.close()
    except Refused as e:
        out.close()
        raw.close()
        os.unlink(args.output)
        fail(str(e))
    summary['bytes'] = rules.bytes
    summary['entries'] = rules.entries
    summary['leftOut'] = summary['leftOut'][:200]
    summary['excluded'] = summary['excluded'][:200]
    summary['changed'] = summary['changed'][:200]
    print(json.dumps(summary))


# --------------------------------------------------------------------------- the archive

def sha256_of(path):
    digest = hashlib.sha256()
    total = 0
    with open(path, 'rb') as f:
        while True:
            chunk = f.read(CHUNK)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
    return digest.hexdigest(), total


def clean_text(value, what, limit=500):
    if not isinstance(value, str) or len(value) > limit or UNSHOWABLE.search(value):
        fail(f'manifest: {what} is not a line of text that can be shown')
    return value


def check_manifest(manifest):
    """The manifest of an archive, held to what an export writes; everything in it may be shown."""
    if not isinstance(manifest, dict):
        fail('manifest.json is not an object')
    version = manifest.get('version')
    if type(version) is not int or version != ARCHIVE_VERSION:
        fail(f'the archive has the version {json.dumps(version)[:20]}; this server takes {ARCHIVE_VERSION}')
    allowed = {'version', 'handle', 'accountCreatedAt', 'server', 'createdAt', 'live', 'withLogins', 'contents', 'missing', 'notes', 'sizes', 'parts'}
    unknown = set(manifest) - allowed
    if unknown:
        fail(f'manifest.json has fields an export never writes: {", ".join(sorted(shown(k) for k in unknown))[:200]}')
    handle = manifest.get('handle')
    if not isinstance(handle, str) or not HANDLE_RE.match(handle) or handle == 'local':
        fail('manifest.json names no handle')
    if not isinstance(manifest.get('server'), str) or not SERVER_RE.match(manifest['server']):
        fail('manifest.json names no server')
    if not isinstance(manifest.get('createdAt'), str) or not TIME_RE.match(manifest['createdAt']):
        fail('manifest.json has no time it was made')
    if not isinstance(manifest.get('accountCreatedAt'), str) or not TIME_RE.match(manifest['accountCreatedAt']):
        fail('manifest.json names no time its account was made')
    for flag in ('live', 'withLogins'):
        if type(manifest.get(flag)) is not bool:
            fail(f'manifest.json: {flag} is not true or false')
    for key in ('contents', 'missing', 'notes'):
        items = manifest.get(key)
        if not isinstance(items, list) or len(items) > 500:
            fail(f'manifest.json: {key} is not a list')
        for i, item in enumerate(items):
            clean_text(item, f'{key}[{i}]')
    sizes = manifest.get('sizes')
    if not isinstance(sizes, dict) or set(sizes) - {'repo', 'home', 'files', 'database'}:
        fail('manifest.json: sizes is not what an export writes')
    for key, value in sizes.items():
        if not isinstance(value, dict) or set(value) - {'bytes', 'entries'} or any(type(v) is not int or v < 0 for v in value.values()):
            fail(f'manifest.json: sizes.{key} is not what an export writes')
    parts = manifest.get('parts')
    if not isinstance(parts, dict):
        fail('manifest.json: parts is not an object')
    for name, meta in parts.items():
        if name not in ORDER or name in ('manifest.json', 'manifest.mac'):
            fail(f'manifest.json: an unknown part {shown(str(name))[:80]}')
        if not isinstance(meta, dict) or set(meta) != {'sha256', 'bytes'}:
            fail(f'manifest.json: the part {name} is not described as an export does')
        if not isinstance(meta['sha256'], str) or not SHA256_RE.match(meta['sha256']) or type(meta['bytes']) is not int or meta['bytes'] < 0:
            fail(f'manifest.json: the part {name} is not described as an export does')
    for name in REQUIRED:
        if name not in parts:
            fail(f'manifest.json: the part {name} is missing')
    return manifest


def cmd_pack_manifest(args):
    """The manifest, with every part's checksum, written as the archive will hold it (to be signed)."""
    with open(args.manifest, encoding='utf-8') as f:
        manifest = json.load(f)
    parts = {}
    for name in ORDER[2:]:
        path = os.path.join(args.parts_dir, name)
        if os.path.lexists(path):
            if os.path.islink(path) or not os.path.isfile(path):
                fail(f'{name} in {args.parts_dir} is not a file')
            digest, size = sha256_of(path)
            parts[name] = {'sha256': digest, 'bytes': size}
    manifest['version'] = ARCHIVE_VERSION
    manifest['parts'] = parts
    check_manifest(manifest)
    data = (json.dumps(manifest, indent=1, ensure_ascii=True) + '\n').encode()
    if len(data) > MANIFEST_MAX:
        fail('the manifest is larger than an import takes')
    write_new(args.output, data)


def read_mac(data):
    """A manifest.mac as an export writes it, or a refusal."""
    try:
        mac = json.loads(data.decode('ascii'))
    except (ValueError, UnicodeDecodeError):
        raise Refused('manifest.mac is not what an export writes')
    if not isinstance(mac, dict) or set(mac) != {'algorithm', 'key', 'mac'} or mac['algorithm'] != MAC_ALGORITHM or mac['key'] != MAC_KEY \
            or not isinstance(mac['mac'], str) or not MAC_RE.match(mac['mac']):
        raise Refused('manifest.mac is not what an export writes (an algorithm or a key this server does not know)')
    return mac['mac']


def cmd_pack(args):
    """The archive: the manifest's exact bytes, its MAC, then the parts it names, each checked again as it is written."""
    with open(args.manifest_file, 'rb') as f:
        data = f.read(MANIFEST_MAX + 1)
    if len(data) > MANIFEST_MAX:
        fail('the manifest is larger than an import takes')
    manifest = check_manifest(json.loads(data.decode('utf-8')))
    mac = None
    if args.mac:
        with open(args.mac, 'rb') as f:
            mac = f.read(1024)
        try:
            read_mac(mac)
        except Refused as e:
            fail(str(e))
    if args.output == '-':
        out = sys.stdout.buffer
    else:
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        out = os.fdopen(fd, 'wb')
    mtime = int(datetime.datetime.now(datetime.timezone.utc).timestamp())
    write_header(out, b'manifest.json', b'0', len(data), 0o600, mtime)
    out.write(data + bytes(-len(data) % BLOCK))
    if mac is not None:
        write_header(out, b'manifest.mac', b'0', len(mac), 0o600, mtime)
        out.write(mac + bytes(-len(mac) % BLOCK))
    for name in ORDER[2:]:
        meta = manifest['parts'].get(name)
        if meta is None:
            continue
        size = meta['bytes']
        write_header(out, name.encode(), b'0', size, 0o600, mtime)
        digest = hashlib.sha256()
        with open(os.path.join(args.parts_dir, name), 'rb') as f:
            left = size
            while left > 0:
                chunk = f.read(min(CHUNK, left))
                if not chunk:
                    fail(f'{name} became shorter while it was packed')
                digest.update(chunk)
                out.write(chunk)
                left -= len(chunk)
            if f.read(1):
                fail(f'{name} became longer while it was packed')
        if digest.hexdigest() != meta['sha256']:
            fail(f'{name} changed while it was packed')
        out.write(bytes(-size % BLOCK))
    out.write(bytes(2 * BLOCK))
    out.flush()
    if out is not sys.stdout.buffer:
        out.close()


# --------------------------------------------------------------------------- encryption (age)

def read_passphrase():
    """The first line of standard input, read byte by byte so that nothing after it is taken."""
    line = b''
    while True:
        byte = os.read(0, 1)
        if not byte or byte == b'\n':
            break
        line += byte
        if len(line) > 4096:
            fail('the passphrase is longer than 4096 bytes')
    return line


def run_age(mode, out_fd):
    """age with its batchpass plugin: the passphrase on a pipe whose number it is given, never an
    argument, the environment or a file; the rest of standard input in, `out_fd` out. Returns its code."""
    passphrase = read_passphrase()
    if not passphrase:
        fail('no passphrase was given')
    r, w = os.pipe()
    env = {'PATH': os.environ.get('PATH', '/usr/local/bin:/usr/bin:/bin'), 'AGE_PASSPHRASE_FD': str(r)}
    if mode == 'seal':
        argv = ['age', '--encrypt', '-j', 'batchpass']
        env['AGE_PASSPHRASE_WORK_FACTOR'] = str(AGE_WORK_FACTOR)
    else:
        argv = ['age', '--decrypt', '-j', 'batchpass']
        # A header that asks for more work than an export uses is refused, not worked through.
        env['AGE_PASSPHRASE_MAX_WORK_FACTOR'] = str(AGE_WORK_FACTOR)
    try:
        child = subprocess.Popen(argv, stdin=0, stdout=out_fd, stderr=subprocess.DEVNULL, pass_fds=(r,), env=env)
    except FileNotFoundError:
        fail('age is not in this image (a workspace image built from this tree has it)')
    os.close(r)
    os.write(w, passphrase)
    os.close(w)
    del passphrase
    return child.wait()


# scrypt's work factor of what an export writes: 2^18 rounds, 256 MiB, about a second.
AGE_WORK_FACTOR = 18


def cmd_seal(args):
    sys.exit(0 if run_age('seal', 1) == 0 else 1)


def cmd_unseal(args):
    """Opens an encrypted archive into a new file; on any failure the one sentence, and no byte of it kept."""
    if args.output == '-':
        code = run_age('unseal', 1)
        if code != 0:
            print(f'archive-tool: {NOT_OPENED}', file=sys.stderr)
            sys.exit(4)
        return
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        code = run_age('unseal', fd)
    finally:
        os.close(fd)
    if code != 0:
        os.unlink(args.output)
        print(f'archive-tool: {NOT_OPENED}', file=sys.stderr)
        sys.exit(4)


class Tee:
    """The data of one member of the archive, hashed, counted and (with a file) written as it is read."""

    def __init__(self, reader, out):
        self.reader = reader
        self.out = out
        self.digest = hashlib.sha256()
        self.count = 0

    def read(self, n=-1):
        data = self.reader.read(CHUNK if n is None or n < 0 else n)
        if data:
            self.digest.update(data)
            self.count += len(data)
            if self.out is not None:
                self.out.write(data)
        return data

    def drain(self):
        while self.read(CHUNK):
            pass


def check_part(tee, part, max_bytes):
    """Every member of a part, as an import takes it; returns its bytes and entries."""
    rules = PartRules(part, max_bytes)
    inner = TarReader(gzip.GzipFile(fileobj=tee, mode='rb'), part)
    try:
        for m in inner.members():
            name = rules.member(m)
            if part == 'home' and name == RUNNER_SESSIONS and m.kind == 'file':
                if m.size > RUNNER_SESSIONS_MAX:
                    raise Refused(f'home: {RUNNER_SESSIONS} is larger than the runner ever writes it')
                data = b''
                while True:
                    chunk = inner.read(CHUNK)
                    if not chunk:
                        break
                    data += chunk
                check_runner_sessions(data)
                continue
            while inner.read(CHUNK):
                pass
    except (OSError, EOFError, zlib.error):
        # Never the decompressor's own words: they quote bytes of what was read.
        raise Refused(f'{part}: not a gzip-compressed tar')
    return rules.bytes, rules.entries


def cmd_check(args):
    if args.allowance <= 0 or args.hub_json_max <= 0:
        fail('the limits must be more than 0')
    stream = sys.stdin.buffer if args.archive == '-' else open(args.archive, 'rb')
    if args.extract_dir:
        os.makedirs(args.extract_dir, mode=0o700, exist_ok=True)
    outer = TarReader(stream, 'the archive')
    manifest = None
    mac = None
    measured = {}
    last = -1
    seen = set()
    try:
        for m in outer.members():
            name = m.name
            if m.kind != 'file' or name not in ORDER:
                raise Refused(f'the archive: an unknown member {shown(name)[:120]}')
            index = ORDER.index(name)
            if index <= last or (manifest is None and name != 'manifest.json'):
                raise Refused(f'the archive: {name} is out of its place (manifest.json comes first, each part once, in their order)')
            last = index
            seen.add(name)
            if name == 'manifest.json':
                if m.size > MANIFEST_MAX:
                    raise Refused(f'manifest.json is larger than {MANIFEST_MAX} bytes')
                data = b''
                while len(data) < m.size:
                    chunk = outer.read(m.size - len(data))
                    data += chunk
                try:
                    manifest = check_manifest(json.loads(data.decode('utf-8')))
                except (ValueError, UnicodeDecodeError):
                    raise Refused('manifest.json is not JSON')
                if args.extract_dir:
                    write_new(os.path.join(args.extract_dir, 'manifest.json'), data)
                continue
            if name == 'manifest.mac':
                if m.size > 1024:
                    raise Refused('manifest.mac is not what an export writes')
                data = b''
                while len(data) < m.size:
                    data += outer.read(m.size - len(data))
                mac = read_mac(data)
                if args.extract_dir:
                    write_new(os.path.join(args.extract_dir, 'manifest.mac'), mac.encode() + b'\n')
                continue
            if name == 'home.tar.gz' and args.clear:
                raise Refused('an archive that is not encrypted never carries a home; this one does')
            meta = manifest['parts'].get(name)
            if meta is None:
                raise Refused(f'the archive holds {name}, which its manifest does not list')
            if m.size != meta['bytes']:
                raise Refused(f'{name} has {m.size} bytes; its manifest says {meta["bytes"]}')
            limit = args.hub_json_max if name == 'hub.json' else args.allowance + (64 << 20)
            if m.size > limit:
                raise Refused(f'{name} is larger than this server takes ({limit} bytes)')
            out = None
            if args.extract_dir:
                fd = os.open(os.path.join(args.extract_dir, name), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                out = os.fdopen(fd, 'wb')
            tee = Tee(outer, out)
            try:
                if name in PART_OF:
                    part = PART_OF[name]
                    content, entries = check_part(tee, part, args.allowance)
                    measured[part] = {'bytes': content, 'entries': entries}
                elif name == 'database.dump':
                    head = tee.read(5)
                    if head != b'PGDMP':
                        raise Refused('database.dump is not a dump of pg_dump (custom format)')
                tee.drain()
            finally:
                if out is not None:
                    out.close()
            if tee.count != meta['bytes'] or tee.digest.hexdigest() != meta['sha256']:
                raise Refused(f'the checksum of {name} does not fit: the archive was changed or damaged')
            if name == 'database.dump':
                measured['database'] = {'bytes': tee.count, 'entries': 0}
            if name == 'hub.json':
                measured['hub'] = {'bytes': tee.count, 'entries': 0}
        if manifest is None:
            raise Refused('the archive holds no manifest.json')
        for name in manifest['parts']:
            if name not in seen:
                raise Refused(f'the archive misses {name}, which its manifest lists')
    except Refused as e:
        fail(str(e))
    except OSError:
        fail('the archive cannot be read')
    print(json.dumps({'manifest': manifest, 'mac': mac, 'measured': measured}))


def write_new(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)


# --------------------------------------------------------------------------- putting a part down

def repo_dir_mode(rel):
    """
    memory/, memory/tiles/ and the folders of the sets of notes in them get the modes that preparing
    the volumes and the runner give them (runner/exec/board_fs.py, settle_notes): every set closed.
    What an older archive has in memory/ beside them, the preparing step moves into memory/board/.
    """
    parts = rel.split('/')
    if parts[0] == 'memory':
        if parts in (['memory'], ['memory', 'tiles']):
            return 0o2750
        if parts == ['memory', 'board'] or (parts[1] == 'tiles' and len(parts) == 3):
            return 0o2700
        return 0o2770
    return 0o2770 if parts[0] == '.git' else 0o2775


def repo_file_mode(rel, mode):
    if rel.split('/', 1)[0] in ('.git', 'sites'):
        return 0o664
    return 0o775 if mode & 0o100 else 0o664


def kept_mode(rel, kind):
    """
    The modes of the kept originals, as the preparing step and the runner give them: the
    folder and each widget's folder 2755, a kept file 444, the ledger 644. Never what the archive says.
    """
    if kind == 'dir':
        return 0o2755
    return 0o644 if rel == f'kept/{KEPT_LEDGER}' else 0o444


def uploads_mode(rel, kind):
    """
    The modes of the files attached to chat messages, uploads/ and all below it, as
    runner/exec/board-upload gives them: folders 2755, files 644, never runnable and never what the
    archive says. work makes, moves and removes what is in them; script and job, the group files,
    only read, so that a tile's script or a job cannot change in place a file a person attached.
    None for everything else.
    """
    if rel != 'uploads' and not rel.startswith('uploads/'):
        return None
    return 0o2755 if kind == 'dir' else 0o644


def files_owner_mode(rel, kind, mode, ids):
    """
    The file space's owners and modes. kept/ is the runner's, in the group files, with the
    modes of kept_mode: the folder the preparing step makes, never one a script could have made (the
    preparing step then finds it the runner's and keeps it as it is); its ledger with it. uploads/
    is work's, in the group files, with the modes of uploads_mode.
    """
    if rel == 'kept' or rel.startswith('kept/'):
        return ids['runner'][0], ids['files_gid'], kept_mode(rel, kind)
    if uploads_mode(rel, kind) is not None:
        return ids['work'][0], ids['files_gid'], uploads_mode(rel, kind)
    if kind == 'dir':
        return ids['work'][0], ids['files_gid'], 0o2775
    return ids['work'][0], ids['files_gid'], 0o775 if mode & 0o100 else 0o664


def cmd_extract(args):
    part = args.part
    target = os.path.abspath(args.target)
    skip = set(args.skip_home or [])
    root = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    present = [n for n in os.listdir(root) if n != 'lost+found']
    if present:
        fail(f'{part}: the volume is not empty ({", ".join(shown(n) for n in present[:5])})')
    ids = {}
    if args.with_chown:
        for user in set(HOME_USERS) | {'work', 'runner'}:
            pw = pwd.getpwnam(user)
            ids[user] = (pw.pw_uid, pw.pw_gid)
        ids['repo_gid'] = grp.getgrnam('repo').gr_gid
        ids['memory_gid'] = grp.getgrnam('memory').gr_gid
        ids['files_gid'] = grp.getgrnam('files').gr_gid

    def owner_mode(rel, kind, mode):
        """(uid, gid, mode) of an entry; uid None without --with-chown (tests on a machine without the image's users)."""
        top = rel.split('/', 1)[0]
        if part == 'repo':
            m = repo_dir_mode(rel) if kind == 'dir' else repo_file_mode(rel, mode)
            if not args.with_chown:
                return None, None, m & 0o777
            if top == 'memory':
                # A folder an agent made in memory/ before there were sets, by the name of one of
                # theirs, is no set: not the runner's, it moves into memory/board/ with the rest.
                notes = old_notes and rel.split('/')[1:2] in (['board'], ['tiles'])
                return ids['quiet' if notes else 'runner'][0], ids['memory_gid'], 0o2770 if notes and kind == 'dir' else m
            return ids['work'][0], ids['repo_gid'], m
        if part == 'files':
            if not args.with_chown:
                if rel == 'kept' or rel.startswith('kept/'):
                    return None, None, kept_mode(rel, kind) & 0o777
                if uploads_mode(rel, kind) is not None:
                    return None, None, uploads_mode(rel, kind) & 0o777
                return None, None, (0o775 if kind == 'dir' or mode & 0o100 else 0o664)
            return files_owner_mode(rel, kind, mode, ids)
        # home: each user's own, closed to everyone else; what could be run stays runnable.
        m = 0o700 if kind == 'dir' or mode & 0o100 else 0o600
        if not args.with_chown:
            return None, None, m
        return ids[top][0], ids[top][1], m

    # The volume's root, as the image has it.
    if part == 'repo':
        os.fchmod(root, 0o2775 if args.with_chown else 0o775)
        if args.with_chown:
            os.fchown(root, ids['work'][0], ids['repo_gid'])
    elif part == 'files':
        os.fchmod(root, 0o2775 if args.with_chown else 0o775)
        if args.with_chown:
            os.fchown(root, 0, ids['files_gid'])
    else:
        os.fchmod(root, 0o755)
        if args.with_chown:
            os.fchown(root, 0, 0)

    # memory/ as it was before there were sets of notes: its group could write in it (2770).
    old_notes = False
    rules = PartRules(part, args.allowance)
    # The folders of the current path, open: names come in name order, so a folder's entries follow it.
    stack = []  # (segment, fd)

    def parent_fd(segments):
        common = 0
        while common < len(stack) and common < len(segments) and stack[common][0] == segments[common]:
            common += 1
        while len(stack) > common:
            os.close(stack.pop()[1])
        for seg in segments[len(stack):]:
            at = stack[-1][1] if stack else root
            rel = '/'.join([s for s, _ in stack] + [seg])
            uid, gid, mode = owner_mode(rel, 'dir', 0o755)
            try:
                os.mkdir(seg, 0o700, dir_fd=at)
            except FileExistsError:
                pass
            fd = os.open(seg, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=at)
            if uid is not None:
                os.fchown(fd, uid, gid)
            os.fchmod(fd, mode)
            stack.append((seg, fd))
        return stack[-1][1] if stack else root

    try:
        reader = TarReader(gzip.GzipFile(args.archive, mode='rb'), part)
        for m in reader.members():
            rel = rules.member(m)
            if rel is None:
                continue
            segments = rel.split('/')
            if part == 'repo' and rel == 'memory' and m.kind == 'dir':
                old_notes = bool(m.mode & 0o020)
            if part == 'home' and (segments[0] in skip or segments[0] in GONE_HOME_USERS):
                continue
            at = parent_fd(segments[:-1])
            leaf = segments[-1]
            uid, gid, mode = owner_mode(rel, m.kind, m.mode)
            if m.kind == 'dir':
                try:
                    os.mkdir(leaf, 0o700, dir_fd=at)
                except FileExistsError:
                    pass
                fd = os.open(leaf, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=at)
                try:
                    if uid is not None:
                        os.fchown(fd, uid, gid)
                    os.fchmod(fd, mode)
                finally:
                    os.close(fd)
            elif m.kind == 'symlink':
                os.symlink(m.linkname.encode('utf-8', 'surrogateescape'), leaf.encode('utf-8', 'surrogateescape'), dir_fd=at)
                if uid is not None:
                    os.chown(leaf, uid, gid, dir_fd=at, follow_symlinks=False)
            else:
                fd = os.open(leaf.encode('utf-8', 'surrogateescape'), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=at)
                try:
                    with os.fdopen(fd, 'wb', closefd=False) as f:
                        while True:
                            chunk = reader.read(CHUNK)
                            if not chunk:
                                break
                            f.write(chunk)
                    if uid is not None:
                        os.fchown(fd, uid, gid)
                    os.fchmod(fd, mode)
                    os.utime(fd, (m.mtime, m.mtime))
                finally:
                    os.close(fd)
    except Refused as e:
        fail(str(e))
    except (OSError, EOFError, zlib.error) as e:
        fail(f'{part}: could not be put down ({type(e).__name__})')
    finally:
        while stack:
            os.close(stack.pop()[1])

    if part == 'home':
        # The marker of prepared volumes, as runner/exec/board-prep writes it for a new workspace: the
        # homes are in place, and board-prep makes an empty one for each user whose home is not in
        # the archive.
        payload = (json.dumps({'layout': 'users', 'phase': 'done', 'manifest': {}}, indent=1) + '\n').encode()
        fd = os.open('.board-homes', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root)
        try:
            os.write(fd, payload)
            if args.with_chown:
                os.fchown(fd, 0, 0)
        finally:
            os.close(fd)
    os.close(root)
    print(json.dumps({'part': part, 'bytes': rules.bytes, 'entries': rules.entries}))


# --------------------------------------------------------------------------- the database's dump

# A project's schema in pg_restore's list of a dump: its own entry, under a project's name, whatever
# its owner (proj_<name> since the projects have owner roles, board_rw in a dump from before; the
# restore gives it to the owner role either way).
DUMP_PROJECT_SCHEMA = re.compile(r'^[0-9]+; [0-9]+ [0-9]+ SCHEMA - ([a-z][a-z0-9_]{0,31})(?: \S+)?$')


def cmd_measure_dump(args):
    with open(args.dump, 'rb') as f:
        if f.read(5) != b'PGDMP':
            fail('database.dump is not a dump of pg_dump (custom format)')
    listed = subprocess.run(['pg_restore', '--list', args.dump], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if listed.returncode != 0:
        fail(f'this server\'s pg_restore cannot read database.dump: {listed.stderr.decode("utf-8", "replace").strip()[-400:]}')
    lines = listed.stdout.decode('utf-8', 'replace').splitlines()
    entries = sum(1 for line in lines if line and not line.startswith(';'))
    schemas = sorted({m.group(1) for m in map(DUMP_PROJECT_SCHEMA.match, lines) if m and not m.group(1).startswith('pg_')
                      and m.group(1) not in ('public', 'board', 'information_schema')})
    sql = subprocess.Popen(['pg_restore', '--file=-', args.dump], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    total = 0
    while True:
        chunk = sql.stdout.read(CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > args.max:
            sql.kill()
            sql.wait()
            fail(f'database.dump unpacks to more than {args.max} bytes, which the allowance does not leave room for')
    if sql.wait() != 0:
        fail('this server\'s pg_restore could not read all of database.dump')
    print(json.dumps({'bytes': total, 'entries': entries, 'schemas': schemas}))


def main(argv):
    parser = argparse.ArgumentParser(prog='archive-tool.py')
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('pack-part')
    p.add_argument('--part', required=True, choices=('repo', 'home', 'files'))
    p.add_argument('--source', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--allowance', required=True, type=int)
    p.add_argument('--exclude', action='append', default=[])
    p.add_argument('--live', action='store_true')
    p.add_argument('--owner', help='uid:gid the written part is given to')
    p = sub.add_parser('pack-manifest')
    p.add_argument('--parts-dir', required=True)
    p.add_argument('--manifest', required=True)
    p.add_argument('--output', required=True)
    p = sub.add_parser('pack')
    p.add_argument('--parts-dir', required=True)
    p.add_argument('--manifest-file', required=True)
    p.add_argument('--mac')
    p.add_argument('--output', required=True)
    p = sub.add_parser('seal')
    p = sub.add_parser('unseal')
    p.add_argument('--output', required=True)
    p = sub.add_parser('check')
    p.add_argument('--archive', required=True)
    p.add_argument('--allowance', required=True, type=int)
    p.add_argument('--hub-json-max', required=True, type=int)
    p.add_argument('--extract-dir')
    p.add_argument('--clear', action='store_true', help='the archive was not encrypted: it may hold no home')
    p = sub.add_parser('extract')
    p.add_argument('--part', required=True, choices=('repo', 'home', 'files'))
    p.add_argument('--archive', required=True)
    p.add_argument('--target', required=True)
    p.add_argument('--allowance', required=True, type=int)
    p.add_argument('--with-chown', action='store_true')
    p.add_argument('--skip-home', action='append', default=[])
    p = sub.add_parser('measure-dump')
    p.add_argument('--dump', required=True)
    p.add_argument('--max', required=True, type=int)
    args = parser.parse_args(argv)
    try:
        {'pack-part': cmd_pack_part, 'pack-manifest': cmd_pack_manifest, 'pack': cmd_pack, 'seal': cmd_seal, 'unseal': cmd_unseal,
         'check': cmd_check, 'extract': cmd_extract, 'measure-dump': cmd_measure_dump}[args.command](args)
    except Refused as e:
        fail(str(e))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
