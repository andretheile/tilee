//! A tile's lines on the phone. A person switches that on in the menu of a tile, one of their own or one that somebody
//! shares with them. From then on each line that the tile says for them goes to their chat with the bot and to their
//! devices when its time comes, once.
//!
//! The hub looks at such a tile when the next of its lines opens, and after the tile said something. It reads then what
//! the person sees in Today ([`Day::lines`]), so a line that they would not see there never goes.

mod kept;

use std::collections::{BTreeSet, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use futures_util::{StreamExt as _, stream};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{TileId, View};
use tilee_channels::{Channels, PhoneGone, TileLine};
use tilee_kit::typed::put;
use tilee_kit::{Account, Answer, By, Caller, Deleted, Own, Refusal, Routes, Time, Who};
use tilee_rules::board::TileRef;
use tokio::sync::OnceCell;

use crate::readers::Readers;
use crate::routes::named;
use crate::viewer::{Viewer, ids_of};
use crate::{Day, tiles_on};
use kept::{KeptBack, OnPhone};

/// How often it is looked whose lines go.
const OFTEN: Duration = Duration::from_secs(20);
/// When a look failed, the next one comes by itself after so long.
const AGAIN: Duration = Duration::from_secs(5 * 60);
/// How many people are looked at beside each other: many a line is for eight in the morning.
const BESIDE: usize = 16;

/// Everybody's tiles whose lines go to a phone.
pub(crate) struct Phones {
    channels: Channels,
    /// Who has which tile on theirs, so that they are found when its script says something. They are looked up when that
    /// is asked for the first time.
    readers: OnceCell<Mutex<Readers>>,
}

/// What a person's page is told: the tiles whose lines they have on their phone.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PhoneState")]
pub(crate) struct Switched {
    on: Vec<TileRef>,
    /// Those of which the day's limit held a line back.
    held: Vec<TileRef>,
}

impl Phones {
    pub fn new(channels: &Channels) -> Self {
        Self { channels: channels.clone(), readers: OnceCell::new() }
    }
}

/// Lines go from now on.
pub(crate) fn begin(day: &Day) {
    let kit = &day.0.kit;
    let weak = Arc::downgrade(&day.0);
    kit.on(move |gone: &PhoneGone| {
        let Some(day) = weak.upgrade().map(Day) else { return };
        let person = Arc::clone(&gone.account);
        day.clone().0.kit.work.begin(async move {
            if let Err(why) = day.leaves_phone(&person, |_| true).await {
                day.phone_failed(&person, &why);
            }
        });
    });
    let weak = Arc::downgrade(&day.0);
    kit.on(move |deleted: &Deleted| {
        if let Some(day) = weak.upgrade()
            && let Some(readers) = day.phones.readers.get()
        {
            locked(readers).set(&deleted.account, HashSet::new());
        }
    });
    let weak = Arc::downgrade(&day.0);
    // Its first time comes by itself, and nothing else begins it.
    _ = kit.work.every("line-tells", OFTEN, move || {
        let day = weak.upgrade().map(Day);
        async move { if let Some(day) = day { day.lines_go().await } else { Ok(()) } }
    });
}

pub(crate) fn routes(day: &Day) -> Routes {
    Routes::new().at("/api/tile-phone/{*tile}", Who::PERSON, put(switch_on).delete(switch_off).with_state(day.clone()))
}

/// Whether a tile's lines go to the person's phone.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileOnPhone")]
struct OnIt {
    on: bool,
}

async fn switch_on(State(day): State<Day>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<OnIt>> {
    day.goes_to_phone(&caller, by_the_person(&caller, &tile)?).await?;
    Ok(Json(OnIt { on: true }))
}

async fn switch_off(State(day): State<Day>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<OnIt>> {
    let tile = by_the_person(&caller, &tile)?;
    let on = day.clone();
    let off = day.0.kit.change_as(&caller, move |own| {
        if own.delete::<OnPhone>(&tile)? {
            on.tell_of(own, ["board"]);
        }
        Ok(())
    });
    off.await?;
    day.finds_on_phone(&caller.account).await?;
    Ok(Json(OnIt { on: false }))
}

fn by_the_person(caller: &Caller, tile: &str) -> Answer<TileRef> {
    if !matches!(caller.by, By::Session { .. }) {
        return Err(Refusal::forbidden("session_only", "only the person switches a tile's lines to the phone, on their board"));
    }
    named(tile)
}

/// A tile says something else to a person, who may have its lines on their phone.
pub(crate) fn says(own: &Own<'_>, tile: &TileRef) -> Answer<()> {
    let now = own.now();
    if let Some(on) = own.get::<OnPhone>(tile)?.filter(|on| !on.is_due(now)) {
        own.put(&on.at(now))?;
    }
    Ok(())
}

/// The tiles that somebody has on their phone.
fn tiles(own: &Account<'_>) -> Answer<Vec<TileRef>> {
    Ok(own.all::<OnPhone>()?.into_iter().map(|on| on.widget).collect())
}

fn locked(readers: &Mutex<Readers>) -> MutexGuard<'_, Readers> {
    readers.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Day {
    fn phone_failed(&self, person: &str, why: &Refusal) {
        self.0.kit.log.warn("phone.failed", &[("account", &format_args!("@{person}")), ("error", why)]);
    }

    /// The person wants a tile's lines on their phone.
    async fn goes_to_phone(&self, caller: &Caller, tile: TileRef) -> Answer<()> {
        let person = &caller.account;
        let board = self.0.boards.board(person, View::Draft).await?;
        let viewer = self.viewer(person, tiles_on(&board)).await?;
        let lines = self.lines(&viewer).await?;
        if !self.has_phone(person).await? {
            return Err(Refusal::conflict("not_paired", "pair a chat with the bot or allow notifications on a device first, in Settings, Notifications"));
        }
        if viewer.tile(&tile).is_none() {
            return Err(Refusal::missing("unknown_widget", format!("\"{tile}\" is not on your board")));
        }
        let day = self.clone();
        let on = self.0.kit.change_as(caller, move |own| {
            if own.get::<OnPhone>(&tile)?.is_none() {
                own.put(&OnPhone::new(tile, &lines, own.now()))?;
                day.tell_of(own, ["board"]);
            }
            Ok(())
        });
        on.await?;
        self.finds_on_phone(person).await
    }

    async fn has_phone(&self, person: &Arc<str>) -> Answer<bool> {
        let (channels, person) = (self.0.phones.channels.clone(), Arc::clone(person));
        self.0.kit.look_at_all(move |everyone| Ok(channels.reaches_phone(everyone, &person)?)).await
    }

    /// What a person's page is told of it. `None` while they have no phone that a line could go to. A tile that `is_gone`
    /// from their board goes from their phone.
    pub(crate) async fn on_phone(&self, viewer: &Viewer, is_gone: impl Fn(&TileRef) -> bool) -> Answer<Option<Switched>> {
        let person = &viewer.person;
        if !self.has_phone(person).await? {
            return Ok(None);
        }
        let all = self.0.kit.look(person, |own| Ok(own.all::<OnPhone>()?)).await?;
        let (gone, mut all): (Vec<_>, Vec<_>) = all.into_iter().partition(|on| is_gone(&on.widget));
        if !gone.is_empty() {
            self.leaves_phone(person, move |tile| gone.iter().any(|on| on.widget == *tile)).await?;
        }
        all.sort_by(|a, b| a.widget.cmp(&b.widget));
        let today = viewer.today(self.0.kit.clock.now());
        let held = all.iter().filter(|on| on.is_held(today)).map(|on| on.widget.clone()).collect();
        Ok(Some(Switched { on: all.into_iter().map(|on| on.widget).collect(), held }))
    }

    /// The lines of these tiles go to the person's phone no longer.
    async fn leaves_phone(&self, person: &Arc<str>, leaves: impl Fn(&TileRef) -> bool + Send + 'static) -> Answer<()> {
        let day = self.clone();
        let takes = self.0.kit.change(person, move |own| {
            let mut any = false;
            for on in own.all::<OnPhone>()?.iter().filter(|on| leaves(&on.widget)) {
                any |= own.delete::<OnPhone>(&on.widget)?;
            }
            if any {
                day.tell_of(own, ["board"]);
            }
            Ok(any)
        });
        if takes.await? { self.finds_on_phone(person).await } else { Ok(()) }
    }

    /// Finds out anew which tiles a person has on their phone.
    async fn finds_on_phone(&self, person: &Arc<str>) -> Answer<()> {
        let readers = self.who_has_on_phone().await?;
        let tiles = self.ids_on_phone(person).await?;
        locked(readers).set(person, tiles);
        Ok(())
    }

    async fn ids_on_phone(&self, person: &Arc<str>) -> Answer<HashSet<TileId>> {
        let names = self.0.kit.look(person, tiles).await?;
        let person = Arc::clone(person);
        self.0.kit.look_at_all(move |everyone| ids_of(everyone, &person, &names)).await
    }

    async fn who_has_on_phone(&self) -> Answer<&Mutex<Readers>> {
        let find = async || {
            // What somebody has on their phone is looked at again some day, however late.
            let everybody: BTreeSet<Arc<str>> = self.0.kit.due_by::<OnPhone>(Time(i64::MAX)).await?.into_iter().map(|due| due.account.into()).collect();
            let mut readers = Readers::default();
            for person in everybody {
                readers.set(&person, self.ids_on_phone(&person).await?);
            }
            Ok(Mutex::new(readers))
        };
        self.0.phones.readers.get_or_try_init(find).await
    }

    /// The script of a tile says something else, to everybody who has it on their phone. Nobody waits for that.
    pub(crate) fn script_says_on_phones(&self, tile: TileId) {
        let day = self.clone();
        self.0.kit.work.begin(async move {
            let tells = async {
                let people: Vec<_> = locked(day.who_has_on_phone().await?).of(&tile).cloned().collect();
                if people.is_empty() {
                    return Ok(());
                }
                let owner = Arc::clone(&tile.owner);
                let handle = day.0.kit.look_at_all(move |everyone| Ok(everyone.handle(&owner)?)).await?;
                for person in people {
                    let name = if person == tile.owner {
                        Some(TileRef::from(&tile.name))
                    } else {
                        handle.as_ref().and_then(|handle| format!("@{handle}/{}", tile.name).as_str().try_into().ok())
                    };
                    if let Some(name) = name {
                        day.0.kit.change(&person, move |own| says(own, &name)).await?;
                    }
                }
                Ok::<_, Refusal>(())
            };
            if let Err(why) = tells.await {
                day.phone_failed(&tile.owner, &why);
            }
        });
    }

    /// Has all lines go whose time has come, to everybody.
    async fn lines_go(&self) -> Answer<()> {
        let people: BTreeSet<Arc<str>> = self.0.kit.due_now::<OnPhone>().await?.into_iter().map(|due| due.account.into()).collect();
        let goes = stream::iter(people).for_each_concurrent(BESIDE, async |person| {
            if let Err(why) = self.lines_go_to(&person).await {
                self.phone_failed(&person, &why);
            }
        });
        goes.await;
        Ok(())
    }

    async fn lines_go_to(&self, person: &Arc<str>) -> Answer<()> {
        let kit = &self.0.kit;
        let now = kit.clock.now();
        // When this look fails. What a tile says from here on is for the next one.
        let again = now + AGAIN;
        let begins = kit.change(person, move |own| {
            let all = own.all::<OnPhone>()?;
            all.iter().filter(|on| on.is_due(now)).try_for_each(|on| own.put(&on.clone().at(again)))?;
            Ok(all)
        });
        let all = begins.await?;
        let board = self.0.boards.board(person, View::Draft).await?;
        let viewer = self.viewer(person, tiles_on(&board)).await?;
        let lines = self.lines(&viewer).await?;

        let (channels, log, who) = (self.0.phones.channels.clone(), kit.log.clone(), Arc::clone(person));
        let looks = kit.change_all(move |everyone| {
            if !channels.reaches_phone(everyone, &who)? {
                return Ok(None);
            }
            let today = viewer.today(now);
            let mut went = all.iter().map(|on| on.went_on(today)).sum();
            let look = |on: &OnPhone| {
                let Some(title) = viewer.title(&board, &on.widget).filter(|_| viewer.tile(&on.widget).is_some()) else {
                    // It left the board, or is shared no longer. Of a board that is not there (yet) nothing is known.
                    return Ok((on.widget.clone(), (!board.is_sent()).then(|| on.without_lines())));
                };
                let goes = |text: &str| Ok(channels.show_line(everyone, &who, &TileLine { tile: &on.widget, title, owner: viewer.owner(&on.widget), text })?);
                let not = |why: KeptBack| log.info(why.event(), &[("account", &format_args!("@{who}")), ("tile", &on.widget)]);
                Ok((on.widget.clone(), Some(on.look(&lines, today, now, &mut went, goes, not)?)))
            };
            all.iter().filter(|on| on.is_due(now)).map(look).collect::<Answer<Vec<_>>>().map(Some)
        });
        let Some(looks) = looks.await? else { return self.leaves_phone(person, |_| true).await };

        let day = self.clone();
        let keeps = kit.change(person, move |own| {
            let (mut any_gone, mut any_held) = (false, false);
            for (tile, found) in looks {
                // It may have been switched off meanwhile.
                let Some(on) = own.get::<OnPhone>(&tile)? else { continue };
                let Some(found) = found else {
                    any_gone |= own.delete::<OnPhone>(&tile)?;
                    continue;
                };
                any_held |= !on.looks_like(&found);
                own.put(&on.learns(found, again))?;
            }
            if any_gone || any_held {
                day.tell_of(own, ["board"]);
            }
            Ok(any_gone)
        });
        if keeps.await? { self.finds_on_phone(person).await } else { Ok(()) }
    }
}
