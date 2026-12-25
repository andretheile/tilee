//! The room that the files and the database of a workspace may take together.
//!
//! The runner measures it, and says it: to the hub, to every script before it starts, and to whoever asks. Nothing stops a
//! program that writes. What is known to write files does not start in a workspace that is full, and nothing more comes in
//! from outside. What cannot be looked into counts as full: a folder that is closed to the runner would hide any amount.
//!
//! The files are looked through only when something may have written some, as that is much work in a large workspace.

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::said::Sentence;
use tilee_workspace::database::State;
use tilee_workspace::size::{self, Size};
use tilee_workspace::start::FileSpace;
use tokio::sync::{Notify, oneshot, watch};
use tokio::time::{Instant, sleep_until, timeout};

use crate::database::Database;
use crate::reports::{Kind, Report, Reports, Whole};
use crate::said::say;
use crate::users::Slot;

/// Where the files are.
pub const FILES: &str = "/files";
/// What a workspace may have whose administrator said nothing, and one of whom nobody understands what they said.
const USUAL: u64 = 8 << 30;

/// The size of the database is asked for this often, and more often while it did not say it.
const DATABASE: Duration = Duration::from_secs(60);
const DATABASE_AGAIN: Duration = Duration::from_secs(5);
/// The files are looked through no more often than this by themselves, nor for more than a part of the time.
const FILES_AGAIN: Duration = Duration::from_secs(10 * 60);
const RESTS: u32 = 20;
/// A change of the sizes alone is told this often.
const TELLS: Duration = Duration::from_secs(10 * 60);
/// So long a start waits for the first look.
const FIRST: Duration = Duration::from_secs(60);

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Allowance(Arc<Inner>);

struct Inner {
    limit: u64,
    space: FileSpace,
    database: Database,
    measured: Mutex<Measured>,
    /// Nothing before the first look.
    usage: watch::Sender<Option<Usage>>,
    /// Something ran that may have written files.
    is_written: AtomicBool,
    came: Notify,
    looks: Notify,
    reports: Reports,
    log: Log,
}

#[derive(Default)]
struct Measured {
    files: Size,
    at: Option<Time>,
    /// What the runner wrote since then.
    came: u64,
    /// What the folders of projects hold, which their own users look through.
    projects: BTreeMap<Slot, u64>,
    database: u64,
    /// Whether the database said its size when it was last asked.
    is_database_known: bool,
}

/// What the workspace takes of its room.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    files: u64,
    database: u64,
    /// `false` until something needs the database for the first time.
    #[serde(skip_serializing_if = "is_true")]
    database_present: bool,
    limit: u64,
    pub over: bool,
}

fn is_true(yes: &bool) -> bool {
    *yes
}

/// The same for whoever wants to know why.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    usage: Usage,
    measured_at: Option<Time>,
    files_state: FileSpace,
    unmeasured: Unmeasured,
    database_state: State,
    database_message: String,
}

#[derive(Serialize)]
struct Unmeasured {
    folders: u64,
    examples: Vec<String>,
    truncated: Option<String>,
}

impl Allowance {
    /// `limit` is what the administrator said that it may have.
    pub fn new(limit: Option<&str>, space: FileSpace, database: Database, reports: Reports, log: Log) -> Self {
        let bytes = limit.and_then(bytes);
        if let (Some(said), None) = (limit, bytes) {
            log.warn("usage.allowance-unreadable", &[("value", &said), ("using", &USUAL)]);
        }
        let (limit, is_written) = (bytes.unwrap_or(USUAL), AtomicBool::new(false));
        let (came, looks) = (Notify::new(), Notify::new());
        Self(Arc::new(Inner { limit, space, database, measured: Mutex::default(), usage: watch::Sender::new(None), is_written, came, looks, reports, log }))
    }

    /// Measures it for as long as this is held.
    pub async fn keep(self) -> Infallible {
        let Inner { database, is_written, came, looks, .. } = &*self.0;
        database.settled().await;
        let mut database_changes = database.changes();
        let mut state = database_changes.borrow_and_update().state;
        let mut told = None;
        let mut rest = self.look_through().await;
        self.ask_database().await;
        loop {
            self.tell(&mut told);
            let is_late = state == State::Ready && !self.measured().is_database_known;
            let database_due = Instant::now() + if is_late { DATABASE_AGAIN } else { DATABASE };
            tokio::select! {
                () = came.notified() => {}
                () = looks.notified() => {
                    rest = self.look_through().await;
                    self.ask_database().await;
                }
                now = async { database_changes.wait_for(|now| now.state != state).await.map(|now| now.state) } => {
                    state = now.unwrap_or(state);
                    self.ask_database().await;
                }
                () = sleep_until(database_due) => {
                    self.ask_database().await;
                    if Instant::now() >= rest && is_written.load(Relaxed) {
                        rest = self.look_through().await;
                    }
                }
            }
        }
    }

    /// Waits for the first look, though not for long.
    pub async fn measured_once(&self) {
        let _ = timeout(FIRST, self.changes().wait_for(Option::is_some)).await;
    }

    /// Looks through the files, and says when that may be done again.
    async fn look_through(&self) -> Instant {
        let begun = Instant::now();
        if self.0.space == FileSpace::Ready {
            self.0.is_written.store(false, Relaxed);
            let came = self.measured().came;
            // On a thread of its own, which nobody waits for when the runner ends.
            let (found, finds) = oneshot::channel();
            std::thread::spawn(move || found.send(size::of(Path::new(FILES))));
            if let Ok(files) = finds.await {
                if files.unreadable > 0 || files.truncated.is_some() {
                    let example = files.examples.first().map_or("", String::as_str);
                    let truncated = files.truncated.as_deref().unwrap_or_default();
                    self.0.log.warn("usage.unmeasured", &[("folders", &files.unreadable), ("example", &example), ("truncated", &truncated)]);
                }
                let mut measured = self.measured();
                measured.came -= came;
                (measured.files, measured.at) = (files, Some(SystemTime::now().into()));
            }
        }
        begun + FILES_AGAIN.max(begun.elapsed() * RESTS)
    }

    async fn ask_database(&self) {
        let size = self.0.database.size().await;
        let mut measured = self.measured();
        measured.is_database_known = size.is_some();
        measured.database = size.unwrap_or(measured.database);
    }

    /// Tells everybody who hears of it, and the hub when it is time for that. `told` is what the hub was told the last time,
    /// and when.
    fn tell(&self, told: &mut Option<(Usage, bool, Instant)>) {
        let (usage, is_known) = (self.usage(), self.measured().is_database_known);
        self.0.usage.send_replace(Some(usage.clone()));
        let is_due = told.as_ref().is_none_or(|(before, was_known, at)| {
            let is_other = before.over != usage.over || before.database_present != usage.database_present || (is_known && !was_known);
            is_other || (*before != usage && at.elapsed() >= TELLS)
        });
        if is_due {
            if told.as_ref().is_some_and(|(before, ..)| before.over != usage.over) {
                self.0.log.warn("usage.over-changed", &[("over", &usage.over), ("files", &usage.files), ("database", &usage.database), ("limit", &usage.limit)]);
            }
            *told = Some((usage, is_known, Instant::now()));
            self.0.reports.changed(Kind::Usage);
        }
    }

    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/usage", move || serde_json::to_value(this.0.usage.borrow().as_ref()?).ok())
    }

    /// Something ran that may have written files.
    pub fn was_written(&self) {
        self.0.is_written.store(true, Relaxed);
    }

    /// The runner wrote a file of so many bytes, which counts from now on.
    pub fn came(&self, bytes: u64) {
        self.measured().came += bytes;
        self.0.came.notify_one();
    }

    /// The project in this slot takes so many bytes now.
    pub fn is_taken_by_project(&self, slot: Slot, bytes: u64) {
        self.measured().projects.insert(slot, bytes);
        self.0.came.notify_one();
    }

    /// Much may have been written, and is looked at now.
    pub fn look(&self) {
        self.0.looks.notify_one();
    }

    /// Hears what is taken. There is nothing before the first look.
    pub fn changes(&self) -> watch::Receiver<Option<Usage>> {
        self.0.usage.subscribe()
    }

    /// What is taken now, by the last look and what came in since.
    fn usage(&self) -> Usage {
        let database_present = self.0.database.now().is_there;
        let Measured { files, came, projects, database, .. } = &*self.measured();
        let (taken, database) = (files.bytes + came + projects.values().sum::<u64>(), if database_present { *database } else { 0 });
        let over = taken + database > self.0.limit || hides(files);
        Usage { files: taken, database, database_present, limit: self.0.limit, over }
    }

    /// So many bytes more may come in now.
    pub fn left(&self) -> u64 {
        let Usage { files, database, limit, over, .. } = self.usage();
        if over { 0 } else { limit - files - database }
    }

    pub fn view(&self) -> View {
        let (usage, now) = (self.usage(), self.0.database.now());
        let Measured { files: Size { unreadable, examples, truncated, .. }, at, .. } = &*self.measured();
        View {
            usage,
            measured_at: *at,
            files_state: self.0.space,
            unmeasured: Unmeasured { folders: *unreadable, examples: examples.clone(), truncated: truncated.clone() },
            database_state: now.state,
            database_message: now.message,
        }
    }

    /// What a script is told of it before it starts.
    pub fn variables(&self) -> BTreeMap<String, String> {
        let usage = self.usage();
        let full = usage.over.then(|| ("BOARD_OVER_ALLOWANCE", "1".to_owned()));
        let files = (self.0.space == FileSpace::Ready).then(|| ("BOARD_FILES", FILES.to_owned()));
        let said = ("BOARD_USAGE", serde_json::to_string(&usage).unwrap_or_default());
        full.into_iter().chain(files).chain([said]).map(|(name, value)| (name.to_owned(), value)).collect()
    }

    /// Why nothing starts now that writes files, and nothing comes in.
    pub fn refusal(&self) -> Option<Sentence> {
        let Usage { files: taken, database, limit, over, .. } = self.usage();
        if !over {
            return None;
        }
        let files = &self.measured().files;
        if !hides(files) {
            return Some(say!("allowance.over", files = shown(taken), database = shown(database), limit = shown(limit)));
        }
        let what = files.truncated.clone().unwrap_or_else(|| {
            let example = files.examples.first().map_or("?", String::as_str);
            format!("{} folder(s) closed to it, such as {example}", files.unreadable)
        });
        Some(Sentence::plain(format!(
            "The workspace is over its allowance: the runner cannot look into everything in {FILES} ({what}), and what it cannot measure counts as over. \
             Delete files in {FILES} or rows in the database (bin/board files shows the use), or raise the allowance: on a server its administrator can, \
             on your own computer BOARD_WS_ALLOWANCE in .env.workspace sets it."
        )))
    }

    fn measured(&self) -> MutexGuard<'_, Measured> {
        self.0.measured.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whether there is something that was not looked at.
fn hides(files: &Size) -> bool {
    files.unreadable > 0 || files.truncated.is_some()
}

/// `8g`, `500 MB`, `1073741824`: how many bytes that is, if it is any.
fn bytes(said: &str) -> Option<u64> {
    let said = said.trim().to_ascii_lowercase();
    let number_ends = said.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(said.len());
    let (number, unit) = said.split_at(number_ends);
    let power = match unit.trim_start() {
        "" | "b" | "ib" => 0,
        "k" | "kb" | "kib" => 1,
        "m" | "mb" | "mib" => 2,
        "g" | "gb" | "gib" => 3,
        "t" | "tb" | "tib" => 4,
        _ => return None,
    };
    let is_number = number.starts_with(|c: char| c.is_ascii_digit()) && !number.ends_with('.');
    let bytes = number.parse::<f64>().ok().filter(|_| is_number)? * 1024_f64.powi(power);
    // As many as a page can still count.
    (1.0..(1_u64 << 53) as f64).contains(&bytes.round()).then(|| bytes.round() as u64)
}

/// A size as a person reads it.
pub fn shown(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let (mut size, mut unit) = (bytes as f64 / 1024.0, "KB");
    for larger in ["MB", "GB", "TB"] {
        if size >= 1024.0 {
            (size, unit) = (size / 1024.0, larger);
        }
    }
    if size >= 100.0 { format!("{size:.0} {unit}") } else { format!("{size:.1} {unit}") }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::hub::Hub;

    /// Of a workspace without a file space and without a database, which is measured from the beginning.
    pub fn of_nothing(hub: &Hub) -> Allowance {
        let log = Log::new(Box::new(drop));
        let allowance = Allowance::new(None, FileSpace::Missing, crate::database::tests::none(hub), Reports::new(log.clone()), log);
        allowance.tell(&mut None);
        allowance
    }

    #[test]
    fn a_size_is_read_and_shown() {
        let read = ["8g", " 1.5 GB ", "500MiB", "1073741824", "1 b", "64k"].map(bytes);
        assert_eq!(read, [8 << 30, 3 << 29, 500 << 20, 1 << 30, 1, 64 << 10].map(Some));
        for unreadable in ["", "much", "-1g", "0", "1.g", ".5g", "1.2.3", "8 parsecs", "inf", "9999999t", "1e3"] {
            assert_eq!(bytes(unreadable), None, "{unreadable}");
        }
        assert_eq!([9, 12_345, 1_048_575, 25 << 20, 300 << 20].map(shown), ["9 B", "12.1 KB", "1024 KB", "25.0 MB", "300 MB"]);
    }

    #[tokio::test]
    async fn what_came_counts_at_once_and_what_is_hidden_counts_as_too_much() {
        let (_web, hub) = crate::hub::tests::hub(async |_| tilee_stand_ins::Reply::ok("{}")).await;
        let log = Log::new(Box::new(drop));
        let allowance = Allowance::new(Some("1k"), FileSpace::Ready, crate::database::tests::none(&hub), Reports::new(log.clone()), log);
        allowance.came(1024);
        assert_eq!((allowance.refusal(), allowance.variables().get("BOARD_OVER_ALLOWANCE")), (None, None));
        assert_eq!(allowance.variables()["BOARD_USAGE"], r#"{"files":1024,"database":0,"databasePresent":false,"limit":1024,"over":false}"#);
        allowance.came(1);
        let full = allowance.refusal().unwrap();
        assert!(
            full.text.starts_with("The workspace is over its allowance: files 1.0 KB and database 0 B are together more than its allowance of 1.0 KB. Delete files"),
            "{}",
            full.text
        );
        assert_eq!(allowance.variables()["BOARD_OVER_ALLOWANCE"], "1");

        *allowance.measured() = Measured { files: Size { unreadable: 2, examples: vec!["/files/mine".into()], ..Size::default() }, ..Measured::default() };
        let full = allowance.refusal().unwrap();
        assert!(full.said.is_none() && full.text.contains("everything in /files (2 folder(s) closed to it, such as /files/mine), and what"), "{}", full.text);
        let view = serde_json::to_value(allowance.view()).unwrap();
        assert_eq!((&view["over"], &view["filesState"], &view["unmeasured"]["folders"]), (&true.into(), &"ready".into(), &2.into()));
    }
}
