//! What must fit: rules that a person says in the chat ("Every match has four cars"), kept as data ([`tilee_rules::fits`])
//! and held against their tiles by the hub alone, without an agent and without their workspace.
//!
//! An assistant turns the sentence into a rule and proposes it; only the person's press has the hub watch it. It then looks
//! after what a rule reads was changed, when a day of the person's begins, and when somebody asks ([`times`]). It reads the
//! tiles on their board with the right that they have at that moment, and what it finds ([`kept`]) is theirs alone: a line
//! in their Today, and a notice when a rule cannot be checked any more. Whoever shares a tile with them learns nothing.

mod archived;
mod kept;
mod routes;
mod times;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::future::try_join_all;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Board, Reshared, Stored, View, Written};
use tilee_channels::{Channels, Notice, NoticeTile};
use tilee_kit::{Account, Answer, Caller, Deleted, Kit, Own, Refusal, Suspended, Time, Turn, Turns, aside};
use tilee_rules::board::TileRef;
use tilee_rules::fits::{Rule, listed};

use crate::lines::Shown;
use crate::viewer::{Viewer, ids_of, midnight, zone};
use crate::{Day, phone, tiles_on};
use kept::{Reads, Sees, ShownRule, WhyNot};
use times::{Times, What};

pub(crate) use archived::Rules as Archived;
pub(crate) use kept::Kept;
pub(crate) use routes::routes;

/// How many rules a person watches at the most.
const MOST: usize = 20;
/// How many proposals wait for them at the most. Another takes the place of the oldest.
const PROPOSALS: usize = 5;
/// How often it is looked whose time has come.
const OFTEN: Duration = Duration::from_secs(1);
/// Between two people whose rules are looked at first after a start.
const GAP: Duration = Duration::from_millis(200);

/// Everybody's rules, as far as it is about when to look at them.
pub(crate) struct Fits {
    times: Mutex<Times>,
    /// One thing at a time is done with somebody's rules.
    turns: Turns,
}

/// Somebody's rules, for nobody else as long as this is there.
struct Rules<'a> {
    day: &'a Day,
    person: Arc<str>,
    _turn: Turn,
}

impl Fits {
    pub fn new(kit: &Kit) -> Self {
        Self { times: Mutex::new(Times::new(&kit.tuning)), turns: Turns::default() }
    }

    fn times(&self) -> MutexGuard<'_, Times> {
        self.times.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Rules are looked at from now on.
pub(crate) fn begin(day: &Day, channels: &Channels) {
    let kit = &day.0.kit;
    // Without accounts there is no assistant that could propose one.
    if kit.settings.is_local() {
        return;
    }
    hears(day, |times, written: &Written, now| times.tile_changed(&written.tile, now));
    hears(day, |times, stored: &Stored, now| times.account_changed(&stored.account, now));
    hears(day, |times, reshared: &Reshared, now| times.account_changed(&reshared.owner, now));
    hears(day, |times, suspended: &Suspended, now| times.account_changed(&suspended.account, now));
    hears(day, |times, deleted: &Deleted, _| times.forget(&deleted.account));

    // The channels and the kit have what follows, so none of it must have the day.
    let weak = Arc::downgrade(&day.0);
    channels.lists(move |asker| {
        let day = weak.upgrade();
        async move {
            let Some(day) = day.filter(|_| !asker.only_waiting) else { return Ok(Vec::new()) };
            day.kit.look(&asker.account, |own| Ok(own.all::<Kept>()?.iter().filter_map(cannot_be_told).collect())).await
        }
    });
    let weak = Arc::downgrade(&day.0);
    let round = kit.work.every("fits", OFTEN, move || {
        let day = weak.upgrade().map(Day);
        async move { if let Some(day) = day { day.look_whose_time_has_come().await } else { Ok(()) } }
    });
    // The first finds everybody.
    round.soon();
}

/// Has something that happened change when it is looked.
fn hears<N: Send + Sync + 'static>(day: &Day, does: impl Fn(&mut Times, &N, Time) + Send + Sync + 'static) {
    let weak = Arc::downgrade(&day.0);
    day.0.kit.on(move |news: &N| {
        if let Some(day) = weak.upgrade() {
            does(&mut day.fits.times(), news, day.kit.clock.now());
        }
    });
}

/// What the entries behind the bell say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Facts<'a> {
    /// The hub can no longer check a rule. The tile is the one that it is about or another that it reads, whichever is
    /// the cause.
    RuleUnchecked { rule: Unchecked<'a>, tile: NoticeTile<'a>, why: WhyNot },
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Unchecked<'a> {
    id: &'a str,
    say: &'a str,
}

/// That a rule cannot be checked any more is among a person's notices. Its silence would read as if all fitted.
fn cannot_be_told(rule: &Kept) -> Option<Notice<Facts<'static>>> {
    let cannot = rule.cannot().filter(|_| rule.watched)?;
    let tile = NoticeTile { widget: &cannot.tile, title: Some(rule.title(&cannot.tile)) };
    let facts = Facts::RuleUnchecked { rule: Unchecked { id: &rule.id, say: rule.rule.say() }, tile, why: cannot.why };
    Some(Notice::problem(format!("rule-unchecked:{}:{}", rule.id, cannot.since), &facts).at(cannot.since))
}

/// What somebody's rules say in their Today, each at the tile that it is about, and only while they see all that it reads.
pub(crate) fn lines(rules: &[Kept], viewer: &Viewer, now: Time) -> Vec<Shown> {
    let seen = rules.iter().filter(|rule| rule.tiles().all(|tile| viewer.tile(tile).is_some()));
    seen.filter_map(|rule| rule.line(viewer, now)).collect()
}

/// The tiles that somebody's rules about this one read besides.
pub(crate) fn tiles_beside(own: &Account<'_>, tile: &TileRef) -> Answer<Vec<TileRef>> {
    let rules = own.all::<Kept>()?;
    Ok(rules.iter().filter(|rule| rule.tiles().next() == Some(tile)).flat_map(|rule| rule.tiles().skip(1)).cloned().collect())
}

/// Does something to the rules whose line at a tile reads so. Whether there was one.
pub(crate) fn mark(own: &Own<'_>, viewer: &Viewer, tile: &TileRef, text: &str, mark: impl Fn(&mut Kept)) -> Answer<bool> {
    let mut any = false;
    for mut rule in own.all::<Kept>()? {
        if rule.line(viewer, own.now()).is_some_and(|shown| shown.widget == *tile && shown.line.text == text) {
            mark(&mut rule);
            own.put(&rule)?;
            any = true;
        }
    }
    Ok(any)
}

impl Day {
    async fn rules_of(&self, person: &Arc<str>) -> Rules<'_> {
        Rules { day: self, person: Arc::clone(person), _turn: self.0.fits.turns.at(person).await }
    }

    /// Everything of a person's is looked at soon, as their days begin at another time.
    pub(crate) fn rules_move(&self, person: &Arc<str>) {
        self.0.fits.times().account_changed(person, self.0.kit.clock.now());
    }

    async fn look_whose_time_has_come(&self) -> Answer<()> {
        let now = self.0.kit.clock.now();
        if self.0.fits.times().finds_people(now) {
            self.find_who_has_rules(now).await?;
        }
        let due = self.0.fits.times().due(now);
        for person in due {
            self.rules_of(&person).await.look(false).await;
        }
        Ok(())
    }

    /// Everybody who has rules, as the accounts have them now: another process may have brought some, put them in the place
    /// of others or taken them away. Whoever is new here, or has one that nobody looked at yet, is looked at soon.
    async fn find_who_has_rules(&self, now: Time) -> Answer<()> {
        let mut have: BTreeMap<Arc<str>, bool> = BTreeMap::new();
        for rule in self.0.kit.due_now::<Kept>().await? {
            *have.entry(rule.account.into()).or_default() |= rule.at == Kept::NEVER;
        }
        let known: BTreeSet<_> = self.0.fits.times().people().cloned().collect();
        let mut new = 0;
        for person in known.union(&have.keys().cloned().collect()) {
            let (is_known, never_looked) = (known.contains(person), have.get(person));
            if is_known && never_looked == Some(&false) {
                continue;
            }
            let rules = self.rules_of(person).await;
            if let Err(why) = rules.read_anew().await {
                rules.failed(&why);
            } else if never_looked.is_some() {
                self.0.fits.times().is_new(person, now + GAP * new);
                new += u32::from(!is_known);
            }
        }
        Ok(())
    }
}

impl Rules<'_> {
    fn failed(&self, why: &Refusal) {
        self.day.0.kit.log.warn("rules.check-failed", &[("account", &format_args!("@{}", self.person)), ("error", why)]);
    }

    /// Finds out which tiles they read now, after a change of the rules themselves.
    async fn read_anew(&self) -> Answer<()> {
        let kit = &self.day.0.kit;
        let rules = kit.look(&self.person, |own| Ok(own.all::<Kept>()?)).await?;
        if rules.is_empty() {
            self.day.0.fits.times().forget(&self.person);
            return Ok(());
        }
        let names: BTreeSet<TileRef> = rules.iter().filter(|rule| rule.on).flat_map(Kept::tiles).cloned().collect();
        let person = Arc::clone(&self.person);
        let look = kit.look_at_all(move |everyone| Ok((ids_of(everyone, &person, &names)?, midnight(&zone(everyone, &person, false)?, everyone.now()))));
        let (tiles, midnight) = look.await?;
        self.day.0.fits.times().reads(&self.person, tiles, midnight);
        Ok(())
    }

    /// Holds them against the tiles, all of them or those for which something changed. When that fails, what was known
    /// stands, and it is tried again.
    async fn look(&self, all: bool) {
        if let Err(why) = self.try_to_look(all).await {
            self.failed(&why);
        }
    }

    async fn try_to_look(&self, all: bool) -> Answer<()> {
        let (kit, now) = (&self.day.0.kit, self.day.0.kit.clock.now());
        let Some(what) = self.day.0.fits.times().begins(&self.person, all, now) else { return Ok(()) };
        let mut rules = kit.look(&self.person, |own| Ok(own.all::<Kept>()?)).await?;
        rules.retain(|rule| rule.on);
        let board = self.day.0.boards.board(&self.person, View::Draft).await?;
        // Of one that is not there (yet) nothing is known, and what was said stands.
        if rules.is_empty() || !board.is_sent() {
            return Ok(());
        }
        let viewer = self.sees(&board, rules.iter().flat_map(Kept::tiles).cloned().collect()).await?;
        if let What::Reading(changed) = &what {
            rules.retain(|rule| rule.tiles().filter_map(|tile| viewer.tile(tile)).any(|tile| tile.id.as_ref().is_some_and(|tile| changed.contains(tile))));
        }
        let midnight = viewer.midnight(now);
        let sees = self.reads(&board, viewer, &rules.iter().flat_map(Kept::tiles).collect(), now).await?;
        let looks = aside(move || {
            let sees = sees();
            Ok(rules.iter().map(|rule| (rule.id.clone(), rule.look(&sees))).collect::<Vec<_>>())
        });
        let (looks, day) = (looks.await?, self.day.clone());
        let keeps = kit.change(&self.person, move |own| {
            let mut changed = BTreeSet::new();
            for (id, look) in looks {
                let Some(before) = own.get::<Kept>(&id)?.filter(|rule| rule.on) else { continue };
                let mut rule = before.clone();
                rule.learns(look);
                if rule != before {
                    own.put(&rule)?;
                }
                if rule.looks_other_than(&before) {
                    if let Some(tile) = rule.tiles().next().filter(|_| rule.watched) {
                        phone::says(own, tile)?;
                    }
                    changed.insert("rules");
                    changed.extend(rule.watched.then_some("now"));
                    changed.extend((rule.watched && rule.cannot().is_some() != before.cannot().is_some()).then_some("notices"));
                }
            }
            day.tell_of(own, changed);
            Ok(())
        });
        keeps.await?;
        self.day.0.fits.times().went_well(&self.person, &what, now, midnight);
        Ok(())
    }

    /// The person, with those of these tiles that are on their board and that they see now.
    async fn sees(&self, board: &Board, tiles: BTreeSet<TileRef>) -> Answer<Viewer> {
        self.day.viewer(&self.person, tiles_on(board).filter(|tile| tiles.contains(tile))).await
    }

    /// What these tiles hold, of those that the person sees. It is only read here, and is taken apart by whoever calls what
    /// comes back: that takes as long as they hold much.
    async fn reads(&self, board: &Board, viewer: Viewer, tiles: &BTreeSet<&TileRef>, now: Time) -> Answer<impl FnOnce() -> Sees + Send + 'static> {
        let mut by_owner: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for tile in viewer.tiles.iter().filter(|tile| tiles.contains(&tile.name)) {
            // What a tile on another server holds is a copy that comes when its person looks at it, and no rule is about that.
            if let (Some(id), Some(title), Some(version)) = (&tile.id, viewer.title(board, &tile.name), viewer.version(board, &tile.name)) {
                let reads = Reads { tile: tile.name.clone(), title: title.to_owned(), owner: viewer.owner(&tile.name).map(str::to_owned), version };
                by_owner.entry(Arc::clone(&id.owner)).or_default().push((reads, id.name.clone()));
            }
        }
        let looks = by_owner.into_iter().map(|(owner, tiles)| {
            self.day.0.kit.look(&owner, move |own| {
                let held = tiles.into_iter().map(|(reads, name)| Ok((reads, own.contents(&name)?)));
                held.collect::<Answer<Vec<_>>>()
            })
        });
        let held = try_join_all(looks).await?.concat();
        Ok(move || Sees::read(now, viewer.zone, held))
    }

    /// All of them as they are now, as somebody asks for them.
    async fn list(&self) -> Answer<Vec<ShownRule>> {
        let is_fresh = self.day.0.fits.times().is_fresh(&self.person, self.day.0.kit.clock.now());
        if !is_fresh {
            self.look(true).await;
        }
        self.day.0.kit.look(&self.person, |own| Ok(own.all::<Kept>()?.into_iter().map(Kept::shown).collect())).await
    }

    /// An assistant proposes one in a run. Said again in the same run, it takes the place of the one before.
    async fn propose(&self, caller: &Caller, rule: Rule, run: String, replaces: Option<String>) -> Answer<ShownRule> {
        let kit = &self.day.0.kit;
        let (says, instead_of) = (rule.clone(), replaces.clone());
        let may_be = kit.look(&self.person, move |own| {
            let mut watched = own.all::<Kept>()?;
            watched.retain(|rule| rule.watched);
            let others = watched.iter().filter(|rule| Some(&rule.id) != instead_of.as_ref()).count();
            if instead_of.is_some() && others == watched.len() {
                return Err(unknown());
            }
            if watched.iter().any(|rule| rule.rule == says && Some(&rule.id) != instead_of.as_ref()) {
                return Err(Refusal::conflict("rule_watched", "this very rule is watched already"));
            }
            if others >= MOST { Err(too_many()) } else { Ok(()) }
        });
        may_be.await?;

        let board = self.day.0.boards.board(&self.person, View::Draft).await?;
        if !board.is_sent() {
            return Err(unchecked(Some("the hub has no board of this account yet")));
        }
        let tiles: BTreeSet<TileRef> = rule.tiles().into_iter().filter_map(|tile| tile.try_into().ok()).collect();
        let viewer = self.sees(&board, tiles.clone()).await?;
        if let Some(tile) = rule.tiles().into_iter().find(|tile| viewer.tile(tile).is_none()) {
            let there = listed(board.layout.tiles().map(|tile| &*tile.name));
            return Err(unchecked(Some(&format!("\"{tile}\" is not on the board; the tiles there are {there}"))));
        }
        let sees = self.reads(&board, viewer, &tiles.iter().collect(), kit.clock.now()).await?;
        let kept = aside(move || Kept::proposed(rule, run, replaces, sees()).map_err(|why| unchecked(Some(&why)))).await?;
        let day = self.day.clone();
        let keeps = kit.change_as(caller, move |own| {
            let (again, others): (Vec<_>, Vec<_>) =
                own.all::<Kept>()?.into_iter().filter(|rule| !rule.watched).partition(|rule| rule.proposed_run == kept.proposed_run && rule.rule.say() == kept.rule.say());
            let too_many = (others.len() + 1).saturating_sub(PROPOSALS);
            for rule in again.iter().chain(others.iter().take(too_many)) {
                own.delete::<Kept>(&rule.id)?;
            }
            own.put(&kept)?;
            day.tell_of(own, ["rules"]);
            Ok(kept.shown())
        });
        let shown = keeps.await?;
        self.read_anew().await?;
        Ok(shown)
    }

    /// The person watches one that was proposed.
    async fn watch(&self, caller: &Caller, id: String) -> Answer<ShownRule> {
        // As the tiles are at this moment.
        self.look(true).await;
        let day = self.day.clone();
        let watches = self.day.0.kit.change_as(caller, move |own| {
            let mut rule = own.get::<Kept>(&id)?.ok_or_else(unknown)?;
            if rule.watched {
                return Ok(rule.shown());
            }
            if !rule.is_checked() {
                return Err(unchecked(None));
            }
            let (before, others): (Vec<_>, Vec<_>) = own.all::<Kept>()?.into_iter().filter(|rule| rule.watched).partition(|other| Some(&other.id) == rule.replaces.as_ref());
            if others.len() >= MOST {
                return Err(too_many());
            }
            for replaced in before {
                own.delete::<Kept>(&replaced.id)?;
            }
            rule.is_watched_from_now_on();
            own.put(&rule)?;
            // The one that it replaces may have been a notice, or had a line.
            day.tell_of(own, ["rules", "now", "notices"]);
            Ok(rule.shown())
        });
        let shown = watches.await?;
        self.read_anew().await?;
        Ok(shown)
    }

    /// The person switches one that they watch. One that is on again is looked at at once.
    async fn switch(&self, caller: &Caller, id: String, on: bool) -> Answer<ShownRule> {
        let (day, of) = (self.day.clone(), id.clone());
        let switches = self.day.0.kit.change_as(caller, move |own| {
            let mut rule = own.get::<Kept>(&of)?.filter(|rule| rule.watched).ok_or_else(unknown)?;
            if rule.on != on {
                rule.switches(on);
                own.put(&rule)?;
                day.tell_of(own, ["rules", "now", "notices"]);
            }
            Ok(())
        });
        switches.await?;
        self.read_anew().await?;
        if on {
            self.look(true).await;
        }
        self.day.0.kit.look(&self.person, move |own| Ok(own.get::<Kept>(&id)?.ok_or_else(unknown)?.shown())).await
    }

    /// The person wants one no longer, or says no to a proposal.
    async fn delete(&self, caller: &Caller, id: String) -> Answer<()> {
        let day = self.day.clone();
        let deletes = self.day.0.kit.change_as(caller, move |own| {
            let rule = own.get::<Kept>(&id)?.ok_or_else(unknown)?;
            own.delete::<Kept>(&id)?;
            day.tell_of(own, if rule.watched { &["rules", "now", "notices"][..] } else { &["rules"] }.iter().copied());
            Ok(())
        });
        deletes.await?;
        self.read_anew().await
    }
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_rule", "there is no such rule")
}

fn too_many() -> Refusal {
    let message = format!("there are {MOST} rules already, the most a person can have; one of them has to go first (Settings, Rules and instructions)");
    Refusal::conflict("too_many_rules", message)
}

fn unchecked(why: Option<&str>) -> Refusal {
    let message = why.map_or_else(|| "this rule cannot be checked as the tiles are now".to_owned(), |why| format!("this rule cannot be checked: {why}"));
    Refusal::conflict("rule_unchecked", message)
}
