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

mod archived;
mod asks;
mod naming;
mod news;
mod notes;
mod notices;
mod others;
mod own;
mod pages;
mod people;
mod servers;
mod tells;
mod wishes;

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use futures_util::future::try_join_all;
use tilee_boards::{Board, Boards, Reshared, TileId, View};
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_gallery::Gallery;
use tilee_kit::live::Stream;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes};
use tilee_net::Net;
use tilee_storage::Admission;
use tilee_tiles::Tiles;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;

use naming::Naming;
use people::Marking;
use servers::OtherServers;
use tells::Tells;

pub use archived::archive;
pub use pages::Document;
pub use servers::commands;

/// Has a live connection of a page say what every one of them says first.
pub type Greets = Box<dyn Fn(Stream) -> Stream + Send + Sync>;

/// What sharing builds on.
pub struct On<'a> {
    pub kit: &'a Arc<Kit>,
    /// The way to other servers.
    pub net: &'a Net,
    pub workspaces: &'a Workspaces,
    pub boards: &'a Boards,
    pub channels: &'a Channels,
    pub workbench: &'a Arc<Workbench>,
    pub chat: &'a Chat,
    pub gallery: &'a Gallery,
    pub tiles: &'a Arc<Tiles>,
    pub day: &'a Day,
    pub greets: Greets,
}

/// This area. The hub has it once.
pub struct Sharing {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    channels: Channels,
    workbench: Arc<Workbench>,
    chat: Chat,
    gallery: Gallery,
    tiles: Arc<Tiles>,
    day: Day,
    greets: Greets,
    naming: Naming,
    marking: Marking,
    asking: asks::Asking,
    looking: news::Looking,
    visits: pages::Visits,
    notes: notes::Notes,
    /// Where tiles are shared with people on other servers.
    servers: Option<Arc<OtherServers>>,
    /// The server has a list of the pages that want to be in it.
    explore: bool,
}

/// Fails once somebody may no longer do what they do.
type Check = dyn Fn(&Everyone<'_>) -> Answer<()> + Send + Sync;

/// Who does something. Whether they still may is asked in the step that does it.
#[derive(Clone)]
enum Actor {
    Caller(Caller),
    /// A person in their chat in Telegram, for as long as it is theirs.
    Chat(Arc<Check>),
    /// The hub, which does what follows from something.
    Hub,
}

impl Actor {
    fn still(&self, everyone: &Everyone<'_>) -> Answer<()> {
        match self {
            Self::Caller(caller) => caller.still(everyone),
            Self::Chat(holds) => holds(everyone),
            Self::Hub => Ok(()),
        }
    }
}

impl From<&Caller> for Actor {
    fn from(caller: &Caller) -> Self {
        Self::Caller(caller.clone())
    }
}

impl Sharing {
    pub fn new(env: &Env, on: On<'_>) -> Result<Arc<Self>, Wrong> {
        let On { kit, net, workspaces, boards, channels, workbench, chat, gallery, tiles, day, greets } = on;
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            channels: channels.clone(),
            workbench: Arc::clone(workbench),
            chat: chat.clone(),
            gallery: gallery.clone(),
            tiles: Arc::clone(tiles),
            day: day.clone(),
            greets,
            naming: Naming::new(&kit.settings.origin),
            marking: Marking::default(),
            asking: asks::Asking::default(),
            looking: news::Looking::default(),
            visits: pages::Visits::default(),
            notes: notes::Notes::default(),
            servers: OtherServers::new(env, kit, boards, net)?,
            explore: env.switch("EXPLORE", false)?,
        });
        // Also where nobody shares anything: a board says of others' tiles that they are not.
        boards.adds(others::OnBoard::of(&this));
        if kit.settings.is_local() {
            return Ok(this);
        }
        others::begin(&this);
        pages::begin(&this);
        asks::begin(&this);
        wishes::begin(&this);
        notes::begin(&this);
        notices::begin(&this);
        Ok(this)
    }

    /// None on a person's own computer, where nobody else is.
    #[must_use]
    pub fn routes(self: &Arc<Self>) -> Routes {
        if self.kit.settings.is_local() {
            return Routes::new();
        }
        let of_servers = self.servers.as_ref().map(OtherServers::routes).unwrap_or_default();
        let routes = [
            own::routes(self),
            others::routes(self),
            news::routes(self),
            pages::routes(self),
            people::routes(self),
            asks::routes(self),
            wishes::routes(self),
            notes::routes(self),
            of_servers,
        ];
        routes.into_iter().fold(Routes::new(), Routes::and)
    }

    /// Does something that nobody waits for. When it fails, the log says so.
    fn aside(&self, failed: &'static str, work: impl Future<Output = Answer<()>> + Send + 'static) {
        let log = self.kit.log.clone();
        self.kit.work.begin(async move {
            if let Err(why) = work.await {
                log.warn(failed, &[("error", &why)]);
            }
        });
    }

    /// Has `work` change something about the tiles of `owner`: all of it, or nothing when it refuses. `work` is given the
    /// owner's published board, and says in [`Tells`] what others are to be told of it. What follows from the change is done
    /// with it.
    async fn change<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        owner: &str,
        work: impl FnOnce(&Everyone<'_>, &Arc<Board>, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let (this, account) = (Arc::clone(self), owner.to_owned());
        let made = self.write(caller, owner, move |everyone, board, tells| {
            let made = work(everyone, board, tells)?;
            this.follow(everyone, &account, board, tells)?;
            Ok(made)
        });
        made.await
    }

    /// The same for a change from which nothing follows, as it concerns neither whom a tile is shared with nor its people.
    async fn write<T: Send + 'static>(
        self: &Arc<Self>,
        by: impl Into<Actor>,
        owner: &str,
        work: impl FnOnce(&Everyone<'_>, &Arc<Board>, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let board = self.boards.current(owner, View::Published).await?;
        let (this, by, account) = (Arc::clone(self), by.into(), owner.to_owned());
        let made = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            // None is published while this goes on.
            let board = board.now();
            let mut tells = Tells::default();
            let made = work(everyone, &board, &mut tells)?;
            tells.once_kept(everyone, &this, &account)?;
            Ok(made)
        });
        made.await
    }

    /// What follows from the shares and the published board of `owner` as they are now, whatever changed them. It may be
    /// done again at any time.
    fn follow(&self, everyone: &Everyone<'_>, owner: &str, board: &Arc<Board>, tells: &mut Tells) -> Answer<()> {
        // Whoever goes by what others share, such as a rule of what must fit, looks anew what they may see.
        let (kit, reshared) = (Arc::clone(&self.kit), Reshared { owner: owner.into() });
        everyone.after(move || kit.tell(&reshared));
        if !board.is_sent() {
            return Ok(());
        }
        own::follow(self, everyone, owner, board, tells)?;
        people::follow(everyone, owner, board, tells)?;
        asks::follow(everyone, owner, board, tells)?;
        wishes::follow(everyone, owner, board, tells)?;
        news::follow(everyone, owner)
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

    /// The boards that these accounts have published.
    async fn all_published(&self, owners: impl IntoIterator<Item = String>) -> Answer<HashMap<String, Arc<Board>>> {
        let owners: BTreeSet<String> = owners.into_iter().collect();
        let boards = owners.into_iter().map(async |owner| Ok::<_, Refusal>((self.published(&owner).await?, owner)));
        Ok(try_join_all(boards).await?.into_iter().map(|(board, owner)| (owner, board)).collect())
    }

    async fn published(&self, owner: &str) -> Answer<Arc<Board>> {
        self.boards.board(owner, View::Published).await
    }
}

/// The address of a tile as the pages of `viewer` have it: its name for its owner, `@anna/todo` for everybody else.
fn address(viewer: &str, owner: &str, handle: &str, tile: &str) -> String {
    if viewer == owner { tile.to_owned() } else { reference(handle, tile) }
}

/// The tile that an address on somebody's board names; `None` where nobody here has that handle. A bare name is one of their
/// own.
fn tile_at(everyone: &Everyone<'_>, me: &Arc<str>, address: &str) -> Answer<Option<TileId>> {
    let (owner, name) = match address.strip_prefix('@') {
        None => (Some(Arc::clone(me)), address),
        Some(address) => {
            let Some((handle, name)) = address.split_once('/') else { return Ok(None) };
            (everyone.called(handle)?.map(|owner| owner.id.into()), name)
        }
    };
    Ok(owner.zip(name.try_into().ok()).map(|(owner, name)| TileId { owner, name }))
}

/// The address of a tile for everybody but its owner.
fn reference(handle: &str, tile: &str) -> String {
    format!("@{handle}/{tile}")
}

/// The handle of an account that is there.
fn handle_of(everyone: &Everyone<'_>, account: &str) -> Answer<String> {
    everyone.handle(account)?.ok_or_else(|| Refusal::impossible("an account whose tile changed is not there"))
}
