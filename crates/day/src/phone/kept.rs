//! A tile whose lines a person has on their phone, as their account keeps it: which of its lines were dealt with, how
//! many went today, and when it is looked at next.

use std::time::Duration;

use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use tilee_kit::{Answer, Record, Time};
use tilee_rules::board::TileRef;

use crate::lines::{Shown, Tick};

/// How many lines of one tile go to a person's phone in a day, and how many of all their tiles.
const OF_A_TILE: u32 = 10;
const OF_ALL: u32 = 20;
/// A line whose time came longer ago than this does not go any more. The hub was down then.
const LATE: Duration = Duration::from_secs(15 * 60);
/// How many lines that were dealt with are remembered. A tile says six at a time at the most, its page and its script
/// together.
const SEEN: usize = 20;
/// When one is due with nothing ahead: after all others, so that everybody who has any is found.
const NOT_AHEAD: Time = Time(253_402_300_799_999);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OnPhone {
    /// The tile, as the person's board names it.
    pub widget: TileRef,
    /// When its lines are looked at next. `None` while nothing is ahead.
    next_at: Option<Time>,
    /// The lines that were dealt with, whether they went or not, for as long as they stand.
    seen: Vec<Seen>,
    /// The person's day on which `sent` lines went. Empty before the first look.
    day: String,
    sent: u32,
    /// The last day on which the limit held a line back.
    held: Option<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Seen {
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    from: Option<Time>,
    until: Time,
    /// Of a rule's line: the rule, and what was new. Its text is another one with every entry that is put right.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rule: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    news: Option<Time>,
}

/// Why a line that opened does not go.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum KeptBack {
    /// Its time came too long ago.
    Late,
    /// As many went today as may.
    Limit,
    /// No way to the phone takes it: the day's limit of each is reached, or something in it would be a link.
    NoWay,
}

impl KeptBack {
    /// What the log calls it.
    pub fn event(self) -> &'static str {
        match self {
            Self::Late => "phone.late",
            Self::Limit => "phone.held",
            Self::NoWay => "phone.not-sent",
        }
    }
}

impl Record for OnPhone {
    const KIND: &'static str = "phone-tile";

    fn id(&self) -> &str {
        &self.widget
    }

    fn due(&self) -> Option<Time> {
        Some(self.next_at.unwrap_or(NOT_AHEAD))
    }
}

impl OnPhone {
    /// From now on the tile's lines go. Those that stand in Today already do not: the person has them before them.
    pub fn new(widget: TileRef, lines: &[Shown], now: Time) -> Self {
        let seen = lines.iter().filter(|line| line.widget == widget && has_opened(line, now)).map(Seen::from).collect();
        let next_at = next(lines.iter().filter(|line| line.widget == widget), now);
        Self { widget, next_at, seen, day: String::new(), sent: 0, held: None }
    }

    pub fn is_due(&self, now: Time) -> bool {
        self.next_at.is_some_and(|at| at <= now)
    }

    /// It is looked at then, whatever its lines say.
    pub fn at(self, at: Time) -> Self {
        Self { next_at: Some(at), ..self }
    }

    /// Keeps what a look found. When its time is another one now than `was`, the tile said something meanwhile, and it is
    /// looked at again then.
    pub(crate) fn learns(self, found: Self, was: Time) -> Self {
        if self.next_at == Some(was) { found } else { Self { next_at: self.next_at, ..found } }
    }

    /// It has nothing to say that anybody knows of.
    pub(crate) fn without_lines(&self) -> Self {
        Self { next_at: None, ..self.clone() }
    }

    /// How many lines went on a day.
    pub fn went_on(&self, day: Date) -> u32 {
        if self.day == day.to_string() { self.sent } else { 0 }
    }

    pub fn is_held(&self, today: Date) -> bool {
        self.held == Some(today)
    }

    /// Whether the person reads something else of the two in the tile's menu.
    pub(crate) fn looks_like(&self, other: &Self) -> bool {
        self.held == other.held
    }

    /// Has the lines go that opened since the last look, one after the other. `went` counts those of all the person's tiles
    /// today; `goes` shows one, and says whether it went; `not` hears of each that does not go.
    pub fn look(&self, lines: &[Shown], today: Date, now: Time, went: &mut u32, mut goes: impl FnMut(&str) -> Answer<bool>, mut not: impl FnMut(KeptBack)) -> Answer<Self> {
        let mut seen: Vec<_> = self.seen.iter().filter(|seen| seen.until > now).cloned().collect();
        let (mut sent, mut held) = (self.went_on(today), self.held);
        let lines = || lines.iter().filter(|line| line.widget == self.widget);
        for line in lines() {
            // One that is done is not in Today, and no reason to pass over another one of the same time.
            if !has_opened(line, now) || line.tick == Some(Tick::Made) || seen.iter().any(|seen| seen.is(line)) {
                continue;
            }
            // Nothing came since the person allowed the rule, and read what does not fit.
            if line.rule.is_some() && line.news.is_none() {
                continue;
            }
            seen.retain(|seen| seen.rule.is_none() || seen.rule != line.rule);
            seen.push(line.into());
            // It is not in their Today, and no news when it is back.
            if line.hidden || line.later.is_some() {
                continue;
            }
            // One that says no time opened when it was said, and so the tile was due.
            let opened = opens(line).or(self.next_at).unwrap_or(now);
            if opened + LATE < now {
                not(KeptBack::Late);
            } else if sent >= OF_A_TILE || *went >= OF_ALL {
                held = Some(today);
                not(KeptBack::Limit);
            } else if goes(&line.line.text)? {
                sent += 1;
                *went += 1;
            } else {
                not(KeptBack::NoWay);
            }
        }
        seen.drain(..seen.len().saturating_sub(SEEN));
        Ok(Self { widget: self.widget.clone(), next_at: next(lines(), now), seen, day: today.to_string(), sent, held })
    }
}

impl From<&Shown> for Seen {
    fn from(line: &Shown) -> Self {
        Self { text: line.line.text.clone(), from: line.line.from, until: line.line.until, rule: line.rule.clone(), news: line.news }
    }
}

impl Seen {
    /// Whether it is this line. The same text said again is, and another text for the same time, such as a countdown.
    fn is(&self, Shown { line, rule, news, .. }: &Shown) -> bool {
        match rule {
            Some(_) => self.rule == *rule && self.news == *news,
            None => self.text == line.text || (line.from.is_some() && self.from == line.from && self.until == line.until),
        }
    }
}

/// When a line opens: at the time that it says, or for a rule's when it has something new to tell.
fn opens(line: &Shown) -> Option<Time> {
    line.line.from.or(line.news)
}

fn has_opened(line: &Shown, now: Time) -> bool {
    opens(line).is_none_or(|at| at <= now)
}

/// When the next of these lines opens.
fn next<'a>(lines: impl Iterator<Item = &'a Shown>, now: Time) -> Option<Time> {
    lines.filter_map(opens).filter(|at| *at > now).min()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::said::Line;

    const NOW: Time = Time(1_800_000_000_000);
    const MINUTE: Duration = Duration::from_secs(60);

    fn todo() -> TileRef {
        "todo".try_into().unwrap()
    }

    fn line(text: &str, from: Option<Time>) -> Shown {
        Shown::said(todo(), Line { text: text.into(), from, until: NOW + MINUTE * 60, due: None, done: None })
    }

    /// What goes of these lines at a time, why others do not, and what is known then.
    fn looks(on: &OnPhone, lines: &[Shown], now: Time, went: &mut u32) -> (Vec<String>, Vec<KeptBack>, OnPhone) {
        let (mut gone, mut not) = (Vec::new(), Vec::new());
        let goes = |text: &str| {
            Ok(!text.contains('@') && {
                gone.push(text.to_owned());
                true
            })
        };
        let found = on.look(lines, Date::constant(2027, 1, 15), now, went, goes, |why| not.push(why)).unwrap();
        (gone, not, found)
    }

    #[test]
    fn a_line_goes_once_when_it_opens_and_not_long_after() {
        let ahead = |minutes| Some(NOW + MINUTE * minutes);
        let lines = [line("Open", None), line("Fold", ahead(5)), line("Shape", ahead(30))];
        let on = OnPhone::new(todo(), &lines, NOW);
        assert_eq!((on.is_due(NOW + MINUTE * 4), on.is_due(NOW + MINUTE * 5)), (false, true));
        let (gone, not, on) = looks(&on, &lines, NOW + MINUTE * 5, &mut 0);
        assert_eq!((gone, not, on.next_at), (vec!["Fold".to_owned()], vec![], ahead(30)));
        // A countdown is the same line, and a new one without a time opened when the tile said it.
        let lines = [line("Fold in a minute", ahead(5)), line("Bake", None), line("Ask @bot", None), line("Shape", ahead(30))];
        let (gone, not, on) = looks(&on.at(NOW + MINUTE * 46), &lines, NOW + MINUTE * 46, &mut 0);
        assert_eq!((gone, not, on.next_at, on.sent), (vec!["Bake".to_owned()], vec![KeptBack::NoWay, KeptBack::Late], None, 2));
        assert_eq!(looks(&on, &lines, NOW + MINUTE * 47, &mut 0).0, Vec::<String>::new());
    }

    #[test]
    fn a_rules_line_goes_when_it_has_news_and_hidden_ones_never() {
        let rule = |text: &str, news| Shown { rule: Some("f_1".into()), news, ..line(text, None) };
        let on = OnPhone::new(todo(), &[], NOW);
        let (gone, _, on) = looks(&on, &[rule("2 days", None), Shown { hidden: true, ..line("Hidden", None) }], NOW, &mut 0);
        assert_eq!(gone, Vec::<String>::new());
        let (gone, _, on) = looks(&on, &[rule("3 days", Some(NOW))], NOW, &mut 0);
        assert_eq!(gone, ["3 days"]);
        // One day is put right, and then another one is wrong.
        let (gone, _, on) = looks(&on, &[rule("2 days", Some(NOW)), line("Hidden", None)], NOW, &mut 0);
        assert_eq!(gone, Vec::<String>::new());
        assert_eq!(looks(&on, &[rule("3 days", Some(NOW + MINUTE))], NOW + MINUTE, &mut 0).0, ["3 days"]);
    }

    #[test]
    fn so_many_go_in_a_day() {
        let (mut on, mut went) = (OnPhone::new(todo(), &[], NOW), 0);
        for step in 0..12 {
            on = looks(&on, &[line(&format!("Step {step}"), None)], NOW, &mut went).2;
        }
        let today = Date::constant(2027, 1, 15);
        assert_eq!((went, on.went_on(today), on.is_held(today), on.is_held(today.tomorrow().unwrap())), (10, 10, true, false));
        let (_, not, other) = looks(&OnPhone::new(todo(), &[], NOW), &[line("One more", None)], NOW, &mut 20);
        assert_eq!((not, other.is_held(today)), (vec![KeptBack::Limit], true));
    }

    #[test]
    fn what_is_said_during_a_look_is_for_the_next() {
        let (on, again) = (OnPhone::new(todo(), &[], NOW), NOW + MINUTE * 5);
        let found = OnPhone { sent: 3, ..on.clone() };
        assert_eq!(on.clone().at(again).learns(found.clone(), again), found);
        assert_eq!(on.at(NOW + MINUTE).learns(found.clone(), again), found.at(NOW + MINUTE));
    }
}
