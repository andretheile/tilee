//! Questions to the people who have a tile: "Who can drive on Saturday?", with two to five answers of one press each.
//!
//! Who asks and who is asked is decided at the moment of the press ([`about`]). Who sees which answer, and by which name, is
//! decided in one place ([`shown`]): the asker and the tile's owner see everybody's. The others who were asked see numbers,
//! and a name only where the tile knows its people and that person said yes to it. People on one list never learn of each
//! other through a question.
//!
//! A question ends once and for all ([`settling`]): settled as its asker wished, when everybody has answered, when its time is
//! up, or closed. Every end but the last is told to its asker once. With the first yes that settles it the hub enters the
//! question's one small change in the tile, as the asker's own, and only where the place still holds what it held when the
//! question was sent.
//!
//! An assistant writes a question too, and sends none ([`prepared`]): it waits, seen by nobody but the person whose run it is,
//! until they press for it.
//!
//! Whoever has not answered is reminded once. A question goes with its tile, with the tile's last share, when its asker loses
//! the tile, and with either account; a person who loses the tile is taken off it with their answer.

/// Goes on with what is done, or answers with why it is not.
macro_rules! done {
    ($what:expr) => {
        match $what {
            Ok(done) => done,
            Err(not) => return Ok(Err(not)),
        }
    };
}

mod about;
mod asking;
mod kept;
mod prepared;
mod routes;
mod settling;
mod shown;
mod telegram;
mod text;
mod times;
mod words;

use std::sync::Arc;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::{Caller, Refusal};

use crate::Actor;
pub(crate) use about::About;
pub(crate) use kept::{Stop, is_stopped, note_sent, sent_since, stop};
pub(crate) use prepared::Prepared;
pub(crate) use routes::routes;
pub(crate) use settling::{Asking, begin, follow, too_fast};
pub(crate) use shown::Ask;
pub(crate) use text::line;

/// `need` of a question that is settled once everybody has answered.
const EVERYBODY: u32 = 0;
/// The longest text of a question, and of an answer, in characters.
const TEXT: usize = 160;
const ANSWER: usize = 40;
const ANSWERS: std::ops::RangeInclusive<usize> = 2..=5;
/// One question goes to at most this many people.
const PEOPLE: usize = 30;
/// How many questions of a tile are open at most.
const OPEN: usize = 10;
/// How many questions a person sends within a day at most, and how many to one and the same person.
const A_DAY: usize = 20;
pub(crate) const A_DAY_TO_ONE: usize = 10;
/// A question without a time ends after this many days, and a time lies at most this many ahead.
const DAYS: u32 = 14;
const DAYS_AHEAD: u32 = 90;
/// An ended question is kept for this many days with its answers.
const KEPT_DAYS: u32 = 30;
/// How many questions a run writes at most, and how many wait for their person at once.
const A_RUN: usize = 3;
const WAITING: usize = 10;

/// How a question ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "AskEnding")]
pub(crate) enum Ending {
    /// As its asker wished.
    Settled,
    /// Everybody who can has answered, and the yes were too few.
    Short,
    Time,
    /// By its asker or the tile's owner.
    Closed,
}

/// What became of the change that a question carries, once it is settled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "AskEntered")]
pub(crate) enum Entered {
    Made,
    /// The place holds something else than when the question was sent.
    Changed,
    /// The place is no longer there.
    Gone,
    /// The asker may no longer change the tile.
    NoRight,
    /// Nobody said yes whose name the tile may hold.
    Unnamed,
    /// For want of room.
    Failed,
}

/// A person who presses for something about questions: on the board, or in their chat.
#[derive(Clone)]
struct Presser {
    person: Arc<str>,
    by: Actor,
}

impl From<&Caller> for Presser {
    fn from(caller: &Caller) -> Self {
        Self { person: Arc::clone(&caller.account), by: caller.into() }
    }
}

/// Why something about a question is not done. What had to be done before that was found out stays done, such as that a
/// question has ended.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Not {
    /// There is no such question or tile for this person, for whatever reason.
    Found,
    MayAsk,
    Text,
    Answers,
    Link,
    Until,
    Need,
    Anybody,
    TooManyPeople,
    /// One of the people cannot be asked: this one, where the asker named them.
    Askable(Option<String>),
    AskedEnough,
    TooManyOpen,
    TooManyADay,
    Change,
    Place,
    /// It is settled already.
    Open,
    Again,
    AnybodyLeft,
    /// Nobody, or more than one, is called that.
    Known(String),
    Clear(String),
    TooManyPrepared,
}

/// What is done, or why it is not.
type Done<T> = Result<T, Not>;

impl From<Not> for Refusal {
    fn from(not: Not) -> Self {
        let (least, most) = (ANSWERS.start(), ANSWERS.end());
        match not {
            Not::Found => Self::missing("not_found", "there is no such question or tile for you"),
            Not::MayAsk => Self::forbidden("may_not_ask", "only the tile’s owner and people who may change it ask others about it"),
            Not::Text => Self::invalid("ask_text", format!("a question has 1 to {TEXT} characters")),
            Not::Answers => Self::invalid("ask_answers", format!("a question has {least} to {most} different answers of at most {ANSWER} characters")),
            Not::Link => Self::invalid("ask_link", "a question and its answers may not hold a web or mail address, a @name or a /command"),
            Not::Until => Self::invalid("ask_until", format!("the time must be ahead, by at most {DAYS_AHEAD} days")),
            Not::Need => Self::invalid("ask_need", "so many yes cannot come from the people asked"),
            Not::Anybody => Self::invalid("nobody_asked", "nobody is asked"),
            Not::TooManyPeople => Self::invalid("too_many_asked", format!("a question goes to at most {PEOPLE} people")),
            Not::Askable(None) => Self::conflict("cannot_ask", "one of these people cannot be asked"),
            Not::Askable(Some(who)) => Self::conflict("cannot_ask", format!("{} cannot be asked", quoted(&who))),
            Not::AskedEnough => too_many("asked_enough", format!("one of these people was asked {A_DAY_TO_ONE} times by you within a day")),
            Not::TooManyOpen => Self::conflict("too_many_open", format!("a tile has at most {OPEN} open questions")),
            Not::TooManyADay => too_many("too_many_asks", format!("a person sends at most {A_DAY} questions a day")),
            Not::Change => Self::invalid("ask_change", "what the first yes is to enter is not one small change of this tile"),
            Not::Place => Self::conflict("ask_place", "the place the first yes is to be entered at is not in the tile, or holds it already"),
            Not::Open => Self::conflict("ask_ended", "this question is settled already"),
            Not::Again => too_many("asked_again", "a question is asked again at most once a day".to_owned()),
            Not::AnybodyLeft => Self::conflict("nobody_left", "nobody is left who can be asked again now"),
            Not::Known(who) => Self::invalid("unknown_person", format!("nobody called {} can be asked about this tile", quoted(&who))),
            Not::Clear(who) => Self::conflict("ambiguous_person", format!("more than one person here is called {}: name them by their id", quoted(&who))),
            Not::TooManyPrepared => too_many("too_many_prepared", format!("a run prepares at most {A_RUN} questions, and at most {WAITING} wait for the user at once")),
        }
    }
}

fn too_many(code: &str, message: String) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, code, message)
}

fn quoted(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}
