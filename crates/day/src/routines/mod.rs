//! Routines: what a person has their assistant do by itself.
//!
//! A [`Routine`] is one record. What somebody wants of it is read, and held to what they may, in [`wanted`]; when it is due
//! and whether it gets a run is decided in [`turns`]; a tile's script that wants a run of it asks in [`asked`].

mod archived;
mod asked;
mod notices;
mod prompt;
mod routes;
mod routine;
mod schedule;
mod turns;
mod wanted;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use tilee_boards::{Attempt, Boards, Rest, Stored, View};
use tilee_channels::Channels;
use tilee_chat::{Chat, Ended, RoutineRef, Standing, Status};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Account, Answer, By, Everyone, Kit, Own, Refusal, Routes, Run, RunKind};
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_workspaces::Workspaces;

use crate::arranged::Arranged;
pub(crate) use archived::Routines as Archived;
pub(crate) use routine::OnTile;
use routine::Routine;

/// How many routines a person has at the most.
const MOST: usize = 20;
/// How many runs of routines an account has in a day of its person's.
const A_DAY: usize = 48;
/// How often it is looked which are due.
const OFTEN: Duration = Duration::from_secs(20);

/// Everybody's routines.
pub(crate) struct Routines {
    kit: Arc<Kit>,
    boards: Boards,
    workspaces: Workspaces,
    chat: Chat,
}

impl Routines {
    /// They run from now on.
    pub fn new(kit: &Arc<Kit>, channels: &Channels, boards: &Boards, workspaces: &Workspaces, chat: &Chat) -> Arc<Self> {
        let routines = Arc::new(Self { kit: Arc::clone(kit), boards: boards.clone(), workspaces: workspaces.clone(), chat: chat.clone() });
        // Without accounts there is nobody whose agents could do them.
        if kit.settings.is_local() {
            return routines;
        }
        chat.asks_routines(|own, id| {
            let routine = own.get::<Routine>(id)?;
            Ok(routine.map(|Routine { does, tidies, may, .. }| Standing { tile: does.widget, tidies, internet: does.internet, tells: may.tell }))
        });
        notices::begin(&routines, channels);
        let judges = chat.clone();
        boards.judges(move |attempt, everyone| may_write(&judges, attempt, everyone));
        // The kit has what follows, so none of it must have the kit.
        let weak = Arc::downgrade(&routines);
        kit.on(move |stored: &Stored| {
            if let Some(routines) = weak.upgrade() {
                routines.lose_their_tiles(stored);
            }
        });
        let weak = Arc::downgrade(&routines);
        kit.on(move |ended: &Ended| {
            if let Some(routines) = weak.upgrade() {
                routines.hears_of_the_end(ended);
            }
        });
        let weak = Arc::downgrade(&routines);
        workspaces.keeps_awake(move |only, until| {
            let routines = weak.upgrade();
            async move { if let Some(routines) = routines { routines.needs(only, until).await } else { Ok(Vec::new()) } }
        });
        let weak = Arc::downgrade(&routines);
        kit.work.every("routines", OFTEN, move || {
            let routines = weak.upgrade();
            async move { if let Some(routines) = routines { routines.look_which_are_due().await } else { Ok(()) } }
        });
        routines
    }

    pub fn routes(self: &Arc<Self>) -> Routes {
        routes::of(self)
    }

    pub(crate) async fn move_to_their_zone(self: &Arc<Self>, account: &str) -> Answer<()> {
        let (routines, zone) = (Arc::clone(self), self.zone(account).await?);
        let change = self.kit.change(account, move |own| {
            for mut routine in own.all::<Routine>()? {
                routine.moves(own.now(), &zone);
                own.put(&routine)?;
            }
            routines.tell(own);
            Ok(())
        });
        change.await
    }

    /// What the account's tiles show of the routines that keep them current.
    pub(crate) fn on_tiles(own: &Account<'_>) -> Answer<BTreeMap<TileName, OnTile>> {
        Ok(own.all::<Routine>()?.into_iter().filter_map(|routine| Some((routine.does.widget.clone()?, routine.on_its_tile()))).collect())
    }

    pub fn title(own: &Account<'_>, id: &str) -> Answer<Option<String>> {
        Ok(own.get::<Routine>(id)?.map(|routine| routine.does.title))
    }

    /// The routine, if it puts the board in order now.
    pub fn arranges(own: &Account<'_>, id: &str) -> Answer<Option<RoutineRef>> {
        let routine = own.get::<Routine>(id)?.filter(|routine| routine.arranges && routine.runs());
        Ok(routine.map(|Routine { id, does, .. }| RoutineRef { id, title: does.title }))
    }

    /// Keeps a routine, a new one or one that is another now.
    fn put(&self, own: &Own<'_>, routine: &Routine) -> Answer<()> {
        let others: Vec<_> = own.all::<Routine>()?.into_iter().filter(|other| other.id != routine.id).collect();
        if let Some(tile) = &routine.does.widget
            && let Some(other) = others.iter().find(|other| other.does.widget.as_ref() == Some(tile))
        {
            let title = &other.does.title;
            return Err(Refusal::conflict("widget_has_routine", format!("\"{tile}\" is kept current by the routine \"{title}\" already; a widget has one routine of its own")));
        }
        own.put(routine)?;
        // What this one does for the whole board, no other does any more.
        for mut other in others.into_iter().filter(|other| other.arranges && routine.arranges || other.tidies && routine.tidies) {
            other.arranges &= !routine.arranges;
            other.tidies &= !routine.tidies;
            own.put(&other)?;
        }
        self.withdraw_runs(own, &routine.id, Some(routine))?;
        self.changed(own)
    }

    fn delete(&self, own: &Own<'_>, id: &str) -> Answer<()> {
        if !own.delete::<Routine>(id)? {
            return Err(gone());
        }
        asked::forget(own, id)?;
        self.withdraw_runs(own, id, None)?;
        self.changed(own)
    }

    /// Its runs that wait behind others do not begin any more if the person would not have it.
    fn withdraw_runs(&self, own: &Own<'_>, id: &str, routine: Option<&Routine>) -> Answer<()> {
        for run in self.chat.underway(own)? {
            if run.status != Status::Queued || run.routine.as_ref().is_none_or(|routine| routine.id != id) {
                continue;
            }
            let may_begin = match routine {
                Some(routine) => routine.approved && (routine.runs_for_its_tile() || !asked::is_asked(own, &run.id)?),
                None => false,
            };
            if !may_begin {
                self.chat.withdraw(own, &run.id, say!("chat.routine_not_allowed"))?;
            }
        }
        Ok(())
    }

    /// Routines whose tiles left the board are switched off, and stay until the person deletes them.
    fn lose_their_tiles(self: &Arc<Self>, Stored { account, view, now, .. }: &Stored) {
        if *view != View::Draft {
            return;
        }
        let (routines, board) = (Arc::clone(self), Arc::clone(now));
        let change = self.kit.change(account, move |own| {
            let mut have_lost = false;
            for mut routine in own.all::<Routine>()? {
                let is_gone = routine.does.widget.as_ref().is_some_and(|tile| !board.has(tile));
                if is_gone && routine.loses_its_tile() {
                    own.put(&routine)?;
                    routines.withdraw_runs(own, &routine.id, Some(&routine))?;
                    have_lost = true;
                }
            }
            if have_lost { routines.changed(own) } else { Ok(()) }
        });
        self.logs(change);
    }

    /// Has the log say what went wrong with a change that nobody waits for. It is among the account's changes already, so
    /// whoever asks from now on finds it done.
    fn logs(&self, change: impl Future<Output = Answer<()>> + Send + 'static) {
        let log = self.kit.log.clone();
        self.kit.work.begin(async move {
            if let Err(refusal) = change.await {
                log.warn("routines.not-kept", &[("error", &refusal)]);
            }
        });
    }

    /// After a change of what routines do or may. The order that one put the board in goes with its leave to.
    fn changed(&self, own: &Own<'_>) -> Answer<()> {
        Arranged::ends_unless(own, |id| Ok(own.get::<Routine>(id)?.is_some_and(|routine| routine.arranges && routine.enabled)))?;
        self.tell(own);
        Ok(())
    }

    /// Has the pages of an account ask again for all that shows routines, once this change of them is kept: a tile shows its
    /// own, and one that waits for the person is among their notices.
    fn tell(&self, own: &Own<'_>) {
        let (live, pages) = (self.kit.live.clone(), Topic::Account(own.id().into()));
        own.after(move || ["routines", "board", "notices"].into_iter().for_each(|what| live.tell(&pages, &Event::changed(what))));
    }
}

fn gone() -> Refusal {
    Refusal::missing("unknown_routine", "there is no such routine")
}

/// A routine writes a tile that others see only where its person let it. While its run goes an app may no more either, as
/// that could be the run itself, which came in through its person's other access.
fn may_write(chat: &Chat, Attempt { caller, tile, writes, .. }: &Attempt, everyone: &Everyone<'_>) -> Answer<Rest> {
    if !writes || !matches!(caller.by, By::App { .. } | By::Run(Run { kind: RunKind::Routine(_), .. })) || everyone.audience(&tile.owner, &tile.name)?.is_empty() {
        return Ok(None);
    }
    let (chat, tile, by) = (chat.clone(), tile.name.clone(), caller.by.clone());
    Ok(Some(Box::new(move |own| {
        let lets = |id: &str| Ok::<_, Refusal>(own.get::<Routine>(id)?.map(|routine| (routine.approved && routine.may.writes.contains(&tile), routine.does.title)));
        if let By::Run(Run { kind: RunKind::Routine(id), .. }) = &by {
            return match lets(id)? {
                Some((true, _)) => Ok(()),
                Some((false, title)) => {
                    let ask = format!("ask with \"wantsWrites\" (bin/board routine add --wants-write {tile})");
                    Err(Refusal::forbidden("shared_widget", format!("\"{tile}\" is shared, and the user has not let the routine \"{title}\" write it; {ask}")))
                }
                None => Err(Refusal::forbidden("shared_widget", format!("\"{tile}\" is shared, and the routine of this run is gone, so it may not change its data"))),
            };
        }
        for run in chat.underway(own)?.iter().filter(|run| run.status == Status::Running) {
            if let Some(routine) = &run.routine
                && !lets(&routine.id)?.is_some_and(|(may, _)| may)
            {
                let message = "is shared, and a routine's run of this board is going that may not change it; while it runs an app may only do what that run may, so nothing was done: try again when it has ended";
                return Err(Refusal::conflict("held_by_run", format!("\"{tile}\" {message}")));
            }
        }
        Ok(())
    })))
}
