//! What a folder takes on the disk.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use rustix::io::Errno;
use serde::{Deserialize, Serialize};

use crate::folder::{EachName, Folder, MAX_DEPTH};

const MOST_ENTRIES: u64 = 2_000_000;
const EXAMPLES: usize = 5;

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Size {
    pub bytes: u64,
    pub entries: u64,
    /// How many folders could not be looked into: what is in them is not counted.
    pub unreadable: u64,
    /// Some of them.
    pub examples: Vec<String>,
    /// Why the rest was not looked at.
    pub truncated: Option<String>,
}

/// A folder on the way down.
struct Level {
    folder: Folder,
    names: EachName,
    path: PathBuf,
}

impl Level {
    fn of(folder: Folder, path: PathBuf) -> Result<Self, Errno> {
        Ok(Self { names: folder.each_name()?, folder, path })
    }
}

/// Counts everything below a folder, a file with several names once, and goes through no link.
pub fn of(top: &Path) -> Size {
    of_at_most(top, MOST_ENTRIES, MAX_DEPTH)
}

fn of_at_most(top: &Path, most: u64, deepest: usize) -> Size {
    let mut size = Size::default();
    let mut levels = Vec::new();
    match Folder::open(top).and_then(|folder| Ok((folder.entry()?.disk(), Level::of(folder, top.to_owned())?))) {
        Ok((bytes, level)) => {
            size.bytes = bytes;
            levels.push(level);
        }
        Err(_) => size.skipped(top),
    }
    // A folder has one name, so only files are met twice.
    let mut met = HashSet::new();
    while let Some(level) = levels.last_mut() {
        let name = match level.names.next() {
            None => {
                levels.pop();
                continue;
            }
            Some(Ok(name)) => name,
            Some(Err(_)) => {
                size.skipped(&level.path);
                levels.pop();
                continue;
            }
        };
        size.entries += 1;
        if size.entries > most {
            size.truncated = Some(format!("more than {most} entries (the last one looked at: {})", level.path.join(name).display()));
            break;
        }
        let entry = match level.folder.look(&name) {
            Ok(Some(entry)) => entry,
            Ok(None) => continue,
            // Its names can be read, and nothing else.
            Err(_) => {
                size.skipped(&level.path);
                levels.pop();
                continue;
            }
        };
        if !entry.is_folder() {
            if !entry.has_other_names() || met.insert((entry.device(), entry.inode())) {
                size.bytes += entry.disk();
            }
            continue;
        }
        size.bytes += entry.disk();
        let path = level.path.join::<&OsStr>(name.as_ref());
        let next = level.folder.enter(&name).and_then(|folder| Level::of(folder, path.clone()));
        if levels.len() >= deepest {
            size.truncated = Some(format!("too deep: {} is more than {deepest} folders below {}", path.display(), top.display()));
            break;
        }
        match next {
            Ok(next) => levels.push(next),
            Err(_) => size.skipped(&path),
        }
    }
    size
}

impl Size {
    fn skipped(&mut self, path: &Path) {
        self.unreadable += 1;
        if self.examples.len() < EXAMPLES {
            self.examples.push(path.display().to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};

    use super::*;

    #[test]
    fn a_file_counts_once_whatever_its_names_and_a_link_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a/b")).unwrap();
        fs::write(dir.path().join("a/file"), vec![1; 100_000]).unwrap();
        fs::hard_link(dir.path().join("a/file"), dir.path().join("a/b/again")).unwrap();
        symlink("/usr", dir.path().join("a/link")).unwrap();
        let blocks = |path: &str| fs::symlink_metadata(dir.path().join(path)).unwrap().blocks() * 512;
        let bytes = ["", "a", "a/b", "a/file", "a/link"].map(blocks).iter().sum();
        assert!(bytes >= 100_000);
        assert_eq!(of(dir.path()), Size { bytes, entries: 5, ..Size::default() });
    }

    #[test]
    fn what_was_not_looked_at_is_said() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a/b/c")).unwrap();
        assert_eq!(of_at_most(dir.path(), 2, 9).truncated.unwrap(), format!("more than 2 entries (the last one looked at: {})", dir.path().join("a/b/c").display()));
        let deep = of_at_most(dir.path(), 9, 2).truncated.unwrap();
        assert_eq!(deep, format!("too deep: {} is more than 2 folders below {}", dir.path().join("a/b").display(), dir.path().display()));
        let missing = dir.path().join("missing");
        assert_eq!(of(&missing), Size { unreadable: 1, examples: vec![missing.display().to_string()], ..Size::default() });
        fs::set_permissions(dir.path().join("a/b"), fs::Permissions::from_mode(0o000)).unwrap();
        let size = of(dir.path());
        fs::set_permissions(dir.path().join("a/b"), fs::Permissions::from_mode(0o700)).unwrap();
        // Nothing is closed to root.
        if !nix::unistd::geteuid().is_root() {
            assert_eq!((size.unreadable, size.examples), (1, vec![dir.path().join("a/b").display().to_string()]));
        }
    }
}
