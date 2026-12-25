//! Sites: folders of files that a workspace publishes and that are served as they came.
//!
//! A workspace sends each of its sites whole, one for the draft and one for what is published. Whoever has a site on their
//! board sees it there. Everybody sees it while it is on its owner's page: at an address with the owner's handle, and under a host
//! of its own if an operator gave it one. How it looks is its own affair; what it may do, [`serving`] says.

mod address;
mod hosts;
mod kept;
mod serving;
mod shown;
mod upload;

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use serde_json::{Value, json};
use tilee_boards::{Board, Boards, TileId, View};
use tilee_kit::clients::Client;
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Deleted, Kit, Refusal, Routes, Sent, Who};
use tilee_rules::names::TileName;

use crate::others::{ShownAnew, ToOthers, revision_with};
use hosts::Hosts;
use kept::{Kept, Which};
use upload::Upload;

pub use hosts::commands;
pub(crate) use serving::barred;

/// A workspace sends the sites of an account so often, all together. To take one away counts for nothing.
const AN_HOUR: usize = 30;
const HOUR: Duration = Duration::from_secs(60 * 60);
/// So many files a client asks for in a minute, which are the pages of a site with all they load many times over.
const A_MINUTE: usize = 1200;

pub(crate) struct Sites {
    kit: Arc<Kit>,
    boards: Boards,
    kept: Kept,
    hosts: Hosts,
    sent: Rate<Arc<str>>,
    own: Rate<Client>,
    strangers: Rate<Client>,
}

impl Sites {
    pub fn new(kit: &Arc<Kit>, boards: &Boards) -> Arc<Self> {
        let kept = Kept::new(kit);
        boards.adds(kept.clone());
        let counted = kept.clone();
        boards.space().counts(move |account| {
            let kept = counted.clone();
            Box::pin(async move { Ok(kept.of(&account).await?.iter().flat_map(|(_, sites)| sites.values()).map(|index| index.bytes).sum()) })
        });
        let (data, log) = (kit.settings.data_dir.clone(), kit.log.clone());
        kit.on(move |Deleted { account }| {
            if let Err(error) = Hosts::forget(&data, account) {
                log.warn("sites.hosts-left", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
        let of_a_client = || Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting();
        Arc::new(Self {
            kit: Arc::clone(kit),
            boards: boards.clone(),
            kept,
            hosts: Hosts::new(&kit.settings.data_dir),
            sent: Rate::new(AN_HOUR, HOUR).forgetting(),
            own: of_a_client(),
            strangers: of_a_client(),
        })
    }

    /// Where a workspace sends its sites.
    pub fn routes(self: &Arc<Self>) -> Routes {
        Routes::new().at("/api/workspace/sites", Who::WORKSPACE, get(all).with_state(Arc::clone(self))).at(
            "/api/workspace/sites/{view}/{name}",
            Who::WORKSPACE,
            put(take).delete(remove).with_state(Arc::clone(self)),
        )
    }

    /// What others see of a tile that shows this site of an account, whose published board this is.
    pub async fn to_others(&self, owner: &Arc<str>, published: &Arc<Board>, site: &TileName, revision: &str) -> Answer<ToOthers> {
        let public = self.kept.public(owner, Arc::clone(published), site).await?;
        let version = public.as_ref().map_or("-", |public| &public.index.version);
        Ok(ToOthers { revision: revision_with(revision, version), site: public.as_ref().map(|public| public.address.clone()) })
    }

    /// Has everybody who sees a site learn that it is another one, or gone.
    fn told(self: &Arc<Self>, which: &Which) -> impl FnOnce() + Send + 'static {
        let (sites, Which { account, view, name }) = (Arc::clone(self), which.clone());
        move || {
            sites.kit.live.tell(&Topic::Account(Arc::clone(&account)), &Event::new("board", &json!({ "view": view })));
            if view == View::Draft {
                return;
            }
            let work = sites.kit.work.clone();
            work.begin(async move {
                let published = match sites.boards.board(&account, view).await {
                    Ok(published) => published,
                    Err(error) => return sites.kit.log.warn("sites.not-told", &[("error", &error)]),
                };
                for (tile, _) in published.tiles.iter().filter(|(_, about)| about.manifest.site.as_ref() == Some(&name)) {
                    sites.kit.tell(&ShownAnew(TileId { owner: Arc::clone(&account), name: tile.clone() }));
                }
            });
        }
    }

    pub fn hosts(&self) -> &Hosts {
        &self.hosts
    }
}

/// The hash of each site that is here, by which a workspace knows what it need not send again.
async fn all(State(sites): State<Arc<Sites>>, caller: Caller) -> Answer<Json<Value>> {
    let mut all = json!({});
    for (view, sites) in sites.kept.of(&caller.account).await? {
        all[view.name()] = sites.into_iter().map(|(name, index)| (name, Value::from(index.hash))).collect();
    }
    Ok(Json(all))
}

async fn take(State(sites): State<Arc<Sites>>, caller: Caller, Path((view, name)): Path<(String, String)>, sent: Sent) -> Answer<Json<Value>> {
    let which = which(&caller, &view, name)?;
    // Before any of it is read.
    sites.sent.take(Arc::clone(&caller.account), sites.kit.clock.now()).map_err(too_often)?;
    let space = sites.boards.space();
    let (kept, of) = (sites.kept.clone(), which.clone());
    let writes = space.take_in(&caller.account, sent, upload::MOST, move |body| kept.write(&of, &Upload::read(&body)?));
    let new = writes.await.map_err(|refusal| if refusal.code() == "payload_too_large" { too_large() } else { refusal })?;
    let (version, bytes) = (new.index().version.clone(), new.index().bytes);
    let replaced = sites.kept.find(&which).await?.map_or(0, |index| index.bytes);
    space.fits(&caller.account, replaced, bytes).await?;
    sites.kept.put(&caller, &which, new, sites.told(&which)).await?;
    Ok(Json(json!({ "ok": true, "version": version })))
}

async fn remove(State(sites): State<Arc<Sites>>, caller: Caller, Path((view, name)): Path<(String, String)>) -> Answer<Json<Value>> {
    let which = which(&caller, &view, name)?;
    sites.kept.remove(&caller, &which, sites.told(&which)).await?;
    Ok(Json(json!({ "ok": true })))
}

fn which(caller: &Caller, view: &str, name: String) -> Answer<Which> {
    let view = View::named(view).ok_or_else(|| Refusal::missing("unknown_view", "the view is \"draft\" or \"published\""))?;
    let name = TileName::try_from(name).map_err(|_| Refusal::invalid("invalid_site_name", "a site name is lowercase letters, digits and hyphens, at most 40 characters"))?;
    Ok(Which { account: Arc::clone(&caller.account), view, name })
}

fn too_often(wait: Wait) -> Refusal {
    let minutes = wait.0.as_secs_f64() / 60.0;
    let says = format!("an account's sites are taken at most {AN_HOUR} times an hour; try again in {} minutes", minutes.ceil().max(1.0));
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_uploads", says).retry_after(wait)
}

fn too_large() -> Refusal {
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "site_too_large", "a site has at most 16 MB")
}
