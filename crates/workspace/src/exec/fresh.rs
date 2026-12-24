//! A user who keeps nothing from one run to the next.
//!
//! Scripts and jobs of different tiles run as the same user. A file that one of them leaves (a `~/.gitconfig`,
//! a module Python loads at its start) would be read by the next, which holds that tile's secrets. So a run
//! begins with an empty home, and with nothing of its user in the folders that everybody may write.

use std::ffi::{OsStr, OsString};
use std::os::fd::AsRawFd as _;
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};

use rustix::fs::{Dir, Mode, OFlags};

use crate::folder::{Folder, random_hex};
use crate::refusal::{Refusal, Result};

const FOR_EVERYBODY: [&str; 3] = ["/tmp", "/var/tmp", "/dev/shm"];
/// The folder in the empty home that a run has for its temporary files.
const TEMPORARY: &str = "tmp";
/// One clearing takes this many entries. What holds more is cleared further by the next, and until it is empty
/// no run starts.
const MAX_ENTRIES: usize = 500_000;
/// It goes this many folders deep, and moves what lies deeper up to the top, for its next pass.
const MAX_DEPTH: usize = 64;
const PASSES: usize = 64;

/// What could not be removed, as text for a person.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Left {
    /// A reason not to start a run.
    pub home: Vec<String>,
    /// No such reason: somebody else may have put it into a folder of this user's.
    pub elsewhere: Vec<String>,
}

/// Empties the home, which stays and is closed to everybody else, and removes what the user has in the folders
/// for everybody. No process of the user may be left.
pub(super) fn clear(home: &Path, uid: u32) -> Left {
    let mut left = MAX_ENTRIES;
    Left { home: clear_home(home, uid, &mut left), elsewhere: FOR_EVERYBODY.into_iter().flat_map(|folder| clear_own(Path::new(folder), uid, &mut left)).collect() }
}

/// The folder for a run's temporary files, in its home.
pub(super) fn temporary(home: &Path, uid: u32) -> Result<PathBuf> {
    let folder = Folder::open(home)?.enter_or_make(TEMPORARY, 0o700)?;
    if folder.entry()?.uid() != uid {
        return Err(Refusal::new("EEXIST", format!("{} belongs to somebody else", home.join(TEMPORARY).display())));
    }
    Ok(home.join(TEMPORARY))
}

/// Where Node keeps the compiled code of a CLI: in the CLI's own home, closed to everybody. The folder that it
/// would take, the temporary one, is shared with the user of the CLI's commands, who could put code there that
/// the CLI's next start runs. None when that folder cannot be had; then there is to be no such code at all.
pub(super) fn compile_cache(home: &Path, uid: u32) -> Option<PathBuf> {
    let folder = Folder::open(home).ok()?.enter_or_make(".cache", 0o700).ok()?.enter_or_make("node-compile-cache", 0o700).ok()?;
    let entry = folder.entry().ok()?;
    if entry.mode() & 0o077 != 0 {
        folder.set_mode(0o700).ok()?;
    }
    (entry.uid() == uid).then(|| home.join(".cache/node-compile-cache"))
}

fn clear_home(home: &Path, uid: u32, left: &mut usize) -> Vec<String> {
    // A run may have closed it to its own user too. It lies in a folder of root's, where nobody can put anything
    // in its place.
    let _ = std::fs::set_permissions(home, std::fs::Permissions::from_mode(0o700));
    let opened = Folder::open(home).map_err(Refusal::from).and_then(|folder| {
        let entry = folder.entry()?;
        if entry.uid() != uid {
            return Err(Refusal::new("EPERM", format!("it does not belong to uid {uid}")));
        }
        Ok(folder)
    });
    match opened {
        Ok(folder) => empty(&folder, home, None, left),
        Err(refusal) if refusal.is("ENOENT") => vec![format!("{} is missing", home.display())],
        Err(refusal) => vec![format!("{}: {refusal}", home.display())],
    }
}

fn clear_own(path: &Path, uid: u32, left: &mut usize) -> Vec<String> {
    match Folder::open(path) {
        Ok(folder) => empty(&folder, path, Some(uid), left),
        Err(rustix::io::Errno::NOENT) => Vec::new(),
        Err(error) => vec![format!("{}: {}", path.display(), Refusal::from(error))],
    }
}

/// Removes every entry of a folder, or every one of `only` that user. Answers what is still there, and why.
fn empty(folder: &Folder, path: &Path, only: Option<u32>, left: &mut usize) -> Vec<String> {
    let mut problems = Vec::new();
    for _ in 0..PASSES {
        problems.clear();
        let mut moved = false;
        let names = match Names::of(folder) {
            Ok(names) => names,
            Err(refusal) => return vec![format!("{}: {refusal}", path.display())],
        };
        for name in names {
            let removed = name.and_then(|name| match folder.look(&name) {
                Ok(Some(entry)) if only.is_none_or(|uid| entry.uid() == uid) => remove(folder, &name, left).map_err(|refusal| refusal.about(path.join(&name).display())),
                Ok(_) => Ok(false),
                Err(error) => Err(Refusal::from(error).about(path.join(&name).display())),
            });
            match removed {
                Ok(it) => moved |= it,
                Err(refusal) => {
                    problems.push(refusal.to_string());
                    if refusal.is("E2BIG") {
                        return problems;
                    }
                }
            }
        }
        if !moved {
            return problems;
        }
    }
    if problems.is_empty() {
        problems.push(format!("{} still holds folders after {PASSES} passes", path.display()));
    }
    problems
}

/// The names in a folder, read a few at a time while it is emptied. That misses none: what is removed after it
/// was read changes nothing about which of the others are read later.
struct Names(Dir);

impl Names {
    fn of(folder: &Folder) -> Result<Self> {
        Ok(Self(Dir::read_from(folder)?))
    }
}

impl Iterator for Names {
    type Item = Result<OsString>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            match self.0.next()? {
                Ok(entry) if matches!(entry.file_name().to_bytes(), b"." | b"..") => {}
                Ok(entry) => return Some(Ok(OsStr::from_bytes(entry.file_name().to_bytes()).to_owned())),
                Err(error) => return Some(Err(error.into())),
            }
        }
    }
}

/// A folder on the way down.
struct Level {
    name: OsString,
    folder: Folder,
    names: Names,
}

impl Level {
    fn down(above: &Folder, name: OsString) -> Result<Self> {
        let folder = open_again(above, &name)?;
        Ok(Self { name, names: Names::of(&folder)?, folder })
    }
}

/// Removes `name` in the folder `top` with all below it, without following a link and without a limit of
/// depth: a folder that lies too deep gets a new name in `top`. True when one did.
fn remove(top: &Folder, name: &OsStr, left: &mut usize) -> Result<bool> {
    let mut count = || {
        *left = left.checked_sub(1).ok_or_else(|| Refusal::new("E2BIG", format!("more than {MAX_ENTRIES} entries")))?;
        Ok::<_, Refusal>(())
    };
    count()?;
    if !top.look(name)?.is_some_and(|entry| entry.is_folder()) {
        top.unlink(name)?;
        return Ok(false);
    }
    let mut moved = false;
    let mut levels = vec![Level::down(top, name.to_owned())?];
    while let Some(level) = levels.last_mut() {
        let Some(name) = level.names.next().transpose()? else {
            if let Some(done) = levels.pop() {
                levels.last().map_or(top, |above| &above.folder).remove_empty(&done.name)?;
            }
            continue;
        };
        match level.folder.look(&name)? {
            None => {}
            Some(entry) if !entry.is_folder() => {
                count()?;
                level.folder.unlink(&name)?;
            }
            Some(_) => {
                let next = Level::down(&level.folder, name)?;
                if levels.len() < MAX_DEPTH {
                    count()?;
                    levels.push(next);
                } else if let Some(level) = levels.last() {
                    level.folder.rename(&next.name, top, format!(".board-clear-{}", random_hex()?))?;
                    moved = true;
                }
            }
        }
    }
    Ok(moved)
}

/// Opens a folder of this user's own that its owner may have closed.
fn open_again(above: &Folder, name: &OsStr) -> Result<Folder> {
    let flags = OFlags::PATH | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let place = rustix::fs::openat(above, name, flags, Mode::empty())?;
    // The way over /proc reaches exactly what was opened, never a link that took its place since.
    rustix::fs::chmod(format!("/proc/self/fd/{}", place.as_raw_fd()), Mode::from_raw_mode(0o700))?;
    Ok(above.enter(name)?)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    fn me() -> u32 {
        rustix::process::getuid().as_raw()
    }

    #[test]
    fn a_home_is_empty_whatever_a_run_made_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        fs::create_dir_all(home.join("closed/inner")).unwrap();
        fs::write(home.join("closed/inner/file"), "x").unwrap();
        fs::set_permissions(home.join("closed"), fs::Permissions::from_mode(0o000)).unwrap();
        fs::write(dir.path().join("outside"), "stays").unwrap();
        symlink("../outside", home.join("link")).unwrap();
        symlink("..", home.join("way")).unwrap();
        // Deeper than one pass goes, twice.
        let mut deep = home.clone();
        for _ in 0..(2 * MAX_DEPTH + 10) {
            deep.push("d");
        }
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("file"), "x").unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(clear_home(&home, me(), &mut 1000), Vec::<String>::new());
        assert_eq!(fs::read_dir(&home).unwrap().count(), 0);
        assert_eq!(fs::metadata(&home).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::read_to_string(dir.path().join("outside")).unwrap(), "stays");
    }

    #[test]
    fn a_wide_folder_is_emptied_whole_and_what_is_somebody_elses_costs_nothing() {
        let dir = tempfile::tempdir().unwrap();
        for sub in ["", "sub"] {
            fs::create_dir_all(dir.path().join(sub)).unwrap();
            for n in 0..4000 {
                fs::write(dir.path().join(sub).join(format!("{n:05}-{}", "n".repeat(200))), "").unwrap();
            }
        }
        assert_eq!(clear_own(dir.path(), me() + 1, &mut 1), Vec::<String>::new());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4001);
        assert_eq!(clear_own(dir.path(), me(), &mut MAX_ENTRIES.clone()), Vec::<String>::new());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn what_cannot_be_emptied_is_said() {
        let dir = tempfile::tempdir().unwrap();
        for n in 0..10 {
            fs::write(dir.path().join(n.to_string()), "").unwrap();
        }
        let problems = clear_home(dir.path(), me(), &mut 4);
        assert!(problems[0].ends_with("more than 500000 entries"), "{problems:?}");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 6);
        assert_eq!(clear_home(&dir.path().join("none"), me(), &mut 9), [format!("{} is missing", dir.path().join("none").display())]);
        assert!(clear_home(dir.path(), me() + 1, &mut 9)[0].contains("does not belong to uid"));
        symlink(dir.path(), dir.path().join("link")).unwrap();
        assert!(!clear_home(&dir.path().join("link"), me(), &mut 9).is_empty());
    }

    #[test]
    fn a_folder_of_the_clis_code_is_never_a_link_and_never_open() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".cache/node-compile-cache")).unwrap();
        fs::set_permissions(dir.path().join(".cache/node-compile-cache"), fs::Permissions::from_mode(0o777)).unwrap();
        let cache = compile_cache(dir.path(), me()).unwrap();
        assert_eq!(cache, dir.path().join(".cache/node-compile-cache"));
        assert_eq!(fs::metadata(&cache).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(compile_cache(dir.path(), me() + 1), None);
        fs::rename(dir.path().join(".cache"), dir.path().join("elsewhere")).unwrap();
        symlink("elsewhere", dir.path().join(".cache")).unwrap();
        assert_eq!(compile_cache(dir.path(), me()), None);
    }
}
