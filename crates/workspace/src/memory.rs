//! `memory/` in a workspace's repository: what the assistants noted, a set of notes for each chat.
//!
//! The repository belongs to `work`, which may rename whatever lies in it. The notes belong to the runner:
//! it alone makes, renames and removes the folders of the sets, and opens to a run only those that the run
//! may use. Two steps put them right, at the start and around every run of an assistant:
//!
//! - [`keep`] makes `memory/` the runner's folder again where somebody put another in its place;
//! - [`settle`] sorts what lies in it into its sets, and opens and closes these.

use std::ffi::{OsStr, OsString};
use std::path::Path;

use rustix::io::Errno;
use serde::{Deserialize, Serialize};

use crate::folder::{Entry, Folder};
use crate::refusal::{About as _, Refusal, Result};

pub(crate) const MEMORY: &str = "memory";
/// The set of the board's own chat, and the folder with a set per tile's or folder's chat.
const BOARD: &str = "board";
const TILES: &str = "tiles";

/// `memory/` and `memory/tiles/`: who reads notes passes through and looks, and only the runner makes,
/// renames or removes anything there, so that no run can put one tile's notes in another's place.
const PASSAGE: u32 = 0o2750;
/// A set that the run going now may use, and every other one, which only the runner gets into.
const OPEN: u32 = 0o2770;
const CLOSED: u32 = 0o2700;

/// Whose the notes are: the runner, and the group of those who may read and write an open set.
#[derive(Clone, Copy)]
pub(crate) struct Owners {
    pub runner: u32,
    pub group: u32,
}

/// Whether a text is the key of a tile or a folder, whose chat has a set of its own.
pub(crate) fn is_key(text: &str) -> bool {
    let plain = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    matches!(text.as_bytes(), [first, rest @ ..] if plain(*first) && rest.len() < 40 && rest.iter().all(|c| plain(*c) || *c == b'-'))
}

/// Whether a path in the repository is `memory/` or one of the folders in it that this module opens and closes.
pub(crate) fn is_place(path: &Path) -> bool {
    let parts: Vec<_> = path.iter().collect();
    match parts.as_slice() {
        [memory] => *memory == MEMORY,
        [memory, set] | [memory, set, _] if *memory == MEMORY => *set == TILES || (*set == BOARD && parts.len() == 2),
        _ => false,
    }
}

/// Which sets are open afterwards.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Notes {
    Closed(Closed),
    Of(RunNotes),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Closed {
    Closed,
}

/// The notes of one run.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RunNotes {
    /// The set of its own chat: a tile's or folder's, or the board's.
    pub own: Option<String>,
    /// Those it may use besides.
    pub read: Read,
    /// Those that are made when they are missing, for the board's chat to pass something on.
    #[serde(default)]
    pub make: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Read {
    All(All),
    Of(Vec<String>),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum All {
    All,
}

impl RunNotes {
    fn checked(&self) -> Result<()> {
        let read: &[String] = if let Read::Of(keys) = &self.read { keys } else { &[] };
        match self.own.iter().chain(read).chain(&self.make).find(|key| !is_key(key)) {
            Some(key) => Err(Refusal::new("EINVAL", format!("not the key of a tile or folder: {key:.80?}"))),
            None => Ok(()),
        }
    }

    fn opens(&self, set: Option<&str>) -> bool {
        match &self.read {
            Read::All(_) => true,
            Read::Of(keys) => set == self.own.as_deref() || set.is_some_and(|set| keys.iter().any(|key| key == set)),
        }
    }
}

/// What [`keep`] did.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kept {
    /// The name that what stood in the place of `memory/` has now.
    pub aside: Option<String>,
    /// The name that the notes had meanwhile.
    pub restored: Option<String>,
    /// A new empty folder was made.
    pub made: bool,
    /// Its group or mode was put right.
    pub mode: bool,
    /// Folders of the runner's left where they are, because there were several.
    pub others: Vec<String>,
}

/// What [`settle`] did.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settled {
    /// How many entries of no set moved into the board's.
    pub moved: usize,
    /// Those that could not be moved: a folder of another user that its group may not write.
    pub stuck: Vec<String>,
}

fn changed(message: impl Into<String>) -> Refusal {
    Refusal::new("EAGAIN", message)
}

fn shown(name: &OsStr) -> String {
    name.to_string_lossy().into_owned()
}

/// What was done to put the notes right and to open some of them.
#[derive(Debug, Serialize, Deserialize)]
pub struct MemoryKept {
    #[serde(flatten)]
    pub kept: Kept,
    #[serde(flatten)]
    pub settled: Settled,
}

/// Puts `memory/` in the image's repository right, and opens the notes of one run or closes all of them. The runner calls
/// this itself, as whose they are.
pub fn open(repository: &Path, notes: &Notes) -> Result<MemoryKept> {
    open_in(&Folder::trusted(repository)?, crate::ids::group("memory")?, notes)
}

pub(crate) fn open_in(repository: &Folder, group: u32, notes: &Notes) -> Result<MemoryKept> {
    let owners = Owners { runner: rustix::process::geteuid().as_raw(), group };
    let kept = keep(repository, owners)?;
    let folder = repository.enter(MEMORY).about(MEMORY)?;
    // `work` may have put another folder there again meanwhile.
    if folder.entry()?.uid() != owners.runner {
        return Err(changed("memory/ changed while the notes were being put in order"));
    }
    Ok(MemoryKept { kept, settled: settle(&folder, owners, Some(notes))? })
}

/// Makes `memory/` in the repository the folder of the notes.
///
/// `work` cannot enter it, but may rename it and make a folder of its own by that name; it cannot move it
/// into another folder (that would change `memory/` itself), nor make a folder of the runner's. So
///
/// - the runner's `memory/` gets its group and mode and stays;
/// - anything else by that name is moved aside, and neither entered nor taken over: what is in it may have
///   been written or read by that user;
/// - then the one folder with the notes' owners at the top of the repository, which is `memory/` under another
///   name, gets its name back; with none, or several, a new empty one is made, and those are closed.
///
/// Each step is checked to be about what was looked at, so that a user who renames meanwhile makes it fail,
/// and never gets a folder of theirs under the name.
pub(crate) fn keep(repo: &Folder, owners: Owners) -> Result<Kept> {
    let mut done = Kept::default();
    if let Ok(memory) = repo.enter(MEMORY)
        && memory.entry()?.uid() == owners.runner
    {
        done.mode = give(&memory, owners.group, PASSAGE)?;
        return Ok(done);
    }
    if let Some(entry) = repo.look(MEMORY)? {
        let kind = if entry.is_folder() { "not-the-runners" } else { "not-a-folder" };
        let aside = repo.free_name(&format!("{MEMORY}.{kind}-{}", entry.written().0))?;
        repo.rename(MEMORY, repo, &aside)?;
        done.aside = Some(aside);
    }
    let mut own: Vec<(OsString, Entry)> = Vec::new();
    for name in repo.names()? {
        if let Some(entry) = repo.look(&name)?
            && name != MEMORY
            && entry.is_folder()
            && (entry.uid(), entry.gid()) == (owners.runner, owners.group)
        {
            own.push((name, entry));
        }
    }
    let put = if let [(name, found)] = own.as_slice() {
        let now = repo.enter(name)?.entry()?;
        if !now.is_same_as(found) || now.uid() != owners.runner {
            return Err(changed(format!("{} changed while memory/ was being put back", name.display())));
        }
        repo.rename(name, repo, MEMORY)?;
        done.restored = Some(shown(name));
        now
    } else {
        for (name, _) in &own {
            let folder = repo.enter(name)?;
            if folder.entry()?.uid() == owners.runner {
                folder.set_mode(CLOSED)?;
            }
            done.others.push(shown(name));
        }
        // Closed to everyone until it has its group and mode.
        repo.make(MEMORY, 0o700)?;
        let folder = repo.enter(MEMORY)?;
        let made = folder.entry()?;
        // Another user's, put in its place meanwhile, is not taken.
        if made.uid() != rustix::process::geteuid().as_raw() {
            return Err(changed("memory/ changed while it was being made"));
        }
        folder.set_owner(Some(owners.runner), Some(owners.group))?;
        folder.set_mode(PASSAGE)?;
        done.made = true;
        made
    };
    // What the name holds now is the folder that was put there.
    let memory = repo.enter(MEMORY)?;
    let now = memory.entry()?;
    if !now.is_same_as(&put) || now.uid() != owners.runner {
        return Err(changed("memory/ changed while it was being put right"));
    }
    give(&memory, owners.group, PASSAGE)?;
    Ok(done)
}

/// Gives a folder its group and mode. Whether that changed anything.
fn give(folder: &Folder, group: u32, mode: u32) -> Result<bool> {
    let other_group = folder.entry()?.gid() != group;
    if other_group {
        folder.set_owner(None, Some(group))?;
    }
    let other_mode = folder.entry()?.mode() != mode;
    if other_mode {
        folder.set_mode(mode)?;
    }
    Ok(other_group || other_mode)
}

/// The runner's folder `name`; None when there is none, or something else.
fn runners(parent: &Folder, name: &str, owners: Owners) -> Result<Option<Folder>> {
    if !parent.look(name)?.is_some_and(|entry| entry.is_folder() && entry.uid() == owners.runner) {
        return Ok(None);
    }
    let folder = parent.enter(name)?;
    if folder.entry()?.uid() != owners.runner {
        return Err(changed(format!("{name} changed while the notes were being put in order")));
    }
    Ok(Some(folder))
}

/// The same, made and closed when it is missing. Anything else by that name gets a free one beside it.
fn runners_or_new(parent: &Folder, name: &str, owners: Owners) -> Result<Folder> {
    if let Some(folder) = runners(parent, name, owners)? {
        return Ok(folder);
    }
    if parent.look(name)?.is_some() {
        parent.rename(name, parent, parent.free_name(name)?)?;
    }
    parent.make(name, 0o700)?;
    let folder = parent.enter(name)?;
    folder.set_owner(Some(owners.runner), Some(owners.group))?;
    folder.set_mode(CLOSED)?;
    Ok(folder)
}

/// Puts the notes in `memory/` in order, and opens those of one run.
///
/// - `memory/board/` holds the notes of the board's chat, `memory/tiles/<key>/` those of the chat of that tile
///   or folder. While a set is closed the kernel lets nobody but the runner into it, whatever path they know.
/// - Everything else in `memory/` and in `memory/tiles/` moves whole into `memory/board/`, whoever put it
///   there. Nothing is entered, written over or removed, and a name that is taken gets a number. It is one
///   rename for each: stopped half-way, the rest moves the next time.
///
/// Without `notes` (the volumes are being prepared, perhaps beside a running workspace) every set stays as open
/// as it is. What is to be closed is closed first.
pub(crate) fn settle(memory: &Folder, owners: Owners, notes: Option<&Notes>) -> Result<Settled> {
    let run = match notes {
        Some(Notes::Of(run)) => Some(run),
        _ => None,
    };
    if let Some(run) = run {
        run.checked()?;
    }
    let mode_for = |set: Option<&str>, now: u32| match notes {
        None => now == OPEN,
        Some(Notes::Closed(_)) => false,
        Some(Notes::Of(run)) => run.opens(set),
    };

    let board = runners_or_new(memory, BOARD, owners)?;
    let tiles = runners_or_new(memory, TILES, owners)?;
    give(&tiles, owners.group, PASSAGE)?;
    for key in run.into_iter().flat_map(|run| run.own.iter().chain(&run.make)) {
        runners_or_new(&tiles, key, owners)?;
    }

    let mut sets = vec![(None, board.again()?)];
    let mut strays: Vec<(&Folder, OsString)> = memory.names()?.into_iter().filter(|name| name != BOARD && name != TILES).map(|name| (memory, name)).collect();
    for name in tiles.names()? {
        let key = name.to_str().filter(|name| is_key(name));
        match key.map(|key| runners(&tiles, key, owners)).transpose()?.flatten() {
            Some(folder) => sets.push((key.map(str::to_owned), folder)),
            None => strays.push((&tiles, name)),
        }
    }
    let mut opened = Vec::new();
    for (set, folder) in &sets {
        let open = mode_for(set.as_deref(), folder.entry()?.mode());
        // The board's is closed too while something moves into it, so that no name is taken meanwhile.
        if !open || (set.is_none() && !strays.is_empty()) {
            give(folder, owners.group, CLOSED)?;
        }
        if open {
            opened.push(folder);
        }
    }

    let mut done = Settled::default();
    for (parent, name) in strays {
        let free = board.free_name(&shown(&name))?;
        match parent.rename(&name, &board, free) {
            Ok(()) => done.moved += 1,
            Err(Errno::ACCESS | Errno::PERM) => done.stuck.push(shown(&name)),
            Err(error) => return Err(error.into()),
        }
    }
    // What could not be moved lies open to every run that gets into memory/.
    if !done.stuck.is_empty() && run.is_some_and(|run| matches!(run.read, Read::Of(_))) {
        let some = done.stuck.iter().take(5).map(String::as_str).collect::<Vec<_>>().join(", ");
        return Err(Refusal::new("EACCES", format!("{some} in memory/ could not be moved to memory/{BOARD}/; making the workspace's container again moves it")));
    }
    for folder in opened {
        give(folder, owners.group, OPEN)?;
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
    use std::path::Path;

    use super::*;

    /// The user of the tests as the runner, and their group as the notes'.
    fn owners() -> Owners {
        Owners { runner: rustix::process::geteuid().as_raw(), group: rustix::process::getegid().as_raw() }
    }

    fn mode(path: impl AsRef<Path>) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    fn of(own: Option<&str>, read: &[&str]) -> Notes {
        Notes::Of(RunNotes { own: own.map(str::to_owned), read: Read::Of(read.iter().map(|&key| key.to_owned()).collect()), make: Vec::new() })
    }

    #[test]
    fn a_link_in_the_place_of_the_notes_is_moved_aside_and_the_notes_get_their_name_back() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Folder::open(dir.path()).unwrap();
        let made = keep(&repo, owners()).unwrap();
        assert!(made.made);
        assert_eq!(mode(dir.path().join(MEMORY)), PASSAGE);
        fs::write(dir.path().join("memory/note.md"), "mine").unwrap();
        fs::rename(dir.path().join(MEMORY), dir.path().join("taken")).unwrap();
        symlink("/etc", dir.path().join(MEMORY)).unwrap();
        let kept = keep(&repo, owners()).unwrap();
        assert_eq!(kept.restored.as_deref(), Some("taken"));
        assert!(kept.aside.unwrap().starts_with("memory.not-a-folder-"));
        assert_eq!(fs::read_to_string(dir.path().join("memory/note.md")).unwrap(), "mine");
        assert_eq!(keep(&repo, owners()).unwrap(), Kept::default(), "nothing is left to do");
    }

    #[test]
    fn of_several_folders_that_could_be_the_notes_none_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["one", "two"] {
            fs::create_dir(dir.path().join(name)).unwrap();
        }
        let kept = keep(&Folder::open(dir.path()).unwrap(), owners()).unwrap();
        assert_eq!((kept.made, kept.others), (true, vec!["one".to_owned(), "two".to_owned()]));
        assert_eq!((mode(dir.path().join("one")), mode(dir.path().join("two"))), (CLOSED, CLOSED));
    }

    #[test]
    fn a_run_finds_its_own_notes_open_and_every_other_set_closed() {
        let dir = tempfile::tempdir().unwrap();
        let memory = Folder::open(dir.path()).unwrap();
        fs::create_dir_all(dir.path().join("tiles/weather")).unwrap();
        settle(&memory, owners(), Some(&of(Some("todo"), &["weather"]))).unwrap();
        assert_eq!(mode(dir.path().join("tiles")), PASSAGE);
        assert_eq!([mode(dir.path().join("board")), mode(dir.path().join("tiles/todo")), mode(dir.path().join("tiles/weather"))], [CLOSED, OPEN, OPEN]);
        // Looked at while a run goes, each stays as it is.
        settle(&memory, owners(), None).unwrap();
        assert_eq!([mode(dir.path().join("board")), mode(dir.path().join("tiles/todo"))], [CLOSED, OPEN]);
        settle(&memory, owners(), Some(&Notes::Closed(Closed::Closed))).unwrap();
        assert_eq!([mode(dir.path().join("tiles/todo")), mode(dir.path().join("tiles/weather"))], [CLOSED, CLOSED]);
        assert!(settle(&memory, owners(), Some(&of(Some("../board"), &[]))).unwrap_err().is("EINVAL"));
    }

    #[test]
    fn what_belongs_to_no_set_moves_into_the_boards_and_replaces_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let memory = Folder::open(dir.path()).unwrap();
        fs::create_dir_all(dir.path().join("board")).unwrap();
        fs::create_dir_all(dir.path().join("tiles/Not A Key")).unwrap();
        fs::write(dir.path().join("board/facts.md"), "kept").unwrap();
        fs::write(dir.path().join("facts.md"), "stray").unwrap();
        let done = settle(&memory, owners(), Some(&Notes::Of(RunNotes { own: None, read: Read::All(All::All), make: vec!["todo".into()] }))).unwrap();
        assert_eq!((done.moved, done.stuck.len()), (2, 0));
        assert_eq!(fs::read_to_string(dir.path().join("board/facts.md")).unwrap(), "kept");
        assert_eq!(fs::read_to_string(dir.path().join("board/facts.md-2")).unwrap(), "stray");
        assert!(dir.path().join("board/Not A Key").is_dir());
        assert_eq!(fs::metadata(dir.path().join("tiles/todo")).unwrap().uid(), owners().runner);
    }

    #[test]
    fn the_notes_of_a_run_are_read_as_the_runner_writes_them() {
        for (text, fits) in [
            (r#""closed""#, true),
            (r#"{"own":null,"read":"all"}"#, true),
            (r#"{"own":"todo","read":["weather"],"make":["x"]}"#, true),
            (r#""open""#, false),
            (r#"{"own":"todo"}"#, false),
        ] {
            assert_eq!(serde_json::from_str::<Notes>(text).is_ok(), fits, "{text}");
        }
        assert!(is_key("a-1") && is_key(&"k".repeat(40)));
        assert!(!is_key("") && !is_key("-a") && !is_key("A") && !is_key(&"k".repeat(41)));
    }
}
