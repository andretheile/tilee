//! The store: one copy of every file that boards have in common, `snapshots/blobs/<2 hex>/<sha256>`.
//!
//! A file there has a second name in every view that uses it (a hard link), and no file is ever changed.
//! So a name in the store may go at any moment: whoever uses the file keeps it. That is why nothing here
//! needs a lock, not even against another process.

use std::fs;
use std::io::{self, ErrorKind};
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::Result;
use tilee_disk::{dir_is_real, expect_real_dir, make_real_dirs, regular_file, sha256, unless_gone};

use crate::{Tidied, UNSHARED, Views, checked, record};

const UNFINISHED: &str = ".tmp-";
/// What an interrupted sharing left goes once it is this old: a younger one may be one still going.
const LEFTOVER: Duration = Duration::from_secs(10 * 60);

/// What [`Views::sweep`] did on one shelf.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    /// The files that stay.
    pub kept: u32,
    /// Those that no view uses any more, removed, and their bytes.
    pub removed: u32,
    pub removed_bytes: u64,
    /// What an interrupted sharing left.
    pub leftovers: u32,
}

impl Views {
    /// Removes the files of one shelf of the store (the first byte of their hashes) that no view uses any more.
    pub fn sweep(&self, shelf: u8) -> Result<Swept> {
        let mut done = Swept::default();
        let blobs = self.blobs();
        for dir in [self.data.join("snapshots"), blobs.clone()] {
            if fs::symlink_metadata(&dir).is_err() {
                return Ok(done);
            }
            expect_real_dir(&dir)?;
        }
        let shelf = blobs.join(format!("{shelf:02x}"));
        if !dir_is_real(&shelf) {
            return Ok(done);
        }
        for name in tilee_disk::names(&shelf)? {
            let file = shelf.join(&name);
            if name.starts_with(UNFINISHED) {
                done.leftovers += u32::from(tilee_disk::remove_if_older(&file, SystemTime::now() - LEFTOVER)?);
            } else if let Some(bytes) = remove_unused(&file)? {
                done.removed += 1;
                done.removed_bytes += bytes;
            } else {
                done.kept += 1;
            }
        }
        Ok(done)
    }

    /// Why files cannot be shared here (a file system without hard links between the boards and the store).
    pub fn cannot_share(&self) -> Result<Option<String>> {
        let users = self.data.join("users");
        if !dir_is_real(&users) {
            return Ok(None);
        }
        make_real_dirs(&self.data, &self.blobs())?;
        let probe = tempfile::Builder::new().prefix(".link-check-").tempfile_in(&users)?;
        match self.second_name(probe.path(), &self.blobs()) {
            Ok(_) => Ok(None),
            Err(error) if no_links_here(&error) => Ok(Some(error.to_string())),
            Err(error) => Err(error.into()),
        }
    }

    /// The store's copy of a file, when it is what its name says.
    pub fn copy(&self, sha256: &str) -> Option<String> {
        let shelf = sha256.get(..2)?;
        let (file, meta) = regular_file(&self.data, &format!("snapshots/blobs/{shelf}/{sha256}"))?;
        let bytes = fs::read(file).ok().filter(|bytes| bytes.len() as u64 == meta.len())?;
        (tilee_disk::sha256(&bytes) == sha256).then(|| String::from_utf8(bytes).ok())?
    }

    /// Gives every file of a view one place on the disk with the store's equal copy. What the store has
    /// not becomes the store's; what is not as the store's name says is replaced there.
    pub(crate) fn share(&self, view: &Path, done: &mut Tidied) -> Result<()> {
        for (path, recorded) in record::read(view).files.unwrap_or_default() {
            let Some((mine, meta)) = regular_file(view, &path) else { continue };
            let blob = self.blobs().join(&recorded.sha256[..2]).join(&recorded.sha256);
            let there = fs::symlink_metadata(&blob).ok();
            if there.as_ref().is_some_and(|there| (there.dev(), there.ino()) == (meta.dev(), meta.ino())) {
                continue;
            }
            // A damaged file is not passed on.
            if checked(view, &path, &recorded).is_none() {
                continue;
            }
            let shelf = blob.parent().unwrap_or(&blob);
            make_real_dirs(&self.data, shelf)?;
            let shared = if there.is_none() {
                self.give(&mine, &blob)
            } else if there.is_some_and(|there| there.is_file()) && fs::read(&blob).is_ok_and(|bytes| sha256(&bytes) == recorded.sha256) {
                self.take(&blob, &mine)
            } else {
                let replaced = self.second_name(&mine, shelf).and_then(|name| name.persist(&blob).map_err(io::Error::from));
                if replaced.is_ok() {
                    done.repaired.push(recorded.sha256);
                }
                replaced
            };
            match shared {
                Ok(()) => done.shared += 1,
                // The view keeps its own copy, which is as good.
                Err(error) if no_links_here(&error) || matches!(error.kind(), ErrorKind::NotFound | ErrorKind::AlreadyExists) => {}
                Err(error) => return Err(error.into()),
            }
        }
        unless_gone(fs::remove_file(view.join(UNSHARED)), ())?;
        Ok(())
    }

    fn blobs(&self) -> PathBuf {
        self.data.join("snapshots/blobs")
    }

    /// A view's file becomes the store's too.
    fn give(&self, mine: &Path, blob: &Path) -> io::Result<()> {
        (self.link)(mine, blob)
    }

    /// The store's equal copy takes the place of a view's file. When a sweep took its name in this
    /// moment, the view's own copy becomes the store's.
    fn take(&self, blob: &Path, mine: &Path) -> io::Result<()> {
        match self.second_name(blob, mine.parent().unwrap_or(mine)) {
            Ok(name) => name.persist(mine).map_err(io::Error::from),
            Err(error) if error.kind() == ErrorKind::NotFound => self.give(mine, blob),
            Err(error) => Err(error),
        }
    }

    /// A second name of `file` in `dir`, to be moved to where it belongs; gone when it is dropped before.
    fn second_name(&self, file: &Path, dir: &Path) -> io::Result<tempfile::TempPath> {
        let name = tempfile::Builder::new().prefix(UNFINISHED).make_in(dir, |name| (self.link)(file, name))?;
        Ok(name.into_temp_path())
    }
}

/// Whether the error says that this file system, or this file, takes no further name.
fn no_links_here(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::CrossesDevices | ErrorKind::PermissionDenied | ErrorKind::TooManyLinks | ErrorKind::Unsupported)
}

/// Removes the store's name of a file that has no other. Its bytes, when it did.
fn remove_unused(blob: &Path) -> io::Result<Option<u64>> {
    let remove = || {
        let meta = fs::symlink_metadata(blob)?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Ok(None);
        }
        // A view that links it in this moment keeps the file: only the name goes.
        fs::remove_file(blob)?;
        Ok(Some(meta.len()))
    };
    unless_gone(remove(), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{File, Head, View};

    fn views(data: &Path, link: crate::Link) -> Views {
        Views { data: data.to_owned(), link }
    }

    fn put(views: &Views, account: &str) {
        let head = Head { commit: None, uploaded_at: String::new(), problems: "[]".into() };
        let files = [File { path: "board.json".into(), text: "{}".into() }, File { path: "theme.json".into(), text: "{}".into() }];
        views.write(account, View::Draft, &head, &files, None).unwrap().put_in_place().unwrap().remove().unwrap();
    }

    fn whole(views: &Views, account: &str) -> bool {
        views.read(account, View::Draft).unwrap().unwrap().files.iter().all(|file| file.text.is_some())
    }

    #[test]
    fn without_hard_links_every_board_keeps_its_own_copies() {
        let data = tempfile::tempdir().unwrap();
        let views = views(data.path(), |_, _| Err(ErrorKind::CrossesDevices.into()));
        put(&views, "ann");
        put(&views, "ann");
        assert!(views.cannot_share().unwrap().is_some());
        assert_eq!(views.tidy("ann", true).unwrap(), Tidied::default());
        assert!(whole(&views, "ann"));
    }

    #[test]
    fn with_hard_links_the_try_leaves_nothing() {
        let data = tempfile::tempdir().unwrap();
        let views = Views::new(data.path());
        assert_eq!(views.cannot_share().unwrap(), None, "nobody has a board yet");
        put(&views, "ann");
        assert_eq!(views.cannot_share().unwrap(), None);
        assert_eq!(tilee_disk::names(&data.path().join("users")).unwrap(), ["ann"]);
        assert_eq!(tilee_disk::names(&views.blobs()).unwrap(), [""; 0]);
    }

    #[test]
    fn a_copy_that_a_sweep_takes_in_the_moment_of_sharing_is_given_anew() {
        let data = tempfile::tempdir().unwrap();
        put(&views(data.path(), |a, b| fs::hard_link(a, b)), "ann");
        Views::new(data.path()).tidy("ann", true).unwrap();
        put(&Views::new(data.path()), "ben");
        // The first time the store's name is linked from, it goes.
        let views = views(data.path(), |from, to| {
            if from.to_string_lossy().contains("blobs") {
                fs::remove_file(from)?;
            }
            fs::hard_link(from, to)
        });
        assert_eq!(views.tidy("ben", true).unwrap().shared, 1, "its two equal files are one already");
        assert!(whole(&views, "ann") && whole(&views, "ben"));
        let ben = fs::metadata(data.path().join("users/ben/snapshots/draft/board.json")).unwrap();
        assert_eq!(ben.nlink(), 3, "its two names and the store's");
    }
}
