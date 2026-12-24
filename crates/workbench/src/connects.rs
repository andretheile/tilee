//! Connecting a service: the `connect` script of a tile, which its person starts on the page and nobody else ever does. It
//! leads them there ([`Guided`]), and stores what it gets as secrets of their workspace.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Boards, View};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Who};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::{say, text};
use tilee_workspaces::{Why, Workspaces};
use url::Url;

use crate::guided::{Guide, Guided, Line, Stopped, Triggers};
use crate::secrets::Secrets;

struct Connect;

#[derive(Clone, Serialize, Deserialize)]
struct Link {
    url: String,
    #[serde(default, deserialize_with = "Line::if_any")]
    note: Option<Line<300>>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Question {
    #[serde(default, deserialize_with = "Line::if_any")]
    label: Option<Line<120>>,
}

const URL: usize = 4096;

impl Guide for Connect {
    const NAME: &'static str = "connect";
    const TRIGGERS: Triggers = Triggers { start: "connect-start", code: "connect-code", cancel: "connect-cancel" };
    const WAKES: Why = Why::Connect;
    const ID: &'static str = "cn_";
    const CALLED: &'static str = "connection";
    const WORKED: &'static str = "connected";
    const OF: &'static str = "widget";
    const NOT_SHOWN: (&'static str, &'static str) = ("link_not_allowed", "a connect link must be an https address without a user name or password; the connection has ended");
    const WRONG_STEP: &'static str = "invalid_step";
    const LINK_STAYS: bool = false;

    type Of = TileName;
    type Link = Link;
    type Question = Question;

    fn whose(tile: &TileName) -> String {
        format!("widget {tile}")
    }

    /// There is no list of sites, as the script is one of the person's own tile, which the page says.
    fn shows(_: &TileName, Link { url, .. }: &Link) -> bool {
        text::units(url) <= URL && Url::parse(url).is_ok_and(|url| url.scheme() == "https" && url.has_host() && url.username().is_empty() && url.password().is_none())
    }

    fn says(why: Stopped, _: &TileName) -> Sentence {
        match why {
            Stopped::Cancelled => say!("connect.cancelled"),
            Stopped::Link => say!("connect.link_not_https"),
            Stopped::NotBegun => say!("connect.not_started"),
            Stopped::WorkspaceLeft => say!("connect.offline"),
            Stopped::TooLong(minutes) => say!("connect.timeout", n = minutes),
        }
    }
}

pub(crate) struct Connects {
    boards: Boards,
    secrets: Arc<Secrets>,
    guided: Arc<Guided<Connect>>,
}

impl Connects {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, secrets: &Arc<Secrets>) -> Arc<Self> {
        Arc::new(Self { boards: boards.clone(), secrets: Arc::clone(secrets), guided: Guided::new(kit, workspaces) })
    }
}

type This = State<Arc<Connects>>;

pub(crate) fn routes(this: &Arc<Connects>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/widgets/{tile}/connect", Who::PERSON, post(start).with_state(state()))
        .at("/api/connects", Who::PERSON, get(now).with_state(state()))
        .and(this.guided.routes("/api/connects", "/api/workspace/connects"))
}

async fn start(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<impl IntoResponse> {
    let (tile, account) = (crate::tile_name(&tile)?, &caller.account);
    // The runner takes the script from the folder that the draft is of.
    let draft = this.boards.board(account, View::Draft).await?;
    let manifest = draft.tiles.get(&tile).map(|tile| &tile.manifest).ok_or_else(|| crate::no_tile(&tile))?;
    if manifest.connect.is_none() {
        return Err(Refusal::conflict("no_connect_script", format!("widgets/{tile}/widget.json has no connect script")));
    }
    this.secrets.held(account).await?;
    let id = this.guided.begin(account, tile, |_| Ok(())).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "connect": id }))))
}

async fn now(State(this): This, caller: Caller) -> Json<Value> {
    let mut answer = json!({ "connect": this.guided.now(&caller.account) });
    if let Some(end) = this.guided.last_end(&caller.account) {
        answer["ended"] = end;
    }
    Json(answer)
}
