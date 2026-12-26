//! The form of a rule: what it may say, and why one is refused. The reasons are for the agent that wrote it.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use schemars::JsonSchema;
use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use super::Rule;
use crate::addresses::Tile;
use crate::clock::{Date, Weekday, days_after};
use crate::item_change::key_fault;
use crate::json;
use crate::names::TileName;
use crate::text::{code_points, first_units, is_hidden_in_name, trim};

/// A rule's sentence at most, in characters, and each of its two lines.
const SAY_MAX: usize = 120;
const LINE_MAX: usize = 60;
/// How far ahead a rule looks at most, and unless it says otherwise.
const WITHIN_MAX: i64 = 366;
const WITHIN_DEFAULT: i64 = 30;
/// With `filled`, at most this many fields.
const FILLED_MAX: usize = 3;
/// The longest text that `where` compares with, in characters.
const VALUE_MAX: usize = 100;

type Object = Map<String, Value>;
type Read<T> = Result<T, String>;

/// The name of a list or of a field in a tile's contents.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline, with = "String")]
pub(super) struct Field(String);

/// Entries of one list of a tile.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "FitEntries")]
pub(super) struct Entries {
    /// As a board names it.
    pub tile: String,
    pub list: Field,
    #[serde(flatten)]
    pub when: Option<When>,
    /// One field and the value it has, which is no list and no object; false is also a field that is missing, null one
    /// that is empty.
    #[serde(rename = "where", skip_serializing_if = "Option::is_none")]
    pub only: Option<Pair<Plain>>,
}

/// The fields with an entry's day, and with its end if it has one.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub(super) struct When {
    pub day: Field,
    #[serde(flatten)]
    #[schemars(with = "Ends")]
    pub end: Option<End>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum End {
    /// The last day still belongs to it.
    Until(Field),
    /// That day no longer does.
    Before(Field),
}

/// An [`End`] as it stands beside the day.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
struct Ends {
    /// The last day still belongs to it.
    #[schemars(skip_serializing_if = "Option::is_none")]
    until: Option<Field>,
    /// That day no longer does.
    #[schemars(skip_serializing_if = "Option::is_none")]
    before: Option<Field>,
}

/// The entries that a rule is about.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "FitEach")]
pub(super) struct Each {
    #[serde(flatten)]
    pub entries: Entries,
    /// How many days ahead count, today being 0; for entries that have a day.
    #[serde(skip_serializing_if = "Option::is_none")]
    within: Option<i64>,
    #[serde(flatten)]
    pub every: Option<Every>,
}

/// The weekdays that must have an entry, but for the days on which one of the entries `except` is.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub(super) struct Every {
    #[serde(rename = "every")]
    pub days: Vec<Weekday>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub except: Option<Entries>,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(untagged, rename_all_fields = "camelCase")]
#[schemars(rename = "FitMust")]
pub(super) enum Must {
    Filled {
        filled: Vec<Field>,
    },
    AtLeast {
        #[serde(serialize_with = "as_in_javascript")]
        at_least: f64,
        r#in: Field,
    },
    NothingIn {
        nothing_in: Other,
    },
    SomethingIn {
        something_in: Other,
    },
    NotAfter {
        date: Field,
        not_after: Field,
    },
}

/// The other list, tied to an entry by its day, by `same` or by both.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "FitOther")]
pub(super) struct Other {
    #[serde(flatten)]
    pub entries: Entries,
    /// A field there, and the field here that holds the same person or thing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same: Option<Pair<Field>>,
}

/// An object with one key.
#[derive(Clone, Debug, PartialEq, JsonSchema)]
#[schemars(inline, with = "BTreeMap<String, T>")]
pub(super) struct Pair<T>(pub Field, pub T);

/// A value that is no list and no object, such as what `where` can compare with.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "PlainValue", extend("type" = ["string", "number", "boolean", "null"]))]
pub struct Plain(pub Value);

impl Field {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn read(value: Option<&Value>, which: &str) -> Read<Self> {
        Self::named(value.and_then(Value::as_str).ok_or_else(|| format!("{which} must be the name of a field"))?, which)
    }

    fn named(name: &str, which: &str) -> Read<Self> {
        key_fault(name, which).map_or_else(|| Ok(Self(name.to_owned())), Err)
    }

    fn is(name: &str) -> bool {
        key_fault(name, "").is_none()
    }
}

impl Each {
    /// The last day on which its entries count.
    pub fn last_day(&self, today: Date) -> Date {
        days_after(today, self.within.unwrap_or(0))
    }

    pub fn except(&self) -> Option<&Entries> {
        self.every.as_ref()?.except.as_ref()
    }
}

impl Must {
    /// The other list, if it reads one.
    pub fn other(&self) -> Option<&Other> {
        match self {
            Self::NothingIn { nothing_in: other } | Self::SomethingIn { something_in: other } => Some(other),
            Self::Filled { .. } | Self::AtLeast { .. } | Self::NotAfter { .. } => None,
        }
    }
}

impl TryFrom<Value> for Rule {
    type Error = String;

    fn try_from(value: Value) -> Read<Self> {
        let rule = value.as_object().ok_or("a rule is { \"say\", \"each\", \"must\", \"gap\", \"gaps\" }")?;
        only_keys(rule, &["say", "each", "must", "gap", "gaps"], "a rule")?;
        let say = read_line(rule.get("say"), "say", SAY_MAX)?;
        let each = read_each(rule.get("each"))?;
        let must = read_must(rule.get("must"), &each.entries)?;
        let gap = read_line(rule.get("gap"), "gap", LINE_MAX)?;
        if let Some(name) = places(&gap).find(|name| !Field::is(name)) {
            return Err(format!("gap: {{{}}} must name a field of the entry", first_units(name, 40)));
        }
        if each.every.is_some() && places(&gap).next().is_some() {
            return Err("gap has no fields in braces with each.every: a day without an entry has none. The days are added to it".into());
        }
        let gaps = rule.get("gaps").map(|gaps| read_line(Some(gaps), "gaps", LINE_MAX)).transpose()?;
        if gaps.as_ref().is_some_and(|gaps| places(gaps).next().is_none() || places(gaps).any(|name| name != "n")) {
            return Err("gaps is the line for several entries, with {n} for how many and no other place".into());
        }
        Ok(Self { say, each, must, gap, gaps })
    }
}

/// The names in braces in one of a rule's lines.
pub(super) fn places(line: &str) -> impl Iterator<Item = &str> {
    PLACE.captures_iter(line).filter_map(|place| place.get(1)).map(|name| name.as_str())
}

/// A name in braces in one of a rule's lines.
pub(super) static PLACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{([^{}]*)\}").unwrap());

fn read_line(value: Option<&Value>, which: &str, max: usize) -> Read<String> {
    let line = value.and_then(Value::as_str).map(trim).filter(|line| !line.is_empty()).ok_or_else(|| format!("{which} is required: a short text"))?;
    if code_points(line) > max {
        return Err(format!("{which} may have at most {max} characters"));
    }
    if line.contains(is_hidden_in_name) {
        return Err(format!("{which} is one line of plain text, without control characters, direction marks or characters that show nothing"));
    }
    Ok(line.to_owned())
}

fn only_keys(object: &Object, known: &[&str], which: &str) -> Read<()> {
    let unknown = json::entries(object).map(|(key, _)| key).find(|key| !known.contains(&key.as_str()));
    let known = || known.iter().map(|key| format!("\"{key}\"")).collect::<Vec<_>>().join(", ");
    unknown.map_or(Ok(()), |key| Err(format!("{which} may have {}, not {}", known(), json::quoted(first_units(key, 40)))))
}

fn read_each(value: Option<&Value>) -> Read<Each> {
    let each = value.and_then(Value::as_object).ok_or("each is { \"tile\", \"list\", \"day\", \"within\", \"where\", \"every\", \"except\" }: the entries the rule is about")?;
    only_keys(each, &["tile", "list", "day", "until", "before", "where", "within", "every", "except"], "each")?;
    let entries = read_entries(each, "each", None)?;
    let within = match each.get("within") {
        None => entries.when.as_ref().map(|_| WITHIN_DEFAULT),
        Some(_) if entries.when.is_none() => return Err("each.within needs each.day".into()),
        Some(days) => {
            let days = json::whole(days).filter(|days| (0..=WITHIN_MAX).contains(days));
            Some(days.ok_or_else(|| format!("each.within is a whole number of days, 0 to {WITHIN_MAX}"))?)
        }
    };
    let every = each.get("every").map(|days| read_every(days, each, &entries)).transpose()?;
    if every.is_none() && each.contains_key("except") {
        return Err("each.except needs each.every: it leaves out days".into());
    }
    Ok(Each { entries, within, every })
}

fn read_every(days: &Value, each: &Object, entries: &Entries) -> Read<Every> {
    let days = read_weekdays(days).ok_or_else(|| {
        let known = Weekday::ALL.map(|day| format!("\"{}\"", day.name())).join(", ");
        format!("each.every is \"day\" or a list of weekdays: {known}")
    })?;
    if entries.when.is_none() {
        return Err("each.every needs each.day: the field with the day".into());
    }
    if !each.contains_key("within") {
        return Err("each.every needs each.within: how many days ahead must have an entry already".into());
    }
    let except = each.get("except").map(|except| {
        let except = except.as_object().ok_or("each.except names entries whose days are left out: { \"list\", \"day\" }")?;
        only_keys(except, &["tile", "list", "day", "until", "before", "where"], "each.except")?;
        let except = read_entries(except, "each.except", Some(&entries.tile))?;
        if except.when.is_some() { Ok(except) } else { Err("each.except.day is missing: the field with the day that is left out".to_owned()) }
    });
    Ok(Every { days, except: except.transpose()? })
}

/// `"day"` for all seven, or a list of them, each once and in their order.
fn read_weekdays(value: &Value) -> Option<Vec<Weekday>> {
    if value == "day" {
        return Some(Weekday::ALL.into());
    }
    let named = value.as_array().filter(|days| (1..=7).contains(&days.len()))?;
    let mut days = named.iter().map(|day| Weekday::named(day.as_str()?)).collect::<Option<Vec<_>>>()?;
    days.sort_unstable();
    days.dedup();
    Some(days)
}

/// The keys that name entries; `own_tile` is the tile of entries that name none.
fn read_entries(object: &Object, which: &str, own_tile: Option<&str>) -> Read<Entries> {
    let tile = object.get("tile").map_or(own_tile, Value::as_str).filter(|tile| TileName::try_from(*tile).is_ok() || Tile::is_written(tile));
    let tile = tile.ok_or_else(|| format!("{which}.tile must be the name of a tile, or a shared one such as \"@alex/shifts\""))?;
    let list = Field::read(object.get("list"), &format!("{which}.list")).map_err(|why| format!("{why}; it names a list at the top of the tile's data"))?;
    let field = |key: &str| object.get(key).map(|name| Field::read(Some(name), &format!("{which}.{key}"))).transpose();
    let day = field("day")?;
    let end = match (field("until")?, field("before")?) {
        (Some(_), Some(_)) => return Err(format!("{which} has either \"until\" (the last day belongs to it) or \"before\" (that day no longer does)")),
        (until, before) => until.map(End::Until).or(before.map(End::Before)),
    };
    let when = match (day, end) {
        (Some(day), end) => Some(When { day, end }),
        (None, None) => None,
        (None, Some(_)) => return Err(format!("{which}.day is missing: the field where it begins")),
    };
    let only = object.get("where").map(|value| {
        let wants = "a field and its value, a text, a number, true, false or null";
        read_pair(value, &format!("{which}.where"), plain, wants)
    });
    Ok(Entries { tile: tile.to_owned(), list, when, only: only.transpose()? })
}

/// One field and what `read` makes of its value.
fn read_pair<T>(value: &Value, which: &str, read: impl Fn(&Value) -> Option<T>, wants: &str) -> Read<Pair<T>> {
    let mut fields = value.as_object().into_iter().flatten();
    let (Some((name, value)), None) = (fields.next(), fields.next()) else { return Err(format!("{which} has exactly one field: {wants}")) };
    let field = Field::named(name, &format!("the field in {which}"))?;
    Ok(Pair(field, read(value).ok_or_else(|| format!("{which}: {wants}"))?))
}

/// A text of nothing but white space is the same as none.
fn plain(value: &Value) -> Option<Plain> {
    let plain = match value {
        Value::String(text) if code_points(text) > VALUE_MAX || text.contains(is_hidden_in_name) => None,
        Value::String(text) => Some(Some(trim(text)).filter(|text| !text.is_empty()).into()),
        Value::Number(number) => number.as_f64().map(shortest),
        Value::Null | Value::Bool(_) => Some(value.clone()),
        Value::Array(_) | Value::Object(_) => None,
    };
    plain.map(Plain)
}

/// A number in the one form it has in JavaScript, where `7.0` is `7`.
fn shortest(number: f64) -> Value {
    json::whole(&number.into()).filter(|whole| whole.unsigned_abs() < 1 << 53).map_or_else(|| number.into(), Value::from)
}

fn as_in_javascript<S: Serializer>(number: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    shortest(*number).serialize(serializer)
}

fn read_must(value: Option<&Value>, each: &Entries) -> Read<Must> {
    const KINDS: &str = "\"filled\", \"atLeast\" with \"in\", \"nothingIn\", \"somethingIn\", or \"date\" with \"notAfter\"";
    let must = value.and_then(Value::as_object).ok_or_else(|| format!("must is one of {KINDS}"))?;
    let mut kinds = ["filled", "atLeast", "nothingIn", "somethingIn", "date"].into_iter().filter_map(|kind| Some((kind, must.get(kind)?)));
    let (Some((kind, value)), None) = (kinds.next(), kinds.next()) else { return Err(format!("must is exactly one of {KINDS}")) };
    match kind {
        "filled" => {
            only_keys(must, &["filled"], "must")?;
            let named = value.as_array().map_or(std::slice::from_ref(value), Vec::as_slice);
            if !(1..=FILLED_MAX).contains(&named.len()) {
                return Err(format!("must.filled names 1 to {FILLED_MAX} fields"));
            }
            let mut filled = Vec::new();
            for name in named {
                let field = Field::read(Some(name), "must.filled")?;
                if !filled.contains(&field) {
                    filled.push(field);
                }
            }
            Ok(Must::Filled { filled })
        }
        "atLeast" => {
            only_keys(must, &["atLeast", "in"], "must")?;
            let at_least = value.as_f64().filter(|number| *number > 0.0 && *number <= 1e9).ok_or("must.atLeast is a number above 0")?;
            Ok(Must::AtLeast { at_least, r#in: Field::read(must.get("in"), "must.in")? })
        }
        "date" => {
            only_keys(must, &["date", "notAfter"], "must")?;
            let (date, not_after) = (Field::read(Some(value), "must.date")?, Field::read(must.get("notAfter"), "must.notAfter")?);
            if date == not_after { Err("must.date and must.notAfter are two fields".into()) } else { Ok(Must::NotAfter { date, not_after }) }
        }
        _ => {
            only_keys(must, &[kind], "must")?;
            let other = read_other(value, &format!("must.{kind}"), each)?;
            Ok(if kind == "nothingIn" { Must::NothingIn { nothing_in: other } } else { Must::SomethingIn { something_in: other } })
        }
    }
}

fn read_other(value: &Value, which: &str, each: &Entries) -> Read<Other> {
    let other = value.as_object().ok_or_else(|| format!("{which} names the other list: {{ \"list\", \"same\", \"day\" }}"))?;
    only_keys(other, &["tile", "list", "day", "until", "before", "where", "same"], which)?;
    let entries = read_entries(other, which, Some(&each.tile))?;
    let same = other.get("same").map(|value| {
        let mine = |value: &Value| Field::read(Some(value), "").ok();
        let wants = "a field there and the field of the entry that holds the same person or thing, such as { \"who\": \"driver\" }";
        read_pair(value, &format!("{which}.same"), mine, wants)
    });
    let same = same.transpose()?;
    if entries.when.is_some() && each.when.is_none() {
        return Err(format!("{which}.day needs each.day: the two are held against each other"));
    }
    if entries.when.is_none() && same.is_none() {
        return Err(format!("{which} needs \"same\", \"day\" or both: what ties an entry there to one here"));
    }
    Ok(Other { entries, same })
}

impl<T: Serialize> Serialize for Pair<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(1))?;
        map.serialize_entry(&self.0, &self.1)?;
        map.end()
    }
}
