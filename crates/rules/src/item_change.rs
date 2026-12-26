//! One small change to what is in a tile, described as data and not as code: a tile says how a line of Today
//! is done, and the hub makes the change when the person presses "Done".
//!
//! ```json
//! { "list": "milestones", "id": "a1", "set": { "done": true } }
//! { "list": "chores", "id": "c1", "add": { "done": { "period": "2026-12-21", "by": "alex", "at": "$today" } }, "once": "period" }
//! ```
//!
//! - `list` is a list at the top of the tile's own contents and `id` one thing in it. Nothing in the form names
//!   a tile, a person or a path, so it reaches nothing but the contents of the tile that says it.
//! - `set` gives the thing plain values: a text, a number, true, false or null. A value that is a list or an
//!   object now is never replaced. `add` adds one entry of plain values to a list inside the thing; `once`
//!   names the value of the entry that no other entry has, so that nothing is entered twice.
//! - A value may be a word that the hub fills in at the moment of the change ([`Word`]), where whoever takes
//!   the form allows it.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::fits::Plain;
use crate::json::{self, entries, same};
use crate::text::{code_points, first_units, is_control_or_bidi};

/// Plain values by their keys: none of them is a list or an object.
type Values = Map<String, Value>;

/// A change, checked. It is written as the tile's author writes it, but for a number's `id`, which is a text.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(into = "Written", try_from = "Written")]
pub struct ItemChange {
    list: String,
    id: String,
    what: What,
}

#[derive(Clone, Debug, PartialEq)]
enum What {
    Set(Values),
    /// One list inside the thing, the entry it gets, and which value of the entry no other entry there has.
    Add {
        key: String,
        entry: Values,
        once: Option<String>,
    },
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Written {
    list: String,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<BTreeMap<String, Plain>>")]
    set: Option<Values>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<BTreeMap<String, BTreeMap<String, Plain>>>")]
    add: Option<BTreeMap<String, Values>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    once: Option<String>,
}

impl From<ItemChange> for Written {
    fn from(ItemChange { list, id, what }: ItemChange) -> Self {
        let (set, add, once) = match what {
            What::Set(values) => (Some(values), None, None),
            What::Add { key, entry, once } => (None, Some(BTreeMap::from([(key, entry)])), once),
        };
        Self { list, id, set, add, once }
    }
}

impl TryFrom<Written> for ItemChange {
    type Error = &'static str;

    fn try_from(Written { list, id, set, add, once }: Written) -> Result<Self, Self::Error> {
        let what = match (set, add.and_then(|mut add| add.pop_first())) {
            (Some(values), None) => What::Set(values),
            (None, Some((key, entry))) => What::Add { key, entry, once },
            _ => return Err("a change has either \"set\" or \"add\""),
        };
        Ok(Self { list, id, what })
    }
}

/// What the hub fills in at the moment of a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Word {
    /// The day of whoever makes the change (YYYY-MM-DD).
    Today,
    /// Their name.
    Name,
    /// The tile's own id of them.
    Person,
}

impl Word {
    const ALL: [Self; 3] = [Self::Today, Self::Name, Self::Person];

    fn text(self) -> &'static str {
        match self {
            Self::Today => "$today",
            Self::Name => "$name",
            Self::Person => "$person",
        }
    }

    fn of(value: &Value) -> Option<Self> {
        let text = value.as_str()?;
        Self::ALL.into_iter().find(|word| word.text() == text)
    }
}

/// What the words stand for in one change.
#[derive(Clone, Copy, Debug, Default)]
pub struct Words<'a> {
    pub today: Option<&'a str>,
    pub name: Option<&'a str>,
    pub person: Option<&'a str>,
}

impl<'a> Words<'a> {
    fn get(&self, word: Word) -> Option<&'a str> {
        match word {
            Word::Today => self.today,
            Word::Name => self.name,
            Word::Person => self.person,
        }
    }
}

/// At most this many values in one change.
const VALUES_MAX: usize = 5;
/// A text value's length at most, in characters.
const TEXT_MAX: usize = 200;
const ID_MAX: usize = 100;

/// A key: letters of any script, digits, `_` and `-`, at most 40 characters, a letter or `_` first.
static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\p{L}_][\p{L}\p{N}_-]{0,39}$").unwrap());

/// What every object has by itself in JavaScript: the page and the tiles read these contents too.
const EVERY_OBJECT_HAS: [&str; 13] = [
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "prototype",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// Why a text cannot be a key in a tile's contents that a change or a rule names; `which` says which one it is.
pub(crate) fn key_fault(name: &str, which: &str) -> Option<String> {
    if !KEY.is_match(name) {
        return Some(format!("{which} must be a name of letters, digits, \"_\" and \"-\", at most 40 characters"));
    }
    EVERY_OBJECT_HAS.contains(&name).then(|| format!("{which} may not be \"{name}\""))
}

fn check_key(name: &str, which: &str) -> Result<(), String> {
    key_fault(name, which).map_or(Ok(()), Err)
}

fn is_plain(value: &Value) -> bool {
    !value.is_array() && !value.is_object()
}

fn check_values(value: &Value, which: &str, words: &[Word]) -> Result<Values, String> {
    let object = value.as_object().ok_or_else(|| format!("{which} must be an object of plain values, such as {{ \"done\": true }}"))?;
    if !(1..=VALUES_MAX).contains(&object.len()) {
        return Err(format!("{which} must have 1 to {VALUES_MAX} values"));
    }
    for (key, value) in entries(object) {
        check_key(key, &format!("a key in {which}"))?;
        if !is_plain(value) {
            return Err(format!("{which}.{key} must be a text, a number, true, false or null"));
        }
        let Some(text) = value.as_str() else { continue };
        if code_points(text) > TEXT_MAX {
            return Err(format!("{which}.{key} may have at most {TEXT_MAX} characters"));
        }
        if text.contains(is_control_or_bidi) {
            return Err(format!("{which}.{key} may not hold control characters or direction marks"));
        }
        // What reads like a word to fill in.
        let like_a_word = text.strip_prefix('$').is_some_and(|word| !word.is_empty() && word.bytes().all(|c| c.is_ascii_lowercase()));
        if like_a_word && !words.iter().any(|word| word.text() == text) {
            let known = words.iter().map(|word| word.text()).collect::<Vec<_>>().join(", ");
            let known = if known.is_empty() { known } else { format!(" ({known})") };
            return Err(format!("{which}.{key}: \"{text}\" is no word the board fills in here{known}"));
        }
    }
    Ok(object.clone())
}

impl ItemChange {
    /// A change as somebody describes it, or why it is refused, for the tile's author. `words` are those the
    /// hub fills in for this use; any other is refused.
    pub fn read(value: &Value, words: &[Word]) -> Result<Self, String> {
        let object = value.as_object().ok_or("must be { \"list\", \"id\" } with \"set\" or \"add\"")?;
        if let Some((key, _)) = entries(object).find(|(key, _)| !["list", "id", "set", "add", "once"].contains(&key.as_str())) {
            return Err(format!("may have \"list\", \"id\", \"set\", \"add\" and \"once\", not {}", Value::from(first_units(key, 40))));
        }
        let list = object.get("list").and_then(Value::as_str).ok_or("\"list\" is required: the name of a list at the top of the tile's data")?;
        check_key(list, "\"list\"")?;
        let id = object.get("id").and_then(id_text).ok_or("\"id\" is required: the id of one item of the list")?;
        if id.is_empty() || code_points(&id) > ID_MAX || id.contains(is_control_or_bidi) {
            return Err(format!("\"id\" must be a number or a text of 1 to {ID_MAX} characters"));
        }
        let once = object.get("once");
        let what = match (object.get("set"), object.get("add")) {
            (Some(set), None) => {
                if once.is_some() {
                    return Err("\"once\" belongs to \"add\"".into());
                }
                let values = check_values(set, "set", words)?;
                // Which item it is never changes.
                if values.contains_key("id") {
                    return Err("set may not change the \"id\" of an item".into());
                }
                What::Set(values)
            }
            (None, Some(add)) => {
                let one = add.as_object().filter(|add| add.len() == 1).and_then(|add| add.iter().next());
                let (key, entry) = one.ok_or("add must name one list inside the item, with the entry it gets: { \"done\": { … } }")?;
                check_key(key, "the list in add")?;
                if key == "id" {
                    return Err("the list in add may not be \"id\"".into());
                }
                let entry = check_values(entry, &format!("add.{key}"), words)?;
                let fixed = |once: &Value| once.as_str().filter(|once| entry.get(*once).is_some_and(|value| Word::of(value).is_none())).map(str::to_owned);
                let once = once.map(|once| fixed(once).ok_or_else(|| format!("\"once\" must name a value of add.{key} that is not filled in later"))).transpose()?;
                What::Add { key: key.clone(), entry, once }
            }
            _ => return Err("needs either \"set\" or \"add\"".into()),
        };
        Ok(Self { list: list.to_owned(), id, what })
    }

    /// The list at the top of the tile's contents.
    pub fn list(&self) -> &str {
        &self.list
    }

    /// The thing's `id` as text; one stored as a number is found by it as well.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The thing, as a tile's contents have it.
    pub fn item<'a>(&self, data: &'a Value) -> Option<&'a Map<String, Value>> {
        find(data, &self.list, &self.id).map(|(_, item)| item)
    }

    /// The values it gives, each with its key; one of an entry inside the thing has both keys (`done.by`).
    pub fn values(&self) -> impl Iterator<Item = (String, &Value)> {
        let (values, list) = match &self.what {
            What::Set(values) => (values, None),
            What::Add { key, entry, .. } => (entry, Some(key)),
        };
        entries(values).map(move |(key, value)| (list.map_or_else(|| key.clone(), |list| format!("{list}.{key}")), value))
    }

    /// Whether the hub fills in this word in it.
    pub fn needs(&self, word: Word) -> bool {
        self.values().any(|(_, value)| Word::of(value) == Some(word))
    }

    /// The values that say whether the change is made already: those that no word stands for.
    fn fixed(&self) -> Vec<(&String, &Value)> {
        match &self.what {
            What::Add { entry, once: Some(once), .. } => entry.iter().filter(|(key, _)| *key == once).collect(),
            What::Set(values) | What::Add { entry: values, .. } => values.iter().filter(|(_, value)| Word::of(value).is_none()).collect(),
        }
    }

    /// Whether contents can tell that the change is made: at least one of its values is not filled in later.
    pub fn can_be_seen(&self) -> bool {
        !self.fixed().is_empty()
    }

    /// Where the change stands in a tile's contents.
    pub fn state(&self, data: &Value) -> State {
        find(data, &self.list, &self.id).map_or(State::Gone, |(_, item)| self.state_in(item))
    }

    fn state_in(&self, item: &Map<String, Value>) -> State {
        let fixed = self.fixed();
        let made = match &self.what {
            What::Set(values) => {
                if !values.keys().filter_map(|key| item.get(key)).all(is_plain) {
                    return State::Gone;
                }
                holds(item, &fixed)
            }
            What::Add { key, .. } => match item.get(key) {
                None | Some(Value::Null) => false,
                Some(Value::Array(inner)) => inner.iter().filter_map(Value::as_object).any(|one| holds(one, &fixed)),
                Some(_) => return State::Gone,
            },
        };
        if made && !fixed.is_empty() { State::Made } else { State::Open }
    }

    /// What stands now where the change writes, for one that is agreed on now and made later; `None` when it
    /// cannot be made now.
    pub fn place(&self, data: &Value) -> Option<Place> {
        let (_, item) = find(data, &self.list, &self.id)?;
        (self.state_in(item) == State::Open).then(|| self.place_in(item))
    }

    fn place_in(&self, item: &Map<String, Value>) -> Place {
        match &self.what {
            What::Set(values) => Place(values.keys().filter_map(|key| Some((key.clone(), item.get(key)?.clone()))).collect()),
            // It writes over nothing.
            What::Add { .. } => Place::default(),
        }
    }

    /// Makes the change in a tile's contents and says what taking it back needs. With `agreed`, only where the
    /// place still holds what it did then. The contents stay as they were where the change is not made.
    pub fn make(&self, data: &mut Value, words: Words, agreed: Option<&Place>) -> Result<MadeChange, NotMade> {
        let (at, item) = find(data, &self.list, &self.id).ok_or(NotMade::Gone)?;
        let state = self.state_in(item);
        if state == State::Gone {
            return Err(NotMade::Gone);
        }
        if agreed.is_some_and(|agreed| *agreed != self.place_in(item)) {
            return Err(NotMade::Changed);
        }
        if state == State::Made {
            return Err(NotMade::Made);
        }
        let filled = |values: &Values| {
            let fill = |(key, value): (&String, &Value)| {
                let value = match Word::of(value) {
                    None => value.clone(),
                    Some(word) => words.get(word).ok_or(NotMade::NoWord(word))?.into(),
                };
                Ok((key.clone(), value))
            };
            values.iter().map(fill).collect::<Result<Values, _>>()
        };
        let done = match &self.what {
            What::Set(values) => {
                let changed = |(key, is): (String, Value)| {
                    let was = item.get(&key).cloned();
                    (!was.as_ref().is_some_and(|was| same(was, &is))).then_some(Changed { key, is, was })
                };
                let changed: Vec<_> = filled(values)?.into_iter().filter_map(changed).collect();
                if changed.is_empty() {
                    return Err(NotMade::Made);
                }
                Done::Set(changed)
            }
            What::Add { key, entry, .. } => Done::Add { key: key.clone(), entry: filled(entry)?, fresh: !item.get(key).is_some_and(Value::is_array) },
        };
        let item = &mut data[&self.list][at];
        match &done {
            Done::Set(changed) => changed.iter().for_each(|Changed { key, is, .. }| item[key] = is.clone()),
            Done::Add { key, entry, fresh } => {
                if *fresh {
                    item[key] = Value::Array(Vec::new());
                }
                if let Some(inner) = item[key].as_array_mut() {
                    inner.push(Value::Object(entry.clone()));
                }
            }
        }
        Ok(MadeChange { list: self.list.clone(), id: self.id.clone(), done })
    }
}

/// What stood where a change writes: its keys with their values, without those that had none. It is kept with
/// what was agreed on.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Place(Values);

impl PartialEq for Place {
    fn eq(&self, other: &Self) -> bool {
        self.0.len() == other.0.len() && self.0.iter().all(|(key, value)| other.0.get(key).is_some_and(|theirs| same(value, theirs)))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// It can be made.
    Open,
    Made,
    /// The thing is not there, or what it holds is not of the form the change was written for.
    Gone,
}

/// Why a change is not made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NotMade {
    #[error("what the change is about is not there, or of another form")]
    Gone,
    #[error("the change is made already")]
    Made,
    #[error("something else stands where the change writes than when it was agreed on")]
    Changed,
    #[error("there is nothing to fill in for {}", .0.text())]
    NoWord(Word),
}

/// A change that was made, so that exactly it can be taken back.
#[derive(Clone, Debug, PartialEq)]
pub struct MadeChange {
    list: String,
    id: String,
    done: Done,
}

#[derive(Clone, Debug, PartialEq)]
enum Done {
    Set(Vec<Changed>),
    /// The entry a list inside the thing got; `fresh`: that list was not there before.
    Add {
        key: String,
        entry: Values,
        fresh: bool,
    },
}

/// A value that became another one: what it is now, and what it was.
#[derive(Clone, Debug, PartialEq)]
struct Changed {
    key: String,
    is: Value,
    was: Option<Value>,
}

/// The thing of a change, or what the change left there, is no longer as the change left it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("what was changed is no longer as the change left it")]
pub struct Gone;

impl MadeChange {
    /// Takes the change back: only the values it changed, or the entry it added, whatever else changed since.
    /// The contents stay as they are where that cannot be.
    pub fn take_back(&self, data: &mut Value) -> Result<(), Gone> {
        let (at, item) = find(data, &self.list, &self.id).ok_or(Gone)?;
        match &self.done {
            Done::Set(changed) => {
                if !changed.iter().all(|Changed { key, is, .. }| item.get(key).is_some_and(|now| same(now, is))) {
                    return Err(Gone);
                }
                let Some(item) = data[&self.list][at].as_object_mut() else { return Err(Gone) };
                for Changed { key, was, .. } in changed {
                    match was {
                        Some(was) => _ = item.insert(key.clone(), was.clone()),
                        None => _ = item.shift_remove(key),
                    }
                }
            }
            Done::Add { key, entry, fresh } => {
                let inner = item.get(key).and_then(Value::as_array).ok_or(Gone)?;
                let entry: Vec<_> = entry.iter().collect();
                let ours = |one: &Value| one.as_object().is_some_and(|one| one.len() == entry.len() && holds(one, &entry));
                let place = inner.iter().rposition(ours).ok_or(Gone)?;
                let alone = inner.len() == 1;
                let Some(item) = data[&self.list][at].as_object_mut() else { return Err(Gone) };
                if *fresh && alone {
                    item.shift_remove(key);
                } else if let Some(inner) = item.get_mut(key).and_then(Value::as_array_mut) {
                    inner.remove(place);
                }
            }
        }
        Ok(())
    }
}

fn holds(item: &Map<String, Value>, values: &[(&String, &Value)]) -> bool {
    values.iter().all(|(key, value)| item.get(*key).is_some_and(|now| same(now, value)))
}

/// The thing of a list with this id, and where it is; `None` when it is not there, or not exactly once.
fn find<'a>(data: &'a Value, list: &str, id: &str) -> Option<(usize, &'a Map<String, Value>)> {
    let items = data.as_object()?.get(list)?.as_array()?;
    let mut found = items.iter().enumerate().filter_map(|(at, item)| Some((at, item.as_object()?))).filter(|(_, item)| item.get("id").and_then(id_text).as_deref() == Some(id));
    let one = found.next()?;
    found.next().is_none().then_some(one)
}

/// An id as text: it may be a text or a number.
fn id_text(id: &Value) -> Option<String> {
    match id {
        Value::String(id) => Some(id.clone()),
        Value::Number(id) => id.as_f64().map(json::number),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const DAY_AND_NAME: [Word; 2] = [Word::Today, Word::Name];

    fn change(value: Value) -> ItemChange {
        ItemChange::read(&value, &DAY_AND_NAME).unwrap()
    }

    fn tick() -> ItemChange {
        change(json!({ "list": "milestones", "id": "a1", "set": { "done": true } }))
    }

    fn turn() -> ItemChange {
        change(json!({ "list": "chores", "id": "c1", "add": { "done": { "period": "2026-12-21", "by": "alex", "at": "$today" } }, "once": "period" }))
    }

    fn trip() -> Value {
        json!({ "title": "Lisbon", "milestones": [{ "id": "a1", "text": "Insurance", "done": false, "note": { "by": "x" } }, { "id": 2, "text": "Pack" }] })
    }

    /// The contents with the change made in them, and what takes it back.
    fn made(mut data: Value, change: &ItemChange, words: Words) -> (Value, MadeChange) {
        let made = change.make(&mut data, words, None).unwrap();
        (data, made)
    }

    fn taken_back(mut data: Value, made: &MadeChange) -> Option<Value> {
        let before = data.clone();
        match made.take_back(&mut data) {
            Ok(()) => Some(data),
            Err(Gone) => {
                assert_eq!(data, before);
                None
            }
        }
    }

    #[test]
    fn refuses_everything_but_one_item_of_one_list_and_a_few_plain_values() {
        let set = json!({ "done": true });
        for value in [
            json!(null),
            json!("x"),
            json!([]),
            json!({}),
            json!({ "list": "items", "set": set }),
            json!({ "id": "a", "set": set }),
            json!({ "list": "items", "id": "a" }),
            json!({ "list": "items", "id": "a", "set": set, "add": { "done": { "a": 1 } } }),
            json!({ "list": "items", "id": "a", "set": set, "tile": "@alice/todo" }),
            json!({ "list": "items", "id": "a", "set": set, "widget": "todo" }),
            json!({ "list": "a.b", "id": "a", "set": set }),
            json!({ "list": "../x", "id": "a", "set": set }),
            json!({ "list": "x\n", "id": "a", "set": set }),
            json!({ "list": "x".repeat(41), "id": "a", "set": set }),
            json!({ "list": ["items"], "id": "a", "set": set }),
            json!({ "list": "items", "id": "", "set": set }),
            json!({ "list": "items", "id": { "a": 1 }, "set": set }),
            json!({ "list": "items", "id": "x".repeat(101), "set": set }),
            json!({ "list": "items", "id": "a", "set": {} }),
            json!({ "list": "items", "id": "a", "set": { "a": 1, "b": 1, "c": 1, "d": 1, "e": 1, "f": 1 } }),
            json!({ "list": "items", "id": "a", "set": [true] }),
            json!({ "list": "items", "id": "a", "set": { "done": { "deep": true } } }),
            json!({ "list": "items", "id": "a", "set": { "done": [1] } }),
            json!({ "list": "items", "id": "a", "set": { "text": "x".repeat(201) } }),
            json!({ "list": "items", "id": "a", "set": { "text": "one\ntwo" } }),
            json!({ "list": "items", "id": "a", "set": { "text": "a\u{202e}b" } }),
            json!({ "list": "items", "id": "a", "set": { "id": "b" } }),
            json!({ "list": "items", "id": "a", "set": set, "once": "done" }),
            json!({ "list": "items", "id": "a", "add": {} }),
            json!({ "list": "items", "id": "a", "add": { "done": { "a": 1 }, "more": { "a": 1 } } }),
            json!({ "list": "items", "id": "a", "add": { "id": { "a": 1 } } }),
            json!({ "list": "items", "id": "a", "add": { "done": [1] } }),
            json!({ "list": "items", "id": "a", "add": { "done": { "a": 1 } }, "once": "b" }),
            json!({ "list": "items", "id": "a", "add": { "done": { "a": 1 } }, "once": null }),
            json!({ "list": "items", "id": "a", "add": { "done": { "a": "$today" } }, "once": "a" }),
            json!({ "list": "items", "id": "a", "set": { "who": "$person" } }),
            json!({ "list": "items", "id": "a", "set": { "who": "$secret" } }),
        ] {
            assert!(ItemChange::read(&value, &DAY_AND_NAME).is_err(), "{value}");
        }
    }

    #[test]
    fn refuses_names_that_objects_have_by_themselves_wherever_a_name_stands() {
        for name in EVERY_OBJECT_HAS {
            for value in [
                json!({ "list": name, "id": "a", "set": { "done": true } }),
                json!({ "list": "items", "id": "a", "set": { name: true } }),
                json!({ "list": "items", "id": "a", "add": { name: { "a": 1 } } }),
                json!({ "list": "items", "id": "a", "add": { "done": { name: true } } }),
            ] {
                assert!(ItemChange::read(&value, &[]).is_err(), "{value}");
            }
        }
    }

    #[test]
    fn takes_a_number_as_an_id_words_of_any_script_as_names_and_only_the_words_allowed() {
        let set = json!({ "erledigt": true, "fällig": null, "preis": 2.5, "wort": "$5", "error": "none" });
        let read = change(json!({ "list": "aufgaben", "id": 7.0, "set": set }));
        assert_eq!(read, ItemChange { list: "aufgaben".into(), id: "7".into(), what: What::Set(set.as_object().unwrap().clone()) });
        assert!(ItemChange::read(&json!({ "list": "a", "id": "b", "set": { "on": "$today" } }), &[]).is_err());
        assert!(turn().can_be_seen());
        assert!(!change(json!({ "list": "days", "id": "thu", "set": { "who": "$name" } })).can_be_seen());
    }

    #[test]
    fn is_written_as_it_was_described() {
        for value in [
            json!({ "list": "milestones", "id": "a1", "set": { "done": true } }),
            json!({ "list": "chores", "id": "c1", "add": { "done": { "period": "x", "at": "$today" } }, "once": "period" }),
            json!({ "list": "chores", "id": "c1", "add": { "log": { "error": "none" } } }),
        ] {
            let read = change(value.clone());
            assert_eq!(serde_json::to_string(&read).unwrap(), value.to_string());
            assert_eq!(serde_json::from_value::<ItemChange>(value).unwrap(), read);
        }
        assert!(serde_json::from_value::<ItemChange>(json!({ "list": "a", "id": "b" })).is_err());
    }

    #[test]
    fn writes_only_its_values_into_its_item() {
        let (data, change) = made(trip(), &tick(), Words::default());
        assert_eq!(data.to_string(), trip().to_string().replacen("\"done\":false", "\"done\":true", 1));
        assert_eq!(tick().state(&data), State::Made);
        assert_eq!(tick().make(&mut data.clone(), Words::default(), None), Err(NotMade::Made));
        assert_eq!(taken_back(data, &change), Some(trip()));
    }

    #[test]
    fn a_number_is_the_same_however_it_is_written() {
        let paid = change(json!({ "list": "bills", "id": "1", "set": { "paid": 5 } }));
        let bills = json!({ "bills": [{ "id": 1.0, "paid": 5.0 }] });
        assert_eq!(paid.state(&bills), State::Made);
        let named = change(json!({ "list": "bills", "id": "1", "set": { "paid": 5, "by": "$name" } }));
        let (data, change) = made(json!({ "bills": [{ "id": 1, "paid": 4 }] }), &named, Words { name: Some("Mira"), ..Words::default() });
        assert_eq!(data, json!({ "bills": [{ "id": 1, "paid": 5, "by": "Mira" }] }));
        assert_eq!(taken_back(json!({ "bills": [{ "id": 1, "paid": 5.0, "by": "Mira" }] }), &change), Some(json!({ "bills": [{ "id": 1, "paid": 4 }] })));
    }

    #[test]
    fn takes_away_again_what_was_not_there_before() {
        let (data, change) = made(trip(), &change(json!({ "list": "milestones", "id": "2", "set": { "done": true } })), Words::default());
        assert_eq!(data["milestones"][1], json!({ "id": 2, "text": "Pack", "done": true }));
        assert_eq!(taken_back(data, &change), Some(trip()));
    }

    #[test]
    fn takes_back_its_own_values_alone() {
        let (mut data, change) = made(trip(), &tick(), Words::default());
        data["milestones"][0]["text"] = json!("Travel insurance");
        data["milestones"].as_array_mut().unwrap().push(json!({ "id": "new", "text": "Maps" }));
        assert_eq!(
            taken_back(data.clone(), &change).unwrap()["milestones"],
            json!([{ "id": "a1", "text": "Travel insurance", "done": false, "note": { "by": "x" } }, { "id": 2, "text": "Pack" }, { "id": "new", "text": "Maps" }])
        );
        data["milestones"][0]["done"] = json!("later");
        assert_eq!(taken_back(data, &change), None);
    }

    #[test]
    fn adds_an_entry_once_whoever_it_names() {
        let chores = json!({ "chores": [{ "id": "c1", "name": "Bathroom" }] });
        let (data, change) = made(chores.clone(), &turn(), Words { today: Some("2026-12-23"), ..Words::default() });
        assert_eq!(data, json!({ "chores": [{ "id": "c1", "name": "Bathroom", "done": [{ "period": "2026-12-21", "by": "alex", "at": "2026-12-23" }] }] }));
        let entered = |period: &str, by: &str| json!({ "chores": [{ "id": "c1", "done": [{ "period": period, "by": by, "at": "2026-12-21" }] }] });
        assert_eq!(turn().state(&entered("2026-12-21", "sam")), State::Made);
        assert_eq!(turn().state(&entered("2026-12-14", "alex")), State::Open);
        assert_eq!(taken_back(data.clone(), &change), Some(chores.clone()));
        let mut more = data;
        let next = json!({ "period": "2026-12-28", "by": "sam", "at": "2026-12-28" });
        more["chores"][0]["done"].as_array_mut().unwrap().push(next.clone());
        assert_eq!(taken_back(more, &change), Some(json!({ "chores": [{ "id": "c1", "name": "Bathroom", "done": [next] }] })));
        // A list that was there stays, empty as it was.
        let empty = json!({ "chores": [{ "id": "c1", "done": [] }] });
        let (data, change) = made(empty.clone(), &turn(), Words { today: Some("2026-12-23"), ..Words::default() });
        assert_eq!(taken_back(data, &change), Some(empty));
        assert_eq!(turn().make(&mut chores.clone(), Words::default(), None), Err(NotMade::NoWord(Word::Today)));
    }

    #[test]
    fn is_gone_where_the_item_is_not_is_there_twice_or_holds_something_of_another_form() {
        for mut data in [
            json!(null),
            json!([]),
            json!("x"),
            json!({}),
            json!({ "milestones": "x" }),
            json!({ "milestones": [] }),
            json!({ "milestones": [{ "id": "b" }] }),
            json!({ "milestones": [{ "id": "a1" }, { "id": "a1" }] }),
            json!({ "milestones": [{ "id": "a1", "done": [{ "at": 1 }] }] }),
            json!({ "milestones": [null, ["a1"]] }),
        ] {
            assert_eq!(tick().state(&data), State::Gone, "{data}");
            assert_eq!(tick().place(&data), None);
            assert_eq!(tick().make(&mut data, Words::default(), None), Err(NotMade::Gone));
        }
        assert_eq!(turn().state(&json!({ "chores": [{ "id": "c1", "done": true }] })), State::Gone);
        assert_eq!(turn().state(&json!({ "chores": [{ "id": "c1", "done": null }] })), State::Open);
    }

    #[test]
    fn is_made_only_where_what_was_agreed_on_still_stands() {
        let who = change(json!({ "list": "days", "id": "thu", "set": { "who": "$name", "note": "by car", "seats": 4 } }));
        let day = |who: &str, seats: Value| json!({ "days": [{ "id": "thu", "who": who, "seats": seats }] });
        let agreed = who.place(&day("", json!(1))).unwrap();
        assert_eq!(serde_json::to_value(&agreed).unwrap(), json!({ "who": "", "seats": 1 }));
        let kept: Place = serde_json::from_str(r#"{"seats":1.0,"who":""}"#).unwrap();
        let words = Words { name: Some("Mira"), ..Words::default() };
        assert!(who.make(&mut day("", json!(1)), words, Some(&kept)).is_ok());
        assert_eq!(who.make(&mut day("sam", json!(1)), words, Some(&kept)), Err(NotMade::Changed));
        assert_eq!(who.make(&mut json!({ "days": [] }), words, Some(&kept)), Err(NotMade::Gone));
        // Made by somebody else in the meantime: the place holds something else, and that is said.
        let agreed = tick().place(&trip()).unwrap();
        let (data, _) = made(trip(), &tick(), Words::default());
        assert_eq!(tick().make(&mut data.clone(), Words::default(), Some(&agreed)), Err(NotMade::Changed));
        assert_eq!(tick().place(&data), None);
        // An entry writes over nothing.
        assert_eq!(turn().place(&json!({ "chores": [{ "id": "c1" }] })), Some(Place::default()));
    }

    #[test]
    fn says_what_it_gives_and_what_is_filled_in() {
        let given: Vec<_> = turn().values().map(|(key, value)| (key, value.clone())).collect();
        assert_eq!(given, [("done.period".to_owned(), json!("2026-12-21")), ("done.by".into(), json!("alex")), ("done.at".into(), json!("$today"))]);
        assert_eq!((turn().list(), turn().id()), ("chores", "c1"));
        assert!(turn().needs(Word::Today) && !turn().needs(Word::Name) && !tick().needs(Word::Today));
    }
}
