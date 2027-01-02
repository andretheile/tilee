//! Connectors: a small box of the person's own, at home, that runs the refresh scripts of the tiles whose `widget.json`
//! names it, and nothing else.
//!
//! Three decide what runs there: the tile's published `widget.json` names the connector, the workspace sent the tile's
//! files, and the person said yes to exactly these files. That is worked out whenever it is asked ([`stands`]), and the
//! connector is told to ask again whenever it may be otherwise.

mod files;
mod home;
mod routes;
mod runs;
mod stands;
mod store;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tilee_boards::{Attempt, Board, Boards, Rest, Stored, TileId, View};
use tilee_channels::Notice;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, By, Caller, Deleted, Kit, Refusal, Token, Who, secrets};
use tilee_rules::manifest::RunsAt;
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::triggers;
use tilee_storage::{Everyone, Time};
use tilee_workspaces::{Asked, Heard, How, Lines, Trigger};

use crate::notices::{Facts, List, Unallowed};
use crate::sealed::PublicKey;
use crate::secrets::Held;
use files::Folder;
use routes::ShownStand;
use runs::Yes;
use stands::{Stand, State};

pub(crate) use routes::{itself, routes};
pub(crate) use store::TOKEN;

/// A connector's token was used for the first time. Its person is told, as it may have been somebody else.
#[derive(Clone, Debug)]
pub struct NewConnector {
    pub account: Arc<str>,
    pub name: Arc<str>,
}

pub(crate) struct Connectors {
    kit: Arc<Kit>,
    boards: Boards,
    lines: Lines,
    here: Here,
    /// New tokens of an account, a day.
    made: Rate<String>,
}

/// The connector of a tile, and where the tile stands there.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileRunInfo")]
pub(crate) struct Placed {
    /// The name that the tile gives.
    connector: String,
    /// `None` when the account has none of that name.
    connector_id: Option<String>,
    online: bool,
    #[serde(flatten)]
    stand: ShownStand,
}

/// What is known of the connectors that are there, by their ids.
#[derive(Clone, Default)]
struct Here(Arc<Mutex<HashMap<String, Now>>>);

#[derive(Clone, Default)]
struct Now {
    /// Since when it is there; `None` while it said its key and is not connected yet.
    since: Option<Time>,
    /// The key for what its person types for it. It makes a new one whenever it starts.
    key: Option<PublicKey>,
}

const TOKENS_A_DAY: usize = 10;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

impl Connectors {
    pub fn new(kit: &Arc<Kit>, boards: &Boards) -> Arc<Self> {
        let here = Here::default();
        let hears = {
            let (here, live) = (here.clone(), kit.live.clone());
            move |everyone: &Everyone<'_>, &Heard { id, account, how }: &Heard<'_>| {
                store::saw(everyone, id)?;
                let (here, live, id, topic, now) = (here.clone(), live.clone(), id.to_owned(), Topic::Account(account.into()), everyone.now());
                everyone.after(move || {
                    match how {
                        How::Still => return,
                        How::Came | How::Again => here.all().entry(id).or_default().since = Some(now),
                        How::Left => _ = here.all().remove(&id),
                    }
                    if how != How::Again {
                        live.tell(&topic, &Event::changed("connectors"));
                    }
                });
                Ok(())
            }
        };
        let lines = Lines::new(kit, "connectors-seen", hears);
        let this = Arc::new(Self { kit: Arc::clone(kit), boards: boards.clone(), lines, here, made: Rate::new(TOKENS_A_DAY, DAY) });
        let counts = Arc::downgrade(&this);
        boards.space().counts(move |account| {
            let counts = counts.clone();
            Box::pin(async move {
                match counts.upgrade() {
                    Some(this) => this.on_disk(&account, Folder::size).await,
                    None => Ok(0),
                }
            })
        });
        let hears = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            // What runs where is the published board's to say.
            if let Some(this) = hears.upgrade().filter(|_| stored.view == View::Published && places(&stored.before) != places(&stored.now)) {
                this.placed_anew(&stored.account);
            }
        });
        let forgets = Arc::downgrade(&this);
        kit.on(move |Deleted { account }: &Deleted| {
            if let Some(this) = forgets.upgrade() {
                this.made.forget(&account.to_string());
            }
        });
        this
    }

    /// Who comes with this token.
    pub async fn bearer(&self, token: Token) -> Answer<Caller> {
        let hash: Arc<str> = secrets::hash(&token.secret).into();
        let of = Arc::clone(&hash);
        let found = self.kit.look_at_all(move |everyone| Ok(store::bearer(everyone, &of)?)).await?;
        let store::Bearer { account, id, name, is_new } = found
            .ok_or_else(|| Refusal::unknown("invalid_token", "the connector token is not valid (it may have been replaced, ended by a new password, or its connector removed)"))?;
        let (account, name): (Arc<str>, Arc<str>) = (account.into(), name.into());
        // On a route that is none of a connector's it is refused, and that was no use of it.
        if is_new && token.route.has(Who::CONNECTOR) {
            let (kit, hash, news) = (Arc::clone(&self.kit), Arc::clone(&hash), NewConnector { account: Arc::clone(&account), name: Arc::clone(&name) });
            let note = self.kit.change_all(move |everyone| {
                if store::note_first_use(everyone, &hash)? {
                    everyone.after(move || kit.tell(&news));
                }
                Ok(())
            });
            note.await?;
        }
        let by = By::Connector { id: id.into(), name, token: Arc::clone(&hash) };
        Ok(Caller::new(account, by, move |everyone| Ok(store::bearer(everyone, &hash)?.is_some())))
    }

    /// Where the account's published tiles stand that name a connector.
    pub async fn stands(&self, account: &str) -> Answer<BTreeMap<TileName, Stand>> {
        let published = self.boards.board(account, View::Published).await?;
        let account = account.to_owned();
        self.kit.look_at_all(move |everyone| Ok(stands::all(everyone, &account, &published)?)).await
    }

    /// The tiles that run at a connector now, each with the yes to its files.
    pub async fn runs(&self, account: &str, id: &str) -> Answer<BTreeMap<TileName, Yes>> {
        Ok(self.stands(account).await?.into_iter().filter_map(|(tile, stand)| Some((tile, stand.runs(id)?.clone()))).collect())
    }

    /// Has the script of a tile run at its connector, or says why it runs nowhere.
    pub fn refresh(&self, tile: &TileName, Stand { state, connector, id, why, .. }: &Stand) -> Answer<Asked> {
        let refused = |code, message| Err(Refusal::conflict(code, message));
        match state {
            State::NoConnector => refused(
                "connector_missing",
                format!("\"{tile}\" runs at the connector \"{connector}\", which this account does not have: the user makes it in Settings, Connectors"),
            ),
            State::Refused => {
                let why = why.as_ref().map_or("bin/board check says why", |why| &why.text);
                refused("connector_refused", format!("\"{tile}\" cannot run at the connector \"{connector}\": {why}"))
            }
            State::NoFiles | State::Waits | State::Changed => refused(
                "connector_waits",
                format!("\"{tile}\" runs at the connector \"{connector}\", and nothing of it runs there until the user says yes to its current files on the board"),
            ),
            State::Approved => {
                let trigger = Trigger::new(triggers::Refresh { widget: tile.clone(), sent: None }).for_pages(json!({ "widget": tile, "connector": id }));
                let asked = id.as_ref().and_then(|id| self.lines.ask(id, trigger));
                asked.ok_or_else(|| {
                    Refusal::conflict("connector_offline", format!("\"{tile}\" runs at the connector \"{connector}\", which is not connected; it runs nowhere else"))
                })
            }
        }
    }

    /// Where each tile stands that names a connector, as its owner's board shows it. What is wrong is added to `problems`.
    pub async fn shown(&self, account: &str, problems: &mut Problems) -> Answer<BTreeMap<TileName, Placed>> {
        let published = self.boards.board(account, View::Published).await?;
        let placed = self.stands(account).await?.into_iter().map(|(tile, stand)| {
            let online = stand.id.as_deref().is_some_and(|id| self.lines.is_open(id));
            stand.says(&tile, published.tiles.get(&tile).and_then(|tile| tile.manifest.runs_at.as_ref()), online, problems);
            let shown = (&stand).into();
            (tile, Placed { connector: stand.connector, connector_id: stand.id, online, stand: shown })
        });
        Ok(placed.collect())
    }

    /// The tiles that wait for a yes to run at a connector, for the list behind the bell.
    pub async fn lists(&self, account: &str, list: &mut List) -> Answer<()> {
        let stands = self.stands(account).await?;
        let waiting = stands.iter().filter_map(|(tile, Stand { state, connector, .. })| {
            let (key, state) = match state {
                State::Waits => ("waits", Unallowed::Waits),
                State::Changed => ("changed", Unallowed::Changed),
                State::NoConnector | State::Refused | State::NoFiles | State::Approved => return None,
            };
            Some(Notice::waiting(format!("tile-run:{tile}:{key}"), &Facts::TileRun { tile: list.tile(tile), connector, state }))
        });
        let waiting: Vec<_> = waiting.collect();
        list.add(waiting);
        Ok(())
    }

    /// The connector is told to ask again what it runs, if it is there. Nothing waits for its answer.
    fn tell_tiles(&self, id: &str) {
        self.lines.ask(id, Trigger::new(triggers::Tiles {}));
    }

    /// The published board has other tiles now that name a connector: each connector asks which are its own.
    fn placed_anew(self: Arc<Self>, account: &Arc<str>) {
        self.tell_pages(account, false);
        let (work, account) = (self.kit.work.clone(), Arc::clone(account));
        work.begin(async move {
            match self.kit.look_at_all(move |everyone| Ok(store::all(everyone, &account)?)).await {
                Ok(connectors) => connectors.iter().for_each(|connector| self.tell_tiles(&connector.id)),
                Err(error) => self.kit.log.warn("connectors.not-told", &[("error", &error)]),
            }
        });
    }

    /// The account's pages ask again for its connectors, for what waits for its person, and with `board` for its board.
    fn tell_pages(&self, account: &Arc<str>, board: bool) {
        for what in ["connectors", "notices"].into_iter().chain(board.then_some("board")) {
            self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed(what));
        }
    }

    /// Tells the pages once this change is kept.
    fn changed(self: &Arc<Self>, everyone: &Everyone<'_>, account: &str, board: bool) {
        let (this, account) = (Arc::clone(self), account.into());
        everyone.after(move || this.tell_pages(&account, board));
    }

    /// Removes the files of the account's tiles that nothing names any more.
    fn sweep(self: &Arc<Self>, account: &str) {
        let (this, account) = (Arc::clone(self), account.to_owned());
        self.kit.work.begin(async move {
            let of = account.clone();
            let swept = async {
                let named = this.kit.look_at_all(move |everyone| Ok(runs::named(everyone, &of)?)).await?;
                this.on_disk(&account, move |folder| folder.sweep(&named)).await
            };
            if let Err(error) = swept.await {
                this.kit.log.warn("connectors.not-swept", &[("error", &error)]);
            }
        });
    }

    /// Does something with the files that wait, beside the async runtime, as it takes its time.
    async fn on_disk<T: Send + 'static>(&self, account: &str, work: impl FnOnce(&Folder) -> std::io::Result<T> + Send + 'static) -> Answer<T> {
        let folder = Folder::of(&self.kit.settings.data_dir, account)?;
        let done = tokio::task::spawn_blocking(move || work(&folder)).await;
        Ok(done.map_err(|_| Refusal::impossible("the work with a tile's files broke off"))??)
    }
}

/// Where the tiles of a board run that name a connector.
fn places(board: &Board) -> Vec<(&TileName, &RunsAt)> {
    board.tiles.iter().filter_map(|(name, tile)| Some((name, tile.manifest.runs_at.as_ref()?))).collect()
}

/// The account's connectors by their names, each with the secrets it says it has.
pub(crate) fn held(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<(String, Vec<Held>)>> {
    store::all(everyone, account)?.into_iter().map(|connector| Ok((connector.name, store::held(everyone, &connector.id)?))).collect()
}

/// A connector reads and writes the tiles alone that it runs with its person's yes to their present files.
pub(crate) fn may(attempt: &Attempt, everyone: &Everyone<'_>) -> Answer<Rest> {
    let By::Connector { id, .. } = &attempt.caller.by else { return Ok(None) };
    let TileId { owner, name } = &attempt.tile;
    if stands::all(everyone, owner, &attempt.published)?.get(name).and_then(|stand| stand.runs(id)).is_none() {
        return Err(Refusal::forbidden("not_this_connector", format!("the connector does not run \"{name}\" with the user's yes to its current files")));
    }
    Ok(None)
}

impl Here {
    /// `None` when it is not connected.
    fn get(&self, id: &str) -> Option<Now> {
        self.all().get(id).filter(|now| now.since.is_some()).cloned()
    }

    /// Whether it is another key than before.
    fn keep_key(&self, id: &str, key: &PublicKey) -> bool {
        self.all().entry(id.to_owned()).or_default().key.replace(key.clone()).is_none_or(|before| before != *key)
    }

    fn all(&self) -> MutexGuard<'_, HashMap<String, Now>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
