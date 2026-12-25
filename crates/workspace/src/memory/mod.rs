//! `memory/` in a workspace's repository: what the assistants noted, a set of notes for each chat.
//!
//! The repository belongs to `work`, which may rename whatever lies in it, and put a folder of its own in the place of
//! `memory/`. The notes belong to the runner: it alone makes, renames and removes the folders of the sets, opens to a run
//! only those that the run may use, and gets into a closed one too. So nothing below `memory/` is read or written unless
//! the folder, as it was opened, is the runner's. No link is followed.

mod order;
mod owner;
mod pages;

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;
use tilee_rules::names::TileName;
use tilee_rules::notes::{Found, MARKS_FILE, OtherSet, Step};

pub use order::{Kept, Settled};
pub(crate) use order::{Opens, Owners, is_place, keep, settle};
pub use owner::{Asked, OwnersNotes};
pub use pages::Pages;

use crate::folder::Folder;
use crate::refusal::{About as _, Result};
use crate::repo::{Repo, Results, if_there};

pub(crate) const MEMORY: &str = "memory";
/// The set of the board's own chat, and the folder with a set per tile's or folder's chat.
const BOARD: &str = "board";
const TILES: &str = "tiles";

/// The rights of a page that the runner writes: whoever may use the set may change it.
const PAGE: u32 = 0o664;

/// The folder of a set in the repository: a tile's or folder's, by its name, or the board's.
pub fn folder_of(set: Option<&str>) -> String {
    set.map_or_else(|| format!("{MEMORY}/{BOARD}"), |tile| format!("{MEMORY}/{TILES}/{tile}"))
}

/// The notes of one run.
#[derive(Clone, Debug, Deserialize)]
pub struct RunNotes {
    /// The set of its own chat: a tile's or folder's, or the board's.
    #[serde(deserialize_with = "Option::deserialize")]
    pub own: Option<TileName>,
    /// Those it may use besides.
    pub read: Read,
    /// Those that are made when they are missing, for the board's chat to pass something on.
    #[serde(default)]
    pub make: Vec<TileName>,
    /// It is to look through them and to change none.
    #[serde(default, rename = "look")]
    pub only_looks: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum Read {
    All(All),
    Of(Vec<TileName>),
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum All {
    All,
}

impl RunNotes {
    /// Those of a run in the board's own chat, which may use all of them.
    pub const BOARD: Self = Self { own: None, read: Read::All(All::All), make: Vec::new(), only_looks: false };

    fn opens(&self, set: Option<&TileName>) -> bool {
        match &self.read {
            Read::All(_) => true,
            Read::Of(names) => set == self.own.as_ref() || set.is_some_and(|set| names.contains(set)),
        }
    }
}

/// The notes in a repository, for the runner, whose they are. It takes the disk's time.
#[derive(Clone, Debug)]
pub struct Memory(PathBuf);

impl Memory {
    pub fn of(repository: PathBuf) -> Self {
        Self(repository)
    }

    /// Puts all of it right, and opens the notes of one run, or closes every set.
    pub fn open_for(&self, run: Option<&RunNotes>) -> Result<(Kept, Settled)> {
        let repository = Folder::trusted(&self.0)?;
        let owners = Owners { runner: me(), group: crate::ids::group("memory")? };
        let kept = keep(&repository, owners)?;
        let folder = repository.enter(MEMORY).about(MEMORY)?;
        // `work` may have put another folder there again meanwhile.
        if folder.entry()?.uid() != owners.runner {
            return Err(order::changed("memory/ changed while the notes were being put in order"));
        }
        Ok((kept, settle(&folder, owners, run.map_or(Opens::None, Opens::For))?))
    }

    /// A set as its owner sees it, and what of it cannot be shown.
    pub fn read(&self, set: Option<&TileName>) -> Result<Found> {
        let folder = folder_of(set.map(|tile| &**tile));
        let folder = if_there(self.files()?.folder(&folder)).about(folder)?;
        folder.as_ref().map_or_else(|| Ok(Found::default()), pages::read)
    }

    /// The sets beside the board's that hold anything.
    pub fn others(&self) -> Result<Vec<OtherSet>> {
        let files = self.files()?;
        let mut others = Vec::new();
        for tile in self.tiles(&files)? {
            // One that cannot be read holds nothing that could be shown.
            let Ok(names) = files.folder(&folder_of(Some(&tile))).and_then(|folder| Ok(folder.names()?)) else { continue };
            let count = names.iter().filter(|name| *name != MARKS_FILE).count();
            if count > 0 {
                others.push(OtherSet { key: tile.to_string(), files: count.try_into().unwrap_or(u32::MAX) });
            }
        }
        Ok(others)
    }

    /// Changes a set. False when some of it cannot be deleted: a command of an assistant closed a folder to everybody
    /// else.
    pub fn carry_out(&self, set: Option<&TileName>, step: &Step) -> Result<bool> {
        let (files, folder) = (self.files()?, folder_of(set.map(|tile| &**tile)));
        match step {
            Step::Write { path, text } => {
                let path = format!("{folder}/{path}");
                files.write(&path, text.as_bytes(), PAGE, order::OPEN).about(path).map(|()| true)
            }
            Step::Remove { path } => is_gone(files.remove(&format!("{folder}/{path}"), true)),
            Step::Clear => {
                let Some(open) = if_there(files.folder(&folder))? else { return Ok(true) };
                // As much as can be.
                let removed: Vec<_> = open.names()?.iter().map(|name| is_gone(open.remove(name))).collect();
                removed.into_iter().try_fold(true, |all, gone| Ok(all && gone?))
            }
        }
    }

    /// Every page of every set as it is now.
    pub fn pages(&self) -> Result<Pages> {
        let sets = std::iter::once(None).chain(self.tiles(&self.files()?)?.into_iter().map(Some));
        sets.map(|set| Ok((set.clone(), self.read(set.as_ref())?.files.into_iter().collect()))).collect::<Result<BTreeMap<_, _>>>().map(Pages)
    }

    /// Puts back every page that is no longer as it was, and gives the folders of the sets where that was so. A page whose
    /// name is taken by something else now gets one that is free. Nothing is deleted: what is new stays.
    pub fn put_back(&self, was: &Pages) -> Result<Vec<String>> {
        let mut changed = Vec::new();
        for (set, pages) in &was.0 {
            let folder = folder_of(set.as_deref());
            if pages::put_back(&self.files()?, &folder, self.read(set.as_ref())?.files.into_iter().collect(), pages)? {
                changed.push(format!("{folder}/"));
            }
        }
        Ok(changed)
    }

    /// Does what the repository's helper does ([`crate::repo`]) with what lies among the notes, where that one does not get.
    pub fn answer(&self, ops: Vec<Value>) -> Result<Results> {
        Ok(self.files()?.answer(ops))
    }

    /// The files of the repository, for one whose `memory/` is the runner's.
    fn files(&self) -> Result<Repo> {
        Ok(Repo::new(Folder::trusted(&self.0)?, Some(me())))
    }

    /// The tiles and folders with a set of their own.
    fn tiles(&self, files: &Repo) -> Result<Vec<TileName>> {
        let Some(folder) = if_there(files.folder(&format!("{MEMORY}/{TILES}")))? else { return Ok(Vec::new()) };
        let mut tiles = Vec::new();
        for name in folder.names()? {
            let name = name.to_str().and_then(|name| TileName::try_from(name).ok());
            if let Some(name) = name
                && folder.look(&*name)?.is_some_and(|entry| entry.is_folder())
            {
                tiles.push(name);
            }
        }
        Ok(tiles)
    }
}

fn is_gone<T>(removed: Result<T>) -> Result<bool> {
    match removed {
        Err(refusal) if refusal.is("EACCES") || refusal.is("EPERM") => Ok(false),
        removed => removed.map(|_| true),
    }
}

fn me() -> u32 {
    rustix::process::geteuid().as_raw()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use serde_json::json;
    use tempfile::TempDir;
    use tilee_rules::notes::FILE_BYTES_MAX;

    use super::*;

    /// A repository with these files in the board's notes.
    fn board(files: &[(&str, &str)]) -> (TempDir, Memory) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("memory/board")).unwrap();
        for (name, text) in files {
            let file = dir.path().join("memory/board").join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let memory = Memory::of(dir.path().to_owned());
        (dir, memory)
    }

    fn files(found: Found) -> Vec<(String, String)> {
        found.files
    }

    fn has(files: &[(&str, &str)]) -> Vec<(String, String)> {
        files.iter().map(|(name, text)| ((*name).to_owned(), (*text).to_owned())).collect()
    }

    #[test]
    fn a_set_is_read_within_its_bounds_and_the_rest_is_named() {
        let big = "x".repeat(FILE_BYTES_MAX + 1);
        let all = [
            ("one.md", "1"),
            ("two.txt", "22"),
            ("big.md", &big),
            ("nul.md", "\0"),
            ("tool.js", ""),
            (".x.tmp", ""),
            (MARKS_FILE, "{}"),
            ("a/b/three.md", "3"),
            ("a/b/c/d.md", "4"),
        ];
        let (dir, memory) = board(&all);
        symlink("one.md", dir.path().join("memory/board/link.md")).unwrap();
        fs::write(dir.path().join("memory/board/turned\u{202e}.md"), "").unwrap();
        let found = memory.read(None).unwrap();
        assert_eq!((found.is_there, &*found.marks, found.more), (true, "{}", 1));
        let left: Vec<_> = found.left.iter().map(|left| format!("{} {}", left.path, left.why)).collect();
        assert_eq!(left, ["a/b/c folder", "big.md size", "link.md link", "nul.md text", "tool.js kind"]);
        assert_eq!(files(found), has(&[("a/b/three.md", "3"), ("one.md", "1"), ("two.txt", "22")]));
        assert!(!memory.read(Some(&"plants".try_into().unwrap())).unwrap().is_there);
    }

    #[test]
    fn a_set_is_changed_and_the_others_are_counted() {
        let (dir, memory) = board(&[("one.md", "1"), ("a/two.md", "2")]);
        let plants = TileName::try_from("plants").unwrap();
        for folder in ["plants", "empty", "marks", "Not a tile"] {
            fs::create_dir_all(dir.path().join("memory/tiles").join(folder)).unwrap();
        }
        fs::write(dir.path().join("memory/tiles/marks").join(MARKS_FILE), "{}").unwrap();
        fs::write(dir.path().join("memory/tiles/Not a tile/x.md"), "").unwrap();
        for step in
            [Step::Write { path: "b/new.md".into(), text: "new".into() }, Step::Write { path: "gone.md".into(), text: String::new() }, Step::Remove { path: "gone.md".into() }]
        {
            assert!(memory.carry_out(Some(&plants), &step).unwrap());
        }
        assert_eq!(files(memory.read(Some(&plants)).unwrap()), has(&[("b/new.md", "new")]));
        let mode = |path: &str| fs::metadata(dir.path().join(path)).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode("memory/tiles/plants/b"), mode("memory/tiles/plants/b/new.md")), (0o770, 0o664));
        let others: Vec<_> = memory.others().unwrap().into_iter().map(|other| (other.key, other.files)).collect();
        assert_eq!(others, [("plants".to_owned(), 1)]);
        assert!(memory.carry_out(Some(&plants), &Step::Remove { path: "../x".into() }).unwrap_err().is("EINVAL"));
        assert!(memory.carry_out(None, &Step::Clear).unwrap());
        assert_eq!((files(memory.read(None).unwrap()), dir.path().join("memory/board").is_dir()), (vec![], true));
    }

    #[test]
    fn a_page_comes_back_as_it_was_beside_whatever_has_its_name_now() {
        let (dir, memory) = board(&[("emil.md", "Emil"), ("a/emil.md", "another"), ("emil-put-back-2.md", "one of its own"), ("same.md", "same")]);
        let was = memory.pages().unwrap();
        assert_eq!(memory.put_back(&was).unwrap(), [""; 0]);
        let folder = dir.path().join("memory/board");
        for page in ["emil.md", "a/emil.md", "emil-put-back-2.md"] {
            fs::remove_file(folder.join(page)).unwrap();
        }
        // A folder has the name of the first, and a file that of the other's folder.
        fs::create_dir(folder.join("emil.md")).unwrap();
        fs::remove_dir(folder.join("a")).unwrap();
        fs::write(folder.join("a"), "a file now").unwrap();
        fs::write(folder.join("new.md"), "new").unwrap();
        assert_eq!(memory.put_back(&was).unwrap(), ["memory/board/"]);
        let now = has(&[("emil-put-back-2.md", "one of its own"), ("emil-put-back-3.md", "Emil"), ("emil-put-back.md", "another"), ("new.md", "new"), ("same.md", "same")]);
        assert_eq!(files(memory.read(None).unwrap()), now);
        // One that ended before it knew that it was through leaves nothing twice.
        memory.put_back(&was).unwrap();
        assert_eq!(files(memory.read(None).unwrap()), now);
    }

    #[test]
    fn the_pages_are_kept_in_a_file_that_leads_nowhere_else() {
        let (dir, memory) = board(&[("emil.md", "Emil")]);
        fs::create_dir_all(dir.path().join("memory/tiles/plants")).unwrap();
        let pages = memory.pages().unwrap();
        let kept = serde_json::to_value(&pages).unwrap();
        assert_eq!(kept, json!({ "memory/board": { "emil.md": "RW1pbA==" }, "memory/tiles/plants": {} }));
        assert_eq!(serde_json::from_value::<Pages>(kept).unwrap(), pages);
        for other in [json!({ "widgets/a": {} }), json!({ "memory/tiles/../board": {} }), json!({ "memory/board": { "a.md": "?" } })] {
            assert!(serde_json::from_value::<Pages>(other).is_err());
        }
    }

    #[test]
    fn nothing_is_read_where_somebody_else_put_a_folder() {
        let (dir, memory) = board(&[("one.md", "1")]);
        fs::rename(dir.path().join("memory"), dir.path().join("taken")).unwrap();
        symlink("taken", dir.path().join("memory")).unwrap();
        assert!(memory.read(None).unwrap_err().is("ELOOP"));
        if rustix::process::geteuid().is_root() {
            fs::remove_file(dir.path().join("memory")).unwrap();
            fs::create_dir_all(dir.path().join("memory/board")).unwrap();
            std::os::unix::fs::chown(dir.path().join("memory"), Some(4242), None).unwrap();
            assert!(memory.read(None).unwrap_err().is("EPERM"));
            assert!(memory.carry_out(None, &Step::Write { path: "a.md".into(), text: String::new() }).unwrap_err().is("EPERM"));
        }
    }
}
