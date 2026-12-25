//! A folder held open by its descriptor.
//!
//! Every name is looked up in the folder that was opened, and never through a link. So a user who renames
//! folders at the same moment, or puts links in their place, changes what is found or that anything is, and
//! never leads anywhere else.

use std::ffi::{OsStr, OsString};
use std::io::{Read as _, Write as _};
use std::os::fd::{AsFd, AsRawFd as _, BorrowedFd, OwnedFd};
use std::os::unix::ffi::OsStringExt as _;
use std::path::Path;

use rustix::fs::{self, AtFlags, Dir, FileType, Gid, Mode, OFlags, RenameFlags, Stat, Uid};
use rustix::io::Errno;

use crate::refusal::{Refusal, Result};

const FOLDER: OFlags = OFlags::RDONLY.union(OFlags::DIRECTORY).union(OFlags::CLOEXEC);
/// Opening one never waits, for a pipe's other end or for a device.
const FILE: OFlags = OFlags::RDONLY.union(OFlags::NOFOLLOW).union(OFlags::NONBLOCK).union(OFlags::NOCTTY).union(OFlags::CLOEXEC);

/// How deep and how large a tree may be that is walked whole.
pub const MAX_DEPTH: usize = 256;
pub const MAX_ENTRIES: usize = 200_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    File,
    Folder,
    Link,
    Other,
}

/// What a name or a descriptor is.
#[derive(Clone, Copy)]
pub struct Entry(Stat);

impl Entry {
    pub fn kind(&self) -> Kind {
        match FileType::from_raw_mode(self.0.st_mode) {
            FileType::RegularFile => Kind::File,
            FileType::Directory => Kind::Folder,
            FileType::Symlink => Kind::Link,
            _ => Kind::Other,
        }
    }

    pub fn is_file(&self) -> bool {
        self.kind() == Kind::File
    }

    pub fn is_folder(&self) -> bool {
        self.kind() == Kind::Folder
    }

    /// The rights, with the marks beside them (set-group-id, sticky).
    pub fn mode(&self) -> u32 {
        self.0.st_mode & 0o7777
    }

    pub fn uid(&self) -> u32 {
        self.0.st_uid
    }

    pub fn gid(&self) -> u32 {
        self.0.st_gid
    }

    pub fn size(&self) -> u64 {
        u64::try_from(self.0.st_size).unwrap_or_default()
    }

    /// What it takes on the disk.
    pub fn disk(&self) -> u64 {
        u64::try_from(self.0.st_blocks).unwrap_or_default() * 512
    }

    /// Whether it has another name than the one it was found by.
    pub fn has_other_names(&self) -> bool {
        self.0.st_nlink > 1
    }

    pub fn device(&self) -> u64 {
        self.0.st_dev
    }

    pub fn inode(&self) -> u64 {
        self.0.st_ino
    }

    /// When it was last written, in whole seconds and in nanoseconds since 1970.
    pub fn written(&self) -> (i64, i128) {
        let seconds = self.0.st_mtime;
        (seconds, i128::from(seconds) * 1_000_000_000 + i128::from(self.0.st_mtime_nsec))
    }

    /// When anything of it last changed, its rights and names too, in nanoseconds since 1970.
    pub fn changed(&self) -> i128 {
        i128::from(self.0.st_ctime) * 1_000_000_000 + i128::from(self.0.st_ctime_nsec)
    }

    pub fn is_same_as(&self, other: &Self) -> bool {
        (self.0.st_dev, self.0.st_ino) == (other.0.st_dev, other.0.st_ino) && self.kind() == other.kind()
    }
}

/// An open file of a folder, and what it is.
pub struct OpenFile {
    pub file: std::fs::File,
    pub entry: Entry,
}

impl OpenFile {
    /// All of it; None when it holds more than `max` bytes.
    pub fn read(&mut self, max: u64) -> Result<Option<Vec<u8>>> {
        let mut data = Vec::new();
        (&mut self.file).take(max + 1).read_to_end(&mut data)?;
        Ok((data.len() as u64 <= max).then_some(data))
    }
}

/// An entry of a folder that is held and not open.
pub struct Held(OwnedFd);

impl Held {
    /// What is at `path` below a folder that nobody else decides about, with no link on the way. EINVAL for a path
    /// with an empty part, `.` or `..`.
    pub fn below(root: &str, path: &str) -> Result<Self> {
        let mut held = Self(fs::open(root, OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty())?);
        for part in path.split('/') {
            if matches!(part, "" | "." | "..") {
                return Err(Errno::INVAL.into());
            }
            held = Self(fs::openat(&held.0, part, OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty())?);
            if held.entry()?.kind() == Kind::Link {
                return Err(Errno::LOOP.into());
            }
        }
        Ok(held)
    }

    pub fn entry(&self) -> Result<Entry, Errno> {
        fs::fstat(&self.0).map(Entry)
    }

    /// None keeps an owner or a group.
    pub fn set_owner(&self, uid: Option<u32>, gid: Option<u32>) -> Result<(), Errno> {
        if uid.is_none() && gid.is_none() {
            return Ok(());
        }
        fs::chownat(&self.0, "", uid.map(Uid::from_raw), gid.map(Gid::from_raw), AtFlags::EMPTY_PATH)
    }

    /// Not of a link, which has none.
    pub fn set_mode(&self, mode: u32) -> Result<(), Errno> {
        // There is no call for it that takes such a descriptor.
        fs::chmod(format!("/proc/self/fd/{}", self.0.as_raw_fd()), Mode::from_raw_mode(mode))
    }
}

impl From<Held> for OwnedFd {
    fn from(held: Held) -> Self {
        held.0
    }
}

/// How [`Folder::write`] puts a file in its place.
#[derive(Clone, Copy)]
pub struct Writing {
    pub mode: u32,
    /// Wait until it is on the disk.
    pub synced: bool,
    /// A folder of that name is removed with all that is in it; otherwise it is a refusal.
    pub over_folder: bool,
}

pub struct Folder(OwnedFd);

impl AsFd for Folder {
    fn as_fd(&self) -> BorrowedFd<'_> {
        self.0.as_fd()
    }
}

impl Folder {
    /// The folder at a path that nobody else decides about; links on the way to it are followed.
    pub fn trusted(path: impl AsRef<Path>) -> Result<Self, Errno> {
        fs::open(path.as_ref(), FOLDER, Mode::empty()).map(Self)
    }

    /// The folder at a path whose last part may not be a link.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, Errno> {
        fs::open(path.as_ref(), FOLDER | OFlags::NOFOLLOW, Mode::empty()).map(Self)
    }

    /// Another descriptor of the same folder.
    pub fn again(&self) -> Result<Self> {
        Ok(Self(self.0.try_clone()?))
    }

    /// The folder `name` in this one; ELOOP or ENOTDIR when it is a link.
    pub fn enter(&self, name: impl AsRef<OsStr>) -> Result<Self, Errno> {
        fs::openat(self, name.as_ref(), FOLDER | OFlags::NOFOLLOW, Mode::empty()).map(Self).map_err(|error| match error {
            // What Linux says of a link where only a folder may be; the caller hears the same of every link.
            Errno::NOTDIR if matches!(self.look(name.as_ref()), Ok(Some(entry)) if entry.kind() == Kind::Link) => Errno::LOOP,
            error => error,
        })
    }

    /// The folder `name`, made when there is none. `mode` is given to a new one alone; one with a mark
    /// (0o2000) gets it whatever the umask.
    pub fn enter_or_make(&self, name: impl AsRef<OsStr>, mode: u32) -> Result<Self, Errno> {
        let name = name.as_ref();
        match self.enter(name) {
            Err(Errno::NOENT) => {}
            other => return other,
        }
        match self.make(name, mode & 0o777) {
            Ok(()) | Err(Errno::EXIST) => {}
            Err(error) => return Err(error),
        }
        let made = self.enter(name)?;
        if mode & 0o7000 != 0 {
            made.set_mode(mode)?;
        }
        Ok(made)
    }

    pub fn make(&self, name: impl AsRef<OsStr>, mode: u32) -> Result<(), Errno> {
        fs::mkdirat(self, name.as_ref(), Mode::from_raw_mode(mode))
    }

    /// What `name` is, a link itself and not what it names; None when there is nothing.
    pub fn look(&self, name: impl AsRef<OsStr>) -> Result<Option<Entry>, Errno> {
        match fs::statat(self, name.as_ref(), AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(Entry(stat))),
            Err(Errno::NOENT) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// What this folder is.
    pub fn entry(&self) -> Result<Entry, Errno> {
        fs::fstat(self).map(Entry)
    }

    /// The names in it, in order.
    pub fn names(&self) -> Result<Vec<OsString>, Errno> {
        let mut names = Vec::new();
        for entry in Dir::read_from(self)? {
            let name = entry?.file_name().to_bytes().to_vec();
            if name != b"." && name != b".." {
                names.push(OsString::from_vec(name));
            }
        }
        names.sort_unstable();
        Ok(names)
    }

    /// The names in it, in no order and read a few at a time.
    pub fn each_name(&self) -> Result<EachName, Errno> {
        Dir::read_from(self).map(EachName)
    }

    /// Opens `name` to read it, whatever it is but a link or a folder. What it is says its `entry`.
    pub fn open_file(&self, name: impl AsRef<OsStr>) -> Result<OpenFile, Errno> {
        let fd = fs::openat(self, name.as_ref(), FILE, Mode::empty())?;
        let entry = Entry(fs::fstat(&fd)?);
        Ok(OpenFile { file: fd.into(), entry })
    }

    /// Holds `name` without opening it, whatever it is, a link too: what is asked of it is asked of that very entry.
    pub fn hold(&self, name: impl AsRef<OsStr>) -> Result<Held, Errno> {
        fs::openat(self, name.as_ref(), OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()).map(Held)
    }

    pub fn link_target(&self, name: impl AsRef<OsStr>) -> Result<String, Errno> {
        Ok(fs::readlinkat(self, name.as_ref(), Vec::new())?.to_string_lossy().into_owned())
    }

    pub fn make_link(&self, name: impl AsRef<OsStr>, target: &str) -> Result<(), Errno> {
        fs::symlinkat(target, self, name.as_ref())
    }

    pub fn set_mode(&self, mode: u32) -> Result<(), Errno> {
        fs::fchmod(self, Mode::from_raw_mode(mode))
    }

    pub fn set_owner(&self, uid: Option<u32>, gid: Option<u32>) -> Result<(), Errno> {
        fs::fchown(self, uid.map(Uid::from_raw), gid.map(Gid::from_raw))
    }

    /// Gives `name` in this folder the name `to` in `folder`. A file or a link of that name is replaced
    /// itself, never what it names.
    pub fn rename(&self, name: impl AsRef<OsStr>, folder: &Self, to: impl AsRef<OsStr>) -> Result<(), Errno> {
        fs::renameat(self, name.as_ref(), folder, to.as_ref())
    }

    /// Puts `name` in the place of `other`, in one step. What was there, if anything, is `name` then.
    pub fn exchange(&self, name: impl AsRef<OsStr>, other: impl AsRef<OsStr>) -> Result<(), Errno> {
        if self.look(other.as_ref())?.is_none() {
            return self.rename(name, self, other);
        }
        fs::renameat_with(self, name.as_ref(), self, other.as_ref(), RenameFlags::EXCHANGE)
    }

    /// Gives a file here a second name, which must be free.
    pub fn name_also(&self, name: impl AsRef<OsStr>, to: impl AsRef<OsStr>) -> Result<(), Errno> {
        fs::linkat(self, name.as_ref(), self, to.as_ref(), AtFlags::empty())
    }

    /// Removes a file or a link.
    pub fn unlink(&self, name: impl AsRef<OsStr>) -> Result<(), Errno> {
        fs::unlinkat(self, name.as_ref(), AtFlags::empty())
    }

    pub fn remove_empty(&self, name: impl AsRef<OsStr>) -> Result<(), Errno> {
        fs::unlinkat(self, name.as_ref(), AtFlags::REMOVEDIR)
    }

    /// Removes the folder `name` with all that is in it.
    pub fn remove_tree(&self, name: impl AsRef<OsStr>) -> Result<()> {
        self.remove_below(name.as_ref(), name.as_ref(), 1, &mut 0)
    }

    fn remove_below(&self, name: &OsStr, top: &OsStr, depth: usize, count: &mut usize) -> Result<()> {
        let folder = self.enter(name)?;
        for name in folder.names()? {
            *count += 1;
            if *count > MAX_ENTRIES {
                return Err(Refusal::new("E2BIG", format!("{} holds more than {MAX_ENTRIES} entries", top.display())));
            }
            match folder.look(&name)? {
                None => {}
                Some(entry) if entry.is_folder() => {
                    if depth >= MAX_DEPTH {
                        return Err(Refusal::new("ELOOP", format!("{} is more than {MAX_DEPTH} folders deep", top.display())));
                    }
                    folder.remove_below(&name, top, depth + 1, count)?;
                }
                Some(_) => folder.unlink(&name)?,
            }
        }
        Ok(self.remove_empty(name)?)
    }

    /// Removes `name`, whatever it is. False when there was nothing.
    pub fn remove(&self, name: impl AsRef<OsStr>) -> Result<bool> {
        match self.look(name.as_ref())? {
            None => return Ok(false),
            Some(entry) if entry.is_folder() => self.remove_tree(name)?,
            Some(_) => self.unlink(name)?,
        }
        Ok(true)
    }

    /// A new file of a random name that nobody else can read yet.
    pub fn new_file(&self, name: impl AsRef<OsStr>) -> Result<std::fs::File, Errno> {
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        fs::openat(self, name.as_ref(), flags, Mode::from_raw_mode(0o600)).map(Into::into)
    }

    /// Puts a file with these bytes in the place of `name`: who reads it finds the old one or the new,
    /// never a part. A link of that name is replaced itself.
    pub fn write(&self, name: impl AsRef<OsStr>, data: &[u8], how: Writing) -> Result<()> {
        let name = name.as_ref();
        let start: String = name.to_string_lossy().chars().take(40).collect();
        let new = format!(".{start}.board-{}.tmp", random_hex()?);
        let written = || {
            let mut file = self.new_file(&new)?;
            file.write_all(data)?;
            fs::fchmod(&file, Mode::from_raw_mode(how.mode))?;
            if how.synced {
                file.sync_all()?;
            }
            if self.look(name)?.is_some_and(|entry| entry.is_folder()) {
                if !how.over_folder {
                    return Err(Refusal::new("EISDIR", format!("{} is a folder", name.display())));
                }
                self.remove_tree(name)?;
            }
            Ok(self.rename(&new, self, name)?)
        };
        written().inspect_err(|_| {
            let _ = self.unlink(&new);
        })
    }

    /// The first of `base`, `base`-2 to `base`-999 that names nothing here, for what is moved aside.
    pub fn free_name(&self, base: &str) -> Result<String> {
        for n in 1..1000 {
            let name = if n == 1 { base.to_owned() } else { format!("{base}-{n}") };
            if self.look(&name)?.is_none() {
                return Ok(name);
            }
        }
        Err(Refusal::new("EEXIST", format!("{base} and {base}-2 to {base}-999 are all taken; remove those that are no longer needed")))
    }
}

/// The names in a folder that may change meanwhile. None is missed by removing those that were read.
pub struct EachName(Dir);

impl Iterator for EachName {
    type Item = Result<OsString, Errno>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            match self.0.next()? {
                Ok(entry) if matches!(entry.file_name().to_bytes(), b"." | b"..") => {}
                Ok(entry) => return Some(Ok(OsString::from_vec(entry.file_name().to_bytes().to_vec()))),
                Err(error) => return Some(Err(error)),
            }
        }
    }
}

/// Sixteen hex digits that nobody can guess.
pub fn random_hex() -> Result<String> {
    let mut bytes = [0u8; 8];
    rustix::rand::getrandom(&mut bytes, rustix::rand::GetRandomFlags::empty())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Whether `path` is a mount point of this process's.
pub fn mounted(path: &str) -> bool {
    std::fs::read_to_string("/proc/self/mountinfo").is_ok_and(|table| table.lines().any(|line| line.split(' ').nth(4) == Some(path)))
}

#[cfg(test)]
mod tests {
    use std::fs as disk;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    const PLAIN: Writing = Writing { mode: 0o640, synced: false, over_folder: false };

    #[test]
    fn no_name_leads_through_a_link() {
        let dir = tempfile::tempdir().unwrap();
        disk::create_dir(dir.path().join("elsewhere")).unwrap();
        disk::write(dir.path().join("elsewhere/secret"), "x").unwrap();
        disk::create_dir(dir.path().join("here")).unwrap();
        symlink("../elsewhere", dir.path().join("here/way")).unwrap();
        symlink("../elsewhere/secret", dir.path().join("here/file")).unwrap();
        let here = Folder::open(dir.path().join("here")).unwrap();
        assert_eq!(here.enter("way").err(), Some(Errno::LOOP));
        assert_eq!(here.open_file("file").err(), Some(Errno::LOOP));
        assert_eq!(here.look("way").unwrap().unwrap().kind(), Kind::Link);
        assert!(Folder::open(dir.path().join("here/way")).is_err());
        // What is removed or replaced is the link.
        here.write("file", b"mine", PLAIN).unwrap();
        assert!(here.remove("way").unwrap());
        assert_eq!(disk::read_to_string(dir.path().join("elsewhere/secret")).unwrap(), "x");
        assert_eq!(disk::read_to_string(dir.path().join("here/file")).unwrap(), "mine");
    }

    #[test]
    fn a_file_is_replaced_whole_and_a_folder_only_when_told() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        folder.write("a", b"one", PLAIN).unwrap();
        assert_eq!(disk::metadata(dir.path().join("a")).unwrap().permissions().mode() & 0o7777, 0o640);
        disk::create_dir_all(dir.path().join("b/c")).unwrap();
        disk::write(dir.path().join("b/c/d"), "").unwrap();
        assert!(folder.write("b", b"two", PLAIN).unwrap_err().is("EISDIR"));
        assert_eq!(folder.names().unwrap(), ["a", "b"], "nothing half-written stays");
        folder.write("b", b"two", Writing { over_folder: true, ..PLAIN }).unwrap();
        assert_eq!(disk::read(dir.path().join("b")).unwrap(), b"two");
    }

    #[test]
    fn what_is_moved_aside_gets_a_free_name() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        assert_eq!(folder.free_name("old").unwrap(), "old");
        disk::write(dir.path().join("old"), "").unwrap();
        symlink("nowhere", dir.path().join("old-2")).unwrap();
        assert_eq!(folder.free_name("old").unwrap(), "old-3");
    }

    #[test]
    fn a_tree_too_deep_is_not_walked() {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path()).unwrap();
        disk::create_dir_all(dir.path().join(vec!["d"; 200].join("/"))).unwrap();
        assert!(folder.remove("d").unwrap());
        disk::create_dir_all(dir.path().join(vec!["d"; 300].join("/"))).unwrap();
        assert!(folder.remove("d").unwrap_err().is("ELOOP"));
    }
}
