//! A workspace whose assistant noted something. It answers what the hub asks about the notes as a runner does, by the same
//! rules.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use futures_util::FutureExt as _;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tilee_rules::notes::{self, Answer, Change, EntryId, Found, Gone, MARKS_FILE, Notes, Refused, Step};
use tokio::task::JoinHandle;

use crate::hub::{Asks, Hub};

pub struct Workspace {
    pub notes: Arc<Mutex<Folder>>,
    runner: JoinHandle<()>,
}

/// The files of the board's own notes, by their names.
#[derive(Default)]
pub struct Folder {
    pub files: BTreeMap<String, String>,
    gone: Gone,
    /// While an assistant works, nothing of its notes is written.
    pub is_working: bool,
    /// What it answers instead.
    pub says: Option<Value>,
    /// What it was asked.
    pub asked: Vec<Value>,
}

/// A page of notes as a file.
pub fn note_page(id: &str, title: &str, about: &str, facts: &[&str]) -> String {
    let facts: String = facts.iter().map(|fact| format!("- {fact}\n")).collect();
    let about = if about.is_empty() { String::new() } else { format!("{about}\n\n") };
    format!("---\nid: {id}\ntitle: {title}\nkind: plan\n---\n{about}{facts}")
}

impl Workspace {
    /// The account's workspace connects.
    pub async fn opens(hub: &Hub, account: &str, notes: Arc<Mutex<Folder>>) -> Self {
        let token = format!("bw_{account}");
        let line = hub.asks.sent(&token, "GET", "/api/workspace/triggers", Value::Null).await;
        assert_eq!(line.status(), 200);
        let runner = tokio::spawn(answers(line.into_body(), token, hub.asks.clone(), Arc::clone(&notes)));
        // That it is there is entered in a step of its own.
        hub.sql("").await;
        hub.settles().await;
        Self { notes, runner }
    }

    /// It sleeps, or is away. Its files stay as they are.
    pub async fn leaves(self, hub: &Hub) -> Arc<Mutex<Folder>> {
        self.runner.abort();
        let _ = self.runner.await;
        hub.settles().await;
        self.notes
    }

    /// Somebody else than the hub writes in a file: the assistant, in a run.
    pub fn edits(&self, file: &str, from: &str, to: &str) {
        let mut notes = self.notes.lock().unwrap();
        let text = notes.files.get_mut(file).unwrap();
        assert!(text.contains(from), "{text}");
        *text = text.replacen(from, to, 1);
    }

    pub fn has(&self, file: &str, text: &str) {
        self.notes.lock().unwrap().files.insert(file.to_owned(), text.to_owned());
    }

    pub fn file(&self, file: &str) -> String {
        self.notes.lock().unwrap().files.get(file).cloned().unwrap_or_default()
    }
}

async fn answers(mut line: Body, token: String, hub: Asks, notes: Arc<Mutex<Folder>>) {
    while let Some(Ok(frame)) = line.frame().await {
        let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
        let Some(asked) = text.strip_prefix("event: trigger\ndata: ") else { continue };
        let asked: Value = serde_json::from_str(asked).unwrap();
        let answer = {
            let mut notes = notes.lock().unwrap();
            notes.asked.push(asked.clone());
            // What becomes of a run is said by the test, and nobody waits to hear that a setting arrived.
            if !asked["type"].as_str().unwrap().starts_with("notes-") {
                continue;
            }
            notes.says.clone().unwrap_or_else(|| json!(notes.answer(&asked).unwrap_or_else(Answer::from)))
        };
        let path = format!("/api/workspace/notes-answers/{}", asked["id"].as_str().unwrap());
        // Nobody may wait for it any more.
        hub.sent(&token, "POST", &path, answer).map(drop).await;
    }
}

impl Folder {
    pub fn of(files: &[(&str, String)]) -> Arc<Mutex<Self>> {
        let files = files.iter().map(|(name, text)| ((*name).to_owned(), text.clone())).collect();
        Arc::new(Mutex::new(Self { files, ..Self::default() }))
    }

    fn read(&self) -> Notes {
        let files = self.files.iter().filter(|(name, _)| *name != MARKS_FILE).map(|(name, text)| (name.clone(), text.clone())).collect();
        Notes::read(Found { is_there: true, files, marks: self.files.get(MARKS_FILE).cloned().unwrap_or_default(), ..Found::default() })
    }

    fn answer(&mut self, asked: &Value) -> Result<Answer, Refused> {
        let ids = |name: &str| asked.get(name).map(|ids| serde_json::from_value::<HashSet<EntryId>>(ids.clone()).unwrap());
        // Only the board's assistant noted anything.
        let notes = if asked["set"].is_null() { self.read() } else { Notes::read(Found::default()) };
        Ok(match asked["type"].as_str().unwrap() {
            "notes-list" => Answer::Outline { outline: notes.outline(&serde_json::from_value(asked["theirs"].clone()).unwrap()) },
            "notes-page" => Answer::Page { page: Some(notes.page(asked["path"].as_str().unwrap())?), was: None, now: None },
            "notes-entries" => Answer::Entries {
                pages: match asked["path"].as_str() {
                    Some(path) => notes.entries_of(path).into_iter().collect(),
                    None => notes.entries(&ids("entries").unwrap()),
                },
            },
            "notes-change" => {
                if self.is_working {
                    return Err(notes::Refusal::Working.into());
                }
                let change: Change = serde_json::from_value(asked["change"].clone()).unwrap();
                let step = notes.change(&change, "2026-12-24".parse().unwrap())?;
                self.does(step);
                let mut gone = std::mem::take(&mut self.gone);
                if let Some(step) = self.read().tidy(&change, &mut gone) {
                    self.does(step);
                }
                self.gone = gone;
                self.read().answer(&change, &notes, ids("shown").as_ref())
            }
            other => panic!("a runner does not know {other}"),
        })
    }

    fn does(&mut self, step: Step) {
        match step {
            Step::Write { path, text } => drop(self.files.insert(path, text)),
            Step::Remove { path } => drop(self.files.remove(&path)),
            Step::Clear => self.files.clear(),
        }
    }
}
