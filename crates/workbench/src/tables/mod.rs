//! The tables of a workspace's database that an assistant may write.
//!
//! The builder asks for one, the workspace says what it is, and only the person says yes: to exactly what they were shown,
//! and for this table alone, not for another that has its name later. What they allowed is kept here. The workspace gets
//! all of it as a list whenever it changes and whenever it connects, gives the rights, and says what of it holds.

mod facts;
mod record;
mod routes;

use std::cmp::Reverse;
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use tilee_kit::limits::Rate;
use tilee_kit::{Account, Answer, Caller, Kit, Own, Refusal};
use tilee_rules::triggers::AssistantTable;
use tilee_workspaces::{Trigger, Unanswered, Why, Workspaces};
use tokio::sync::broadcast;

use crate::notices::List;
use crate::reply::{Failure, Reply};
use crate::secrets::Secrets;
use facts::{Facts, Rights};
use record::{Heard, Report, Table, Versions};

pub(crate) use facts::TableName;
pub(crate) use routes::routes;

pub(crate) struct Tables {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    secrets: Arc<Secrets>,
    asks: Rate<Arc<str>>,
    /// The accounts whose workspaces just confirmed the list as it is.
    confirmed: broadcast::Sender<Arc<str>>,
}

const ASKS_AN_HOUR: usize = 60;
/// How long the workspace may take to say what a table is, and somebody waits for it to confirm a change.
const DESCRIBES: Duration = Duration::from_secs(10);
const CONFIRMS: Duration = Duration::from_secs(5);

impl Tables {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, secrets: &Arc<Secrets>) -> Arc<Self> {
        let asks = Rate::new(ASKS_AN_HOUR, Duration::from_secs(60 * 60)).forgetting();
        let confirmed = broadcast::channel(256).0;
        let this = Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), secrets: Arc::clone(secrets), asks, confirmed });
        crate::on_arrival(kit, &this, "tables.list-not-sent", Self::sends_list);
        this
    }

    /// Asks the person for rights on a table, once the workspace said what it is.
    async fn ask(self: &Arc<Self>, caller: &Caller, name: TableName, rights: Rights) -> Answer<(Table, bool)> {
        let account = &caller.account;
        self.asks.take(Arc::clone(account), self.kit.clock.now()).map_err(crate::too_often)?;
        if !self.secrets.is_protected(account).await? {
            let message = "this workspace does not run with separate users, so its assistant has no database role of its own";
            return Err(Refusal::conflict("not_protected", message));
        }
        let facts = self.describe(account, &name).await?;
        let this = Arc::clone(self);
        let asks = self.kit.change_as(caller, move |own| {
            let asked = Table::ask(own, name, rights, facts)?;
            this.changes(own);
            Ok(asked)
        });
        asks.await
    }

    /// What the workspace says of the table that has this name now.
    async fn describe(&self, account: &Arc<str>, name: &TableName) -> Answer<Facts> {
        #[derive(Deserialize)]
        struct Described {
            table: Facts,
        }
        let unavailable = |why: String| Refusal::conflict("unavailable", why);
        let trigger = Trigger::new(AssistantTable { table: name.to_string() }).only_asks().within(DESCRIBES);
        let facts = match self.workspaces.ask_for::<Reply<Described, Failure>>(account, trigger).await {
            Ok(Reply(Ok(Described { table }))) => table,
            Ok(Reply(Err(Failure { code, message }))) if matches!(&*code, "no_database" | "database_starting") => {
                return Err(Refusal::conflict("no_database", format!("there is no database yet in this workspace ({message}); make the table first, then ask")));
            }
            Ok(Reply(Err(Failure { message, .. }))) => return Err(unavailable(message)),
            Err(Unanswered::Away) => {
                return Err(Refusal::conflict("workspace_offline", "the workspace is not connected; it is asked what the table is before the person is"));
            }
            Err(Unanswered::TooSlow) => {
                return Err(Refusal::new(axum::http::StatusCode::GATEWAY_TIMEOUT, "no_answer", "the workspace did not say what the table is; try again"));
            }
            Err(why @ (Unanswered::Unreadable | Unanswered::TooLarge)) => return Err(unavailable(why.to_string())),
        };
        if !facts.exists || facts.oid.is_none() {
            return Err(Refusal::conflict("no_such_table", format!("there is no table {} in the workspace's database; make it first, then ask", &**name)));
        }
        Ok(facts)
    }

    /// Has the person change what is allowed, and waits a moment for the workspace to confirm it: whether it did.
    async fn change(self: &Arc<Self>, caller: &Caller, change: impl FnOnce(&Own<'_>) -> Answer<()> + Send + 'static) -> Answer<bool> {
        let mut confirmed = self.confirmed.subscribe();
        let this = Arc::clone(self);
        let changes = self.kit.change_as(caller, move |own| {
            change(own)?;
            this.changes(own);
            this.sends_list(own)
        });
        changes.await?;
        // One that sleeps gets the list as it wakes.
        if !self.workspaces.wake(&caller.account, Why::Database).await {
            return Ok(false);
        }
        let is_confirmed = async {
            loop {
                if self.kit.look(&caller.account, |own| Ok(Versions::of(own)?.are_confirmed())).await? {
                    return Ok(true);
                }
                // One that missed some looks again as well.
                while confirmed.recv().await.is_ok_and(|account| account != caller.account) {}
            }
        };
        tokio::time::timeout(CONFIRMS, is_confirmed).await.unwrap_or(Ok(false))
    }

    /// Keeps what the workspace says of the list: whether it was about the list as it is.
    async fn hear(self: &Arc<Self>, caller: &Caller, report: Report) -> Answer<bool> {
        let this = Arc::clone(self);
        let hears = self.kit.change_as(caller, move |own| {
            let heard = report.hear(own)?;
            match heard {
                Heard::OfAnother => {}
                Heard::Confirms { is_news } => {
                    if is_news {
                        this.changes(own);
                    }
                    let account = Arc::from(own.id());
                    // Nobody may be waiting for it.
                    own.after(move || _ = this.confirmed.send(account));
                }
                Heard::ChangesList => {
                    this.changes(own);
                    this.sends_list(own)?;
                }
            }
            Ok(heard != Heard::OfAnother)
        });
        hears.await
    }

    fn sends_list(&self, own: &Own<'_>) -> Answer<()> {
        if let Some(list) = record::list(own)? {
            crate::tells(&self.workspaces, own, list);
        }
        Ok(())
    }

    /// Has the pages hear of what is changed here, once it is. What waits for the person may be something else, too.
    fn changes(&self, own: &Own<'_>) {
        crate::has_news(&self.kit, own, &["assistant-grants", "notices"]);
    }
}

/// The tables that an assistant may write once the person says yes.
pub(crate) fn lists(own: &Account<'_>, list: &mut List) -> Answer<()> {
    let mut asked: Vec<_> = Table::all(own)?.iter().filter_map(Table::notice).collect();
    asked.sort_by_key(|(at, _)| Reverse(*at));
    list.add(asked.into_iter().map(|(_, notice)| notice));
    Ok(())
}
