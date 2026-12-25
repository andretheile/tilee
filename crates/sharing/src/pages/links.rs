//! `/api/public`: the one tile behind a public link, for whoever has the link. It says whose tile it is by their name alone,
//! and never who changed it.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Address, Held, TileId, View};
use tilee_kit::clients::Client;
use tilee_kit::live::{Stream, Topic};
use tilee_kit::typed;
use tilee_kit::{Answer, Refusal, Routes, Who, secrets};
use tilee_rules::manifest::Manifest;
use tilee_rules::theme::{ForPage, Theme};
use tilee_storage::Visitor;

use super::Document;
use crate::Sharing;
use crate::others::Look;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new().at("/api/public/{token}", Who::STRANGERS, typed::get(behind).with_state(this())).at(
        "/api/public/{token}/events",
        Who::STRANGERS,
        axum::routing::get(events).with_state(this()),
    )
}

/// What a link shows.
struct Behind {
    owner: String,
    manifest: Manifest,
    look: Look,
    theme: Theme,
}

fn gone() -> Refusal {
    Refusal::missing("not_found", "this link does not work: it may have been revoked")
}

impl Sharing {
    /// What the link with this hash shows now; `None` when it was withdrawn, or what it showed is not there any more.
    async fn behind(self: &Arc<Self>, hash: &str) -> Answer<Option<Behind>> {
        let asked = hash.to_owned();
        let Some(link) = self.kit.look_at_all(move |everyone| Ok(everyone.link(&asked)?)).await? else { return Ok(None) };
        let board = self.published(&link.owner).await?;
        let this = Arc::clone(self);
        let shown = self.kit.look_at_all(move |everyone| {
            // It may have been withdrawn meanwhile.
            let (Some(link), Ok(name)) = (everyone.link(&link.hash)?, link.tile.try_into()) else { return Ok(None) };
            let board = this.boards.here(&link.owner, View::Published).unwrap_or(board);
            let visitor = Visitor::Link { hash: link.hash };
            let (Some(owner), Some(seen)) = (everyone.account(&link.owner)?, board.seen(everyone, &visitor, &link.owner, &name)?) else { return Ok(None) };
            let manifest = seen.tile().manifest.for_others();
            let look = Look::of(TileId { owner: link.owner.into(), name }, seen.tile().revision.clone(), &manifest);
            Ok(Some(Behind { owner: owner.name, manifest, look, theme: board.theme.without_background() }))
        });
        let Some(mut shown) = shown.await? else { return Ok(None) };
        self.complete(&mut [&mut shown.look]).await?;
        Ok(Some(shown))
    }

    /// For the document in which a public link is opened. It is the same whether there is such a link or not.
    pub async fn link_document(self: &Arc<Self>, token: &str) -> Answer<Document> {
        let embed = self.behind(&secrets::hash(token)).await?.and_then(|shown| shown.manifest.embed);
        Ok(Document { frames: embed.iter().map(|embed| embed.host()).collect(), is_findable: false })
    }
}

/// The same as its page gets it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "BehindLink")]
struct Linked {
    app_name: String,
    owner: Owner,
    manifest: Manifest,
    revision: String,
    url: String,
    theme: ForPage<'static>,
    #[serde(flatten)]
    held: Held,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Owner {
    name: String,
}

async fn behind(State(this): State<Arc<Sharing>>, Path(token): Path<String>) -> Answer<Json<Linked>> {
    let link = secrets::hash(&token);
    let Behind { owner, manifest, look, theme } = this.behind(&link).await?.ok_or_else(gone)?;
    let held = this.boards.contents(&look.tile, false).await?;
    let url = this.shows(&manifest, &look, Address::Linked { link });
    let (app_name, theme) = (this.kit.settings.name.clone(), theme.for_visitors());
    Ok(Json(Linked { app_name, owner: Owner { name: owner }, manifest, revision: look.revision, url, theme, held }))
}

/// It ends when the link does.
async fn events(State(this): State<Arc<Sharing>>, client: Client, Path(token): Path<String>) -> Answer<Stream> {
    let hash = secrets::hash(&token);
    let topic = Topic::Link(hash.as_str().into());
    let stream = this.visits.open(&this.kit.live, &topic, client, "pages for this link")?.hearing(topic);
    this.behind(&hash).await?.ok_or_else(gone)?;
    Ok((this.greets)(stream))
}
