//! The scripts that tiles load from the two code hosts, jsDelivr and cdnjs. The hub fetches each one once, keeps it and
//! serves it from the tiles' origin. So a tile goes on working whatever becomes of the host, and the host never hears
//! who looks at it.
//!
//! A tile names a script by its address at the host, as it always has, and gets it at the hub under the same path
//! ([`tilee_document`] puts the hub's address in the place of the host's). What a script loads in turn is fetched with
//! it.
//!
//! Three rules hold:
//!
//! - **Only what an account does has a script fetched**: a board of its own that changed, or somebody else's tile that
//!   it is shown. A request for a script never does, whoever makes it, as anybody can make one.
//! - **Everything has a bound**: for an account's own tiles, for what it is shown, and for the hub.
//! - **What nobody names any more goes**, and so does what only accounts name that are suspended or being deleted. An
//!   administrator can take a script down, and its bytes are then kept under no other path either.
//!
//! With `TILE_LIBRARIES=direct` the browser asks the hosts itself, and nothing here is read, fetched, kept or served.

mod address;
mod bounds;
mod coming;
mod failed;
mod fetched;
mod keeper;
mod page;
mod problems;
mod report;
mod round;
mod tables;
#[cfg(test)]
mod tests;
mod walk;

use std::path::PathBuf;
use std::sync::Arc;

use tilee_document::{ScriptsFrom, loose_code_host};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Kit, Refusal};
use tilee_net::Net;
use tilee_rules::names::TileName;
use tilee_views::View;

use address::ScriptPath;
use keeper::Keeper;
use page::Named;

pub use bounds::{Amount, Bounds, Stock};
pub use problems::Problem;
pub use report::{Holder, Reached, Report};
pub use round::Unread;
pub use tables::Fetcher;

/// The type that every script is served with, whatever its host said.
pub const TYPE: &str = "text/javascript; charset=utf-8";

/// The scripts of one hub. A copy of it is the same one.
#[derive(Clone)]
pub struct Scripts {
    from: ScriptsFrom,
    keeper: Arc<Keeper>,
}

/// What there is at a path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    Script(Script),
    Nothing,
    /// The script is being fetched, and too many wait already. It is worth another try in a few seconds.
    Busy,
}

/// A script as it is kept. What is at a path never changes, so whoever has it may keep it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Script {
    pub file: PathBuf,
    pub bytes: i64,
    pub sha256: String,
}

/// What an administrator took down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Blocked {
    /// What the script was before.
    pub was: Before,
    /// The hash of the bytes that are kept under no path any more, if the hub ever had them.
    pub sha256: Option<String>,
    /// Other paths that had the same bytes, and are blocked with it.
    pub also: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Before {
    Kept,
    Blocked,
    /// The hub did not have it.
    Absent,
}

/// What one page of a board names.
struct Page {
    tile: TileName,
    addresses: Vec<Named>,
    problems: Vec<problems::Missing>,
}

impl Scripts {
    /// Those of this hub, which it begins to fetch.
    pub fn new(kit: &Arc<Kit>, env: &Env, net: Net) -> Result<Self, Wrong> {
        Self::within(Bounds::default(), kit, env, net)
    }

    fn within(bounds: Bounds, kit: &Arc<Kit>, env: &Env, net: Net) -> Result<Self, Wrong> {
        let from = env.one_of("TILE_LIBRARIES", &[("hub", ScriptsFrom::Hub), ("direct", ScriptsFrom::CodeHosts)])?;
        let keeper = Arc::new(Keeper::new(kit, net, bounds));
        if from == ScriptsFrom::Hub {
            keeper::begin(&keeper);
            round::begin(&keeper);
        }
        Ok(Self { from, keeper })
    }

    /// Where tiles have their scripts from, for whoever makes their documents.
    #[must_use]
    pub fn from(&self) -> ScriptsFrom {
        self.from
    }

    /// Reads what a view of an account's board names, and has fetched what is missing. `pages` are those that a tile's
    /// frame shows, and `digest` says which state of the view they are, so that one which was read already is not read
    /// into the store again. It is called when a view was stored, and when its owner looks at it or has it checked:
    /// what comes back are the problems the pages have with their scripts.
    pub async fn board<'a>(&self, account: &str, view: View, digest: &str, pages: impl IntoIterator<Item = (&'a TileName, &'a str)>) -> Answer<Vec<Problem>> {
        if self.from == ScriptsFrom::CodeHosts {
            return Ok(Vec::new());
        }
        let page = |(tile, page): (&TileName, &str)| {
            let problems = loose_code_host(page).map(problems::Missing::loose).into_iter().collect();
            Page { tile: tile.clone(), addresses: page::addresses(page), problems }
        };
        let pages = pages.into_iter().map(page).filter(|page| !page.addresses.is_empty() || !page.problems.is_empty()).collect();
        let (keeper, account, digest) = (Arc::clone(&self.keeper), Arc::from(account), digest.to_owned());
        self.keeper.kit.change_all(move |all| keeper.board(all, &account, view, &digest, pages)).await
    }

    /// Reads what somebody else's tile names that a signed-in person is shown, and has fetched what is missing, within
    /// bounds that are not those of the person's own tiles. Whether some of it stays away because of them.
    pub async fn shown(&self, viewer: &str, page: &str) -> Answer<bool> {
        if self.from == ScriptsFrom::CodeHosts {
            return Ok(false);
        }
        let mut scripts: Vec<_> = scripts(&page::addresses(page)).map(|script| Arc::clone(script.path())).collect();
        scripts.truncate(self.keeper.bounds.shown_names as usize);
        if scripts.is_empty() {
            return Ok(false);
        }
        let (keeper, viewer) = (Arc::clone(&self.keeper), Arc::from(viewer));
        self.keeper.kit.change_all(move |all| keeper.shown(all, &viewer, &scripts)).await
    }

    /// The script at a path of the tiles' origin (`/npm/…`, `/gh/…`, `/ajax/libs/…`). One that is being fetched is
    /// waited for.
    pub async fn find(&self, path: &str) -> Answer<Found> {
        match ScriptPath::read(path) {
            Ok(script) if self.from == ScriptsFrom::Hub => self.keeper.find(script.path()).await,
            _ => Ok(Found::Nothing),
        }
    }

    /// Takes the script at a path down: its bytes go, it is not served or fetched any more, and a tile that names it is
    /// told. `known` is the hash of its bytes as a record of it has them, for a hub that was brought back from before.
    pub async fn block(&self, path: &str, known: Option<String>) -> Answer<Blocked> {
        let Ok(script) = ScriptPath::read(path) else {
            let message = format!(
                "\"{path}\" is no path of a code host's file that the hub serves (/npm/<package>@<version>/..., /gh/<user>/<repo>@<version>/..., /ajax/libs/<library>/<version>/...)"
            );
            return Err(Refusal::invalid("not_a_script", message));
        };
        let keeper = Arc::clone(&self.keeper);
        self.keeper.kit.change_all(move |all| keeper.block(all, script.path(), known.as_deref())).await
    }

    /// Takes that back, for the script and every other one that was blocked for having its bytes. What comes back are
    /// all of these; none when the script was not blocked.
    pub async fn unblock(&self, path: &str) -> Answer<Vec<String>> {
        let path = path.to_owned();
        self.keeper.kit.change_all(move |all| Ok(tables::Tables::of(all).unblock(&path)?)).await
    }

    /// What an administrator is told: how much of its bounds the hub has used, and who holds and fetched the most.
    pub async fn report(&self, most: u32) -> Answer<Report> {
        report::report(&self.keeper, most).await
    }
}

fn scripts(addresses: &[Named]) -> impl Iterator<Item = &ScriptPath> {
    addresses.iter().filter_map(|named| named.script.as_ref().ok())
}
