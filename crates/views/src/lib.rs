//! The files of every board on the hub's disk.
//!
//! An account has two views of its board, the draft and what is published. Each is a folder,
//! `users/<account>/snapshots/<view>/`, laid out as a workspace is, with a record of its files beside
//! them (`record.rs`). Three things hold at every moment, also after a crash or a power cut:
//!
//! - **A view is old or new, never half.** [`Views::write`] makes a new folder beside the one in use,
//!   and [`NewView::put_in_place`] swaps it in whole. No file of a view is ever written in place.
//! - **A read gives what was written.** Every file is checked against the record; one that differs is
//!   named and left out.
//! - **What boards have in common is on the disk once** ([`Views::tidy`], `store.rs`), without an
//!   upload ever showing in its time or its work what another account has: writing looks at the
//!   account's own two views and at nothing else.
//!
//! The calls for one account come one after another: its two views share files. The caller sees to that.
//! Those for different accounts, and [`Views::sweep`] beside all of them, may come at once and from
//! several processes.

mod disk;
mod record;
mod store;

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, anyhow, bail};
use tempfile::TempDir;

use disk::{Link, below, dir_is_real, make_real_dirs, regular_file, sha256};
use record::RECORD;
pub use record::{Head, Recorded, size_on_disk};
pub use store::Swept;

/// In a view that was written with files its account did not have yet: they may have an equal in the store.
const UNSHARED: &str = ".unshared";
/// What an interrupted write left goes once it is this old: a younger one may be a write still going.
const LEFTOVER: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Draft,
    Published,
}

impl View {
    pub const BOTH: [Self; 2] = [Self::Draft, Self::Published];

    pub fn named(name: &str) -> Option<Self> {
        Self::BOTH.into_iter().find(|view| view.name() == name)
    }

    fn name(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Published => "published",
        }
    }
}

impl fmt::Display for View {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

/// A file to be written.
pub struct File {
    /// Below the view's folder, with `/` between its parts.
    pub path: String,
    pub text: String,
}

/// A view as it is on the disk.
pub struct Stored {
    pub commit: Option<String>,
    pub uploaded_at: Option<String>,
    /// The problems that were recorded with the files, as JSON.
    pub problems: Option<String>,
    pub files: Vec<StoredFile>,
    /// Why there is no saying what the folder should hold. Its files are then not read, and it stays as
    /// it is until the next write.
    pub unrecorded: Option<String>,
}

pub struct StoredFile {
    pub path: String,
    pub recorded: Recorded,
    /// None when what is on the disk is not what was written, or is gone.
    pub text: Option<String>,
}

/// What [`Views::tidy`] did for an account.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Tidied {
    /// Folders of interrupted writes that it removed.
    pub leftovers: u32,
    /// Files that now share their place on the disk with the store's.
    pub shared: u32,
    /// The store's copies that were not what their names say, and that a board's checked copy replaced.
    pub repaired: Vec<String>,
}

pub struct Views {
    data: PathBuf,
    link: Link,
}

impl Views {
    /// The views below the hub's data folder. Nothing is made there before the first write.
    pub fn new(data: impl Into<PathBuf>) -> Self {
        Self { data: data.into(), link: |from, to| fs::hard_link(from, to) }
    }

    /// Writes a view beside the one in use. Nobody sees it before [`NewView::put_in_place`]; dropped
    /// without that, it is gone. A file that the account has already, in either view, is not written again.
    pub fn write(&self, account: &str, view: View, head: &Head, files: &[File]) -> Result<NewView> {
        let home = self.home(account)?;
        make_real_dirs(&self.data, &home)?;
        let folder = tempfile::Builder::new().prefix(&format!(".incoming-{view}-")).tempdir_in(&home)?;
        let mut copies = self.own_files(&home);
        let mut recorded = Vec::with_capacity(files.len());
        let mut wrote = false;
        for File { path, text } in files {
            let target = below(folder.path(), path).with_context(|| format!("{path:?} is no path of a view's file"))?;
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let sha256 = sha256(text.as_bytes());
            let linked = copies.get(&sha256).is_some_and(|copy| self.link_equal(copy, text.as_bytes(), &target));
            if !linked {
                disk::write_new(&target, text.as_bytes(), false).with_context(|| path.clone())?;
                wrote = true;
            }
            recorded.push((path.clone(), Recorded { sha256: sha256.clone(), bytes: text.len() as u64 }));
            copies.insert(sha256, target);
        }
        if wrote {
            disk::write_new(&folder.path().join(UNSHARED), b"", false)?;
        }
        // The record is on the disk before the swap: it is what finds a file that a power cut damaged.
        let text = record::text(head, recorded.iter().map(|(path, file)| (path.as_str(), file)))?;
        disk::write_new(&folder.path().join(RECORD), text.as_bytes(), true)?;
        Ok(NewView { folder, place: home.join(view.name()), files: recorded })
    }

    /// A view, each of its files checked. None when there is none.
    pub fn read(&self, account: &str, view: View) -> Result<Option<Stored>> {
        let home = self.home(account)?;
        let folder = home.join(view.name());
        bring_back(&home, view, &folder);
        if !dir_is_real(&folder) {
            return Ok(None);
        }
        let record = record::read(&folder);
        let (files, unrecorded) = match record.files {
            Ok(files) => (files, None),
            Err(why) => (Vec::new(), Some(why)),
        };
        let files = files.into_iter().map(|(path, recorded)| {
            let text = checked(&folder, &path, &recorded);
            StoredFile { path, recorded, text }
        });
        Ok(Some(Stored { commit: record.commit, uploaded_at: record.uploaded_at, problems: record.problems, files: files.collect(), unrecorded }))
    }

    /// What a view's record takes on the disk; 0 without one.
    pub fn record_size(&self, account: &str, view: View) -> Result<u64> {
        let folder = self.home(account)?.join(view.name());
        Ok(regular_file(&folder, RECORD).map_or(0, |(_, meta)| meta.len()))
    }

    /// Every account with a folder.
    pub fn accounts(&self) -> Result<Vec<String>> {
        let names = disk::names(&self.data.join("users"))?;
        Ok(names.into_iter().filter(|name| !name.starts_with('.')).collect())
    }

    /// Cleans up after interrupted writes of an account, and with `share` gives what it has in common
    /// with others one place on the disk.
    pub fn tidy(&self, account: &str, share: bool) -> Result<Tidied> {
        let home = self.home(account)?;
        let mut done = Tidied::default();
        for view in View::BOTH {
            done.leftovers += remove_leftovers(&home, view)?;
        }
        // Both views, though one may be marked alone: the other can have the same copies.
        if share && View::BOTH.iter().any(|view| home.join(view.name()).join(UNSHARED).exists()) {
            for view in View::BOTH {
                self.share(&home.join(view.name()), &mut done)?;
            }
        }
        Ok(done)
    }

    fn home(&self, account: &str) -> Result<PathBuf> {
        if account.starts_with('.') || account.contains('/') {
            bail!("{account:?} is no account");
        }
        let home = below(&self.data.join("users"), account).ok_or_else(|| anyhow!("{account:?} is no account"))?;
        Ok(home.join("snapshots"))
    }

    /// What the account has already, by its hash.
    fn own_files(&self, home: &Path) -> HashMap<String, PathBuf> {
        let mut own = HashMap::new();
        for folder in View::BOTH.map(|view| home.join(view.name())) {
            for (path, file) in record::read(&folder).files.unwrap_or_default() {
                own.insert(file.sha256, folder.join(path));
            }
        }
        own
    }

    /// Gives `copy` the second name `target`, when it still holds `bytes`.
    fn link_equal(&self, copy: &Path, bytes: &[u8], target: &Path) -> bool {
        fs::symlink_metadata(copy).is_ok_and(|meta| meta.is_file() && meta.len() == bytes.len() as u64)
            && fs::read(copy).is_ok_and(|there| there == bytes)
            && (self.link)(copy, target).is_ok()
    }
}

/// A view that is written whole and that nobody sees yet.
pub struct NewView {
    folder: TempDir,
    place: PathBuf,
    files: Vec<(String, Recorded)>,
}

impl NewView {
    pub fn files(&self) -> &[(String, Recorded)] {
        &self.files
    }

    /// Puts it in the place of the one in use: two renames and nothing else, so that a caller can do it in
    /// the same step as its last look at whether the account still stands.
    pub fn put_in_place(self) -> io::Result<Replaced> {
        let name = self.folder.path().file_name().unwrap_or_default().to_string_lossy().replacen(".incoming-", ".old-", 1);
        let aside = self.folder.path().with_file_name(name);
        let replaces = match fs::rename(&self.place, &aside) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => return Err(error),
        };
        if let Err(error) = fs::rename(self.folder.path(), &self.place) {
            if replaces {
                fs::rename(&aside, &self.place)?;
            }
            return Err(error);
        }
        // Its old name is nobody's to remove any more.
        let _ = self.folder.keep();
        Ok(Replaced(replaces.then_some(aside)))
    }
}

/// The folder that a new view took the place of.
#[must_use = "it stays on the disk until it is removed"]
pub struct Replaced(Option<PathBuf>);

impl Replaced {
    pub fn remove(self) -> io::Result<()> {
        self.0.map_or(Ok(()), fs::remove_dir_all)
    }
}

/// The text of a file that is what its record says.
fn checked(folder: &Path, path: &str, recorded: &Recorded) -> Option<String> {
    let (file, meta) = regular_file(folder, path)?;
    if meta.len() != recorded.bytes {
        return None;
    }
    let bytes = fs::read(file).ok()?;
    (sha256(&bytes) == recorded.sha256).then(|| String::from_utf8(bytes).ok())?
}

/// The names in `home` that a write of `view` made beside it, by how they begin.
fn beside(home: &Path, view: View, kind: &str) -> io::Result<Vec<PathBuf>> {
    let prefix = format!(".{kind}-{view}-");
    Ok(disk::names(home)?.into_iter().filter(|name| name.starts_with(&prefix)).map(|name| home.join(name)).collect())
}

/// A crash between the two renames of a swap leaves no view, and the old one beside its place.
fn bring_back(home: &Path, view: View, folder: &Path) {
    if fs::symlink_metadata(folder).is_ok() {
        return;
    }
    if let Some(old) = beside(home, view, "old").unwrap_or_default().pop() {
        // Another process may have been first.
        let _ = fs::rename(old, folder);
    }
}

fn remove_leftovers(home: &Path, view: View) -> Result<u32> {
    let mut leftovers = beside(home, view, "incoming")?;
    // An old view without its successor is what bring_back needs.
    if home.join(view.name()).exists() {
        leftovers.extend(beside(home, view, "old")?);
    }
    let mut removed = 0;
    for folder in leftovers {
        removed += u32::from(disk::remove_if_older(&folder, SystemTime::now() - LEFTOVER)?);
    }
    Ok(removed)
}
