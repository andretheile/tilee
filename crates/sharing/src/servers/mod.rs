//! Tiles between this server and other ones (`docs/between-servers.md`), while its operator has `SERVERS` on.
//!
//! What servers say to each other, whom this one believes and what stands in its records is [`tilee_servers`]' to know,
//! which never touches the network or a board. This is the other half. It carries what is due to the other servers and takes
//! in what they say ([`carrying`], [`asked`]); it looks up for them what only the hub knows, a person or a tile as its owner
//! has it published; it tells people's pages and the monitoring what came of it ([`news`]); and it shows a tile that somebody
//! took ([`taken`]).

mod asked;
mod build;
mod carrying;
mod commands;
mod news;
mod own;
mod taken;

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_boards::{Boards, Stored, Tile, View, Written};
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, Settings, Wrong};
use tilee_kit::{Answer, Deleting, Kit, Refusal, Routes, Time, aside};
use tilee_net::Net;
use tilee_rules::addresses::Server;
use tilee_rules::manifest::{Manifest, Reach};
use tilee_servers::{Error, No, Options, Servers, Trouble};
use tokio::sync::watch;
use tokio::time::Instant;

pub use commands::commands;
pub(crate) use own::TakenIn;
pub(crate) use taken::{Absent, From, Taken};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(60 * 60);
/// So many requests one address may send in a minute, whichever server it says to be. How much a server may say is counted
/// with what is known of it.
const REQUESTS_A_MINUTE: usize = 1200;
/// So often an account may name somebody on another server: each time that server may be asked for its card.
const PROPOSALS_AN_HOUR: usize = 60;

pub(crate) struct OtherServers {
    kit: Arc<Kit>,
    boards: Boards,
    net: Net,
    /// What other servers call this one.
    name: Server,
    records: Arc<Mutex<Servers>>,
    requests: Rate<Client>,
    proposals: Rate<Arc<str>>,
    /// When something is due that was put off.
    later: watch::Sender<Option<Instant>>,
    /// When the list of official releases was read last.
    releases_read: Mutex<Option<Time>>,
}

/// Opens the records of a server that is set so.
fn open(settings: &Settings, env: &Env, clock: impl Fn() -> Time + Send + 'static) -> Result<(Server, Servers), Wrong> {
    let name = Server::at(settings.origin.as_str()).map_err(|_| Wrong("PUBLIC_ORIGIN has no name of a server".to_owned()))?;
    let options = Options { folder: &settings.data_dir, name: &name, build: build::own(env)?, clock: Box::new(move || clock().0) };
    let servers = Servers::open(options).map_err(|why| Wrong(format!("the records of other servers: {why}")))?;
    Ok((name, servers))
}

/// Whether a tile can go to another server at all: one with a page of its own that may be shown to anyone.
fn travels(manifest: &Manifest) -> bool {
    manifest.kind.has_own_page() && manifest.kind.reach() == Reach::Anyone
}

impl OtherServers {
    /// `None` on a server that shares nothing with other ones.
    pub fn new(env: &Env, kit: &Arc<Kit>, boards: &Boards, net: &Net) -> Result<Option<Arc<Self>>, Wrong> {
        build::own(env)?;
        if !kit.settings.other_servers {
            return Ok(None);
        }
        let clock = kit.clock.clone();
        let (name, servers) = open(&kit.settings, env, move || clock.now())?;
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            boards: boards.clone(),
            net: net.clone(),
            name,
            records: Arc::new(Mutex::new(servers)),
            requests: Rate::new(REQUESTS_A_MINUTE, MINUTE).forgetting(),
            proposals: Rate::new(PROPOSALS_AN_HOUR, HOUR),
            later: watch::Sender::new(None),
            releases_read: Mutex::new(None),
        });
        boards.brings(taken::Brings(Arc::downgrade(&this)));
        this.hears();
        this.begins_to_carry();
        Ok(Some(this))
    }

    pub fn routes(self: &Arc<Self>) -> Routes {
        asked::routes(self).and(own::routes(self))
    }

    /// Looks something up in the records, or changes it there.
    async fn records<T: Send + 'static>(&self, work: impl FnOnce(&mut Servers) -> tilee_servers::Result<T> + Send + 'static) -> Answer<T> {
        self.records_about("that server", work).await
    }

    /// The same for something that a person wants of this server. It may not be possible, which is said to them.
    async fn records_about<T: Send + 'static>(&self, server: &str, work: impl FnOnce(&mut Servers) -> tilee_servers::Result<T> + Send + 'static) -> Answer<T> {
        let records = Arc::clone(&self.records);
        let done = aside(move || Ok(work(&mut records.lock().unwrap_or_else(PoisonError::into_inner))));
        done.await?.map_err(|why| if let Error::No(no) = why { refused(no, server) } else { Refusal::broken(why) })
    }

    /// Does something that nobody waits for. When it fails, the log says so.
    fn aside(&self, work: impl Future<Output = Answer<()>> + Send + 'static) {
        let log = self.kit.log.clone();
        self.kit.work.begin(async move {
            if let Err(why) = work.await {
                log.warn("servers.record-failed", &[("error", &why)]);
            }
        });
    }

    /// What happens here to tiles that people on other servers have, and to the accounts that have a part in any of it.
    fn hears(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        self.kit.on(move |Written { tile, .. }: &Written| {
            if let Some(this) = weak.upgrade() {
                this.clone().aside(this.tile_changed(tile.owner.to_string(), tile.name.to_string()));
            }
        });
        let weak = Arc::downgrade(self);
        self.kit.on(move |Stored { account, view, before, now, .. }: &Stored| {
            let Some(this) = weak.upgrade().filter(|_| *view == View::Published) else { return };
            for (name, was) in &before.tiles {
                let is_other = |is: &Tile| is.revision != was.revision || is.manifest != was.manifest;
                let (owner, tile) = (account.to_string(), name.to_string());
                match now.tiles.get(name).filter(|is| travels(&is.manifest)) {
                    None => this.aside(Arc::clone(&this).tile_gone(owner, tile)),
                    Some(is) if is_other(is) => this.aside(Arc::clone(&this).tile_changed(owner, tile)),
                    Some(_) => (),
                }
            }
        });
        let weak = Arc::downgrade(self);
        self.kit.on(move |Deleting { account }: &Deleting| {
            if let Some(this) = weak.upgrade() {
                this.clone().aside(this.forget(account.to_string()));
            }
        });
    }

    /// Whoever has it hears that there is something newer.
    async fn tile_changed(self: Arc<Self>, owner: String, tile: String) -> Answer<()> {
        if self.records(move |servers| servers.tile_changed(&owner, &tile)).await? {
            self.send_soon();
        }
        Ok(())
    }

    /// It left the published board, or became one that is shared with nobody.
    async fn tile_gone(self: Arc<Self>, owner: String, tile: String) -> Answer<()> {
        for share in self.records(move |servers| servers.tile_gone(&owner, &tile)).await? {
            self.given_is(&share);
        }
        self.send_soon();
        Ok(())
    }

    /// Ends all that an account has a part in.
    async fn forget(self: Arc<Self>, account: String) -> Answer<()> {
        self.records(move |servers| servers.forget_account(&account)).await?;
        self.send_soon();
        Ok(())
    }
}

/// Why something that a person asked for cannot be done.
fn refused(no: No, server: &str) -> Refusal {
    match no {
        No::OwnBuild => Refusal::forbidden("own_build_changed", "this server runs a changed Tilee, which cannot take part between servers"),
        No::Server(Trouble::Unknown) => Refusal::missing("server_unknown", format!("{server} did not answer as a Tilee server that shares with others")),
        No::Server(Trouble::Doubted) => {
            Refusal::conflict("server_doubted", format!("{server} shows another key than before; the administrator has to look at it (hub admin servers)"))
        }
        No::Server(Trouble::Changed) => Refusal::forbidden("server_changed", format!("{server} runs a changed Tilee, which cannot take part between servers")),
        No::Server(Trouble::Blocked) => Refusal::forbidden("server_blocked", format!("the administrator does not allow sharing with {server}")),
        No::Already => Refusal::conflict("already_shared", "this tile is shared with that person or offered to them already"),
        No::Full => Refusal::conflict("too_many_far", "this tile is shared with as many people on other servers as it can be"),
        No::Code => Refusal::conflict("confirm_late", "this can no longer be confirmed; begin again"),
        No::Different => Refusal::conflict("confirm_changed", "the tile or the other server changed meanwhile; look at it again and confirm that"),
        No::Gone => Refusal::missing("not_found", "there is no such share any more"),
    }
}
