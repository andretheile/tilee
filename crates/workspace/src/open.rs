//! `board-open`: a file that a script or a job wants kept as an original, opened as that script's user.
//!
//! The runner reads and keeps the file, but it may not decide by its own rights what can be read: a script names a
//! path, and could put a link to one of the runner's own files there. So this program, which the script's own
//! service starts, opens it, and hands over the open file. Whatever it hands over, and whoever steers it, is
//! something that its user could read.

use std::ffi::OsString;
use std::fs::File;
use std::io;
use std::os::fd::AsFd;
use std::os::unix::net::UnixStream;
use std::process::ExitCode;

use rustix::fs::{AtFlags, CWD, FileType, Statx, StatxFlags, statx};
use rustix::io::Errno;

use crate::folder::{Folder, Kind};
use crate::refusal::{About as _, Refusal, Result};
use crate::volumes::{FILES, KEPT, REPO};
use crate::wire;

/// What of the two volumes is not kept.
const NEVER: [(&str, &[&str]); 2] = [(FILES, &[KEPT]), (REPO, &[".git", "memory"])];
const LONGEST: usize = 4096;

/// The program: its argument is the path, its standard output the runner's socket.
pub(crate) fn run(args: &[OsString]) -> ExitCode {
    let [path] = args else {
        eprintln!("usage: board-open <path>, with a socket as its output");
        return ExitCode::from(2);
    };
    let (answer, file) = match path.to_str().ok_or_else(not_named).and_then(open) {
        Ok(file) => (Ok(()), Some(file)),
        Err(refusal) => (Err(refusal), None),
    };
    let sent = io::stdout().as_fd().try_clone_to_owned().and_then(|socket| wire::send(&socket.into(), &answer, &wire::borrowed(file.as_slice())));
    match sent {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("board-open: {error}");
            ExitCode::FAILURE
        }
    }
}

/// The runner's end: the file that the program opened, or why it did not. How long it waits is the socket's to say,
/// since the script can hold the program up. The place where a read begins is the script's to move as well, so the
/// file is read by positions alone.
pub fn receive(socket: &UnixStream) -> Result<File> {
    let (answer, files) = wire::receive::<Result<()>>(socket).about("the file could not be opened as its user")?;
    answer?;
    let file = files.into_iter().next().map(File::from).ok_or_else(|| Refusal::new("failed", "no file came"))?;
    // One of the volumes', and no other: to read it never waits, and shows the runner nothing that the script's user
    // would not see, as a file of the kernel's can.
    let seen = place(&file, "")?;
    let is_a_file = FileType::from_raw_mode(seen.stx_mode.into()) == FileType::RegularFile;
    if !is_a_file || ![FILES, REPO].into_iter().any(|root| place(CWD, root).is_ok_and(|root| root.stx_mnt_id == seen.stx_mnt_id)) {
        return Err(Refusal::new("not_a_file", "what was opened is no file of the workspace"));
    }
    Ok(file)
}

fn place(at: impl AsFd, path: &str) -> Result<Statx, Errno> {
    let seen = statx(at, path, AtFlags::EMPTY_PATH, StatxFlags::TYPE | StatxFlags::MNT_ID)?;
    if seen.stx_mask & StatxFlags::MNT_ID.bits() == 0 { Err(Errno::NOSYS) } else { Ok(seen) }
}

fn not_named() -> Refusal {
    Refusal::new("invalid_path", "a file to keep is named by its absolute path")
}

fn open(path: &str) -> Result<File> {
    let refused = |code: &str, message: String| Err(Refusal::new(code, message));
    let shown: String = path.chars().take(200).collect();
    if !path.starts_with('/') || path.len() > LONGEST {
        return Err(not_named());
    }
    if path.split('/').skip(1).any(|part| matches!(part, "" | "." | "..")) {
        return refused("invalid_path", format!("{shown} is not a plain path (no //, . or .. in it)"));
    }
    let found = NEVER.iter().find_map(|(root, never)| Some((*root, *never, path.strip_prefix(root)?.strip_prefix('/')?)));
    let Some((root, never, below)) = found else {
        return refused("path_not_allowed", format!("only a file in {FILES} or in the workspace's repository can be kept"));
    };
    let first = below.split('/').next().unwrap_or_default();
    if never.contains(&first) {
        return match first {
            KEPT => refused("already_kept", format!("{root}/{first}/ is kept already")),
            _ => refused("path_not_allowed", format!("nothing in {root}/{first}/ can be kept")),
        };
    }
    let failed = |error: Errno, what: &str| Refusal::new(if error == Errno::NOENT { "not_found" } else { "unreadable" }, format!("{what}: {}", Refusal::from(error)));

    let (folders, name) = below.rsplit_once('/').map_or(("", below), |(folders, name)| (folders, name));
    let mut way = root.to_owned();
    let mut folder = Folder::open(root).map_err(|error| failed(error, root))?;
    for part in folders.split('/').filter(|part| !part.is_empty()) {
        way = format!("{way}/{part}");
        folder = folder.enter(part).map_err(|error| match error {
            Errno::LOOP => Refusal::new("symlink_refused", format!("{way} is a link; nothing is kept through a link")),
            Errno::NOTDIR => Refusal::new("invalid_path", format!("{way} is not a folder")),
            error => failed(error, &way),
        })?;
    }
    // Looked at before it is opened: to open a pipe or a device can do something by itself.
    let seen = folder.look(name).and_then(|entry| entry.ok_or(Errno::NOENT)).map_err(|error| failed(error, &shown))?;
    match seen.kind() {
        Kind::File => {}
        Kind::Link => return refused("symlink_refused", format!("{shown} is a link; keep the file itself")),
        _ => return refused("not_a_file", format!("{shown} is not a regular file (a folder, a named pipe, a device or a socket); only a regular file is kept")),
    }
    let opened = folder.open_file(name).map_err(|error| failed(error, &shown))?;
    if !opened.entry.is_same_as(&seen) {
        return refused("changed", format!("{shown} changed while it was opened; try again"));
    }
    Ok(opened.file)
}
