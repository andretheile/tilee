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

use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, By, Caller, Deleted, Kit, Refusal, Token, Who, secrets};
use tilee_rules::names::TileName;
use tilee_storage::{Everyone, Time};
use tilee_workspaces::{Heard, How, Lines, Trigger};

use crate::others::{Others, View};
use crate::sealed::PublicKey;
use crate::secrets::Held;
use files::Folder;
use stands::Stand;

pub(crate) use routes::routes;
pub(crate) use store::TOKEN;

/// A connector's token was used for the first time. Its person is told, as it may have been somebody else.
#[derive(Clone, Debug)]
pub struct NewConnector {
    pub account: Arc<str>,
    pub name: Arc<str>,
}

pub(crate) struct Connectors {
    kit: Arc<Kit>,
    others: Arc<dyn Others>,
    lines: Lines,
    here: Here,
    /// New tokens of an account, a day.
    made: Rate<String>,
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
    pub fn new(kit: &Arc<Kit>, others: &Arc<dyn Others>) -> Arc<Self> {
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
        let this = Arc::new(Self { kit: Arc::clone(kit), others: Arc::clone(others), lines, here, made: Rate::new(TOKENS_A_DAY, DAY) });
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
    async fn stands(&self, account: &str) -> Answer<BTreeMap<TileName, Stand>> {
        let tiles = self.others.tiles(account, View::Published).await?;
        let account = account.to_owned();
        self.kit.look_at_all(move |everyone| Ok(stands::all(everyone, &account, &tiles)?)).await
    }

    /// The connector is told to ask again what it runs, if it is there. Nothing waits for its answer.
    fn tell_tiles(&self, id: &str) {
        self.lines.ask(id, Trigger::new("tiles"));
    }

    /// Once this change is kept: the account's pages ask again for its connectors, for what waits for its person, and with
    /// `board` for its board.
    fn changed(&self, everyone: &Everyone<'_>, account: &str, board: bool) {
        let (live, topic) = (self.kit.live.clone(), Topic::Account(account.into()));
        everyone.after(move || {
            for what in ["connectors", "notices"].into_iter().chain(board.then_some("board")) {
                live.tell(&topic, &Event::changed(what));
            }
        });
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
                this.kit.log.warn("tile-runs-not-swept", &[("error", &error)]);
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

/// The account's connectors by their names, each with the secrets it says it has.
pub(crate) fn held(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<(String, Vec<Held>)>> {
    store::all(everyone, account)?.into_iter().map(|connector| Ok((connector.name, store::held(everyone, &connector.id)?))).collect()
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
