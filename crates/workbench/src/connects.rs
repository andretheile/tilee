//! Connecting a service: the `connect` script of a tile, which its person starts on the page and nobody else ever does. It
//! leads them there ([`Guided`]), and stores what it gets as secrets of their workspace.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::{Boards, View};
use tilee_kit::typed::{get, post};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Time, Who};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::sealed::Sealed;
use tilee_rules::triggers::{ConnectCancel, ConnectCode, ConnectStart, Id};
use tilee_rules::{say, text};
use tilee_workspaces::{Trigger, Why, Workspaces};
use url::Url;

use crate::guided::{Guide, Guided, Line, Step, Stopped};
use crate::secrets::Secrets;

struct Connect;

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
struct Link {
    url: String,
    #[serde(default, deserialize_with = "Line::if_any")]
    note: Option<Line<300>>,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
struct Question {
    #[serde(default, deserialize_with = "Line::if_any")]
    label: Option<Line<120>>,
}

const URL: usize = 4096;

impl Guide for Connect {
    const NAME: &'static str = "connect";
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

    fn start(connect: Id, widget: TileName) -> Trigger {
        Trigger::new(ConnectStart { connect, widget })
    }

    fn code(connect: Id, code: Sealed) -> Trigger {
        Trigger::new(ConnectCode { connect, code })
    }

    fn cancel(connect: Id) -> Trigger {
        Trigger::new(ConnectCancel { connect })
    }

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

/// The id of what began.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ConnectBegun")]
struct Begun {
    connect: String,
}

async fn start(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<(StatusCode, Json<Begun>)> {
    let (tile, account) = (crate::tile_name(&tile)?, &caller.account);
    // The runner takes the script from the folder that the draft is of.
    let draft = this.boards.board(account, View::Draft).await?;
    let manifest = draft.tiles.get(&tile).map(|tile| &tile.manifest).ok_or_else(|| crate::no_tile(&tile))?;
    if manifest.connect.is_none() {
        return Err(Refusal::conflict("no_connect_script", format!("widgets/{tile}/widget.json has no connect script")));
    }
    this.secrets.held(account).await?;
    let connect = this.guided.begin(account, tile, |_| Ok(())).await?;
    Ok((StatusCode::ACCEPTED, Json(Begun { connect })))
}

/// The account's connection that goes on, and how its last one ended, as [`Guided`] writes them.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Connects")]
struct Shown {
    #[schemars(with = "Option<Going>")]
    connect: Option<Value>,
    /// For a page that did not hear it, for some minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<Told>")]
    ended: Option<Value>,
}

/// One that goes on.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "ConnectGoing", rename_all = "camelCase")]
struct Going {
    id: String,
    widget: TileName,
    started_at: Time,
    /// The last one; null before the first.
    step: Option<Step<Link, Question>>,
}

/// What a page is told of one: each step, and how it ended.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "ConnectTold")]
struct Told {
    #[schemars(flatten)]
    step: Step<Link, Question>,
    connect: String,
    widget: TileName,
}

async fn now(State(this): This, caller: Caller) -> Json<Shown> {
    Json(Shown { connect: this.guided.now(&caller.account), ended: this.guided.last_end(&caller.account) })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use schemars::schema_for;

    use super::*;
    use crate::guided;

    /// The names that a type has at this step, and those that it must have.
    fn names<T: JsonSchema>(step: &str) -> [BTreeSet<String>; 2] {
        let schema = schema_for!(T).to_value();
        let at_step = schema["oneOf"].as_array().into_iter().flatten().find(|one| one["properties"]["step"]["const"] == step);
        let parts = || [Some(&schema), at_step].into_iter().flatten();
        let all = parts().filter_map(|part| part["properties"].as_object()).flat_map(|names| names.keys().cloned());
        let must = parts().filter_map(|part| part["required"].as_array()).flatten().filter_map(|name| name.as_str().map(str::to_owned));
        [all.collect(), must.collect()]
    }

    fn is_as_said<T: JsonSchema>(written: &Value) {
        let is: BTreeSet<_> = written.as_object().unwrap().keys().cloned().collect();
        let [may, must] = names::<T>(written["step"].as_str().unwrap_or_default());
        assert!(is.is_subset(&may) && is.is_superset(&must), "{written} has not the names {may:?}, of which {must:?} have to be there");
    }

    #[test]
    fn the_page_gets_what_it_is_said_to_get() {
        let key = r#"{ "kty": "EC", "crv": "P-256", "x": "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4", "y": "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM" }"#;
        let steps = [
            r#"{ "step": "link", "url": "https://example.com/", "note": "Sign in" }"#.to_owned(),
            format!(r#"{{ "step": "need-code", "publicKey": {key} }}"#),
            r#"{ "step": "done", "ok": true }"#.to_owned(),
        ];
        for step in steps {
            let [going, told] = guided::written::<Connect>(TileName::try_from("bank".to_owned()).unwrap(), serde_json::from_str(&step).unwrap());
            is_as_said::<Told>(&told);
            is_as_said::<Step<Link, Question>>(&going["step"]);
            let names_of: BTreeSet<_> = going.as_object().unwrap().keys().cloned().collect();
            assert_eq!(names_of, names::<Going>("")[0], "{going}");
        }
    }
}
