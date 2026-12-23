//! Files and folders, never through a link.

use std::fs::{self, Metadata};
use std::io::{self, ErrorKind, Write as _};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context, Result, anyhow, bail};
use aws_lc_rs::digest::{SHA256, digest};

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
    let remove = || {
        let meta = fs::symlink_metadata(path)?;
        if meta.modified()? > time {
            return Ok(false);
        }
        if meta.is_dir() {
            fs::remove_dir_all(path)?
        } else {
            fs::remove_file(path)?
        }
        Ok(true)
    };
    unless_gone(remove(), false)
}

/// `gone` in place of an error that says the file is not there (any more).
pub fn unless_gone<T>(result: io::Result<T>, gone: T) -> io::Result<T> {
    match result {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(gone),
        result => result,
    }
}
