//! The folder of the originals that tiles keep, and what is written down of each: how large it was, its SHA-256 and when
//! it came.
//!
//! Both are the runner's own, so that nobody else in the workspace changes or removes one. What is written down lies with
//! the files, a line of JSON for each and one more for what its last check found, and so it is in every copy of the
//! workspace that has them. A file gets its name when it is whole. Its line comes after that, and goes before a file that
//! is removed: so a file without one may be left when the workspace ends in the middle, and the next start writes it down.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, Permissions};
use std::io::Write as _;
use std::os::unix::fs::{FileExt as _, PermissionsExt as _};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::hash::{Hashing, Sha256};
use tilee_rules::names::{KeptFile, KeptName, TileName};

use crate::folder::{Folder, Writing, mounted, random_hex};
use crate::refusal::{About as _, Refusal, Result};
use crate::start::FileSpace;
use crate::volumes::{FILES, KEPT};

/// Where copies are until they are whole. Nobody else can enter it.
const COMING: &str = ".incoming";
const LEDGER: &str = ".kept.jsonl";
const LEDGER_MAX: u64 = 64 << 20;
const MOST: usize = 5000;
const PIECE: usize = 1 << 20;

pub struct Store {
    at: PathBuf,
    /// Held by whoever changes what is written down.
    changes: Mutex<()>,
}

/// Something long on the disk, as whoever waits for it has it.
#[derive(Default)]
pub struct Work {
    /// Nobody waits any more.
    pub is_given_up: AtomicBool,
    /// It has read something of a file.
    pub has_read: AtomicBool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Original {
    pub bytes: u64,
    pub sha256: Sha256,
    pub kept_at: Time,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Never by this folder's lines, only by what is said of them.
    Unchecked,
    Ok,
    Changed,
    Missing,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Check {
    status: Status,
    at: Time,
}

type Ledger = BTreeMap<KeptFile, (Original, Option<Check>)>;

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Line {
    Keep {
        #[serde(flatten)]
        which: Which,
        #[serde(flatten)]
        original: Original,
    },
    Check {
        #[serde(flatten)]
        which: Which,
        #[serde(flatten)]
        check: Check,
    },
    Remove {
        #[serde(flatten)]
        which: Which,
    },
}

#[derive(Serialize, Deserialize)]
struct Which {
    widget: TileName,
    name: KeptName,
}

impl From<&KeptFile> for Which {
    fn from(KeptFile { tile, name }: &KeptFile) -> Self {
        Self { widget: tile.clone(), name: name.clone() }
    }
}

impl From<Which> for KeptFile {
    fn from(Which { widget, name }: Which) -> Self {
        Self { tile: widget, name }
    }
}

/// A page of what is kept.
#[derive(Debug, Serialize)]
pub struct Page {
    files: Vec<Shown>,
    /// Of all, and not of this page.
    total: usize,
    bytes: u64,
    /// Files that somebody put into the folder by hand since the last start.
    unrecorded: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    widget: TileName,
    name: KeptName,
    #[serde(flatten)]
    original: Original,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    checked_at: Option<Time>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Removed {
    pub removed: Vec<KeptFile>,
    failed: Vec<Left>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Left {
    r#ref: KeptFile,
    message: String,
}

/// What a check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Checked {
    at: Time,
    pub checked: usize,
    pub changed: usize,
    pub missing: usize,
}

impl Store {
    /// That of the workspace, which has one if its container mounted one: nobody in it can move or replace that.
    pub fn of(files: FileSpace) -> Result<Self> {
        if files != FileSpace::Ready {
            return Err(Refusal::new("no_file_space", "this workspace has no file space (/files)"));
        }
        let at = format!("{FILES}/{KEPT}");
        if !mounted(&at) {
            let why = format!(
                "{at} is not a folder of its own in this workspace (its container was made without a mount there): nothing is kept until the administrator \
                 runs scripts/add-workspace <handle> --recreate, which makes it"
            );
            return Err(Refusal::new("no_kept_folder", why));
        }
        Ok(Self::at(at))
    }

    fn at(at: impl Into<PathBuf>) -> Self {
        Self { at: at.into(), changes: Mutex::default() }
    }

    /// Where a kept file is.
    pub fn path(&self, KeptFile { tile, name }: &KeptFile) -> PathBuf {
        self.at.join(&**tile).join(&**name)
    }

    /// Keeps a copy of a file, which has at most so many bytes and is read by positions alone. None is ever replaced.
    pub fn keep(&self, which: &KeptFile, file: &File, most: u64, work: &Work) -> Result<Original> {
        let all = self.folder()?;
        let of_tile = runners(all.enter_or_make(&*which.tile, 0o755)?, &which.tile)?;
        self.is_free(&all, &of_tile, which)?;
        let bytes = file.metadata()?.len();
        if bytes > most {
            return Err(Refusal::new("too_large", format!("the file has {bytes} bytes; at most {most} can be kept now")));
        }
        let coming = coming(&all)?;
        let new = random_hex()?;
        let copied = || {
            let mut copy = coming.new_file(&new)?;
            // As every file of the file space has it.
            let _ = coming.hold(&new)?.set_owner(None, Some(all.entry()?.gid()));
            let (bytes, sha256) = read_through(file, work, |piece, bytes| {
                if bytes > most {
                    return Err(Refusal::new("too_large", format!("the file grew beyond {most} bytes while it was read")));
                }
                Ok(copy.write_all(piece)?)
            })?;
            copy.set_permissions(Permissions::from_mode(0o444))?;
            copy.sync_all()?;
            let original = Original { bytes, sha256, kept_at: now() };

            let _alone = self.alone();
            // Somebody may have put one there meanwhile.
            self.is_free(&all, &of_tile, which)?;
            coming.rename(&new, &of_tile, &*which.name)?;
            let mut ledger = read(&all)?;
            ledger.insert(which.clone(), (original.clone(), None));
            write(&all, &ledger).inspect_err(|_| _ = of_tile.unlink(&*which.name)).map(|()| original)
        };
        copied().inspect_err(|_| _ = coming.unlink(&new))
    }

    fn is_free(&self, all: &Folder, of_tile: &Folder, which: &KeptFile) -> Result<()> {
        let ledger = read(all)?;
        if ledger.contains_key(which) || of_tile.look(&*which.name)?.is_some() {
            let KeptFile { tile, name } = which;
            return Err(Refusal::new("already_kept", format!("\"{name}\" is kept for {tile} already and is never replaced; keep it under another name (--name)")));
        }
        if ledger.len() >= MOST {
            return Err(Refusal::new("too_many", format!("at most {MOST} originals are kept in a workspace; the person removes some on the page (Settings, Database) first")));
        }
        Ok(())
    }

    /// What is written down of them. No file is read for it.
    pub fn page(&self, offset: usize, most: usize) -> Result<Page> {
        let all = self.folder()?;
        let (ledger, there) = (read(&all)?, there(&all)?);
        let shown = |(which, (original, check)): (&KeptFile, &(Original, Option<Check>))| {
            let status = if there.contains(which) { check.map_or(Status::Unchecked, |check| check.status) } else { Status::Missing };
            let Which { widget, name } = which.into();
            Shown { widget, name, original: original.clone(), status, checked_at: check.map(|check| check.at) }
        };
        Ok(Page {
            files: ledger.iter().skip(offset).take(most).map(shown).collect(),
            total: ledger.len(),
            bytes: ledger.values().map(|(original, _)| original.bytes).sum(),
            unrecorded: there.iter().filter(|which| !ledger.contains_key(which)).count(),
        })
    }

    /// Removes them, also one that somebody put there by hand.
    pub fn remove(&self, these: BTreeSet<KeptFile>) -> Result<Removed> {
        let all = self.folder()?;
        let _alone = self.alone();
        let mut ledger = read(&all)?;
        let wanted: Vec<_> = these.into_iter().map(|which| (ledger.remove(&which), which)).collect();
        if wanted.iter().any(|(known, _)| known.is_some()) {
            write(&all, &ledger)?;
        }
        let (kept, mut said) = (ledger.len(), Removed::default());
        for (known, which) in wanted {
            let gone = all.enter(&*which.tile).and_then(|of_tile| of_tile.unlink(&*which.name));
            let message = match gone {
                Ok(()) => None,
                Err(rustix::io::Errno::NOENT) => known.is_none().then(|| "not kept".to_owned()),
                Err(error) => {
                    // It is still there, and so is its line.
                    ledger.extend(known.map(|known| (which.clone(), known)));
                    Some(Refusal::from(error).message)
                }
            };
            match message {
                None => said.removed.push(which),
                Some(message) => said.failed.push(Left { r#ref: which, message }),
            }
        }
        if ledger.len() > kept {
            write(&all, &ledger)?;
        }
        Ok(said)
    }

    /// Reads these again, or all, and compares each with what it was.
    pub fn check(&self, these: Option<&BTreeSet<KeptFile>>, work: &Work) -> Result<Checked> {
        let all = self.folder()?;
        let ledger = read(&all)?;
        let wanted = ledger.iter().filter(|(which, _)| these.is_none_or(|these| these.contains(which)));
        let mut found = BTreeMap::new();
        for (which, (original, _)) in wanted {
            let status = match all.enter(&*which.tile).and_then(|of_tile| of_tile.open_file(&*which.name)) {
                Ok(opened) if opened.entry.is_file() => {
                    if read_through(&opened.file, work, |_, _| Ok(()))?.1 == original.sha256 {
                        Status::Ok
                    } else {
                        Status::Changed
                    }
                }
                _ => Status::Missing,
            };
            found.insert(which, Check { status, at: now() });
        }
        let _alone = self.alone();
        // Some may have come or gone meanwhile.
        let mut now_kept = read(&all)?;
        for (which, check) in &found {
            if let Some((_, last)) = now_kept.get_mut(which) {
                *last = Some(*check);
            }
        }
        write(&all, &now_kept)?;
        let count = |status| found.values().filter(|check| check.status == status).count();
        Ok(Checked { at: now(), checked: found.len(), changed: count(Status::Changed), missing: count(Status::Missing) })
    }

    /// At a start: removes what is left of copies that were cut off, and writes down the files that have no line, each as
    /// it is found. How many that were.
    pub fn put_in_order(&self, work: &Work) -> Result<usize> {
        let all = self.folder()?;
        let coming = coming(&all)?;
        for name in coming.names()? {
            coming.unlink(name)?;
        }
        let _alone = self.alone();
        let mut ledger = read(&all)?;
        let before = ledger.len();
        for which in there(&all)?.into_iter().filter(|which| !ledger.contains_key(which)).collect::<Vec<_>>() {
            let of_tile = all.enter(&*which.tile)?;
            let opened = of_tile.open_file(&*which.name)?;
            if !opened.entry.is_file() || opened.entry.has_other_names() || opened.entry.uid() != rustix::process::geteuid().as_raw() {
                continue;
            }
            opened.file.set_permissions(Permissions::from_mode(0o444))?;
            let (bytes, sha256) = read_through(&opened.file, work, |_, _| Ok(()))?;
            let kept_at = opened.file.metadata()?.modified()?.into();
            ledger.insert(which, (Original { bytes, sha256, kept_at }, None));
        }
        if ledger.len() > before {
            write(&all, &ledger)?;
        }
        Ok(ledger.len() - before)
    }

    fn folder(&self) -> Result<Folder> {
        let folder = Folder::open(&self.at).map_err(Refusal::from).about(self.at.display().to_string())?;
        runners(folder, &self.at.display().to_string())
    }

    fn alone(&self) -> MutexGuard<'_, ()> {
        self.changes.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn now() -> Time {
    SystemTime::now().into()
}

/// A folder that is the runner's, in which nobody else changes anything.
fn runners(folder: Folder, name: &str) -> Result<Folder> {
    let entry = folder.entry()?;
    if entry.uid() != rustix::process::geteuid().as_raw() {
        return Err(Refusal::new("kept_unavailable", format!("the folder {name} of kept originals is not the runner's")));
    }
    if entry.mode() & 0o022 != 0 {
        folder.set_mode(entry.mode() & !0o022)?;
    }
    Ok(folder)
}

fn coming(all: &Folder) -> Result<Folder> {
    let coming = runners(all.enter_or_make(COMING, 0o700)?, COMING)?;
    if coming.entry()?.mode() & 0o077 != 0 {
        coming.set_mode(0o700)?;
    }
    Ok(coming)
}

/// The size of a file and its hash. `each` gets every piece, and how much there was with it.
fn read_through(file: &File, work: &Work, mut each: impl FnMut(&[u8], u64) -> Result<()>) -> Result<(u64, Sha256)> {
    let (mut hashing, mut bytes, mut piece) = (Hashing::default(), 0, vec![0; PIECE]);
    while !work.is_given_up.load(Relaxed) {
        let got = file.read_at(&mut piece, bytes)?;
        if got == 0 {
            return Ok((bytes, hashing.done()));
        }
        work.has_read.store(true, Relaxed);
        bytes += got as u64;
        hashing.add(&piece[..got]);
        each(&piece[..got], bytes)?;
    }
    Err(Refusal::new("failed", "it was given up"))
}

/// Every kept file that is in the folder.
fn there(all: &Folder) -> Result<BTreeSet<KeptFile>> {
    let mut there = BTreeSet::new();
    for tile in all.names()? {
        let Some(tile) = tile.to_str().and_then(|tile| TileName::try_from(tile).ok()) else { continue };
        let Ok(of_tile) = all.enter(&*tile) else { continue };
        let names = of_tile.names()?.into_iter().filter_map(|name| KeptName::try_from(name.into_string().ok()?).ok());
        there.extend(names.map(|name| KeptFile { tile: tile.clone(), name }));
    }
    Ok(there)
}

/// What is written down. A line that says nothing of a kept file is passed over.
fn read(all: &Folder) -> Result<Ledger> {
    let mut ledger = Ledger::new();
    if all.look(LEDGER)?.is_none() {
        return Ok(ledger);
    }
    let written = all.open_file(LEDGER)?.read(LEDGER_MAX)?.ok_or_else(|| Refusal::new("kept_unavailable", format!("{LEDGER} is too large")))?;
    for line in written.split(|&byte| byte == b'\n').filter_map(|line| serde_json::from_slice(line).ok()) {
        match line {
            Line::Keep { which, original } => _ = ledger.insert(which.into(), (original, None)),
            Line::Check { which, check } => {
                if let Some((_, last)) = ledger.get_mut(&which.into()) {
                    *last = Some(check);
                }
            }
            Line::Remove { which } => _ = ledger.remove(&which.into()),
        }
    }
    Ok(ledger)
}

/// Writes all of it anew, in one step.
fn write(all: &Folder, ledger: &Ledger) -> Result<()> {
    let mut text = Vec::new();
    let mut line = |line: &Line| {
        serde_json::to_writer(&mut text, line).map_err(|error| Refusal::new("failed", error.to_string()))?;
        text.push(b'\n');
        Ok::<_, Refusal>(())
    };
    for (which, (original, check)) in ledger {
        line(&Line::Keep { which: which.into(), original: original.clone() })?;
        if let Some(check) = *check {
            line(&Line::Check { which: which.into(), check })?;
        }
    }
    all.write(LEDGER, &text, Writing { mode: 0o644, synced: true, over_folder: false })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::MetadataExt as _;

    use super::*;

    struct Place {
        store: Store,
        folder: tempfile::TempDir,
    }

    impl Place {
        fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            fs::create_dir(folder.path().join("kept")).unwrap();
            Self { store: Store::at(folder.path().join("kept")), folder }
        }

        fn keep(&self, which: &str, content: &str) -> Result<Original> {
            let file = self.folder.path().join("source");
            fs::write(&file, content).unwrap();
            self.store.keep(&kept(which), &File::open(file).unwrap(), 10, &Work::default())
        }

        fn ledger(&self) -> String {
            fs::read_to_string(self.folder.path().join("kept").join(LEDGER)).unwrap()
        }

        /// Of every file that is kept: its name, and how it is.
        fn shown(&self) -> Vec<(String, Status)> {
            self.store.page(0, 200).unwrap().files.into_iter().map(|file| (format!("{}/{}", file.widget, file.name), file.status)).collect()
        }
    }

    fn kept(which: &str) -> KeptFile {
        which.to_owned().try_into().unwrap()
    }

    fn these(which: &[&str]) -> BTreeSet<KeptFile> {
        which.iter().map(|which| kept(which)).collect()
    }

    #[test]
    fn a_file_is_kept_once_and_as_it_was() {
        let place = Place::new();
        let original = place.keep("watch/a run.fit", "km;12\n").unwrap();
        assert_eq!((original.bytes, &original.sha256), (6, &Sha256::of("km;12\n")));
        let file = place.store.path(&kept("watch/a run.fit"));
        assert_eq!((fs::read_to_string(&file).unwrap(), fs::metadata(&file).unwrap().mode() & 0o7777), ("km;12\n".into(), 0o444));
        let line = format!(r#"{{"op":"keep","widget":"watch","name":"a run.fit","bytes":6,"sha256":"{}","keptAt":"{}"}}"#, original.sha256, original.kept_at);
        assert_eq!(place.ledger(), line + "\n");

        assert!(place.keep("watch/a run.fit", "other").unwrap_err().is("already_kept"));
        place.keep("bills/a run.fit", "other").unwrap();
        assert!(place.keep("watch/large", "eleven byte").unwrap_err().is("too_large"));
        assert_eq!(place.shown(), [("bills/a run.fit".into(), Status::Unchecked), ("watch/a run.fit".into(), Status::Unchecked)]);
        let given_up = Work { is_given_up: true.into(), ..Work::default() };
        assert!(place.store.keep(&kept("watch/b"), &File::open(&file).unwrap(), 10, &given_up).unwrap_err().is("failed"));
        // Nothing is left of what was not kept.
        assert_eq!(fs::read_dir(place.folder.path().join("kept").join(COMING)).unwrap().count(), 0);
        assert!(!place.store.path(&kept("watch/b")).exists());
    }

    #[test]
    fn nothing_changes_when_it_cannot_be_written_down() {
        let place = Place::new();
        place.keep("watch/a", "a").unwrap();
        // A folder of its name is in the way.
        let ledger = place.folder.path().join("kept").join(LEDGER);
        fs::remove_file(&ledger).unwrap();
        fs::create_dir(&ledger).unwrap();
        assert!(place.keep("watch/b", "b").is_err());
        assert!(place.store.remove(these(&["watch/a"])).is_err());
        assert!(place.store.path(&kept("watch/a")).exists() && !place.store.path(&kept("watch/b")).exists());
    }

    #[test]
    fn a_page_shows_what_was_written_down_before_too() {
        let place = Place::new();
        for name in ["c", "a", "b"] {
            place.keep(&format!("watch/{name}"), name).unwrap();
        }
        let page = place.store.page(1, 1).unwrap();
        assert_eq!((&*page.files[0].name, page.files.len(), page.total, page.bytes, page.unrecorded), ("b", 1, 3, 3, 0));

        // As the runner before this one wrote them, one after another.
        let line = |op: &str, name: &str, more: &str| format!(r#"{{"op":"{op}","widget":"watch","name":"{name}"{more}}}"#);
        let original = |name: &str| line("keep", name, &format!(r#","bytes":1,"sha256":"{}","keptAt":"2026-12-01T00:00:00.000Z""#, Sha256::of(name)));
        let removed = line("remove", "b", r#","at":"2026-12-02T00:00:00.000Z""#);
        let checked = line("check", "a", r#","status":"ok","at":"2026-12-03T00:00:00.000Z""#);
        let lines = [&*original("a"), &original("b"), "nonsense", &removed, &checked, &line("check", "gone", ""), &original("c")].join("\n");
        fs::write(place.folder.path().join("kept").join(LEDGER), lines).unwrap();
        fs::remove_file(place.store.path(&kept("watch/c"))).unwrap();
        let page = serde_json::to_value(place.store.page(0, 200).unwrap()).unwrap();
        assert_eq!((page["files"][0]["checkedAt"].as_str(), &page["unrecorded"]), (Some("2026-12-03T00:00:00.000Z"), &1.into()));
        assert_eq!(place.shown(), [("watch/a".into(), Status::Ok), ("watch/c".into(), Status::Missing)]);
    }

    #[test]
    fn a_check_reads_them_again() {
        let place = Place::new();
        for name in ["a", "b", "c"] {
            place.keep(&format!("watch/{name}"), name).unwrap();
        }
        fs::remove_file(place.store.path(&kept("watch/b"))).unwrap();
        let changed = place.store.path(&kept("watch/c"));
        fs::set_permissions(&changed, Permissions::from_mode(0o644)).unwrap();
        fs::write(changed, "d").unwrap();
        let found = |these: Option<&BTreeSet<KeptFile>>| {
            let Checked { checked, changed, missing, .. } = place.store.check(these, &Work::default()).unwrap();
            [checked, changed, missing]
        };
        assert_eq!(found(Some(&these(&["watch/a", "watch/never"]))), [1, 0, 0]);
        assert_eq!(place.shown().into_iter().map(|(_, status)| status).collect::<Vec<_>>(), [Status::Ok, Status::Missing, Status::Unchecked]);
        assert_eq!(found(None), [3, 1, 1]);
        assert_eq!(place.shown()[2].1, Status::Changed);
    }

    #[test]
    fn the_person_removes_what_is_there_and_hears_what_is_not() {
        let place = Place::new();
        place.keep("watch/a", "a").unwrap();
        let by_hand = place.store.path(&kept("watch/by hand"));
        fs::write(&by_hand, "x").unwrap();
        fs::create_dir(place.store.path(&kept("watch/folder"))).unwrap();
        let said = place.store.remove(these(&["watch/a", "watch/by hand", "watch/folder", "watch/never", "no/one"])).unwrap();
        assert_eq!(said.removed, [kept("watch/a"), kept("watch/by hand")]);
        let left: Vec<_> = said.failed.iter().map(|left| (&*left.r#ref.name, &*left.message)).collect();
        assert_eq!(left, [("one", "not kept"), ("folder", "Is a directory"), ("never", "not kept")]);
        assert!(!by_hand.exists() && place.shown().is_empty() && place.ledger().is_empty());
    }

    #[test]
    fn a_start_puts_in_order_what_was_cut_off() {
        let place = Place::new();
        place.keep("watch/a", "a").unwrap();
        let all = place.folder.path().join("kept");
        fs::write(all.join(COMING).join("half"), "ha").unwrap();
        fs::write(all.join("watch/b"), "b").unwrap();
        fs::hard_link(all.join("watch/a"), all.join("watch/a again")).unwrap();
        assert_eq!(place.store.page(0, 1).unwrap().unrecorded, 2);
        assert_eq!(place.store.put_in_order(&Work::default()).unwrap(), 1);
        assert_eq!(place.shown().into_iter().map(|(name, _)| name).collect::<Vec<_>>(), ["watch/a", "watch/b"]);
        assert_eq!((fs::read_dir(all.join(COMING)).unwrap().count(), fs::metadata(all.join("watch/b")).unwrap().mode() & 0o777), (0, 0o444));
        assert_eq!(place.store.put_in_order(&Work::default()).unwrap(), 0);
    }
}
