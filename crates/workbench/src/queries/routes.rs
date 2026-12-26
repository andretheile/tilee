//! Where the questions of tiles come from, and what is in the database, for its owner.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::routing::post;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::{Seen, TileId, View};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who, secrets, typed};
use tilee_rules::manifest;
use tilee_rules::names::TileName;
use tilee_storage::{Time, Visitor};

use super::answer::{Contents, Table};
use super::{Asker, Failure, Given, Queries, Question, Without, parameters};
use crate::usage::Usage;

/// What the values of a query may be in a request, together and in number.
const BODY: usize = 16 * 1024;
const VALUES: usize = 64;

type This = State<Arc<Queries>>;

pub(crate) fn routes(this: &Arc<Queries>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/queries/{tile}/{query}", Who::PERSON | Who::WORKSPACE, post(owners).with_state(state()))
        .at("/api/shared/{owner}/{tile}/queries/{query}", Who::PERSON, post(shared).with_state(state()))
        .at("/api/pages/{owner}/queries/{tile}/{query}", Who::STRANGERS, post(on_a_page).with_state(state()))
        .at("/api/public/{token}/queries/{query}", Who::STRANGERS, post(by_a_link).with_state(state()))
        .at("/api/db", Who::PERSON, typed::get(database).with_state(state()))
}

#[derive(Deserialize)]
struct Viewed {
    view: Option<String>,
}

async fn owners(State(this): This, caller: Caller, Path((tile, query)): Path<(String, String)>, Query(Viewed { view }): Query<Viewed>, sent: Sent) -> Answer<Given> {
    let view = view.map_or(Some(View::Draft), |view| View::named(&view)).ok_or_else(|| Refusal::invalid("invalid_view", "view is \"draft\" or \"published\""))?;
    let tile = TileId { owner: Arc::clone(&caller.account), name: crate::tile_name(&tile)? };
    this.answers(Right::Own { caller, view }, tile, query, sent).await
}

async fn shared(State(this): This, caller: Caller, Path((owner, tile, query)): Path<(String, String, String)>, sent: Sent) -> Answer<Given> {
    let right = Right::Shared { caller };
    let tile = this.tile_of(&owner, &tile).await?.ok_or_else(|| right.gone())?;
    this.answers(right, tile, query, sent).await
}

#[derive(Deserialize)]
struct Looks {
    #[serde(rename = "as")]
    looks_as: Option<String>,
}

async fn on_a_page(
    State(this): This,
    caller: Option<Caller>,
    Path((owner, tile, query)): Path<(String, String, String)>,
    Query(Looks { looks_as }): Query<Looks>,
    sent: Sent,
) -> Answer<Given> {
    // Whoever is here with a token is nobody that the page knows.
    let signed_in = caller.filter(|caller| caller.person().is_some()).map(|caller| caller.account);
    let right = Right::OnPage { signed_in, looks_as };
    let tile = this.tile_of(&owner, &tile).await?.ok_or_else(|| right.gone())?;
    this.answers(right, tile, query, sent).await
}

async fn by_a_link(State(this): This, Path((token, query)): Path<(String, String)>, sent: Sent) -> Answer<Given> {
    let right = Right::ByLink { hash: secrets::hash(&token) };
    let hash = secrets::hash(&token);
    let link = this.kit.look_at_all(move |everyone| Ok(everyone.link(&hash)?)).await?;
    let tile = link.and_then(|link| Some(TileId { owner: link.owner.into(), name: TileName::try_from(&*link.tile).ok()? }));
    this.answers(right, tile.ok_or_else(gone_link)?, query, sent).await
}

/// By what somebody sees the tile that asks. It is looked at before the question, and again when the answer is there: a
/// share that ended meanwhile gives nothing any more.
enum Right {
    /// It is on their own board.
    Own {
        caller: Caller,
        view: View,
    },
    Shared {
        caller: Caller,
    },
    OnPage {
        signed_in: Option<Arc<str>>,
        looks_as: Option<String>,
    },
    /// The SHA-256 of a public link's token.
    ByLink {
        hash: String,
    },
}

fn gone_link() -> Refusal {
    Refusal::missing("not_found", "this link does not work: it may have been revoked")
}

impl Right {
    /// What somebody hears who does not have it, whatever the reason.
    fn gone(&self) -> Refusal {
        match self {
            Self::Own { .. } | Self::Shared { .. } => Refusal::missing("not_found", "this widget is not shared with you"),
            Self::OnPage { .. } => Refusal::missing("not_found", "there is no page here"),
            Self::ByLink { .. } => gone_link(),
        }
    }

    fn asker(&self) -> Asker {
        match self {
            Self::Own { .. } => Asker::Owner,
            Self::Shared { .. } => Asker::Shared,
            // A page is for strangers, whoever looks at it.
            Self::OnPage { .. } | Self::ByLink { .. } => Asker::Stranger,
        }
    }

    fn view(&self) -> View {
        if let Self::Own { view, .. } = self { *view } else { View::Published }
    }

    /// What a visitor sees of the tile now.
    async fn seen(&self, queries: &Queries, tile: &TileId) -> Answer<Seen> {
        let visitor = match self {
            Self::Own { caller, .. } | Self::Shared { caller } => Some(Visitor::User { id: caller.account.to_string() }),
            Self::ByLink { hash } => Some(Visitor::Link { hash: hash.clone() }),
            Self::OnPage { signed_in, looks_as } => {
                let (owner, signed_in, looks_as) = (Arc::clone(&tile.owner), signed_in.clone(), looks_as.clone());
                queries.kit.look_at_all(move |everyone| Ok(everyone.visitor_of_page(&owner, signed_in.as_deref(), looks_as.as_deref())?)).await?
            }
        };
        let seen = match visitor {
            Some(visitor) => queries.boards.seen(visitor, tile).await?,
            None => None,
        };
        seen.ok_or_else(|| self.gone())
    }

    /// The query of this name, as the tile has it that they see.
    async fn finds(&self, queries: &Queries, tile: &TileId, name: &str) -> Answer<manifest::Query> {
        let query = match self {
            Self::Own { view, .. } => {
                let board = queries.boards.board(&tile.owner, *view).await?;
                board.tiles.get(&tile.name).and_then(|tile| tile.manifest.queries.get(name)).cloned()
            }
            _ => self.seen(queries, tile).await?.tile().manifest.queries.get(name).cloned(),
        };
        query.ok_or_else(|| Refusal::missing("unknown_query", format!("this widget has no query \"{name:.40}\" in its widget.json")))
    }

    async fn still(&self, queries: &Queries, tile: &TileId) -> Answer<()> {
        if let Self::Own { caller, .. } | Self::Shared { caller } = self {
            let caller = caller.clone();
            queries.kit.look_at_all(move |everyone| caller.still(everyone)).await?;
        }
        if !matches!(self, Self::Own { .. }) {
            self.seen(queries, tile).await?;
        }
        Ok(())
    }
}

/// The values for the parameters of a query. Nothing sent is none.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Values {
    #[serde(default)]
    params: Vec<Value>,
}

impl Queries {
    async fn tile_of(&self, handle: &str, tile: &str) -> Answer<Option<TileId>> {
        let Ok(name) = TileName::try_from(tile) else { return Ok(None) };
        let handle = handle.to_owned();
        let owner = self.kit.look_at_all(move |everyone| Ok(everyone.called(&handle)?)).await?;
        Ok(owner.map(|owner| TileId { owner: owner.id.into(), name }))
    }

    /// Has a tile's question answered for whoever sees it by this right.
    async fn answers(self: &Arc<Self>, right: Right, tile: TileId, name: String, sent: Sent) -> Answer<Given> {
        let manifest::Query { sql, parameters: kinds } = right.finds(self, &tile, &name).await?;
        let Values { params: values } = sent.refused_as("invalid_params").json_if_any(BODY).await?;
        if values.len() > VALUES {
            return Err(Refusal::invalid("invalid_params", "too many params"));
        }
        parameters::check(&kinds, &values).map_err(|wrong| Refusal::invalid("invalid_params", wrong))?;
        let asker = right.asker();
        if let Err(without) = self.is_there(&tile.owner).await? {
            return Err(without.refusal(asker));
        }
        let outcome = self.ask(Question { tile: tile.clone(), query: name.clone(), sql, values, asker }).await;
        right.still(self, &tile).await?;
        let failed = format!("Query “{name}” failed");
        match outcome {
            Ok(given) => {
                if given.stale == Some(false) {
                    self.boards.works_again(&tile, right.view(), &failed);
                }
                Ok(given)
            }
            Err(failure) => {
                // Where its author finds it: `bin/board check` shows what fails in the draft. What fails for others is in what
                // is published, and there is no place that shows that.
                if let (Asker::Owner, Failure::Database(super::Failed::SqlError { message })) = (asker, &failure) {
                    self.boards.fails(&tile, right.view(), &format!("{failed}: {message}"), "").await?;
                }
                Err(if asker == Asker::Owner { failure.for_owner() } else { failure.for_visitor() })
            }
        }
    }
}

impl Without {
    fn refusal(self, asker: Asker) -> Refusal {
        let message = match self {
            // How the owner's workspace is set up is the owner's business.
            _ if asker != Asker::Owner => "this widget's workspace has no database for widgets",
            Self::Workspace => "this board is kept on the hub and has no workspace, so it has no database",
            Self::Protection => "this workspace has no database for widgets: it does not run with separate users yet",
            Self::Runner => "this workspace has no database for widgets yet: its runner needs an update",
        };
        Refusal::conflict("no_database", message)
    }
}

/// What is in the database, and how much room it takes.
#[derive(Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Database {
    available: bool,
    /// Whether there is one yet; left out where nobody knows.
    #[serde(skip_serializing_if = "Option::is_none")]
    present: Option<bool>,
    /// Why nothing of it is shown.
    reason: Option<Reason>,
    tables: Option<Vec<Table>>,
    bytes: Option<i64>,
    usage: Option<Usage>,
    as_of: Option<Time>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "NoDatabase")]
enum Reason {
    WorkspaceOffline,
    Unavailable,
    #[serde(untagged)]
    Without(Without),
}

async fn database(State(this): This, caller: Caller) -> Answer<Json<Database>> {
    let account = &caller.account;
    let usage = this.kit.look(account, |own| Ok(own.get::<Usage>("")?)).await?;
    let shown = Database { usage, ..Database::default() };
    if let Err(without) = this.is_there(account).await? {
        let present = (without == Without::Workspace).then_some(false);
        return Ok(Json(Database { present, reason: Some(Reason::Without(without)), ..shown }));
    }
    let shown = Database { available: true, ..shown };
    this.limits.looks.take(Arc::clone(account), this.kit.clock.now()).map_err(|wait| Refusal::too_many(wait, "try again in a minute"))?;
    let failed = match this.contents(account).await {
        Ok(Contents { tables, bytes, present }) => {
            return Ok(Json(Database { present: Some(present), tables: Some(tables), bytes: present.then_some(bytes), as_of: Some(this.kit.clock.now()), ..shown }));
        }
        Err(failure @ (Failure::Busy | Failure::TooOften)) => return Err(failure.for_owner()),
        Err(Failure::Offline) => Reason::WorkspaceOffline,
        Err(_) => Reason::Unavailable,
    };
    Ok(Json(Database { reason: Some(failed), ..shown }))
}
