//! The round that comes every hour: what could not be had is asked for again, and what nobody names goes.

use std::collections::HashSet;
use std::sync::{Arc, PoisonError};
use std::time::{Duration, UNIX_EPOCH};

use tilee_kit::{Answer, Deleting, Everyone, Suspended, Time};

use crate::bounds::{SHOWN_FOR, Whose};
use crate::keeper::Keeper;
use crate::tables::Tables;

const HOUR: Duration = Duration::from_secs(60 * 60);
/// When the first one comes after the start of the hub, which has forgotten what was on its way.
const AT_FIRST: Duration = Duration::from_secs(60);
/// How many accounts are told of in one round whose board was never read.
const UNREAD_MOST: u32 = 500;

/// What a board of this account names was never read, as when it was stored while the browser still asked the code hosts
/// itself. Whoever has the boards hears this and calls [`crate::Scripts::board`] for both views, also for one that
/// is not there, which names nothing.
#[derive(Clone, Debug)]
pub struct Unread {
    pub account: Arc<str>,
}

pub fn begin(keeper: &Arc<Keeper>) {
    let kit = &keeper.kit;
    let of = Arc::clone(keeper);
    let round = kit.work.every("libraries", HOUR, move || go(Arc::clone(&of)));
    // Nobody asks at a request who names a script, so what only this account names goes with a round.
    let (deleting, suspended, first) = (round.clone(), round.clone(), round);
    kit.on(move |_: &Deleting| _ = deleting.soon());
    kit.on(move |_: &Suspended| _ = suspended.soon());
    kit.work.stay(async move {
        tokio::time::sleep(AT_FIRST).await;
        first.soon();
    });
}

async fn go(keeper: Arc<Keeper>) -> Answer<()> {
    let kit = &keeper.kit;
    let began = kit.clock.now();
    let unread = kit.change_all(move |all| {
        let tables = Tables::of(all);
        tables.forget(began - SHOWN_FOR)?;
        Ok(tables.unread(UNREAD_MOST)?)
    });
    for account in unread.await? {
        kit.tell(&Unread { account });
    }

    // From here on, whoever looks at an account's names adds what they reach. So a script that somebody names while the
    // round goes on does not go with it.
    let _marks = Marks::of(&keeper);
    each(&keeper, true, |all, keeper, account, whose| keeper.look(all, account, whose).map(|_| Vec::new())).await?;
    let gone = each(&keeper, false, |all, keeper, account, whose| Ok(keeper.reach(&Tables::of(all), account, whose)?.stored)).await?;

    let scripts = drop_scripts(&keeper, began, gone).await?;
    let files = drop_files(&keeper, began - HOUR).await?;
    if scripts + files > 0 {
        kit.log.info("library.collected", &[("scripts", &scripts), ("files", &files)]);
    }
    Ok(())
}

type Does = fn(&Everyone<'_>, &Arc<Keeper>, &Arc<str>, Whose) -> Answer<Vec<Arc<str>>>;

/// Does something with the names of every account that has any, either those that are served or the others, and gathers
/// the scripts that it gives. Each is a piece of work of its own, so that nobody waits for all of them.
async fn each(keeper: &Arc<Keeper>, served: bool, does: Does) -> Answer<HashSet<Arc<str>>> {
    let (mut given, mut after) = (HashSet::new(), Arc::<str>::from(""));
    loop {
        let from = Arc::clone(&after);
        let accounts = keeper.kit.look_at_all(move |all| Ok(Tables::of(all).naming(served, &from)?)).await?;
        let Some(last) = accounts.last() else { return Ok(given) };
        after = Arc::clone(last);
        for account in accounts {
            for whose in [Whose::Own, Whose::Shown] {
                let (of, account) = (Arc::clone(keeper), Arc::clone(&account));
                given.extend(keeper.kit.change_all(move |all| does(all, &of, &account, whose)).await?);
            }
        }
    }
}

/// Forgets the scripts that nobody's names reach an hour after they were kept or tried, and at once those that the names
/// of an account reach which is `gone`.
pub(crate) async fn drop_scripts(keeper: &Arc<Keeper>, began: Time, gone: HashSet<Arc<str>>) -> Answer<usize> {
    let (mut dropped, mut after, gone) = (0, Arc::<str>::from(""), Arc::new(gone));
    loop {
        let (of, from, gone) = (Arc::clone(keeper), Arc::clone(&after), Arc::clone(&gone));
        let page = keeper.kit.change_all(move |all| {
            let tables = Tables::of(all);
            let scripts = tables.scripts(&from)?;
            let reached = of.reached.lock().unwrap_or_else(PoisonError::into_inner);
            let is_reached = |script: &Arc<str>| reached.as_ref().is_none_or(|reached| reached.contains(script));
            let mut dropped = 0;
            for (script, at) in &scripts {
                let until = if gone.contains(script) { began } else { began - HOUR };
                if *at < until && !is_reached(script) {
                    tables.drop(script)?;
                    dropped += 1;
                }
            }
            Ok((scripts.last().map(|(last, _)| Arc::clone(last)), dropped))
        });
        let (last, more) = page.await?;
        dropped += more;
        match last {
            Some(last) => after = last,
            None => return Ok(dropped),
        }
    }
}

/// Removes the bytes that no script has and that were written before `before`.
async fn drop_files(keeper: &Arc<Keeper>, before: Time) -> Answer<usize> {
    let before = UNIX_EPOCH + Duration::from_millis(before.0.try_into().unwrap_or_default());
    let folder = keeper.folder.clone();
    let names = tokio::task::spawn_blocking(move || tilee_disk::names(&folder)).await.map_err(std::io::Error::from)??;
    let mut dropped = 0;
    for names in names.chunks(100) {
        let (names, folder) = (names.to_vec(), keeper.folder.clone());
        let look = keeper.kit.look_at_all(move |all| {
            let tables = Tables::of(all);
            let mut dropped = 0;
            for name in names {
                if !tables.has_bytes(&name)? && tilee_disk::remove_if_older(&folder.join(&name), before)? {
                    dropped += 1;
                }
            }
            Ok(dropped)
        });
        dropped += look.await?;
    }
    Ok(dropped)
}

/// While this is there, what names reach is marked.
pub struct Marks<'a>(&'a Keeper);

impl<'a> Marks<'a> {
    pub fn of(keeper: &'a Keeper) -> Self {
        *keeper.reached.lock().unwrap_or_else(PoisonError::into_inner) = Some(HashSet::new());
        Self(keeper)
    }
}

impl Drop for Marks<'_> {
    fn drop(&mut self) {
        *self.0.reached.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}
