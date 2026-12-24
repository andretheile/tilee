//! Sources: programs outside that publish tiles and sites into an account, each with a token of its own, and only under the
//! names that its person gave it.
//!
//! What a source sends is a stranger's. A tile is a page and what describes it, a site is files as they are served: nothing
//! of either runs in the workspace, and it is checked before the workspace hears of it. The workspace takes it as one commit
//! or not at all. A source changes nothing that it did not publish itself, and what it learns of the account is how its own
//! publish went.

mod arriving;
mod counts;
mod routes;
mod source;
mod underway;

use std::io;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde::Deserialize;
use tilee_boards::origins::{self, Origin};
use tilee_boards::{Base, Board, Boards, Data, TileId, View, Writer};
use tilee_kit::limits::Wait;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Deleted, Everyone, Going as Working, Kit, Refusal, Sent, aside};
use tilee_rules::names::{PublishedFrom, TileName};
use tilee_rules::{json, site};
use tilee_sites::{Site, Sites};
use tilee_workspaces::{Arrived, Reachable, Trigger, Why as WokenFor, Workspaces};
use tokio::sync::{Notify, oneshot};
use tokio::time::timeout;

use arriving::{Arrival, Parcel, Room, Shelf};
use counts::Counted;
use source::{Did, Kind, Source};
use underway::{End, Going, Underway, Why};

pub(crate) use routes::routes;

/// How long a source waits for the workspace to take what it sent. After that it goes on by itself.
const WAITED_FOR: Duration = Duration::from_secs(60);
const A_MINUTE: Duration = Duration::from_secs(60);
const TOO_MANY_SITES: &str = "an account has at most 5 sites";
const _: () = assert!(site::SITES_MAX == 5);

pub(crate) struct Publishing {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    sites: Arc<Sites>,
    underway: Arc<Underway>,
    room: Arc<Room>,
    shelf: Arc<Shelf>,
    /// The bytes that sources publish into an account in a day.
    a_day: i64,
    /// Told when a workspace connects.
    arrived: Notify,
}

/// Something that a source published, whole and checked.
struct Published {
    source: Source,
    kind: Kind,
    name: TileName,
    parcel: Parcel,
}

/// What its source hears of it.
#[derive(Clone, Debug, PartialEq)]
enum Went {
    Taken {
        commit: String,
        /// What became of what the tile is to hold, when that was sent too.
        data: Option<&'static str>,
    },
    /// The workspace has it, and says later how it went.
    Taking,
    /// The workspace is woken for it.
    Waking,
}

impl Publishing {
    pub fn new(kit: &Arc<Kit>, env: &Env, workspaces: &Workspaces, boards: &Boards) -> Result<Arc<Self>, Wrong> {
        let data = &kit.settings.data_dir;
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            sites: Arc::new(Sites::new(data)),
            underway: Arc::default(),
            room: Room::new(usize::try_from(env.megabytes("PUBLISH_ARRIVING_MB", 64)?).unwrap_or(usize::MAX)),
            shelf: Arc::new(Shelf::new(data).map_err(|error| Wrong(format!("the folder of what is published in {} cannot be made: {error}", data.display())))?),
            a_day: i64::try_from(env.megabytes("PUBLISH_MB_PER_DAY", 100)?).unwrap_or(i64::MAX),
            arrived: Notify::new(),
        });
        let (on, underway) = (Arc::downgrade(&this), Arc::clone(&this.underway));
        kit.on(move |_: &Arrived| {
            if let Some(this) = on.upgrade() {
                this.arrived.notify_waiters();
            }
        });
        kit.on(move |Deleted { account }: &Deleted| underway.end(|source| source.account == *account));
        let underway = Arc::clone(&this.underway);
        workspaces.keeps_awake(move |only, _| {
            let mut needs = underway.needs();
            needs.retain(|need| only.as_ref().is_none_or(|only| *only == need.account));
            async move { Ok(needs) }
        });
        let (lost, of) = (kit.change_all(Did::lose_all), Arc::clone(kit));
        kit.work.begin(async move {
            if let Err(error) = lost.await {
                of.log.warn("publish.lost-not-noted", &[("error", &error)]);
            }
        });
        Ok(this)
    }

    /// Whether a tile of this name is on its way to the account's workspace. Only once it is there the hub knows whose page
    /// it is.
    pub fn is_arriving(&self, account: &str, tile: &str) -> bool {
        self.underway.has(account, Kind::Tile, tile)
    }

    /// Takes in what a source publishes and hands it to the workspace. Each step that can refuse it costs more than the one
    /// before, and nothing of what was sent is read before the hub has a place for it.
    async fn publish(self: &Arc<Self>, source: Source, kind: Kind, name: TileName, sent: Sent) -> Answer<Went> {
        self.can_be_brought(&source).await?;
        let mut going = self.underway.begin(&source, kind, &name, self.kit.clock.now())?;
        let most = sent.at_most(arriving::most(kind));
        let place = self.room.take(&source.account, most)?;
        let counted = {
            let (kit, source, a_day) = (Arc::clone(&self.kit), source.clone(), self.a_day);
            self.kit.change_all(move |everyone| {
                let counted = Counted::begin(&kit, everyone, &source, most as i64, a_day)?;
                counts::count(everyone, &source, kind)?;
                Ok(counted)
            })
        };
        let counted = counted.await?;
        match kind {
            Kind::Tile => self.replaces_its_own_tile(&source, &name).await?,
            Kind::Site => self.replaces_its_own_site(&source, &name).await?,
        }
        let arrival = Arrival::begin(sent, kind, self.time_for(kind), counted, place)?;
        let arrives = async {
            match kind {
                Kind::Tile => arrival.tile(&source, &self.shelf).await,
                Kind::Site => arrival.site(&source, &self.shelf).await,
            }
        };
        let parcel = tokio::select! {
            parcel = arrives => parcel?,
            _ = going.ended() => return Err(invalid_token()),
        };
        // All of this may have taken minutes.
        let is_there = self.can_be_brought(&source).await?;
        let went = self.brings(going, Published { source, kind, name, parcel }, is_there).await?;
        if !is_there {
            return Ok(Went::Waking);
        }
        let closing = || Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "hub_closing", "the hub is restarting; publish again in a minute");
        timeout(self.kit.tuning.wait("publish-answer", WAITED_FOR), went).await.map_or(Ok(Went::Taking), |went| went.map_err(|_| closing())?.map_err(Why::refusal))
    }

    /// Whether the source still works and its workspace is there: `false` for one that has to be woken first.
    async fn can_be_brought(&self, source: &Source) -> Answer<bool> {
        let (workspaces, source) = (self.workspaces.clone(), source.clone());
        let look = self.kit.look_at_all(move |everyone| {
            if !source.holds(everyone)? {
                return Err(invalid_token());
            }
            match workspaces.reachable(everyone, &source.account, WokenFor::Publish)? {
                Reachable::Now => Ok(true),
                Reachable::Woken => Ok(false),
                Reachable::After(wait) => Err(asleep(wait)),
                Reachable::No => Err(Refusal::conflict("workspace_offline", "the workspace of this account is not running; publish again once it is")),
            }
        });
        look.await
    }

    /// Refuses a name that holds a tile of the account's own or of another source, as far as the hub knows its boards. The
    /// workspace looks again in the repository.
    async fn replaces_its_own_tile(&self, source: &Source, name: &TileName) -> Answer<()> {
        for view in [View::Draft, View::Published] {
            let board = self.boards.board(&source.account, view).await?;
            if board.tiles.get(name).is_some_and(|tile| !is_from(tile.manifest.published.as_ref(), source)) {
                return Err(not_yours());
            }
        }
        Ok(())
    }

    async fn replaces_its_own_site(&self, source: &Source, name: &TileName) -> Answer<()> {
        /// The part of a site's index that says whose it is.
        #[derive(Deserialize)]
        struct Index {
            manifest: Manifest,
        }
        #[derive(Deserialize)]
        struct Manifest {
            from: Option<PublishedFrom>,
        }
        let (sites, source, name) = (Arc::clone(&self.sites), source.clone(), name.clone());
        aside(move || {
            let mut is_new = true;
            for view in ["draft", "published"] {
                let there = sites.index(&Site { account: &source.account, view, name: &name }).map_err(broken)?;
                let Some(there) = there else { continue };
                if !is_from(serde_json::from_str::<Index>(&there)?.manifest.from.as_ref(), &source) {
                    return Err(not_yours());
                }
                is_new = false;
            }
            if is_new && sites.count(&source.account, "draft").map_err(broken)? >= site::SITES_MAX {
                return Err(Refusal::conflict("too_many_sites", TOO_MANY_SITES));
            }
            Ok(())
        })
        .await
    }

    /// How long a body may take to come in whole.
    fn time_for(&self, kind: Kind) -> Duration {
        match kind {
            Kind::Tile => self.kit.tuning.wait("publish-widget-body", A_MINUTE),
            Kind::Site => self.kit.tuning.wait("publish-site-body", 5 * A_MINUTE),
        }
    }

    /// Brings something to the workspace, whether its source waits for that or not. What is received is how it went.
    async fn brings(self: &Arc<Self>, mut going: Going, published: Published, is_there: bool) -> Answer<oneshot::Receiver<Result<Went, Why>>> {
        going.waits();
        self.notes(&published.source, published.did("waiting")).await?;
        let (says, went) = oneshot::channel();
        let (this, begins) = (Arc::clone(self), self.kit.work.going());
        self.kit.work.stay(async move {
            let end = this.gives(&mut going, &published, is_there, begins).await;
            let _goes_on = this.kit.work.going();
            let went = match this.keeps(&published, &end).await {
                Ok(data) => end.map(|commit| Went::Taken { commit, data }).map_err(|not| not.why),
                Err(error) => {
                    let account = format_args!("@{}", published.source.account);
                    this.kit.log.warn("publish.not-kept", &[("account", &account), ("kind", &published.kind.name()), ("name", &published.name), ("error", &error)]);
                    Err(Why::Failed)
                }
            };
            // Its name and its files are free again before anybody hears of it.
            drop((going, published));
            _ = says.send(went);
        });
        Ok(went)
    }

    /// Tells the workspace of it once that is there, and waits for what it says.
    async fn gives(&self, going: &mut Going, published: &Published, is_there: bool, begins: Working) -> End {
        let Published { source, kind, name, parcel } = published;
        if !is_there {
            drop(begins);
            let is_awake = tokio::select! {
                is_awake = self.workspaces.wake(&source.account, WokenFor::Publish) => is_awake,
                end = going.ended() => return end,
            };
            if !is_awake {
                return Err(Why::NotWoken.because("the workspace could not be woken"));
            }
        }
        let within = match kind {
            Kind::Tile => self.kit.tuning.wait("publish-widget", 2 * A_MINUTE),
            Kind::Site => self.kit.tuning.wait("publish-site", 10 * A_MINUTE),
        };
        let says = async {
            loop {
                let arrived = self.arrived.notified();
                let trigger = Trigger::new("publish").with("id", &going.id).with("kind", kind).with("name", name);
                let trigger = trigger.with("source", &source.name).with("version", &parcel.version).with("place", source.places);
                // It may come for it before this goes on.
                going.is_sent(&parcel.file);
                if self.workspaces.tell(&source.account, trigger) {
                    return going.ended().await;
                }
                // It went away just now, and is told when it is back.
                going.waits();
                tokio::select! {
                    () = arrived => {}
                    end = going.ended() => return end,
                }
            }
        };
        timeout(within, says).await.unwrap_or_else(|_| Err(Why::NoAnswer.because("the workspace did not say in time whether it took it")))
    }

    /// Does what follows from the end of a publish. What became of what the tile is to hold, if that was sent.
    async fn keeps(&self, published: &Published, end: &End) -> Answer<Option<&'static str>> {
        let Published { source, kind, name, parcel } = published;
        let mut did = published.did("taken");
        let mut data = None;
        match end {
            Ok(commit) => {
                did.commit = Some(commit.clone());
                if *kind == Kind::Tile {
                    let (source, name) = (source.clone(), name.clone());
                    let origin = Origin::Source { id: source.id.to_string(), name: source.name.to_string() };
                    self.kit.change_all(move |everyone| origins::note(everyone, &source.account, &name, &origin)).await?;
                }
                if let Some(file) = &parcel.data {
                    let kept = tokio::fs::read(file).await?;
                    let kept = Data::of(json::parse(std::str::from_utf8(&kept).map_err(Refusal::broken)?)?)?;
                    data = Some(match self.boards.write(&self.writer(source, name), &tile_of(source, name), Base::Any, kept).await {
                        Ok(_) => "stored",
                        Err(refusal) if refusal.code() == "storage_full" => {
                            did.message = Some("the data was not stored: the account's storage is full".to_owned());
                            "storage_full"
                        }
                        // Its source was ended meanwhile.
                        Err(_) => "not_stored",
                    });
                }
            }
            Err(not) => (did.outcome, did.message) = (not.why.code().to_owned(), Some(not.message.clone())),
        }
        self.notes(source, did).await?;
        Ok(data)
    }

    /// Takes what a tile of the source is to hold from now on.
    async fn store(&self, source: Source, name: TileName, sent: Sent) -> Answer<()> {
        if self.underway.has(&source.account, Kind::Tile, &name) {
            return Err(underway::pending());
        }
        let _place = self.room.take(&source.account, sent.at_most(Data::MOST))?;
        let of = source.clone();
        self.kit.change_all(move |everyone| counts::count(everyone, &of, Kind::Tile)).await?;
        let published = self.boards.board(&source.account, View::Published).await?;
        if !published.tiles.contains_key(&name) {
            return Err(Refusal::missing("not_published", "this source has not published a widget of this name yet: publish the widget first"));
        }
        if !has_from(&published, &name, &source) {
            return Err(Refusal::conflict("not_yours", "this widget was not published by this source; a source publishes the data of its own widgets only"));
        }
        let data = Data::read(sent.within(self.kit.tuning.wait("publish-data-body", A_MINUTE))).await.map_err(|refusal| match refusal.status() {
            StatusCode::PAYLOAD_TOO_LARGE => Refusal::new(refusal.status(), "data_too_large", "data may have at most 1 MB of JSON"),
            _ => refusal,
        })?;
        self.boards.write(&self.writer(&source, &name), &tile_of(&source, &name), Base::Any, data).await?;
        let did = Did { kind: "data".into(), name: name.to_string(), version: None, outcome: "stored".into(), commit: None, message: None };
        self.notes(&source, did).await
    }

    /// The source, as whoever changes what this tile holds: for as long as it works and the tile is its own.
    fn writer(&self, source: &Source, name: &TileName) -> Writer {
        let (boards, source, name) = (self.boards.clone(), source.clone(), name.clone());
        Writer::push(move |everyone| {
            if !source.holds(everyone)? {
                return Err(invalid_token());
            }
            let is_its_own = boards.here(&source.account, View::Published).is_none_or(|published| has_from(&published, &name, &source));
            if is_its_own { Ok(()) } else { Err(not_yours()) }
        })
    }

    /// Keeps what a source did last, which its person sees at once.
    async fn notes(&self, source: &Source, did: Did) -> Answer<()> {
        let (kit, source) = (Arc::clone(&self.kit), source.clone());
        let notes = self.kit.change_all(move |everyone| {
            did.keep(everyone, &source)?;
            changes(&kit, everyone, source.account);
            Ok(())
        });
        notes.await
    }
}

impl Published {
    fn did(&self, outcome: &str) -> Did {
        let version = Some(self.parcel.version.to_string());
        Did { kind: self.kind.name().to_owned(), name: self.name.to_string(), version, outcome: outcome.to_owned(), commit: None, message: None }
    }
}

/// Has the pages of the account hear of what is changed about its sources, once it is.
fn changes(kit: &Arc<Kit>, everyone: &Everyone<'_>, account: Arc<str>) {
    let kit = Arc::clone(kit);
    everyone.after(move || kit.live.tell(&Topic::Account(account), &Event::changed("sources")));
}

/// Whether the board has the tile as one that this source published.
fn has_from(board: &Board, name: &TileName, source: &Source) -> bool {
    board.tiles.get(name).is_some_and(|tile| is_from(tile.manifest.published.as_ref(), source))
}

fn is_from(from: Option<&PublishedFrom>, source: &Source) -> bool {
    from.is_some_and(|from| from.source == source.name)
}

fn tile_of(source: &Source, name: &TileName) -> TileId {
    TileId { owner: Arc::clone(&source.account), name: name.clone() }
}

fn broken(error: anyhow::Error) -> Refusal {
    Refusal::broken(io::Error::other(error))
}

/// One answer for every token that does not work, whatever is wrong with it.
fn invalid_token() -> Refusal {
    Refusal::unknown(
        "invalid_token",
        "the token does not work: send a source's token as Authorization: Bearer bs_…; a source that was ended, or whose last day is over, has none that works",
    )
}

fn not_yours() -> Refusal {
    Refusal::conflict("not_yours", "this name holds something this source did not publish; a source replaces only what it published itself")
}

fn asleep(wait: Wait) -> Refusal {
    let message = "the workspace of this account sleeps, and a publish wakes it at most once in 10 minutes; publish again later";
    Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", message).retry_after(wait)
}
