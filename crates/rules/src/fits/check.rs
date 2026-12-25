//! Holding a rule against what the tiles hold.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use super::form::{End, Entries, Field, Must, Other, PLACE, Pair, Plain};
use super::spans::{AskedDays, Booked, Moment, Span, is_empty};
use super::{Cannot, Checked, Contents, Days, Found, Gap, Rule, Why};
use crate::clock::{self, Date, Zone};
use crate::data_changes::{name_of, short_name};
use crate::json;
use crate::text::{composed, is_space, spaced, trim};

/// A list with more entries is not checked.
const LIST_MAX: usize = 2000;
/// Of the entries that do not fit, this many are named.
const NAMED: usize = 50;

type Entry = Map<String, Value>;

pub(super) fn check(rule: &Rule, contents: Contents, now: i64, zone: &Zone) -> Result<Checked, Cannot> {
    let Rule { each, must, .. } = rule;
    let needs = match must {
        Must::Filled { filled } => filled.iter().collect(),
        Must::AtLeast { r#in, .. } => vec![r#in],
        Must::NotAfter { date, not_after } => vec![date, not_after],
        Must::NothingIn { nothing_in: other } | Must::SomethingIn { something_in: other } => other.same.iter().map(|Pair(_, mine)| mine).collect(),
    };
    let here = List::read(&each.entries, &needs, contents, zone)?;
    let there = must.other().map(|other| {
        let theirs = other.same.as_ref().map(|Pair(theirs, _)| theirs);
        List::read(&other.entries, theirs.as_slice(), contents, zone)
    });
    let there = there.transpose()?;
    let except = each.except().map(|except| List::read_exceptions(except, contents, zone)).transpose()?;
    if let Must::NotAfter { date, not_after } = must {
        here.has_dates(&[date, not_after])?;
    }

    let mut unread = Unread::default();
    let there = must.other().zip(there).map(|(other, there)| There::read(other, &there, &here, &mut unread));
    let today = zone.day(now);
    let last = each.last_day(today);
    let mut asked = each.every.as_ref().map(|every| AskedDays::new(today, last, &every.days));
    let mut left = 0;
    if let (Some(asked), Some(except)) = (&mut asked, &except) {
        for (at, entry) in except.matching() {
            match entry.and_then(|entry| except.span(entry)) {
                Some(span) => left += asked.leave_out(&span),
                None => unread.add(except, at),
            }
        }
    }

    let mut looked = 0;
    let mut gaps = Gaps::default();
    for (at, entry) in here.matching() {
        let Some(entry) = entry else {
            unread.add(&here, at);
            continue;
        };
        let span = here.span(entry);
        if each.entries.when.is_some() && span.is_none() {
            unread.add(&here, at);
            continue;
        }
        if span.is_some_and(|span| span.to < today || span.from > last) {
            continue;
        }
        let day = match (&mut asked, &span) {
            (Some(asked), Some(span)) => match asked.enter(span) {
                None => continue,
                day => day,
            },
            _ => span.map(|span| span.from.max(today)),
        };
        let Some(fits) = fits(must, entry, there.as_ref().map(|there| (there, span.as_ref(), at)), zone) else {
            unread.add(&here, at);
            continue;
        };
        looked += 1;
        if fits {
            continue;
        }
        let name = name_of(entry).unwrap_or_default();
        let from = span.map(|span| span.from.to_string()).unwrap_or_default();
        let key = match entry.get("id").and_then(written) {
            _ if asked.is_some() => from,
            Some(id) => format!("#{id} {from}"),
            None => format!("{name} {from}"),
        };
        gaps.add(key, Gap { name, day, text: gap_text(&rule.gap, entry), missing: false });
    }
    let days = asked.map(|asked| {
        for day in asked.missing() {
            gaps.add(day.to_string(), Gap { name: String::new(), day: Some(day), text: rule.gap.clone(), missing: true });
        }
        Days { asked: asked.len(), missing: asked.missing().count(), left }
    });
    looked += days.map_or(0, |days| days.missing);
    let alone = there.is_some_and(|there| there.names_none_of(&here));
    let (count, (keys, mut gaps)) = (gaps.all.len(), gaps.by_day());
    gaps.truncate(NAMED);
    Ok(Checked { found: Found { looked, count, gaps, unread: unread.0.len(), days, alone }, keys })
}

/// Whether an entry fits; `None` when something in it cannot be read. With the other list, if the rule reads one, comes
/// when this entry is and its place.
fn fits(must: &Must, entry: &Entry, other: Option<(&There, Option<&Span>, usize)>, zone: &Zone) -> Option<bool> {
    let value = |field: &Field| entry.get(field.as_str());
    match must {
        Must::Filled { filled } => Some(filled.iter().all(|field| is_filled(value(field)))),
        Must::AtLeast { at_least, r#in } => Some(amount(value(r#in))? >= *at_least),
        Must::NotAfter { date, not_after } => Some(Moment::read(value(date), zone)?.is_not_after(Moment::read(value(not_after), zone)?)),
        Must::NothingIn { .. } | Must::SomethingIn { .. } => {
            let (there, span, at) = other?;
            let links = there.mine.map_or_else(|| Some(for_all()), |mine| links(value(mine)))?;
            let mut has = links.iter().map(|link| there.has(link, span, at));
            // Nothing for any of them; or something for each of them, and nobody named has nothing.
            Some(if matches!(must, Must::NothingIn { .. }) { !has.any(|has| has) } else { !links.is_empty() && has.all(|has| has) })
        }
    }
}

/// The day with which a key begins, if it does.
pub(super) fn day_of(key: &str) -> Option<Date> {
    clock::day(key.get(..10)?)
}

/// One list of the contents, with what a rule asks of it.
struct List<'c> {
    entries: &'c Entries,
    items: &'c [Value],
    zone: &'c Zone,
}

impl<'c> List<'c> {
    /// The list, some entry of which has each field that the rule asks for.
    fn read<'v: 'c>(entries: &'c Entries, needs: &[&'c Field], contents: Contents<'_, 'v>, zone: &'c Zone) -> Result<Self, Cannot> {
        // A thing not ticked yet often has no such field at all, which `where` counts as false.
        let only = entries.only.iter().filter(|Pair(_, Plain(value))| !matches!(value, Value::Null | Value::Bool(false))).map(|Pair(field, _)| field);
        Self::with_fields(entries, &only.chain(needs.iter().copied()).collect::<Vec<_>>(), contents, zone)
    }

    /// The same for a list of exceptions, where no entry needs the field of `where`: then none of them counts at the
    /// moment, which asks for more and never for less.
    fn read_exceptions<'v: 'c>(entries: &'c Entries, contents: Contents<'_, 'v>, zone: &'c Zone) -> Result<Self, Cannot> {
        Self::with_fields(entries, &[], contents, zone)
    }

    fn with_fields<'v: 'c>(entries: &'c Entries, fields: &[&'c Field], contents: Contents<'_, 'v>, zone: &'c Zone) -> Result<Self, Cannot> {
        let items = contents(&entries.tile).and_then(|contents| contents.get(entries.list.as_str())).and_then(Value::as_array);
        let list = Self { entries, items: items.map_or(&[], Vec::as_slice), zone };
        if list.items.len() > LIST_MAX {
            return Err(list.cannot(Why::Long, &entries.list));
        }
        if items.is_none() || (!list.items.is_empty() && !list.items.iter().any(Value::is_object)) {
            return Err(list.cannot(Why::List, &entries.list));
        }
        let when = entries.when.as_ref();
        let end = when.and_then(|when| when.end.as_ref()).map(|(End::Until(field) | End::Before(field))| field);
        let dates: Vec<_> = when.map(|when| &when.day).into_iter().chain(end).collect();
        let lacks = |field: &&&Field| !list.items.iter().any(|item| item.get(field.as_str()).is_some());
        if let Some(field) = dates.iter().chain(fields).find(lacks).filter(|_| !list.items.is_empty()) {
            return Err(list.cannot(Why::Field, field));
        }
        list.has_dates(&dates)?;
        Ok(list)
    }

    /// Where entries have something in one of the fields, some of it can be read as a date.
    fn has_dates(&self, fields: &[&Field]) -> Result<(), Cannot> {
        let is_none_read = |field: &&&Field| {
            let mut filled = self.items.iter().map(|item| item.get(field.as_str())).filter(|value| !is_empty(*value)).peekable();
            filled.peek().is_some() && !filled.any(|value| Moment::read(value, self.zone).is_some())
        };
        fields.iter().find(is_none_read).map_or(Ok(()), |field| Err(self.cannot(Why::Date, field)))
    }

    fn cannot(&self, why: Why, name: &Field) -> Cannot {
        Cannot { why, tile: self.entries.tile.clone(), name: name.as_str().to_owned() }
    }

    /// The entries that `where` keeps, with their places; none for something in the list that is no entry.
    fn matching(&self) -> impl Iterator<Item = (usize, Option<&'c Entry>)> {
        let only = self.entries.only.as_ref();
        let keeps = move |entry: &Entry| only.is_none_or(|Pair(field, Plain(wanted))| is_value(entry.get(field.as_str()), wanted));
        self.items.iter().map(Value::as_object).enumerate().filter(move |(_, entry)| entry.is_none_or(keeps))
    }

    fn span(&self, entry: &Entry) -> Option<Span> {
        Span::read(entry, self.entries.when.as_ref()?, self.zone)
    }

    fn is_the_same_as(&self, other: &List) -> bool {
        self.entries.tile == other.entries.tile && self.entries.list == other.entries.list
    }
}

/// What was left out, by its list and its place there: an entry that is read for two things counts once.
#[derive(Default)]
struct Unread<'c>(HashSet<(&'c str, &'c str, usize)>);

impl<'c> Unread<'c> {
    fn add(&mut self, list: &List<'c>, at: usize) {
        self.0.insert((&list.entries.tile, list.entries.list.as_str(), at));
    }
}

/// The entries of the other list by whom or what they are for ([`links`], [`for_all`]).
struct There<'c> {
    /// The field here that says whom or what an entry is for; none where nothing but the time ties the two lists.
    mine: Option<&'c Field>,
    by_link: HashMap<String, Spans>,
    /// When the other list is the same list: what each of its entries is there, which is never in its own way.
    own: HashMap<usize, (HashSet<String>, Spans)>,
}

/// The spans of some entries, or how many there are when nothing asks for their days.
enum Spans {
    Booked(Booked),
    Untimed(usize),
}

impl<'c> There<'c> {
    fn read(other: &'c Other, there: &List<'c>, here: &List, unread: &mut Unread<'c>) -> Self {
        let has_days = other.entries.when.is_some();
        let spans = |entries: &[Option<Span>]| {
            if has_days { Spans::Booked(Booked::of(&entries.iter().flatten().copied().collect::<Vec<_>>())) } else { Spans::Untimed(entries.len()) }
        };
        let mut by_link: HashMap<String, Vec<Option<Span>>> = HashMap::new();
        let mut own = HashMap::new();
        for (at, entry) in there.matching() {
            let span = entry.and_then(|entry| there.span(entry));
            let links = entry.and_then(|entry| match &other.same {
                // Who it is for has to be said; for nobody on purpose is no fault.
                Some(Pair(theirs, _)) => links(Some(entry.get(theirs.as_str())?)),
                None => Some(for_all()),
            });
            if links.is_none() || (has_days && span.is_none()) {
                unread.add(there, at);
            }
            let links = links.unwrap_or_default();
            for link in &links {
                by_link.entry(link.clone()).or_default().push(span);
            }
            if there.is_the_same_as(here) {
                own.insert(at, (links, spans(&[span])));
            }
        }
        let mine = other.same.as_ref().map(|Pair(_, mine)| mine);
        Self { mine, by_link: by_link.into_iter().map(|(link, all)| (link, spans(&all))).collect(), own }
    }

    /// Whether there is something for `link` at the time of `span`, beside the entry at `at` itself.
    fn has(&self, link: &str, span: Option<&Span>, at: usize) -> bool {
        let meeting = |spans: &Spans| match spans {
            Spans::Booked(booked) => span.map_or(0, |span| booked.meeting(span)),
            Spans::Untimed(count) => *count,
        };
        let own = self.own.get(&at).filter(|(links, _)| links.contains(link)).map_or(0, |(_, own)| meeting(own));
        self.by_link.get(link).is_some_and(|all| meeting(all) > own)
    }

    /// Whether both lists name somebody, and never the same one.
    fn names_none_of(&self, here: &List) -> bool {
        let Some(mine) = self.mine else { return false };
        let named: HashSet<String> = here.items.iter().filter_map(|item| links(item.get(mine.as_str()))).flatten().collect();
        !named.is_empty() && !self.by_link.is_empty() && !named.iter().any(|link| self.by_link.contains_key(link))
    }
}

/// What does not fit, each with a key of its own.
#[derive(Default)]
struct Gaps {
    all: Vec<(String, Gap)>,
    /// How many have a key that begins so.
    seen: HashMap<String, usize>,
}

impl Gaps {
    fn add(&mut self, key: String, gap: Gap) {
        let nth = self.seen.entry(key.clone()).or_default();
        *nth += 1;
        self.all.push((if *nth == 1 { key } else { format!("{key} {nth}") }, gap));
    }

    fn by_day(mut self) -> (Vec<String>, Vec<Gap>) {
        self.all.sort_by_key(|(_, gap)| gap.day);
        self.all.into_iter().unzip()
    }
}

/// A text or a number as it is written.
fn written(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => number.as_f64().map(json::number),
        _ => None,
    }
}

/// What two lists are compared by: a text, a number, or an object's `id`.
fn link(value: &Value) -> Option<String> {
    let plain = written(value.as_object().map_or(Some(value), |object| object.get("id"))?)?;
    Some(trim(&composed(&plain)).to_lowercase()).filter(|link| !link.is_empty())
}

/// The people or things a field holds, one or a list of them; none when something in it cannot be read.
fn links(value: Option<&Value>) -> Option<HashSet<String>> {
    match value {
        Some(value) if !is_empty(Some(value)) => match value {
            Value::Array(list) => list.iter().filter(|one| !is_empty(Some(one))).map(link).collect(),
            one => link(one).map(|link| HashSet::from([link])),
        },
        _ => Some(HashSet::new()),
    }
}

/// What an entry is for where nothing ties the two lists but the time.
fn for_all() -> HashSet<String> {
    HashSet::from([String::new()])
}

/// Whether a field has the value that `where` asks for.
fn is_value(value: Option<&Value>, wanted: &Value) -> bool {
    match wanted {
        Value::Null => is_empty(value),
        Value::Bool(false) => value == Some(wanted) || is_empty(value),
        Value::Bool(true) => value == Some(wanted),
        _ => value.is_some_and(|value| !value.is_object() && link(value) == link(wanted)),
    }
}

fn is_filled(value: Option<&Value>) -> bool {
    !is_empty(value) && value != Some(&Value::Bool(false)) && value.and_then(Value::as_object).is_none_or(|object| !object.is_empty())
}

/// How much a field holds: a number, or how many a list has; `None` when it is neither.
fn amount(value: Option<&Value>) -> Option<f64> {
    match value {
        _ if is_empty(value) => Some(0.0),
        Some(Value::Array(list)) => Some(list.iter().filter(|one| is_filled(Some(one))).count() as f64),
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) => {
            // `3,5` is how people write it. Rust reads more than a number (`inf`, `1e3`).
            let text = trim(text);
            let is_plain = text.trim_start_matches('-').split([',', '.']).all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
            text.replacen(',', ".", 1).parse().ok().filter(|_| is_plain)
        }
        _ => None,
    }
}

/// The rule's line for an entry, with its fields in the places; an empty one goes with the punctuation around it.
fn gap_text(gap: &str, entry: &Entry) -> String {
    let filled = PLACE.replace_all(gap, |place: &regex::Captures| entry.get(&place[1]).and_then(written).map(|text| short_name(&text)).unwrap_or_default());
    let line = spaced(&filled, is_space);
    line.trim_matches(|c| is_space(c) || matches!(c, ':' | ',' | ';' | '·' | '–' | '-')).to_owned()
}
