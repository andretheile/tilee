//! A rule as its person's account keeps it, and what becomes of it: an assistant proposes it, the person watches it,
//! switches it off or hides its line, and each look at the tiles says anew what does not fit.

use std::collections::BTreeMap;
use std::time::Duration;

use aws_lc_rs::digest::{SHA256, digest};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::{Record, Time, secrets};
use tilee_rules::board::TileRef;
use tilee_rules::clock::{Zone, days_after};
use tilee_rules::fits::{Checked, Found, Rule, Why};
use tilee_storage::tiles::Contents;

use crate::lines::Shown;
use crate::said::{LINE_MOST, Line};
use crate::viewer::Viewer;

/// When somebody is told on the phone of what came into view because a day began.
const MORNING: i8 = 8;
/// How long a line about nothing with a day stands, counted anew each time it is read.
const UNDATED: Duration = Duration::from_secs(30 * 24 * 60 * 60);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Kept {
    pub id: String,
    pub rule: Rule,
    /// The tiles that it reads, the one it is about first.
    pub(super) tiles: Vec<Reads>,
    /// The person allowed it. Until then it is what an assistant proposes.
    pub watched: bool,
    /// The person's switch.
    pub on: bool,
    pub proposed_run: Option<String>,
    /// The watched one in whose place this proposal comes.
    pub replaces: Option<String>,
    pub(super) created_at: Time,
    /// What the last look came to. There is none before the first, and while it is off.
    result: Option<Outcome>,
    known: Option<Known>,
    /// What the person hid of what does not fit.
    hidden: Vec<String>,
    /// Until then they put its line off.
    later: Option<Time>,
    /// Since when its line has something new to tell, which may lie ahead. A phone goes by it.
    news: Option<Time>,
}

/// A tile that a rule reads. It stands so in an account's archive too, where nothing else may stand beside it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Reads {
    /// As the person's board names it.
    pub tile: TileRef,
    /// What it was called at the last look.
    pub title: String,
    /// The name of whoever shares it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// The form of its contents (`dataVersion`) that the rule was made for.
    pub version: u32,
}

/// A rule as the page and an assistant's run have it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "FitRuleInfo")]
pub(crate) struct ShownRule {
    id: String,
    rule: Rule,
    /// The tiles that it reads, the one it is about first.
    tiles: Vec<ShownTile>,
    /// The person allowed it. Until then it is what an assistant proposes.
    watched: bool,
    /// The person's switch.
    on: bool,
    /// What the last look came to. There is none before the first, and while it is off.
    result: Option<Outcome>,
    proposed_run: Option<String>,
    /// The watched one in whose place this proposal comes.
    replaces: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "FitTile")]
struct ShownTile {
    /// As the person's board names it.
    tile: TileRef,
    /// What it was called at the last look.
    title: String,
    /// The name of whoever shares it.
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged, into = "Written")]
#[schemars(rename = "FitResult")]
enum Outcome {
    Found(Found),
    Cannot(Cannot),
}

/// In the file and for the page it has a `can` besides, which says which of the two it is.
#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
enum Written {
    Found {
        #[schemars(extend("const" = true))]
        can: bool,
        #[serde(flatten)]
        what: Found,
    },
    Cannot {
        #[schemars(extend("const" = false))]
        can: bool,
        #[serde(flatten)]
        what: Cannot,
    },
}

/// It cannot be told whether all fits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct Cannot {
    pub why: WhyNot,
    pub tile: String,
    /// The list or the field. Empty where it is about the tile itself.
    name: String,
    pub since: Time,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "FitWhyNot")]
pub(crate) enum WhyNot {
    /// It is not on the board any more, or is shared no longer.
    Tile,
    /// Its contents have another form than when the person allowed the rule: the same words may mean something else there.
    Version,
    #[serde(untagged)]
    Holds(Why),
}

impl From<Outcome> for Written {
    fn from(outcome: Outcome) -> Self {
        match outcome {
            Outcome::Found(what) => Self::Found { can: true, what },
            Outcome::Cannot(what) => Self::Cannot { can: false, what },
        }
    }
}

/// What the last look that could tell saw: its day, and all that did not fit, each by a hash of its key.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Known {
    day: Date,
    keys: Vec<String>,
}

/// A person's tiles as they are at one moment.
pub(crate) struct Sees {
    now: Time,
    zone: Zone,
    /// Those that they see, with what these hold.
    tiles: BTreeMap<TileRef, (Reads, Option<Value>)>,
}

/// What a look at the tiles of a rule came to.
pub(crate) struct Look {
    now: Time,
    zone: Zone,
    /// The tiles as they are now, as far as the person sees them.
    tiles: Vec<Option<Reads>>,
    came_to: Result<Checked, (WhyNot, String, String)>,
}

impl Record for Kept {
    const KIND: &'static str = "fit-rule";

    fn id(&self) -> &str {
        &self.id
    }

    /// Every rule is due from when it was made, so that everybody who has one is found; one that is to be looked at and
    /// never was, before all others.
    fn due(&self) -> Option<Time> {
        Some(if self.watched && self.on && self.result.is_none() { Self::NEVER } else { self.created_at })
    }
}

impl Sees {
    /// Of tiles with what is kept for them.
    pub fn read(now: Time, zone: Zone, held: Vec<(Reads, Option<Contents>)>) -> Self {
        let tiles = held.into_iter().map(|(reads, held)| (reads.tile.clone(), (reads, held.and_then(|held| held.value()))));
        Self { now, zone, tiles: tiles.collect() }
    }

    fn holds(&self, tile: &str) -> Option<&Value> {
        self.tiles.get(tile)?.1.as_ref()
    }
}

impl Kept {
    /// When one that nobody looked at yet is due.
    pub const NEVER: Time = Time(0);

    /// What an assistant proposes in one of its runs. Refused, with what is there instead, when it cannot be checked.
    pub fn proposed(rule: Rule, run: String, replaces: Option<String>, sees: Sees) -> Result<Self, String> {
        let checked = rule.try_out(|tile| sees.holds(tile), sees.now.0, &sees.zone)?;
        let tiles: Vec<_> = rule.tiles().into_iter().filter_map(|tile| Some(sees.tiles.get(tile)?.0.clone())).collect();
        let look = Look { now: sees.now, zone: sees.zone, tiles: tiles.iter().cloned().map(Some).collect(), came_to: Ok(checked) };
        let mut kept = Self { proposed_run: Some(run), replaces, ..Self::new(rule, tiles, sees.now) };
        kept.learns(look);
        Ok(kept)
    }

    /// One that the person watched where an archive was written. The hub looks at it as soon as it finds it.
    pub fn archived(rule: Rule, tiles: Vec<Reads>, on: bool, created_at: Time) -> Self {
        Self { watched: true, on, ..Self::new(rule, tiles, created_at) }
    }

    fn new(rule: Rule, tiles: Vec<Reads>, created_at: Time) -> Self {
        Self {
            id: format!("f_{}", secrets::random::<9>()),
            rule,
            tiles,
            watched: false,
            on: true,
            proposed_run: None,
            replaces: None,
            created_at,
            result: None,
            known: None,
            hidden: Vec::new(),
            later: None,
            news: None,
        }
    }

    pub fn tiles(&self) -> impl Iterator<Item = &TileRef> {
        self.tiles.iter().map(|reads| &reads.tile)
    }

    /// Holds it against the tiles. It changes nothing, and takes as long as the tiles hold much.
    pub fn look(&self, sees: &Sees) -> Look {
        let tiles: Vec<_> = self.tiles.iter().map(|reads| Some(sees.tiles.get(&reads.tile)?.0.clone())).collect();
        let is_another = self.tiles.iter().zip(&tiles).find_map(|(was, is)| match is {
            None => Some((WhyNot::Tile, was)),
            Some(is) => (is.version != was.version).then_some((WhyNot::Version, was)),
        });
        let came_to = match is_another {
            Some((why, reads)) => Err((why, reads.tile.to_string(), String::new())),
            None => self.rule.check(|tile| sees.holds(tile), sees.now.0, &sees.zone).map_err(|cannot| (WhyNot::Holds(cannot.why), cannot.tile, cannot.name)),
        };
        Look { now: sees.now, zone: sees.zone.clone(), tiles, came_to }
    }

    /// Keeps what a look came to.
    pub(crate) fn learns(&mut self, Look { now, zone, tiles, came_to }: Look) {
        for (was, is) in self.tiles.iter_mut().zip(tiles) {
            if let Some(is) = is {
                *was = Reads { version: was.version, ..is };
            }
        }
        match came_to {
            Ok(Checked { found, keys }) => {
                self.result = Some(Outcome::Found(found));
                self.knows(&keys, now, &zone);
            }
            Err((why, tile, name)) => {
                let since = self.cannot().map_or(now, |cannot| cannot.since);
                self.result = Some(Outcome::Cannot(Cannot { why, tile, name, since }));
            }
        }
    }

    /// Finds out what of all that does not fit is new.
    fn knows(&mut self, keys: &[String], now: Time, zone: &Zone) {
        let (day, hashes) = (zone.day(now.0), keys.iter().map(|key| hashed(key)).collect::<Vec<_>>());
        self.hidden.retain(|key| hashes.contains(key));
        if hashes.is_empty() {
            self.news = None;
        }
        let before = self.known.replace(Known { day, keys: hashes.clone() });
        let Some(before) = before.filter(|_| self.watched) else { return };
        let mut new = keys.iter().zip(&hashes).filter(|(_, hash)| !before.keys.contains(hash)).map(|(key, _)| key).peekable();
        if new.peek().is_none() {
            return;
        }
        self.later = None;
        // A plan that is made week by week would call each morning, if the next day without an entry were news.
        if before.keys.is_empty() || !new.all(|key| self.rule.was_ahead(key, before.day)) {
            let morning = Time(zone.moment(day.at(MORNING, 0, 0, 0)));
            // What came with a new day waits for the morning.
            self.news = Some(if before.day == day { now } else { now.max(morning) });
        }
    }

    /// Whether somebody sees something else in it than in `before`. That a look was on another day is nothing to see.
    pub(crate) fn looks_other_than(&self, before: &Self) -> bool {
        let seen = |rule: &Self| Self { known: None, ..rule.clone() };
        seen(self) != seen(before)
    }

    /// The person allows it. What does not fit now is a line at once, and no news to a phone: they have just read it.
    pub(crate) fn is_watched_from_now_on(&mut self) {
        (self.watched, self.on, self.replaces, self.news) = (true, true, None, None);
    }

    /// The person switches it. One that is off says nothing, and knows nothing when it is on again.
    pub fn switches(&mut self, on: bool) {
        (self.on, self.result, self.known, self.later, self.news) = (on, None, None, None, None);
        self.hidden.clear();
    }

    /// The person hides its line, which stays away until something else does not fit.
    pub fn hides(&mut self) {
        self.hidden = self.known.as_ref().map(|known| known.keys.clone()).unwrap_or_default();
    }

    /// The person puts its line off, until something else does not fit.
    pub(crate) fn waits_until(&mut self, until: Time) {
        self.later = Some(until);
    }

    /// Why it cannot be told whether all fits, if so.
    pub fn cannot(&self) -> Option<&Cannot> {
        match &self.result {
            Some(Outcome::Cannot(cannot)) => Some(cannot),
            _ => None,
        }
    }

    /// Whether the last look could tell.
    pub fn is_checked(&self) -> bool {
        matches!(self.result, Some(Outcome::Found(_)))
    }

    /// What a tile was called at the last look.
    pub fn title<'a>(&'a self, tile: &'a str) -> &'a str {
        self.tiles.iter().find(|reads| *reads.tile == *tile).map_or(tile, |reads| &reads.title)
    }

    /// Its line in Today, at the tile it is about; none while all fits, or nobody can tell.
    pub fn line(&self, viewer: &Viewer, now: Time) -> Option<Shown> {
        let Some(Outcome::Found(found)) = self.result.as_ref().filter(|_| self.watched && self.on) else { return None };
        let text = self.rule.line(found, viewer.language, LINE_MOST)?;
        let (today, midnight) = (viewer.today(now), viewer.midnight(now));
        let day = found.gaps.first()?.day;
        // To the end of the last day on which something does not fit.
        let until = found.gaps.last()?.day.map_or(now + UNDATED, |last| midnight.max(Time(viewer.zone.midnight(days_after(last, 1)))));
        Some(Shown {
            hidden: self.known.as_ref().is_some_and(|known| known.keys.iter().all(|key| self.hidden.contains(key))),
            later: self.later.filter(|until| *until > now),
            tomorrow: day.is_none_or(|day| day > today).then_some(midnight),
            rule: Some(self.id.clone()),
            news: self.news,
            // As due as the first.
            ..Shown::said(self.tiles.first()?.tile.clone(), Line { text, from: None, until, due: day.map(|day| day.max(today)), done: None })
        })
    }

    /// As the page and an agent get it.
    pub fn shown(self) -> ShownRule {
        let Self { id, rule, tiles, watched, on, proposed_run, replaces, result, .. } = self;
        let tiles = tiles.into_iter().map(|Reads { tile, title, owner, .. }| ShownTile { tile, title, owner }).collect();
        ShownRule { id, rule, tiles, watched, on, result, proposed_run, replaces }
    }
}

/// The names of people and things stay out of what is kept of them.
fn hashed(key: &str) -> String {
    let mut hash = URL_SAFE_NO_PAD.encode(digest(&SHA256, key.as_bytes()));
    hash.truncate(12);
    hash
}
