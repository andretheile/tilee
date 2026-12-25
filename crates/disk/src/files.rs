//! Files and folders, never through a link.

use std::fs::{self, Metadata};
use std::io::{self, ErrorKind, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context, Result, anyhow, bail};
use aws_lc_rs::digest::{SHA256, digest};
use tempfile::NamedTempFile;

/// The hex of a SHA-256.
pub fn sha256(bytes: &[u8]) -> String {
    digest(&SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `path` below `root`, when it is made of plain names alone.
pub fn below(root: &Path, path: &str) -> Option<PathBuf> {
    let plain = !path.is_empty() && Path::new(path).components().all(|part| matches!(part, Component::Normal(_)));
    plain.then(|| root.join(path))
}

/// An account's folder in the hub's data folder.
pub fn account_folder(data: &Path, account: &str) -> Result<PathBuf> {
    let one_name = !account.starts_with('.') && !account.contains('/');
    below(&data.join("users"), account).filter(|_| one_name).ok_or_else(|| anyhow!("{account:?} is no account"))
}

pub fn dir_is_real(dir: &Path) -> bool {
    fs::symlink_metadata(dir).is_ok_and(|meta| meta.is_dir())
}

/// The regular file `path` below `folder`, when every folder on the way to it is a real one.
pub fn regular_file(folder: &Path, path: &str) -> Option<(PathBuf, Metadata)> {
    let file = below(folder, path)?;
    let on_the_way = file.ancestors().skip(1).take_while(|dir| dir.starts_with(folder));
    if !on_the_way.into_iter().all(dir_is_real) {
        return None;
    }
    let meta = fs::symlink_metadata(&file).ok()?;
    meta.is_file().then_some((file, meta))
}

/// Makes the folders from `root`, which is there, down to `dir`, and refuses one that is a link or a file.
pub fn make_real_dirs(root: &Path, dir: &Path) -> Result<()> {
    let missing: Vec<&Path> = dir.ancestors().take_while(|at| *at != root).collect();
    for dir in missing.into_iter().rev() {
        match fs::create_dir(dir) {
            Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error).with_context(|| dir.display().to_string()),
            _ => {}
        }
        expect_real_dir(dir)?;
    }
    Ok(())
}

pub fn expect_real_dir(dir: &Path) -> Result<()> {
    if !dir_is_real(dir) {
        bail!("{} is not a directory (links are not followed)", dir.display());
    }
    Ok(())
}

/// Writes a file that is not there yet; `synced` waits until it is on the disk.
pub fn write_new(file: &Path, bytes: &[u8], synced: bool) -> io::Result<()> {
    let mut file = fs::File::create_new(file)?;
    file.write_all(bytes)?;
    if synced { file.sync_all() } else { Ok(()) }
}

/// Puts a file with these bytes in the place of `file`: a reader finds the old one or the new, never a
/// part. It is not waited for until it is on the disk.
pub fn replace(file: &Path, bytes: &[u8]) -> io::Result<()> {
    NewFile::beside(file, bytes)?.put_in_place()
}

/// The same, and it is on the disk once this returns: for what nobody could make again.
pub fn replace_for_good(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let new = NewFile::beside(file, bytes)?;
    new.new.as_file().sync_all()?;
    new.put_in_place()?;
    fs::File::open(file.parent().unwrap_or(file))?.sync_all()
}

/// A file that nobody sees yet.
pub struct NewFile {
    new: NamedTempFile,
    place: PathBuf,
}

impl NewFile {
    /// Writes these bytes for the place of `file`. Dropped without being put there, they are gone.
    pub fn beside(file: &Path, bytes: &[u8]) -> io::Result<Self> {
        let folder = file.parent().unwrap_or(file);
        let mut new = tempfile::Builder::new().prefix(".incoming-").tempfile_in(folder)?;
        new.write_all(bytes)?;
        Ok(Self { new, place: file.to_owned() })
    }

    /// Lets every user of this machine read it, and not only the one it is written by.
    pub fn for_all_to_read(self) -> io::Result<Self> {
        self.new.as_file().set_permissions(fs::Permissions::from_mode(0o644))?;
        Ok(self)
    }

    /// Puts it in its place: one rename and nothing else, so that a caller can do it in the same step as its last look at
    /// whether it still should.
    pub fn put_in_place(self) -> io::Result<()> {
        self.new.persist(self.place)?;
        Ok(())
    }
}

/// As [`replace`], for a file that one program alone writes: it has these permissions, and once this returns it is on the
/// disk, also after the power was cut. Until then the old one is.
pub fn replace_synced(file: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let new = file.with_file_name(format!(".{name}.new"));
    // What a program that was killed right here left behind.
    unless_gone(fs::remove_file(&new), ())?;
    let mut open = fs::OpenOptions::new().write(true).create_new(true).mode(mode).open(&new)?;
    open.write_all(bytes)?;
    open.sync_all()?;
    fs::rename(&new, file)?;
    match fs::File::open(file.parent().unwrap_or(file))?.sync_all() {
        // Some file systems have no such thing for a folder.
        Err(error) if error.kind() == ErrorKind::InvalidInput => Ok(()),
        synced => synced,
    }
}

/// What the files in a folder and below take together; 0 when it is not there. A link counts as nothing.
pub fn folder_size(folder: &Path) -> io::Result<u64> {
    let size = || {
        let mut size = 0;
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            // One that goes in this moment counts no more.
            let Some(meta) = unless_gone(entry.metadata().map(Some), None)? else { continue };
            size += if meta.is_dir() {
                folder_size(&entry.path())?
            } else if meta.is_file() {
                meta.len()
            } else {
                0
            };
        }
        Ok(size)
    };
    unless_gone(size(), 0)
}

/// Removes a file, a link or a folder with all that is in it, when it is there.
pub fn remove(path: &Path) -> io::Result<()> {
    let remove = || {
        if fs::symlink_metadata(path)?.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
    };
    unless_gone(remove(), ())
}

/// An empty folder in the place of whatever is there. Nobody but this user and root can open it.
pub fn start_anew(folder: &Path) -> io::Result<()> {
    remove(folder)?;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder)
}

/// The names in a folder, sorted; none when it is not there.
pub fn names(dir: &Path) -> io::Result<Vec<String>> {
    let entries = match fs::read_dir(dir) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut names = entries.map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned())).collect::<io::Result<Vec<_>>>()?;
    names.sort_unstable();
    Ok(names)
}

/// Removes a file or a folder that nobody has touched since `time`. False when it is younger, or gone already.
pub fn remove_if_older(path: &Path, time: SystemTime) -> io::Result<bool> {
    let old_one = || {
        let meta = fs::symlink_metadata(path)?;
        if meta.modified()? > time {
            return Ok(false);
        }
        remove(path)?;
        Ok(true)
    };
    unless_gone(old_one(), false)
}

/// `gone` in place of an error that says the file is not there (any more).
pub fn unless_gone<T>(result: io::Result<T>, gone: T) -> io::Result<T> {
    match result {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(gone),
        result => result,
    }
}
