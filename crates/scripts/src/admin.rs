//! What an administrator does about the scripts. It needs no [`crate::Scripts`], so an operator's command has it too, which
//! is a process of its own beside the hub.

use std::cmp::Reverse;
use std::sync::Arc;

use tilee_kit::{Answer, Everyone, Kit, Refusal, Time};
use tilee_rules::hash::Sha256;

use crate::address::ScriptPath;
use crate::bounds::{Amount, Bounds, Stock, Whose};
use crate::keeper::{Reach, folder};
use crate::tables::{Fetcher, State, Tables};

/// A script that was taken down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Blocked {
    pub path: String,
    /// The hash of its bytes, which are kept under no path any more, if the hub ever had them.
    pub sha256: Option<Sha256>,
    pub since: Time,
}

/// What came of taking one down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    /// Whether the hub had its bytes until now.
    pub was_kept: bool,
    pub sha256: Option<Sha256>,
    /// Other paths that had the same bytes, and are blocked with it.
    pub also: Vec<String>,
}

/// What there is to know of a hub, whose [`Bounds`] are the usual ones.
pub struct Report {
    /// What the hub has used of its own bounds.
    pub hub: Stock,
    /// The accounts whose names reach the most, the first one by bytes.
    pub holders: Vec<Holder>,
    /// The accounts for which the most was fetched today.
    pub fetchers: Vec<Fetcher>,
    pub blocked: Vec<Blocked>,
}

pub struct Holder {
    pub account: String,
    pub own: Reached,
    pub shown: Reached,
}

/// What names reach.
pub struct Reached {
    pub kept: Amount,
    /// Whether they reach more than the account may have.
    pub is_more: bool,
}

/// Takes the script at a path down: its bytes go, it is not served or fetched any more, and a tile that names it is told.
/// `known` is the hash of its bytes as a record of it has them, for a hub that was brought back from before.
pub fn block(kit: &Kit, all: &Everyone<'_>, path: &str, known: Option<&Sha256>) -> Answer<Block> {
    let Ok(script) = ScriptPath::read(path) else {
        let message = format!(
            "\"{path}\" is no path of a code host's file that the hub serves (/npm/<package>@<version>/..., /gh/<user>/<repo>@<version>/..., /ajax/libs/<library>/<version>/...)"
        );
        return Err(Refusal::invalid("not_a_script", message));
    };
    let tables = Tables::of(all);
    let was_kept = matches!(tables.state(script.path())?, Some(State::Kept { .. }));
    let (sha256, also) = tables.block(script.path(), known)?;
    if let Some(bytes) = sha256.as_ref().map(|sha256| folder(kit).join(&**sha256)) {
        // What cannot be removed now goes with the next round of the hub, as no script has it any more.
        all.after(move || _ = tilee_disk::remove(&bytes));
    }
    Ok(Block { was_kept, sha256, also })
}

/// Takes that back, for the script and every other one that was blocked for having its bytes. What comes back are all of
/// these; none when the script was not blocked.
pub fn unblock(all: &Everyone<'_>, path: &str) -> Answer<Vec<String>> {
    Ok(Tables::of(all).unblock(path)?)
}

/// All that were taken down, by their paths.
pub fn blocked(all: &Everyone<'_>) -> Answer<Vec<Blocked>> {
    Ok(Tables::of(all).blocked()?)
}

/// How much of its bounds the hub has used, and who holds and fetched the most.
pub async fn report(kit: &Kit, most: u32) -> Answer<Report> {
    let mut holders = Vec::new();
    for served in [true, false] {
        let mut after = Arc::<str>::from("");
        loop {
            let from = Arc::clone(&after);
            let accounts = kit.look_at_all(move |all| Ok(Tables::of(all).naming(served, &from)?)).await?;
            let Some(last) = accounts.last() else { break };
            after = Arc::clone(last);
            for account in accounts {
                let holder = kit.look_at_all(move |all| {
                    let (tables, bounds) = (Tables::of(all), Bounds::default());
                    let reached = |whose| Reach::of(&tables, &account, whose, &bounds, |_| false).map(|Reach { kept, cut, .. }| Reached { kept, is_more: cut });
                    Ok(Holder { own: reached(Whose::Own)?, shown: reached(Whose::Shown)?, account: account.to_string() })
                });
                holders.push(holder.await?);
            }
            holders
                .sort_by_cached_key(|Holder { account, own, shown }| (Reverse(own.kept.bytes + shown.kept.bytes), Reverse(own.kept.scripts + shown.kept.scripts), account.clone()));
            holders.truncate(most as usize);
        }
    }
    holders.retain(|holder| holder.own.kept.scripts + holder.shown.kept.scripts > 0);
    let look = kit.look_at_all(move |all| {
        let tables = Tables::of(all);
        Ok(Report { hub: tables.hub()?, holders, fetchers: tables.fetchers(most)?, blocked: tables.blocked()? })
    });
    look.await
}
