//! The lines of one tile, as they are kept with what the people who see them did with them, and as one of them sees
//! them now.
//!
//! A tile says lines in two places. What its page says is for the person alone who has it open, and is kept with that
//! person. What its script says is for everybody who sees the tile, and is kept with its owner. In both, what the tile
//! says next takes the place of what it said before.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::{Answer, Own, Time};
use tilee_rules::board::TileRef;
use tilee_rules::item_change::State;
use tilee_storage::tiles::{Today, TodayText};

use crate::said::{LINES, Line};

/// Who says something, and where that is kept.
#[derive(Clone, Copy)]
pub(crate) enum Says<'a> {
    /// The page of a tile, which is named as the person's board does, in the file of that person.
    Page { tile: &'a str, person: &'a str },
    /// The script of a tile, in the file of its owner.
    Script { tile: &'a str },
}

/// What a tile says in one place, without the lines whose time is over.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Lines(Vec<Kept>);

#[derive(Clone, Debug, PartialEq)]
struct Kept {
    line: Line,
    /// What people did with it, by their account.
    marks: BTreeMap<String, Mark>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Mark {
    hidden: bool,
    /// They put it off until then.
    later: Option<Time>,
}

/// A line as its text in the file has it. That of a page has the marks of its one person without a name.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InFile {
    #[serde(flatten)]
    line: Line,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dismissed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    later: Option<Time>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    dismissed_by: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    later_by: BTreeMap<String, Time>,
}

impl<'a> Says<'a> {
    fn text(self) -> TodayText<'a> {
        match self {
            Self::Page { tile, .. } => TodayText::Page(tile),
            Self::Script { tile } => TodayText::Script(tile),
        }
    }
}

impl Lines {
    /// What a tile says as the texts of an account's Today have it. What cannot be read there is left out.
    pub fn of(today: &Today, says: Says<'_>, now: Time) -> Self {
        let lines: Vec<Value> = today.text(says.text()).and_then(|text| serde_json::from_str(text).ok()).unwrap_or_default();
        let lines = lines.into_iter().filter_map(|line| serde_json::from_value(line).ok()).map(|line| Kept::read(line, says, now));
        Self(lines.filter(|kept| kept.line.until > now).take(LINES).collect())
    }

    /// Changes them in an account's file, and gives what `change` does.
    pub fn change<T>(own: &Own<'_>, says: Says<'_>, change: impl FnOnce(&mut Self) -> T) -> Answer<T> {
        let was = Self::of(&own.today()?, says, own.now());
        let mut lines = was.clone();
        let given = change(&mut lines);
        if lines != was {
            let text = (!lines.0.is_empty()).then(|| serde_json::to_string(&lines.0.into_iter().map(|kept| kept.in_file(says)).collect::<Vec<_>>())).transpose()?;
            own.set_today(says.text(), text.as_deref())?;
        }
        Ok(given)
    }

    /// Has the tile say these instead. One whose text stays keeps what people did with it. Whether anybody sees something
    /// new by that.
    pub fn say(&mut self, said: Vec<Line>) -> bool {
        if said.iter().eq(self.0.iter().map(|kept| &kept.line)) {
            return false;
        }
        let marks = |text: &str| self.0.iter().find(|kept| kept.line.text == text).map(|kept| kept.marks.clone()).unwrap_or_default();
        self.0 = said.into_iter().map(|line| Kept { marks: marks(&line.text), line }).collect();
        true
    }

    /// Hides the line with this text from somebody. False when it is so already, or there is none.
    pub fn hide(&mut self, text: &str, person: &str) -> bool {
        self.mark(text, person, |mark| !std::mem::replace(&mut mark.hidden, true))
    }

    /// Puts the line with this text off for somebody. False when it is so already, or there is none.
    pub(crate) fn put_off(&mut self, text: &str, person: &str, until: Time) -> bool {
        self.mark(text, person, |mark| mark.later.replace(until) != Some(until))
    }

    /// Whether `mark` did something with any line of this text.
    fn mark(&mut self, text: &str, person: &str, mut mark: impl FnMut(&mut Mark) -> bool) -> bool {
        let mut any = false;
        for kept in self.0.iter_mut().filter(|kept| kept.line.text == text) {
            any |= mark(kept.marks.entry(person.to_owned()).or_default());
        }
        any
    }

    /// The first line with this text, and its place.
    pub fn find(&self, text: &str) -> Option<(usize, &Line)> {
        self.0.iter().map(|kept| &kept.line).enumerate().find(|(_, line)| line.text == text)
    }

    /// Puts a line back that the tile took away, unless it says it again already.
    pub fn put_back(&mut self, at: usize, line: Line, now: Time) {
        if line.until > now && self.find(&line.text).is_none() {
            self.0.insert(at.min(self.0.len()), Kept { line, marks: BTreeMap::new() });
            self.0.truncate(LINES);
        }
    }

    /// Whether finishing one of them changes what the tile holds.
    pub(crate) fn have_ends(&self) -> bool {
        self.0.iter().any(|kept| kept.line.done.is_some())
    }
}

impl Kept {
    fn read(InFile { line, dismissed, later, dismissed_by, later_by }: InFile, says: Says<'_>, now: Time) -> Self {
        let mut marks = BTreeMap::new();
        if let Says::Page { person, .. } = says {
            marks.insert(person.to_owned(), Mark { hidden: dismissed, later });
        }
        dismissed_by.into_iter().for_each(|person| marks.entry(person).or_insert_with(Mark::default).hidden = true);
        later_by.into_iter().for_each(|(person, until)| marks.entry(person).or_insert_with(Mark::default).later = Some(until));
        marks.values_mut().for_each(|mark| mark.later = mark.later.filter(|until| *until > now));
        marks.retain(|_, mark| *mark != Mark::default());
        Self { line, marks }
    }

    fn in_file(self, says: Says<'_>) -> InFile {
        let Self { line, marks } = self;
        match says {
            Says::Page { person, .. } => {
                let Mark { hidden, later } = marks.get(person).copied().unwrap_or_default();
                InFile { line, dismissed: hidden, later, dismissed_by: Vec::new(), later_by: BTreeMap::new() }
            }
            Says::Script { .. } => InFile {
                line,
                dismissed: false,
                later: None,
                dismissed_by: marks.iter().filter(|(_, mark)| mark.hidden).map(|(person, _)| person.clone()).collect(),
                later_by: marks.into_iter().filter_map(|(person, mark)| Some((person, mark.later?))).collect(),
            },
        }
    }
}

/// A line of a tile as somebody sees it in Today.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "NowLine")]
pub(crate) struct Shown {
    /// The tile, as their board names it.
    pub widget: TileRef,
    #[serde(flatten)]
    pub line: Line,
    /// They hid it, until the tile says something else.
    #[serde(rename = "dismissed", skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub hidden: bool,
    /// The tile's script says it, and not its page.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub script: bool,
    /// Whether they can finish it here, or its matter is done. Without it, there is nothing to press.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick: Option<Tick>,
    /// They put it off until then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub later: Option<Time>,
    /// Until when they can put it off: their next midnight, if something of it is left to be shown then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tomorrow: Option<Time>,
    /// The rule of what must fit that says it, and not the tile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Since when that has something new to tell, which may lie ahead.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub news: Option<Time>,
    /// Whose tile it is, for one of somebody else's; only for who reads the lines without the board before them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub(crate) enum Tick {
    Open,
    Made,
}

/// What somebody who looks at Today has to do with one tile.
pub(crate) struct Eyes<'a> {
    pub person: &'a str,
    pub tile: &'a TileRef,
    /// Whether they may change what the tile holds.
    pub edits: bool,
    /// Their next midnight.
    pub midnight: Time,
}

impl Shown {
    /// A line that nobody did anything with yet, and with which there is nothing to do.
    pub fn said(widget: TileRef, line: Line) -> Self {
        Self { widget, line, hidden: false, script: false, tick: None, later: None, tomorrow: None, rule: None, news: None, owner: None }
    }

    /// What somebody sees of a tile: what its page says for them and then what its script says, a text of both once.
    /// Each line is held against what the tile `holds` at this moment, so that one whose matter somebody finished is
    /// over whether the tile's page ran since or not.
    pub fn of(eyes: &Eyes<'_>, page: Lines, script: Lines, holds: Option<&Value>) -> Vec<Self> {
        let mut lines: Vec<Self> = Vec::new();
        for (Kept { line, marks }, script) in page.0.into_iter().map(|kept| (kept, false)).chain(script.0.into_iter().map(|kept| (kept, true))) {
            let Mark { hidden, later } = marks.get(eyes.person).copied().unwrap_or_default();
            if let Some(same) = lines.iter_mut().find(|other| script && !other.script && other.line.text == line.text) {
                same.hidden |= hidden;
                same.later = later.or(same.later);
                continue;
            }
            let state = line.done.as_ref().zip(holds).map(|(done, holds)| done.state(holds));
            let tick = match state {
                Some(State::Made) => Some(Tick::Made),
                Some(State::Open) if eyes.edits => Some(Tick::Open),
                _ => None,
            };
            lines.push(Self { hidden, script, tick, later, ..Self::said(eyes.tile.clone(), line) });
        }
        let tomorrow: Vec<_> = lines.iter().map(|line| line.is_there_after(eyes.midnight, &lines)).collect();
        lines.iter_mut().zip(tomorrow).for_each(|(line, is_there)| line.tomorrow = is_there.then_some(eyes.midnight));
        lines
    }

    /// Whether something of it is left to be shown after `midnight`: it goes on, or the tile says another line about the
    /// same thing that has begun by then. Without that, to put it off would be to miss it.
    fn is_there_after(&self, midnight: Time, all: &[Self]) -> bool {
        let goes_on = |line: &Line| line.until > midnight;
        let takes_over = |other: &Self| {
            let is_other = other.line.text != self.line.text && self.line.thing().is_some() && other.line.thing() == self.line.thing();
            is_other && !other.hidden && goes_on(&other.line) && other.line.from.is_none_or(|from| from <= midnight)
        };
        goes_on(&self.line) || all.iter().any(takes_over)
    }

    /// Whether they have it before them now.
    pub fn is_there(&self, now: Time) -> bool {
        !self.hidden && self.tick != Some(Tick::Made) && self.later.is_none() && self.line.from.is_none_or(|from| from <= now)
    }

    /// The line for an agent or an app, which can neither finish it nor put it off, and is not told what finishing it does;
    /// one that is put off is hidden for today. `None` for what is done.
    pub(crate) fn for_reader(self, owner: Option<&str>) -> Option<Self> {
        let hidden = self.hidden || self.later.is_some();
        let line = Line { done: None, ..self.line };
        (self.tick != Some(Tick::Made)).then_some(Self { line, hidden, tick: None, later: None, tomorrow: None, news: None, owner: owner.map(str::to_owned), ..self })
    }
}
