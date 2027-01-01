//! An account is deleted by those who run the server: by an administrator on the page, or with a command on the server
//! itself. Both refuse the same, in the same words.

use std::sync::Arc;
use std::time::Duration;

use tilee_kit::{Answer, Everyone, Failed, Kit, Order, Refusal};
use tilee_rules::text::first_units;
use tilee_storage::{Kind, Profile, State, WorkspaceMode};
use tokio::time::{Instant, sleep};

use super::retired::Retired;
use super::{Asker, Done, mark};
use crate::entry::handle_in;
use crate::store::deleting::{self, With};
use crate::store::{Refusal as Refused, managers};

/// How long the command waits for the running hub, and how often it looks.
const WAIT: Duration = Duration::from_secs(60);
const LOOKS: Duration = Duration::from_millis(250);

/// An account that is to be deleted, and the page accounts that go with it, as nobody else manages them.
pub(crate) struct Goes {
    pub account: Profile,
    pub with: Vec<Profile>,
}

impl Goes {
    /// What is to go with the account of this handle, or why it is not deleted.
    pub fn of(kit: &Kit, everyone: &Everyone<'_>, handle: &str) -> Answer<Self> {
        let account = everyone.called(handle)?.ok_or_else(|| unknown(handle))?;
        if everyone.state(&account.id)? == State::Deleting {
            return Err(is_going(handle));
        }
        if kit.settings.is_run_by(handle) {
            let message = format!("Refused: \"{handle}\" is named in ADMINS. Take it out of ADMINS and restart the hub first.");
            return Err(Refusal::conflict("administrator", message));
        }
        let with = if account.kind == Kind::Person { managers::only_managed_by(everyone, &account.id)? } else { Vec::new() };
        Ok(Self { account, with })
    }

    pub fn page_accounts(&self) -> Vec<String> {
        self.with.iter().map(|account| account.handle.clone()).collect()
    }

    /// Refuses it to somebody who has it deleted and did not say that its page accounts go too.
    pub fn may_go(&self, with_page_accounts: bool) -> Answer<()> {
        if self.with.is_empty() || with_page_accounts {
            return Ok(());
        }
        let (handle, with) = (&self.account.handle, self.page_accounts());
        let message = format!(
            "Refused: \"{handle}\" is the last manager of the page accounts {}, which would be deleted with it. Give --with-page-accounts to delete them too, or give them \
             another manager first.",
            with.join(", ")
        );
        Err(Refusal::conflict("last_manager", message).beside("pageAccounts", with))
    }

    /// Has it deleted for good, if `seen` are the page accounts that go with it, which whoever decided it was shown. What
    /// comes back are the handles of all that go, first its own.
    pub fn delete(self, kit: &Arc<Kit>, everyone: &Everyone<'_>, asker: &Asker<'_>, seen: Vec<String>) -> Answer<Vec<String>> {
        let going = mark(kit, everyone, &self.account.id, asker, &With::These(seen))?.map_err(|refused| match refused {
            Refused::LastManager { page_accounts } => {
                let message = format!("Refused: its page accounts changed meanwhile ({}); try again.", page_accounts.join(", "));
                Refusal::conflict("page_accounts_changed", message).beside("pageAccounts", page_accounts)
            }
            _ => is_going(&self.account.handle),
        })?;
        going.iter().filter_map(|account| everyone.handle(account).transpose()).collect::<Result<_, _>>().map_err(Refusal::from)
    }
}

pub(crate) fn unknown(handle: &str) -> Refusal {
    Refusal::missing("unknown_account", format!("Failed: there is no account \"{}\"", first_units(handle, 40)))
}

fn is_going(handle: &str) -> Refusal {
    Refusal::conflict("deleting", format!("\"{handle}\" is being deleted already; the running hub finishes it (users shows it as [being deleted] until then)."))
}

pub(crate) fn another_handle() -> Refusal {
    Refusal::invalid("handle_mismatch", "The username doesn’t match. Nothing was deleted.")
}

/// `delete-account <handle> [--with-page-accounts]`: marks the account, and waits for the running hub to do the rest.
pub(crate) async fn command(mut order: Order) -> Result<(), Failed> {
    let with_page_accounts = order.takes("--with-page-accounts");
    let handle = order.handle()?;
    let refused = |refusal: Refusal| {
        order.say(format_args!("{refusal:#}"));
        Failed::With(1)
    };
    let (kit, named) = (Arc::clone(&order.kit), handle.clone());
    let goes = order.kit.look_at_all(move |everyone| Goes::of(&kit, everyone, &named)).await.map_err(refused)?;
    goes.may_go(with_page_accounts).map_err(refused)?;
    let seen = goes.page_accounts();
    let what = match (goes.account.kind, &seen[..]) {
        (Kind::Page, _) => format!("the page account \"{handle}\""),
        (_, []) => format!("the account \"{handle}\""),
        (_, with) => format!("the account \"{handle}\" and its page accounts {}", with.join(", ")),
    };
    order.say(format!("This deletes {what} and everything in them, for good. Type the username again to go on:"));
    if handle_in(&order.line()?) != *handle {
        return Err(refused(another_handle()));
    }

    let kit = Arc::clone(&order.kit);
    let delete = order.kit.change_all(move |everyone| {
        let going = Goes::of(&kit, everyone, &handle)?.delete(&kit, everyone, &Asker::Command, seen)?;
        let has_workspace = deleting::deletions(everyone)?.into_iter().filter(|mark| mark.kind == Kind::Person && mark.workspace == WorkspaceMode::Provisioned);
        Ok((has_workspace.map(|mark| mark.handle).filter(|handle| going.contains(handle)).collect::<Vec<_>>(), going))
    });
    let (workspaces, going) = delete.await.map_err(refused)?;
    Retired::beside(&order.kit.settings.data_dir).copies(&order.kit).await;
    let mut marked = format!("Marked {} as being deleted: nobody signs in to it any more, and its place in MAX_ACCOUNTS is free", quoted(&going));
    if !workspaces.is_empty() {
        marked.push_str(&format!("; a workspace the server made for {} keeps its place in MAX_WORKSPACES until it is removed", quoted(&workspaces)));
    }
    order.out(marked + ".");

    let until = Instant::now() + WAIT;
    loop {
        let open = order.kit.look_at_all(|everyone| Ok(deleting::deletions(everyone)?)).await?.into_iter().filter(|mark| Done::of(mark) < Done::Forgotten);
        let open: Vec<_> = open.map(|mark| mark.handle).filter(|handle| going.contains(handle)).collect();
        if open.is_empty() {
            let rest = "A workspace the server made is removed by the provisioner, or waits for you in the administrators' list (Settings, Accounts).";
            order.out(format!("Deleted {}. {rest}", quoted(&going)));
            return Ok(());
        }
        if Instant::now() > until {
            let rest = "Is it running? It goes on by itself, also at its next start; users shows it as [being deleted] until then.";
            order.out(format!("The hub has not finished deleting {} yet. {rest}", quoted(&open)));
            return Ok(());
        }
        sleep(LOOKS).await;
    }
}

fn quoted(handles: &[String]) -> String {
    handles.iter().map(|handle| format!("\"{handle}\"")).collect::<Vec<_>>().join(", ")
}
