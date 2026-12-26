//! A person's own scripts, written on the page without an AI. A script is in their workspace and nowhere else: the hub
//! looks whether it is one, hands it on, and keeps and logs nothing of it.
//!
//! Only the person writes one. It runs with what the other scripts of their board have, so whoever may not have the
//! builder change their board writes none either.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderName, StatusCode, header};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::limits::Rate;
use tilee_kit::typed::{Body, get, post};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Who};
use tilee_rules::abilities::Ability;
use tilee_rules::hash::Sha256;
use tilee_rules::own_script::{CODE_MAX, OwnScript, Shown};
use tilee_rules::triggers::{ScriptRead, ScriptWrite};
use tilee_workspaces::{Trigger, Why, Workspaces};

use crate::Told;

pub(crate) struct Scripts {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    asks: Rate<Arc<str>>,
}

const A_MINUTE: usize = 30;
/// JSON writes some characters of a script as six.
const BODY: usize = CODE_MAX * 6 + 8 * 1024;

impl Scripts {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces) -> Arc<Self> {
        let asks = Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting();
        Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), asks })
    }

    /// Whether the person may, and their workspace can.
    async fn may(&self, caller: &Caller) -> Answer<()> {
        let person = Arc::clone(caller.person().unwrap_or(&caller.account));
        if !self.kit.look_at_all(move |everyone| Ok(everyone.choices(&person)?.is_some_and(|choices| choices.builder))).await? {
            return Err(Refusal::forbidden("builder_off", "an administrator of this server switched changes of the board by scripts and the builder off for this account"));
        }
        let account = &caller.account;
        self.asks.take(Arc::clone(account), self.kit.clock.now()).map_err(|wait| Refusal::too_many(wait, "asked often just now; try again in a minute"))?;
        if !self.workspaces.wake(account, Why::Edit).await {
            return Err(Refusal::conflict("workspace_offline", "your workspace is offline; scripts are kept and run there"));
        }
        if !self.workspaces.can(account, Ability::Scripts) {
            return Err(Refusal::conflict("runner_before_scripts", "your workspace runs a version from before scripts of your own; it needs an update"));
        }
        Ok(())
    }

    /// The pages hear which tile it became.
    async fn write(&self, account: &str, trigger: Trigger) -> Answer<(StatusCode, Json<Told>)> {
        let asked = self.workspaces.ask(account, trigger).await?;
        Ok((StatusCode::ACCEPTED, Json(Told { trigger: asked.id })))
    }
}

fn script(sent: &Value) -> Answer<OwnScript> {
    OwnScript::read(sent).map_err(|fault| Refusal::invalid(fault.code(), fault.to_string()))
}

type This = State<Arc<Scripts>>;

pub(crate) fn routes(this: &Arc<Scripts>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new().at("/api/scripts", Who::PERSON, post(new).with_state(state())).at("/api/scripts/{tile}", Who::PERSON, get(show).put(change).with_state(state()))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NewScript")]
struct New {
    #[schemars(with = "OwnScript")]
    script: Value,
}

async fn new(State(this): This, caller: Caller, sent: Body<New>) -> Answer<(StatusCode, Json<Told>)> {
    this.may(&caller).await?;
    let New { script: sent } = sent.json(BODY).await?;
    let script = script(&sent)?;
    // The name of a tile that is gone is not given again while its contents are kept.
    let avoid = this.kit.look(&caller.account, |own| Ok(own.tiles_with_data()?)).await?;
    let write = ScriptWrite { script: json!(script), avoid: avoid.into_iter().collect(), widget: None, base: None };
    this.write(&caller.account, Trigger::new(write).for_pages(json!({}))).await
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ScriptChange")]
struct Change {
    #[schemars(with = "OwnScript")]
    script: Value,
    /// Of the script that was shown. It is changed while it is still that one.
    base: Sha256,
}

async fn change(State(this): This, caller: Caller, Path(tile): Path<String>, sent: Body<Change>) -> Answer<(StatusCode, Json<Told>)> {
    let tile = crate::tile_name(&tile)?;
    this.may(&caller).await?;
    let Change { script: sent, base } = sent.json(BODY).await?;
    let script = script(&sent)?;
    let names = json!({ "widget": tile });
    let trigger = Trigger::new(ScriptWrite { script: json!(script), avoid: BTreeSet::new(), widget: Some(tile), base: Some(base) }).for_pages(names);
    this.write(&caller.account, trigger).await
}

async fn show(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<([(HeaderName, &'static str); 1], Json<Shown>)> {
    let tile = crate::tile_name(&tile)?;
    this.may(&caller).await?;
    let outcome = this.workspaces.ask(&caller.account, Trigger::new(ScriptRead { widget: tile }).only_asks()).await?.outcome().await;
    if outcome.timed_out {
        return Err(Refusal::workspace_offline());
    }
    let shown = outcome.said::<Value>("script").filter(|_| outcome.ok).and_then(|script| Shown::read(&script));
    let shown = shown.ok_or_else(|| {
        let refusal = Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "refused", outcome.message.text);
        if let Some(said) = outcome.message.said { refusal.saying(said) } else { refusal }
    })?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(shown)))
}
