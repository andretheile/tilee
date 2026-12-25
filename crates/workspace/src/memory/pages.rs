//! The files of a set of notes: reading them for the one whose notes they are, and putting pages back.

use std::collections::{BTreeMap, HashSet};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::ser::SerializeMap as _;
use serde::{Deserialize, Serialize, Serializer};
use tilee_rules::names::TileName;
use tilee_rules::notes::{BYTES_MAX, DEPTH_MAX, FILE_BYTES_MAX, FILES_MAX, Found, Left, LeftWhy, MARKS_FILE};
use tilee_rules::text::is_hidden;

use super::{MEMORY, PAGE, TILES, folder_of, order};
use crate::folder::{Entry, Folder, Kind, OpenFile};
use crate::refusal::{Refusal, Result};
use crate::repo::{Repo, if_there};

/// So many files that cannot be shown are named.
const LEFT_MAX: usize = 200;
/// So many entries of a set are looked at.
const ENTRIES_MAX: usize = 20_000;
/// The most bytes of the file with the suggestions.
const MARKS_BYTES_MAX: u64 = 512 * 1024;
/// The most bytes of a file's name.
const NAME_MAX: usize = 255;

/// The text of each page, by its path in the set.
type Texts = BTreeMap<String, String>;

/// Every page there was at one time, by its set.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Pages(pub(super) BTreeMap<Option<TileName>, Texts>);

impl Pages {
    /// No set has any.
    pub fn is_empty(&self) -> bool {
        self.0.values().all(BTreeMap::is_empty)
    }
}

/// In a file: the texts in base64, by the folder of the set.
impl Serialize for Pages {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut sets = serializer.serialize_map(Some(self.0.len()))?;
        for (set, texts) in &self.0 {
            let texts: BTreeMap<_, _> = texts.iter().map(|(path, text)| (path, BASE64.encode(text))).collect();
            sets.serialize_entry(&folder_of(set.as_deref()), &texts)?;
        }
        sets.end()
    }
}

impl<'de> Deserialize<'de> for Pages {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let set = |folder: &str| {
            if folder == folder_of(None) {
                return Some(None);
            }
            let tile = folder.strip_prefix(MEMORY)?.strip_prefix('/')?.strip_prefix(TILES)?.strip_prefix('/')?;
            TileName::try_from(tile).ok().map(Some)
        };
        let text = |text: String| String::from_utf8(BASE64.decode(text).ok()?).ok();
        let sets = BTreeMap::<String, BTreeMap<String, String>>::deserialize(deserializer)?.into_iter().map(|(folder, texts)| {
            let texts = texts.into_iter().map(|(path, encoded)| Some((path, text(encoded)?))).collect::<Option<_>>()?;
            Some((set(&folder)?, texts))
        });
        sets.collect::<Option<_>>().map(Self).ok_or_else(|| serde::de::Error::custom("not the pages of the notes"))
    }
}

/// The plain text files of a set, as many as may be read, and what else is there.
pub(super) fn read(set: &Folder) -> Result<Found> {
    let mut reading = Reading { room: BYTES_MAX as u64, seen: 0, found: Found { is_there: true, ..Found::default() } };
    reading.folder(set, "", 1)?;
    Ok(reading.found)
}

struct Reading {
    /// So many bytes more.
    room: u64,
    seen: usize,
    found: Found,
}

impl Reading {
    /// Reads those of a folder of the set, and of the folders in it. False when enough was seen.
    fn folder(&mut self, folder: &Folder, above: &str, depth: usize) -> Result<bool> {
        for name in folder.names()? {
            self.seen += 1;
            if self.seen > ENTRIES_MAX {
                self.found.more += 1;
                return Ok(false);
            }
            // A name that is no text cannot be shown, and not named either.
            let Some(name) = name.to_str().filter(|name| !name.contains(is_hidden)) else {
                self.found.more += 1;
                continue;
            };
            // What a command is writing just now: neither a note nor in anyone's way.
            if name == ".notes.lock" || (name.starts_with('.') && name.ends_with(".tmp")) {
                continue;
            }
            let path = format!("{above}{name}");
            if path == MARKS_FILE
                && let Ok(Some(marks)) = folder.open_file(name).map_err(Refusal::from).and_then(|open| plain(open, MARKS_BYTES_MAX))
            {
                self.found.marks = String::from_utf8_lossy(&marks).into_owned();
                continue;
            }
            let Some(entry) = folder.look(name)? else { continue };
            if entry.is_folder() {
                if depth > DEPTH_MAX {
                    self.leave(path, LeftWhy::Folder);
                    continue;
                }
                let Ok(inner) = folder.enter(name) else {
                    self.leave(path, LeftWhy::Closed);
                    continue;
                };
                if !self.folder(&inner, &format!("{path}/"), depth + 1)? {
                    return Ok(false);
                }
                continue;
            }
            match self.file(folder, name, &entry) {
                Ok(text) => self.found.files.push((path, text)),
                Err(why) => self.leave(path, why),
            }
        }
        Ok(true)
    }

    fn file(&mut self, folder: &Folder, name: &str, entry: &Entry) -> Result<String, LeftWhy> {
        let is_text = |name: &str| !name.starts_with('.') && (name.ends_with(".md") || name.ends_with(".txt"));
        match entry.kind() {
            Kind::Link => return Err(LeftWhy::Link),
            Kind::File if is_text(name) => {}
            _ => return Err(LeftWhy::Kind),
        }
        if entry.size() > FILE_BYTES_MAX as u64 {
            return Err(LeftWhy::Size);
        }
        if self.found.files.len() >= FILES_MAX || entry.size() > self.room {
            return Err(LeftWhy::Many);
        }
        let open = folder.open_file(name).map_err(|_| LeftWhy::Closed)?;
        let data = plain(open, FILE_BYTES_MAX as u64).map_err(|_| LeftWhy::Closed)?.ok_or(LeftWhy::Size)?;
        let text = String::from_utf8(data).ok().filter(|text| !text.contains('\0')).ok_or(LeftWhy::Text)?;
        self.room = self.room.saturating_sub(text.len() as u64);
        Ok(text)
    }

    fn leave(&mut self, path: String, why: LeftWhy) {
        if self.found.left.len() < LEFT_MAX {
            self.found.left.push(Left { path, why });
        } else {
            self.found.more += 1;
        }
    }
}

/// The bytes of a regular file; None for anything else, and for one larger than `max`.
fn plain(mut open: OpenFile, max: u64) -> Result<Option<Vec<u8>>> {
    if open.entry.is_file() { open.read(max) } else { Ok(None) }
}

/// Writes the pages of a set that are another one `now`, or gone, as they were. Whether there were any.
pub(super) fn put_back(files: &Repo, folder: &str, mut now: Texts, was: &Texts) -> Result<bool> {
    let others: Vec<_> = was.iter().filter(|(path, text)| now.get(*path) != Some(*text)).collect();
    let write = |now: &mut Texts, name: String, text: &String| {
        files.write(&format!("{folder}/{name}"), text.as_bytes(), PAGE, order::OPEN)?;
        now.insert(name, text.clone());
        Ok::<_, Refusal>(())
    };
    for (page, text) in &others {
        if write(&mut now, (*page).clone(), text).is_ok() {
            continue;
        }
        let set = if_there(files.folder(folder))?;
        let names = set.map(|set| set.names()).transpose()?.unwrap_or_default();
        // No page may take the name of another one that is still to come back.
        let taken: HashSet<_> = names.iter().map(|name| name.to_string_lossy().into_owned()).chain(was.keys().cloned()).collect();
        // It is there already when a runner put it back and ended before it had them all.
        let is_back = |now: &Texts, name: &String| now.get(name) == Some(*text);
        let name = (1..).map(|n| beside(page, n)).find(|name| is_back(&now, name) || !taken.contains(name));
        if let Some(name) = name.filter(|name| !is_back(&now, name)) {
            write(&mut now, name, text)?;
        }
    }
    Ok(!others.is_empty())
}

/// The n-th name for a page whose own is taken, at the top of its set: `emil-put-back.md`, `emil-put-back-2.md`.
fn beside(page: &str, n: u32) -> String {
    let name = page.rsplit('/').next().unwrap_or_default();
    let (stem, ending) = name.rfind('.').map_or((name, ""), |dot| name.split_at(dot));
    let number = if n == 1 { String::new() } else { format!("-{n}") };
    let end = format!("-put-back{number}{ending}");
    let stem = &stem[..stem.floor_char_boundary(NAME_MAX - end.len())];
    format!("{stem}{end}")
}
