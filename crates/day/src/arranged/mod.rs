//! The board in an order for one day, which a person has a routine of theirs send in the morning.
//!
//! It is a text of Today and changes nothing but itself: not the board's file, nor what the person collapsed. Whoever has
//! the order read the board in a [`summary`] before.

mod routes;
mod summary;

use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_chat::RoutineRef;
use tilee_kit::{Answer, Own, Time};
use tilee_storage::tiles::{Today, TodayText};

pub(crate) use routes::of as routes;

/// How often in a day the board is put in order.
const A_DAY: usize = 6;

/// What is kept of a day.
#[derive(Serialize, Deserialize)]
pub(crate) struct Arranged {
    day: Date,
    /// How many orders were sent, the ones that are gone among them.
    writes: usize,
    order: Option<Order>,
}

#[derive(Serialize, Deserialize)]
struct Order {
    /// The keys of the board's entries.
    entries: Vec<String>,
    run: String,
    /// As it was called then.
    routine: RoutineRef,
    at: Time,
}

/// An order as the page and a run have it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ArrangedShown")]
pub(crate) struct Shown {
    order: Vec<String>,
    /// The title of the routine that sent it.
    routine: String,
    at: Time,
}

impl Arranged {
    /// Of another day nothing counts any more.
    pub fn of(today: &Today, day: Date) -> Self {
        Self::kept(today).filter(|kept| kept.day == day).unwrap_or(Self { day, writes: 0, order: None })
    }

    fn kept(today: &Today) -> Option<Self> {
        today.text(TodayText::Order).and_then(|text| serde_json::from_str(text).ok())
    }

    pub fn shown(&self) -> Option<Shown> {
        self.order.as_ref().map(|Order { entries, routine, at, .. }| Shown { order: entries.clone(), routine: routine.title.clone(), at: *at })
    }

    /// How many more may be sent on this day.
    fn left(&self) -> usize {
        A_DAY.saturating_sub(self.writes)
    }

    /// A routine's run put the board in order.
    fn sets(&mut self, own: &Own<'_>, entries: Vec<String>, run: String, routine: RoutineRef) -> Answer<()> {
        self.writes += 1;
        self.order = Some(Order { entries, run, routine, at: own.now() });
        self.keep(own)
    }

    fn keep(&self, own: &Own<'_>) -> Answer<()> {
        Ok(own.set_today(TodayText::Order, Some(&serde_json::to_string(self)?))?)
    }

    /// Ends an order whose routine may not send one any more, as `may` says of a routine by its id.
    pub(crate) fn ends_unless(own: &Own<'_>, may: impl FnOnce(&str) -> Answer<bool>) -> Answer<()> {
        let order = Self::kept(&own.today()?).and_then(|kept| kept.order);
        if let Some(Order { routine, .. }) = order
            && !may(&routine.id)?
        {
            Self::ends(own)?;
        }
        Ok(())
    }

    /// The board stands as its person has it again. The day of the order that is gone, if there was one.
    pub fn ends(own: &Own<'_>) -> Answer<Option<Date>> {
        let Some(mut kept) = Self::kept(&own.today()?).filter(|kept| kept.order.is_some()) else { return Ok(None) };
        kept.order = None;
        kept.keep(own)?;
        Ok(Some(kept.day))
    }
}
