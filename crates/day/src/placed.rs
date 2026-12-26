//! What is put into Today beside the tiles' own lines: entries, each of which brings a tile up there for a while, and
//! the assistant's note above them. Both are kept in one text of the account.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_kit::{Answer, Own, Time};
use tilee_rules::board::TileRef;
use tilee_rules::clock::moment;
use tilee_rules::text::{code_points, trim};
use tilee_storage::tiles::{Today, TodayText};

use crate::who::Actor;

const ENTRIES: usize = 4;
const REASON_MOST: usize = 80;

/// The entries and the note whose end has not come.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Placed {
    pub entries: Vec<Entry>,
    pub note: Option<Note>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "NowEntry")]
pub(crate) struct Entry {
    pub widget: TileRef,
    /// Empty when there is none.
    pub reason: String,
    pub until: Time,
    pub by: Actor,
    /// When it was put there.
    pub at: Time,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "NowNote")]
pub(crate) struct Note {
    pub text: String,
    pub until: Time,
    pub by: Actor,
    pub at: Time,
}

/// An entry as the board's answer has it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NowOnBoard")]
pub(crate) struct OnBoard<'a> {
    widget: &'a TileRef,
    #[serde(skip_serializing_if = "str::is_empty")]
    reason: &'a str,
    until: Time,
    by: Actor,
}

/// An entry as somebody asks for it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Wanted {
    widget: TileRef,
    reason: String,
    until: Time,
}

/// As they stand in the one list in the file.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum InFile {
    Entry(Entry),
    Note {
        #[serde(rename = "note")]
        text: String,
        until: Time,
        by: Actor,
        at: Time,
    },
}

impl Placed {
    pub fn of(today: &Today, now: Time) -> Self {
        let items: Vec<Value> = today.text(TodayText::Entries).and_then(|text| serde_json::from_str(text).ok()).unwrap_or_default();
        let mut placed = Self::default();
        for item in items.into_iter().filter_map(|item| serde_json::from_value(item).ok()) {
            match item {
                InFile::Entry(entry) if entry.until > now => placed.entries.push(entry),
                InFile::Note { text, until, by, at } if until > now => _ = placed.note.get_or_insert(Note { text, until, by, at }),
                _ => {}
            }
        }
        placed
    }

    /// Changes them in an account's file, and gives what `change` does.
    pub fn change<T>(own: &Own<'_>, change: impl FnOnce(&mut Self) -> T) -> Answer<T> {
        let was = Self::of(&own.today()?, own.now());
        let mut placed = was.clone();
        let given = change(&mut placed);
        if placed != was {
            let note = placed.note.map(|Note { text, until, by, at }| InFile::Note { text, until, by, at });
            let items: Vec<_> = placed.entries.into_iter().map(InFile::Entry).chain(note).collect();
            let text = (!items.is_empty()).then(|| serde_json::to_string(&items)).transpose()?;
            own.set_today(TodayText::Entries, text.as_deref())?;
        }
        Ok(given)
    }

    /// Puts these entries in the place of those that are there. One that stays as it was is still by whom it was, so that
    /// an agent which reads the list and adds one to it does not become the author of all.
    pub fn replace(&mut self, wanted: Vec<Wanted>, by: Actor, now: Time) {
        let entry = |Wanted { widget, reason, until }: Wanted| {
            let stays = self.entries.iter().find(|entry| entry.widget == widget && entry.reason == reason && entry.until == until).cloned();
            stays.unwrap_or(Entry { widget, reason, until, by, at: now })
        };
        self.entries = wanted.into_iter().map(entry).filter(|entry| entry.until > now).collect();
    }

    /// The entries as the board's answer has them.
    pub fn on_board(&self) -> Vec<OnBoard<'_>> {
        self.entries.iter().map(|Entry { widget, reason, until, by, .. }| OnBoard { widget, reason, until: *until, by: *by }).collect()
    }
}

impl Wanted {
    /// The entries in what somebody sends, `{ "entries": [{ "widget", "reason", "until" }] }`; or why they are none.
    pub fn read_all(sent: &Value) -> Result<Vec<Self>, String> {
        let entries = sent.get("entries").and_then(Value::as_array).ok_or("entries: entries must be a list")?;
        let read = |(at, entry): (usize, &Value)| match entry.as_object() {
            Some(entry) => Self::read(entry).map_err(|why| format!("entries.{at}.{why}")),
            None => Err(format!("entries.{at}: each entry is {{ \"widget\", \"reason\", \"until\" }}")),
        };
        let wanted = entries.iter().enumerate().map(read).collect::<Result<Vec<_>, _>>()?;
        if wanted.len() > ENTRIES {
            return Err(format!("entries: the Now zone has at most {ENTRIES} entries"));
        }
        if wanted.iter().enumerate().any(|(at, one)| wanted[..at].iter().any(|other| other.widget == one.widget)) {
            return Err("entries: a widget can be in the Now zone once".into());
        }
        Ok(wanted)
    }

    fn read(entry: &Map<String, Value>) -> Result<Self, String> {
        let widget = entry.get("widget").and_then(Value::as_str).ok_or("widget: widget is required")?;
        let widget = TileRef::try_from(widget).map_err(|_| "widget: widget must be a widget name or a shared widget such as \"@alex/shopping\"")?;
        let reason = entry.get("reason").map(|reason| reason.as_str().map(trim).ok_or("reason: reason must be a string")).transpose()?.unwrap_or_default();
        if code_points(reason) > REASON_MOST {
            return Err(format!("reason: reason may have at most {REASON_MOST} characters"));
        }
        if reason.contains(|c: char| c.is_ascii_control()) {
            return Err("reason: reason may not contain control characters".into());
        }
        let until = entry.get("until").ok_or("until: until is required: every entry ends, for example 2026-11-25T18:00:00Z")?;
        let until = until.as_str().and_then(moment).ok_or("until: until must be an ISO 8601 date and time with a time zone, for example 2026-11-25T18:00:00Z")?;
        Ok(Self { widget, reason: reason.to_owned(), until: Time(until) })
    }

    pub fn widget(&self) -> &TileRef {
        &self.widget
    }
}
