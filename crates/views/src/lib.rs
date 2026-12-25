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

mod record;
mod store;

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_disk::{NewFolder, Place, account_folder, below, dir_is_real, folder_size, make_real_dirs, regular_file, sha256, write_new};

use record::RECORD;
pub use record::{Head, Recorded, size_on_disk};
pub use store::Swept;
pub use tilee_disk::Replaced;

/// In a view that was written with files its account did not have yet: they may have an equal in the store.
const UNSHARED: &str = ".unshared";

/// How a file gets a second name.
type Link = fn(&Path, &Path) -> io::Result<()>;

/// Which state of a board.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "BoardView")]
pub enum View {
    /// As it is in the workspace now.
    #[default]
    Draft,
    /// As it was committed last. It is what others see.
    Published,
}

impl View {
    pub const BOTH: [Self; 2] = [Self::Draft, Self::Published];

    pub fn named(name: &str) -> Option<Self> {
        Self::BOTH.into_iter().find(|view| view.name() == name)
    }

    #[must_use]
    pub const fn other(self) -> Self {
        match self {
            Self::Draft => Self::Published,
            Self::Published => Self::Draft,
        }
    }

    #[must_use]
    pub const fn name(self) -> &'static str {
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
    /// without that, it is gone. A file that the account has already, in either view, is not written again, nor is one of
    /// `beside`: the account's other view, when both are to be put in place in one step.
    pub fn write(&self, account: &str, view: View, head: &Head, files: &[File], beside: Option<&NewView>) -> Result<NewView> {
        let home = self.home(account)?;
        make_real_dirs(&self.data, &home)?;
        let folder = Place::new(&home, view.name()).begin()?;
        let mut copies = self.own_files(&home);
        if let Some(NewView { folder, files, .. }) = beside {
            copies.extend(files.iter().map(|(path, file)| (file.sha256.clone(), folder.path().join(path))));
        }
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
                write_new(&target, text.as_bytes(), false).with_context(|| path.clone())?;
                wrote = true;
            }
            recorded.push((path.clone(), Recorded { sha256: sha256.clone(), bytes: text.len() as u64 }));
            copies.insert(sha256, target);
        }
        if wrote {
            write_new(&folder.path().join(UNSHARED), b"", false)?;
        }
        // The record is on the disk before the swap: it is what finds a file that a power cut damaged.
        let text = record::text(head, recorded.iter().map(|(path, file)| (path.as_str(), file)))?;
        write_new(&folder.path().join(RECORD), text.as_bytes(), true)?;
        Ok(NewView { folder, files: recorded, _home: Home(home) })
    }

    /// A view, each of its files checked. None when there is none.
    pub fn read(&self, account: &str, view: View) -> Result<Option<Stored>> {
        Place::new(self.home(account)?, view.name()).bring_back();
        self.peek(account, view)
    }

    /// The same for another process beside the one that writes: it touches nothing, and in the moment in which a view is
    /// put in the place of another one it finds none.
    pub fn peek(&self, account: &str, view: View) -> Result<Option<Stored>> {
        let folder = self.home(account)?.join(view.name());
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

    /// What a view takes on the disk, with its record; 0 when there is none.
    pub fn size(&self, account: &str, view: View) -> Result<u64> {
        Ok(folder_size(&self.home(account)?.join(view.name()))?)
    }

    /// Every account with a folder.
    pub fn accounts(&self) -> Result<Vec<String>> {
        let names = tilee_disk::names(&self.data.join("users"))?;
        Ok(names.into_iter().filter(|name| !name.starts_with('.')).collect())
    }

    /// Cleans up after interrupted writes of an account, and with `share` gives what it has in common
    /// with others one place on the disk.
    pub fn tidy(&self, account: &str, share: bool) -> Result<Tidied> {
        let home = self.home(account)?;
        let mut done = Tidied::default();
        for view in View::BOTH {
            done.leftovers += Place::new(&home, view.name()).remove_leftovers()?;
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
        Ok(account_folder(&self.data, account)?.join("snapshots"))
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
    folder: NewFolder,
    files: Vec<(String, Recorded)>,
    /// It goes after the folder.
    _home: Home,
}

/// The folder that has an account's views. With the last of them it goes, and that of the account when nothing else is in
/// it: an upload that was on its way while its account was deleted leaves nothing behind.
struct Home(PathBuf);

impl Drop for Home {
    fn drop(&mut self) {
        // A folder with something in it stays.
        if fs::remove_dir(&self.0).is_ok()
            && let Some(account) = self.0.parent()
        {
            let _ = fs::remove_dir(account);
        }
    }
}

impl NewView {
    pub fn files(&self) -> &[(String, Recorded)] {
        &self.files
    }

    /// Puts it in the place of the one in use: two renames and nothing else, so that a caller can do it in
    /// the same step as its last look at whether the account still stands.
    pub fn put_in_place(self) -> io::Result<Replaced> {
        self.folder.put_in_place()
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
