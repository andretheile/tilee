//! Who sees what of whom, and what follows from it.
//!
//! An account shares its tiles: with people one by one, with lists of people, with everyone on the server, on its page and
//! by a public link. [`Sharing`] has the routes for all of that, and tells everybody who is concerned. Whether somebody
//! may see a tile is not asked here but where the shares are kept, by every area alike
//! ([`tilee_storage::Everyone::admission`]).
//!
//! Everything here is decided between the accounts, on the directory's thread. [`Sharing::change`] is the one way in which
//! this crate changes something there: it has the owner's published board at hand, does what follows from the change
//! (`follow`), and tells pages once all of it is kept.

mod looks;
mod naming;
mod needs;
mod own;
mod people;
mod tells;

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use futures_util::future::try_join_all;
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes};
use tilee_storage::Admission;

use naming::Naming;
use people::Marking;
use tells::Tells;

pub use needs::{Needs, Published, Tile, WhosePage};

/// This area. The hub has it once.
pub struct Sharing {
    kit: Arc<Kit>,
    needs: Arc<dyn Needs>,
    naming: Naming,
    marking: Marking,
}

impl Sharing {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, needs: Arc<dyn Needs>) -> Arc<Self> {
        Arc::new(Self { kit: Arc::clone(kit), needs, naming: Naming::new(&kit.settings.origin), marking: Marking::default() })
    }

    #[must_use]
    pub fn routes(self: &Arc<Self>) -> Routes {
        own::routes(self).and(people::routes(self))
    }

    /// Has `work` change something about the tiles of `owner`: all of it, or nothing when it refuses. `work` is given the
    /// owner's published board, and says in [`Tells`] what others are to be told of it. What follows from the change is done
    /// with it.
    async fn change<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        owner: &str,
        work: impl FnOnce(&Everyone<'_>, &Published, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let board = self.needs.published(owner).await?;
        let (this, account) = (Arc::clone(self), owner.to_owned());
        let made = self.write(caller, owner, &board, move |everyone, board, tells| {
            let made = work(everyone, board, tells)?;
            this.follow(everyone, &account, board, tells)?;
            Ok(made)
        });
        let made = made.await?;
        // A board that was published meanwhile was looked at before this change was there.
        let now = self.needs.published(owner).await?;
        if !Arc::ptr_eq(&now, &board) {
            self.follow_board(owner, now).await?;
        }
        Ok(made)
    }

    /// The same for a change from which nothing follows, as it concerns neither whom a tile is shared with nor its people.
    async fn write<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        owner: &str,
        board: &Arc<Published>,
        work: impl FnOnce(&Everyone<'_>, &Published, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let (this, caller, board, account) = (Arc::clone(self), caller.clone(), Arc::clone(board), owner.to_owned());
        let made = self.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            let mut tells = Tells::default();
            let made = work(everyone, &board, &mut tells)?;
            tells.once_kept(everyone, &this.kit, &account);
            Ok(made)
        });
        made.await
    }

    /// Does what follows from the board that `owner` has published now.
    async fn follow_board(self: &Arc<Self>, owner: &str, board: Arc<Published>) -> Answer<()> {
        let (this, account) = (Arc::clone(self), owner.to_owned());
        let follow = self.kit.change_all(move |everyone| {
            let mut tells = Tells::default();
            this.follow(everyone, &account, &board, &mut tells)?;
            tells.once_kept(everyone, &this.kit, &account);
            Ok(())
        });
        follow.await
    }

    /// What follows from the shares and the published board of `owner` as they are now, whatever changed them. It may be
    /// done again at any time.
    fn follow(&self, everyone: &Everyone<'_>, owner: &str, board: &Published, tells: &mut Tells) -> Answer<()> {
        if !board.is_there {
            return Ok(());
        }
        own::follow(self, everyone, owner, board, tells)?;
        people::follow(self, everyone, owner, board, tells)?;
        looks::follow(everyone, owner)
    }

    /// Those who see a tile of the owner's now and could hear of it: whom it is shared with by name and, where everybody
    /// may see it, whoever has a page of theirs open.
    fn viewers(&self, everyone: &Everyone<'_>, owner: &str, tile: &str) -> Answer<Vec<(String, Admission)>> {
        let mut who = everyone.viewers(owner, tile)?;
        if who.everyone {
            who.accounts.extend(self.kit.live.present().iter().map(ToString::to_string));
        }
        Ok(everyone.admitted(&who.accounts, owner, tile)?)
    }

    /// The accounts that see at least one of these tiles.
    fn viewers_of<'a>(&self, everyone: &Everyone<'_>, owner: &str, tiles: impl IntoIterator<Item = &'a str>) -> Answer<BTreeSet<String>> {
        let mut all = BTreeSet::new();
        for tile in tiles {
            all.extend(self.viewers(everyone, owner, tile)?.into_iter().map(|(account, _)| account));
        }
        Ok(all)
    }

    /// The id of the account whose handle stands in an address.
    async fn account_called(&self, handle: &str) -> Answer<Option<String>> {
        let handle = handle.to_owned();
        self.kit.look_at_all(move |everyone| Ok(everyone.called(&handle)?.map(|account| account.id))).await
    }

    /// The published boards of these accounts.
    async fn boards(&self, owners: impl IntoIterator<Item = String>) -> Answer<HashMap<String, Arc<Published>>> {
        let owners: BTreeSet<String> = owners.into_iter().collect();
        let boards = owners.into_iter().map(|owner| {
            let board = self.needs.published(&owner);
            async move { board.await.map(|board| (owner, board)) }
        });
        Ok(try_join_all(boards).await?.into_iter().collect())
    }
}

/// The address of a tile as the pages of `viewer` have it: its name for its owner, `@anna/todo` for everybody else.
fn address(viewer: &str, owner: &str, handle: &str, tile: &str) -> String {
    if viewer == owner { tile.to_owned() } else { format!("@{handle}/{tile}") }
}

/// The handle of an account that is there.
fn handle_of(everyone: &Everyone<'_>, account: &str) -> Answer<String> {
    Ok(everyone.account(account)?.ok_or_else(|| Refusal::impossible("an account whose tile changed is not there"))?.handle)
}
