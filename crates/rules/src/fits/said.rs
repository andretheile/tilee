//! What a rule and its check say: to the person in Today, and to the agent that proposed the rule.

use serde_json::{Map, Value};

use super::form::{Entries, places};
use super::{Cannot, Contents, Found, Rule, Why};
use crate::Language;
use crate::clock::Date;
use crate::json;
use crate::text::{code_points, cut};

/// The days that a line names.
const DAYS_NAMED: usize = 3;
/// Of a tile, this many names are told, each at most so long, and this many entries are looked through for them.
const NAMES: usize = 30;
const NAME_MAX: usize = 40;
const LOOKED_THROUGH: usize = 200;
/// The longest example of what a field holds.
const EXAMPLE_MAX: usize = 60;

pub(super) fn line(rule: &Rule, found: &Found, language: Language, max: usize) -> Option<String> {
    let what = match (&rule.gaps, &found.gaps[..]) {
        (_, []) => return None,
        (_, [gap]) if gap.text.is_empty() => rule.say.clone(),
        (_, [gap]) => gap.text.clone(),
        (Some(gaps), _) => gaps.replace("{n}", &found.count.to_string()),
        (None, _) if places(&rule.gap).next().is_none() => rule.gap.clone(),
        (None, _) => match language {
            Language::En => format!("{}: {} do not fit", rule.say, found.count),
            Language::De => format!("{}: {} passen nicht", rule.say, found.count),
        },
    };
    let mut days: Vec<Date> = found.gaps.iter().filter_map(|gap| gap.day).collect();
    days.dedup();
    let named = days.iter().take(DAYS_NAMED).map(|day| short_day(*day, language)).collect::<Vec<_>>().join(", ");
    let when = match days.len() {
        0 => String::new(),
        1..=DAYS_NAMED => format!(" · {named}"),
        _ => format!(" · {named} …"),
    };
    Some(format!("{}{when}", cut(&what, max.saturating_sub(code_points(&when)))))
}

/// `9 Jan`, as the page writes it.
fn short_day(day: Date, language: Language) -> String {
    let months = match language {
        Language::En => ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"],
        Language::De => ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."],
    };
    let month = months[usize::from(day.month().unsigned_abs() - 1) % 12];
    match language {
        Language::En => format!("{} {month}", day.day()),
        Language::De => format!("{}. {month}", day.day()),
    }
}

/// Why a rule cannot be checked, with what the tile has instead.
pub(super) fn instead<'c>(rule: &Rule, Cannot { why, tile, name }: &Cannot, contents: Contents<'_, 'c>) -> String {
    let read = [Some(&rule.each.entries), rule.must.other().map(|other| &other.entries), rule.each.except()];
    let of_tile = read.into_iter().flatten().filter(|entries| entries.tile == *tile);
    let mut lists: Vec<&Entries> = Vec::new();
    for entries in of_tile {
        // Each list once, also when the rule reads it for two things.
        if !lists.iter().any(|one| one.list == entries.list) {
            lists.push(entries);
        }
    }
    let entries = || lists.iter().flat_map(|entries| entries_of(entries, contents));
    match why {
        Why::List => {
            let lists = contents(tile).and_then(Value::as_object).into_iter().flat_map(json::entries).filter(|(_, value)| value.is_array());
            format!("the data of \"{tile}\" has no list \"{name}\" of entries; its lists are {}", listed(lists.map(|(key, _)| &**key)))
        }
        Why::Long => format!("the list \"{name}\" of \"{tile}\" is too long to be checked"),
        Why::Field => format!("no entry there has the field \"{name}\" (\"{tile}\"); the entries have {}", fields(entries())),
        Why::Date => {
            let example = entries().filter_map(|entry| entry.get(name)).find(|value| !value.is_null() && *value != "").map(json::stringify).unwrap_or_default();
            let example = cut(&example, EXAMPLE_MAX);
            format!("\"{name}\" of \"{tile}\" holds no date the hub can read (YYYY-MM-DD, with a time or without), but for example {example}")
        }
    }
}

/// Why the line for an entry would lack a word: none of the entries has the field.
pub(super) fn unknown_place<'c>(rule: &Rule, contents: Contents<'_, 'c>) -> Option<String> {
    let entries = || entries_of(&rule.each.entries, contents);
    entries().next()?;
    let unknown = places(&rule.gap).find(|name| !entries().any(|entry| entry.contains_key(*name)))?;
    Some(format!("gap: no entry has the field \"{unknown}\"; the entries have {}", fields(entries())))
}

fn entries_of<'c>(entries: &Entries, contents: Contents<'_, 'c>) -> impl Iterator<Item = &'c Map<String, Value>> + use<'c> {
    let list = contents(&entries.tile).and_then(|contents| contents.get(entries.list.as_str())).and_then(Value::as_array);
    list.into_iter().flatten().filter_map(Value::as_object)
}

fn fields<'c>(entries: impl Iterator<Item = &'c Map<String, Value>>) -> String {
    let mut names: Vec<&String> = Vec::new();
    for name in entries.take(LOOKED_THROUGH).flat_map(json::entries).map(|(name, _)| name) {
        // One more than are told shows that there are more.
        if names.len() <= NAMES && !names.contains(&name) {
            names.push(name);
        }
    }
    listed(names.into_iter().map(String::as_str))
}

/// Names from a board or a tile as data in a message: quoted, a few of them.
pub fn listed<'c>(mut names: impl Iterator<Item = &'c str>) -> String {
    let named: Vec<_> = names.by_ref().take(NAMES).map(|name| json::quoted(&cut(name, NAME_MAX))).collect();
    if named.is_empty() { "none".into() } else { format!("{}{}", named.join(", "), if names.next().is_some() { ", …" } else { "" }) }
}
