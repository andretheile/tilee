//! What an administrator is told of the scripts.

use std::cmp::Reverse;
use std::sync::Arc;

use tilee_kit::Answer;

use crate::bounds::{Amount, Bounds, Stock, Whose};
use crate::keeper::{Keeper, Reach};
use crate::tables::{Fetcher, Tables};

pub struct Report {
    pub bounds: Bounds,
    /// What the hub has used of its own.
    pub hub: Stock,
    /// The accounts whose names reach the most, the first one by bytes.
    pub holders: Vec<Holder>,
    /// The accounts for which the most was fetched today.
    pub fetchers: Vec<Fetcher>,
    /// What was taken down.
    pub blocked: Vec<String>,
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

pub async fn report(keeper: &Arc<Keeper>, most: u32) -> Answer<Report> {
    let mut holders = Vec::new();
    for served in [true, false] {
        let mut after = Arc::<str>::from("");
        loop {
            let from = Arc::clone(&after);
            let accounts = keeper.kit.look_at_all(move |all| Ok(Tables::of(all).naming(served, &from)?)).await?;
            let Some(last) = accounts.last() else { break };
            after = Arc::clone(last);
            for account in accounts {
                let its = Arc::clone(keeper);
                let holder = keeper.kit.look_at_all(move |all| {
                    let reached = |whose| its.reach(&Tables::of(all), &account, whose).map(|Reach { kept, cut, .. }| Reached { kept, is_more: cut });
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
    let bounds = keeper.bounds;
    let look = keeper.kit.look_at_all(move |all| {
        let tables = Tables::of(all);
        Ok(Report { bounds, hub: tables.hub()?, holders, fetchers: tables.fetchers(most)?, blocked: tables.blocked()? })
    });
    look.await
}
