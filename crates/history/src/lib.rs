//! The last states of a board that lives on the hub, so that its person can go back to one, as the
//! repository of a workspace allows.
//!
//! In `users/<account>/hub-history/`: `revisions.json` has the states, newest first, each naming its files
//! by the SHA-256 of their content; `blobs/<sha256>` has each content once, however many states hold it;
//! `taken.json` says which tiles the board took from the library, and with which files. A state is there
//! once `revisions.json` names it, and by then all its files are; a file goes with the last state that
//! names it.
//!
//! The calls that write for one account come one after another; the caller sees to that. Reads may come at
//! any time: every file is replaced whole.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::PathBuf;

use anyhow::{Context, Result, ensure};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tilee_disk::{account_folder, folder_size, make_real_dirs, names, regular_file, remove, replace, sha256, unless_gone};

/// How many states a board keeps.
pub const STATES: usize = 20;
/// How many tiles the board remembers it took.
const TAKEN: usize = 1000;
/// What is kept of a state's message and its author, in characters, and how many tiles it names as changed.
const MESSAGE: usize = 500;
const AUTHOR: usize = 120;
const CHANGED: usize = 200;

const STATES_FILE: &str = "revisions.json";
const TAKEN_FILE: &str = "taken.json";
const BLOBS: &str = "blobs";

/// A state of the board.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct State {
    /// 40 hexadecimal digits, as the id of a commit: the page and a restore name it so.
    pub id: String,
    pub at: String,
    /// What made it, as the message of a commit.
    pub message: String,
    pub author: String,
    /// The tiles whose files it changed.
    pub widgets: Vec<String>,
    /// Every file of the board by its path, as the SHA-256 of its content.
    pub files: BTreeMap<String, String>,
}

/// What a new state is called and what made it.
pub struct Head<'a> {
    pub id: &'a str,
    pub at: &'a str,
    pub message: &'a str,
    pub author: &'a str,
}

/// A tile that the board took: the entry of the library it came from, and the SHA-256 of its two files then.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Taken {
    pub entry: String,
    pub html: String,
    pub manifest: String,
}

pub struct History {
    data: PathBuf,
}

impl History {
    /// The histories below the hub's data folder. Nothing is made there before the first write.
    pub fn new(data: impl Into<PathBuf>) -> Self {
        Self { data: data.into() }
    }

    /// The states that are kept, newest first; none when there is no history, or none that reads.
    pub fn states(&self, account: &str) -> Result<Vec<State>> {
        let states: Vec<Box<RawValue>> = self.read(account, STATES_FILE)?.unwrap_or_default();
        let whole = |state: &State| is_hex(&state.id, 40) && state.files.values().all(|hash| is_hex(hash, 64));
        Ok(states.iter().filter_map(|state| serde_json::from_str(state.get()).ok()).filter(whole).take(STATES).collect())
    }

    /// The text that is kept under a SHA-256, when it is what its name says.
    pub fn text(&self, account: &str, hash: &str) -> Result<Option<String>> {
        if !is_hex(hash, 64) {
            return Ok(None);
        }
        let Some((file, _)) = regular_file(&self.folder(account)?.join(BLOBS), hash) else { return Ok(None) };
        let bytes = unless_gone(fs::read(file), Vec::new())?;
        Ok((sha256(&bytes) == hash).then(|| String::from_utf8(bytes).ok()).flatten())
    }

    /// Adds a state as the newest. The oldest beyond [`STATES`] go, and the files that only they had.
    pub fn record<'a>(&self, account: &str, head: &Head, files: impl IntoIterator<Item = (&'a str, &'a str)>) -> Result<()> {
        ensure!(is_hex(head.id, 40), "a state of the history is named by 40 hexadecimal digits");
        let folder = self.make_folder(account)?;
        let mut named = BTreeMap::new();
        for (path, text) in files {
            let hash = sha256(text.as_bytes());
            // One of another length is what a power cut left of it.
            let there = regular_file(&folder, &format!("{BLOBS}/{hash}")).is_some_and(|(_, meta)| meta.len() == text.len() as u64);
            if !there {
                replace(&folder.join(BLOBS).join(&hash), text.as_bytes()).with_context(|| path.to_owned())?;
            }
            named.insert(path.to_owned(), hash);
        }
        let mut states = self.states(account)?;
        let widgets = changed(states.first().map(|state| &state.files), &named);
        let first = |text: &str, most| text.chars().take(most).collect();
        states.insert(0, State { id: head.id.into(), at: head.at.into(), message: first(head.message, MESSAGE), author: first(head.author, AUTHOR), widgets, files: named });
        states.truncate(STATES);
        self.keep(account, &states)
    }

    /// The oldest states go until the history takes at most `most` bytes; the newest always stays.
    pub fn trim(&self, account: &str, most: u64) -> Result<()> {
        let mut states = self.states(account)?;
        while states.len() > 1 && self.size(account)? > most {
            states.pop();
            self.keep(account, &states)?;
        }
        Ok(())
    }

    /// What the history takes on the disk.
    pub fn size(&self, account: &str) -> Result<u64> {
        Ok(folder_size(&self.folder(account)?)?)
    }

    /// Forgets the whole history.
    pub fn clear(&self, account: &str) -> Result<()> {
        Ok(remove(&self.folder(account)?)?)
    }

    /// The tiles the board took, by their names, the longest known first.
    pub fn taken(&self, account: &str) -> Result<IndexMap<String, Taken>> {
        let taken: IndexMap<String, Box<RawValue>> = self.read(account, TAKEN_FILE)?.unwrap_or_default();
        let taken = taken.into_iter().filter_map(|(name, tile)| Some((name, serde_json::from_str(tile.get()).ok()?)));
        Ok(taken.filter(|(_, tile): &(_, Taken)| is_hex(&tile.html, 64) && is_hex(&tile.manifest, 64)).collect())
    }

    /// The board took the tile `name` from `entry` with these two files. That stays known when the tile is
    /// removed, since a restore puts the same files back.
    pub fn note_taken(&self, account: &str, name: &str, entry: &str, html: &str, manifest: &str) -> Result<()> {
        let folder = self.make_folder(account)?;
        let mut taken = self.taken(account)?;
        taken.shift_remove(name);
        taken.insert(name.to_owned(), Taken { entry: entry.to_owned(), html: sha256(html.as_bytes()), manifest: sha256(manifest.as_bytes()) });
        let forgotten = taken.len().saturating_sub(TAKEN);
        taken.drain(..forgotten);
        Ok(replace(&folder.join(TAKEN_FILE), &serde_json::to_vec(&taken)?)?)
    }

    fn folder(&self, account: &str) -> Result<PathBuf> {
        Ok(account_folder(&self.data, account)?.join("hub-history"))
    }

    fn make_folder(&self, account: &str) -> Result<PathBuf> {
        let folder = self.folder(account)?;
        make_real_dirs(&self.data, &folder.join(BLOBS))?;
        Ok(folder)
    }

    fn read<T: for<'a> Deserialize<'a>>(&self, account: &str, name: &str) -> Result<Option<T>> {
        let Some((file, _)) = regular_file(&self.folder(account)?, name) else { return Ok(None) };
        let text = unless_gone(fs::read(file), Vec::new())?;
        Ok(serde_json::from_slice(&text).ok())
    }

    /// Writes the states down, and removes what none of them names.
    fn keep(&self, account: &str, states: &[State]) -> Result<()> {
        let folder = self.folder(account)?;
        replace(&folder.join(STATES_FILE), &serde_json::to_vec(states)?)?;
        let named: HashSet<&str> = states.iter().flat_map(|state| state.files.values().map(String::as_str)).collect();
        let blobs = folder.join(BLOBS);
        for name in names(&blobs)?.iter().filter(|name| !named.contains(name.as_str())) {
            remove(&blobs.join(name))?;
        }
        Ok(())
    }
}

fn is_hex(text: &str, len: usize) -> bool {
    text.len() == len && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The tiles whose files differ between two states.
fn changed(before: Option<&BTreeMap<String, String>>, after: &BTreeMap<String, String>) -> Vec<String> {
    let none = BTreeMap::new();
    let before = before.unwrap_or(&none);
    let differ = before.keys().chain(after.keys()).filter(|path| before.get(*path) != after.get(*path));
    let widgets: BTreeSet<&str> = differ.filter_map(|path| path.strip_prefix("widgets/")?.split_once('/')).map(|(widget, _)| widget).collect();
    widgets.into_iter().take(CHANGED).map(str::to_owned).collect()
}
