//! How much room the files and the database of a workspace take, as its runner measures it. The runner keeps the limit
//! itself. A runner that never said anything of it has no database for tiles.

use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::put;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_channels::{Channels, Notice};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed;
use tilee_kit::{Account, Answer, Caller, Kit, Refusal, Routes, Sent, Who};
use tilee_storage::{Record, Time};

use crate::notices::{Facts, List};
use crate::secrets::Secrets;

/// In bytes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WorkspaceUsage")]
pub struct Usage {
    files: u64,
    database: u64,
    #[serde(default = "yes")]
    database_present: bool,
    /// For both together.
    limit: NonZeroU64,
    over: bool,
    reported_at: Time,
}

impl Usage {
    /// The workspace takes more than it may. It starts no job until it does not.
    pub fn is_over(&self) -> bool {
        self.over
    }
}

/// What a runner says.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    files: u64,
    database: u64,
    /// `false` until something needs the database for the first time.
    #[serde(default = "yes")]
    database_present: bool,
    limit: NonZeroU64,
    over: bool,
}

fn yes() -> bool {
    true
}

impl Record for Usage {
    const KIND: &'static str = "usage";

    /// There is one of an account.
    fn id(&self) -> &str {
        ""
    }
}

/// The key of the entry behind the bell that says that the workspace takes more than it may.
const OVER: &str = "storage-over";

pub(crate) fn lists(own: &Account<'_>, list: &mut List) -> Answer<()> {
    list.add(own.get::<Usage>("")?.filter(Usage::is_over).map(|_| Notice::problem(OVER, &Facts::StorageOver)));
    Ok(())
}

/// News: the workspace has a database for the first time, or none any more.
#[derive(Clone)]
pub(crate) struct OtherDatabase {
    pub account: Arc<str>,
}

pub(crate) struct Usages {
    kit: Arc<Kit>,
    secrets: Arc<Secrets>,
    reports: Rate<Arc<str>>,
}

/// A runner reports when it starts, every ten minutes, and at once when something is over or a database is made.
const REPORTS_A_MINUTE: usize = 30;

/// What a page asks. A hub without accounts answers it too.
pub(crate) fn of_page(kit: &Arc<Kit>) -> Routes {
    Routes::new().at("/api/me/storage", Who::PERSON, typed::get(room).with_state(Arc::clone(kit)))
}

pub(crate) fn routes(kit: &Arc<Kit>, secrets: &Arc<Secrets>) -> Routes {
    let reports = Rate::new(REPORTS_A_MINUTE, Duration::from_secs(60)).forgetting();
    let this = Arc::new(Usages { kit: Arc::clone(kit), secrets: Arc::clone(secrets), reports });
    Routes::new().at("/api/workspace/usage", Who::WORKSPACE, put(report).with_state(this))
}

/// How much room everything of an account takes: what its tiles hold, which the hub keeps, and its workspace.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "StorageUse")]
struct Room {
    used: i64,
    limit: u64,
    workspace: Option<Usage>,
}

async fn room(State(kit): State<Arc<Kit>>, caller: Caller) -> Answer<Json<Room>> {
    let limit = kit.settings.data_limit;
    Ok(Json(kit.look(&caller.account, move |own| Ok(Room { used: own.size_of_contents()?, limit, workspace: own.get("")? })).await?))
}

async fn report(State(this): State<Arc<Usages>>, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let account = Arc::clone(&caller.account);
    let now = this.kit.clock.now();
    this.reports.take(Arc::clone(&account), now).map_err(|wait| Refusal::too_many(wait, "too many usage reports for this workspace; try again in a moment"))?;
    let Report { files, database, database_present, limit, over } = sent.json(4096).await?;
    let usage = Usage { files, database, database_present, limit, over, reported_at: now };
    let (kit, of) = (Arc::clone(&this.kit), Arc::clone(&account));
    let keep = this.kit.change_as(&caller, move |own| {
        let before = own.get::<Usage>("")?.map(|before| Usage { reported_at: now, ..before });
        own.put(&usage)?;
        let was_over = before.as_ref().is_some_and(Usage::is_over);
        if before.as_ref() == Some(&usage) {
            return Ok(false);
        }
        let database_changed = before.is_none_or(|before| before.database_present != database_present);
        own.after(move || {
            let page = Topic::Account(Arc::clone(&of));
            // Whether a job may start depends on it.
            for what in ["storage", "jobs"].into_iter().chain((was_over != over).then_some("notices")) {
                kit.live.tell(&page, &Event::changed(what));
            }
            if database_changed {
                kit.tell(&OtherDatabase { account: of });
            }
        });
        Ok(was_over && !over)
    });
    if keep.await? {
        // Its entry has no time: who put it away wants to hear of it when it happens again.
        let of = Arc::clone(&account);
        this.kit.change_all(move |everyone| Ok(Channels::is_over(everyone, &of, OVER)?)).await?;
    }
    Ok(Json(json!({ "ok": true, "protected": this.secrets.is_protected(&account).await? })))
}
