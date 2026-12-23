//! A folder that is replaced as a whole.
//!
//! The new one is made beside the one in use and swapped in with two renames. A crash leaves the old
//! one, the new one, or, between the two renames, the old one under another name, from where
//! [`Place::bring_back`] returns it. What is made beside a place is called `.incoming-<name>-<random>`,
//! and what it replaced `.old-<name>-<random>`.

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use tempfile::TempDir;

use crate::files::{names, remove_if_older, unless_gone};

const INCOMING: &str = ".incoming-";
const OLD: &str = ".old-";
/// What an interrupted write left goes once it is this old: a younger one may be a write still going.
const LEFTOVER: Duration = Duration::from_secs(10 * 60);

/// Where a folder stands, or will.
pub struct Place {
    home: PathBuf,
    name: String,
}

impl Place {
    /// `name` in the folder `home`; a plain name that begins with no dot.
    pub fn new(home: impl Into<PathBuf>, name: impl Into<String>) -> Self {
        Self { home: home.into(), name: name.into() }
    }

    /// The places in `home` beside which an interrupted write left something.
    pub fn interrupted(home: &Path) -> io::Result<Vec<Self>> {
        let mut places: Vec<String> = names(home)?
            .iter()
            .filter_map(|name| name.strip_prefix(INCOMING).or_else(|| name.strip_prefix(OLD))?.rsplit_once('-'))
            .map(|(name, _random)| name.to_owned())
            .collect();
        places.sort_unstable();
        places.dedup();
        Ok(places.into_iter().map(|name| Self::new(home, name)).collect())
    }

    pub fn folder(&self) -> PathBuf {
        self.home.join(&self.name)
    }

    /// A new folder for this place, empty; `home` is there. Dropped before it is put in place, it is removed.
    pub fn begin(&self) -> io::Result<NewFolder> {
        let folder = tempfile::Builder::new().prefix(&format!("{INCOMING}{}-", self.name)).tempdir_in(&self.home)?;
        Ok(NewFolder { folder, place: self.folder() })
    }

    /// Takes the folder away; None when there is none.
    pub fn clear(&self) -> io::Result<Option<Replaced>> {
        // Under the name of an unfinished one, so that nothing brings it back.
        let aside = self.begin()?.folder;
        match fs::rename(self.folder(), aside.path()) {
            Ok(()) => Ok(Some(Replaced(Some(aside.keep())))),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Returns the old folder when a swap ended between its two renames.
    pub fn bring_back(&self) {
        if fs::symlink_metadata(self.folder()).is_ok() {
            return;
        }
        if let Some(old) = self.beside(OLD).unwrap_or_default().pop() {
            // Another process may have been first.
            let _ = fs::rename(old, self.folder());
        }
    }

    /// Removes what interrupted writes left. How many folders that were.
    pub fn remove_leftovers(&self) -> io::Result<u32> {
        let mut leftovers = self.beside(INCOMING)?;
        // An old folder without its successor is what bring_back needs.
        if self.folder().exists() {
            leftovers.extend(self.beside(OLD)?);
        }
        let mut removed = 0;
        for folder in leftovers {
            removed += u32::from(remove_if_older(&folder, SystemTime::now() - LEFTOVER)?);
        }
        Ok(removed)
    }

    fn beside(&self, kind: &str) -> io::Result<Vec<PathBuf>> {
        let mine = |name: &String| name.strip_prefix(kind).and_then(|rest| rest.rsplit_once('-')).is_some_and(|(name, _random)| name == self.name);
        Ok(names(&self.home)?.into_iter().filter(mine).map(|name| self.home.join(name)).collect())
    }
}

/// A folder that nobody sees yet.
pub struct NewFolder {
    folder: TempDir,
    place: PathBuf,
}

impl NewFolder {
    pub fn path(&self) -> &Path {
        self.folder.path()
    }

    /// Puts it in the place of the one in use: two renames and nothing else, so that a caller can do it in
    /// the same step as its last look at whether it still should.
    pub fn put_in_place(self) -> io::Result<Replaced> {
        let name = self.path().file_name().unwrap_or_default().to_string_lossy().replacen(INCOMING, OLD, 1);
        let aside = self.path().with_file_name(name);
        let replaces = match fs::rename(&self.place, &aside) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => return Err(error),
        };
        if let Err(error) = fs::rename(self.path(), &self.place) {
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

/// The folder that was in the place before.
#[must_use = "it stays on the disk until it is removed"]
pub struct Replaced(Option<PathBuf>);

impl Replaced {
    pub fn remove(self) -> io::Result<()> {
        self.0.map_or(Ok(()), |folder| unless_gone(fs::remove_dir_all(folder), ()))
    }
}
