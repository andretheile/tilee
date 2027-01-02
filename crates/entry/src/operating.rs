//! What an operator does about accounts on the server itself. The running hub notices it within seconds, as it looks again
//! and again whether each session and token still holds.

use serde_json::{Value, json};
use tilee_gallery::{Down, Subject, Was};
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::{Commands, Failed, Order, columns, moment};
use tilee_net::Net;
use tilee_storage::{Kind, Listed, State};

use crate::store::ways_in;
use crate::{deletion, invitations, page_accounts, passkeys};

/// `net` is the way out to other machines.
#[must_use]
pub fn commands(net: &Net) -> Commands {
    Commands::new()
        .at(
            "invite [--handle <handle> [--anew] [--take-listed]] [--note <text>]",
            "Print a one-time invite link, valid for 7 days. With --handle the invited person gets exactly that handle, and --anew ends the \
             link that was made for it before, when that was lost; --note says whom it is for, for the \
             administrators' list in the page. Needs a place left (MAX_WORKSPACES); refused while REGISTRATION=closed. A handle that a provisioner's report lists as a \
             workspace, and nothing else holds, is taken only with --take-listed: when that workspace is this person's (after restoring the hub's data from a backup \
             older than it).",
            invitations::command,
        )
        .at("users [--json]", "List the accounts, whether a workspace token exists, and when their runner was last seen; with --json for a program.", users)
        .at("reset-password <handle>", "Print a one-time link to set a new password, valid for 24 hours. Setting it removes the account's passkeys too.", reset_password)
        .and(passkeys::commands(net))
        .at(
            "suspend <handle>",
            "Suspend an account: it cannot sign in and its sessions end; its page, public links and sites answer as if they did not exist; its runner is disconnected \
             and refused; it gets no mail and its channels are silent. Nothing of it is deleted.",
            suspend,
        )
        .at("unsuspend <handle>", "Lift the suspension: everything is as it was.", unsuspend)
        .at(
            "sign-out-everyone",
            "After restoring the hub's data from an older backup: end every session of every account, with the devices they allowed notifications on, every link for a \
             new password, every app's access (Settings, Apps with access) and every connector's token. Everybody signs in again, lets their apps in again and makes \
             their connectors a new token. The workspaces' tokens stay: runners stay connected.",
            sign_out_everyone,
        )
        .at(
            "delete-account <handle> [--with-page-accounts]",
            "Delete an account and everything in it, for good: a person or a page account, a suspended one too, never one named in ADMINS. Asks for the handle again \
             first. A person who is the last manager of page accounts is refused unless --with-page-accounts is given; those are named, and deleted with it. The running \
             hub carries it out within seconds (or at its next start); a workspace the server made is removed by the provisioner, or waits for you in the \
             administrators' list.",
            deletion::command,
        )
        .at(
            "page-account <handle> --manager <user> [--name <name>] [--take-listed]",
            "Create a page account (it stands for a thing, has no password, and its managers act for it), or add a manager to an existing one. --take-listed as for \
             invite.",
            page_accounts::command,
        )
        .at("remove-address <handle>", "Remove the e-mail address of an account. It then signs in with its handle only, and gets a new password by reset-password.", remove_address)
}

async fn users(mut order: Order) -> Result<(), Failed> {
    let as_json = order.takes("--json");
    let [] = order.words()?;
    let all = order.kit.look_at_all(|everyone| {
        let all = everyone.accounts()?.into_iter().map(|listed| Ok((everyone.state(&listed.account.id)?, listed)));
        all.collect::<Result<Vec<_>, tilee_kit::Refusal>>()
    });
    let all = all.await?;
    if as_json {
        let all = all.into_iter().map(|(state, Listed { account, last_seen, .. })| {
            let state = match state {
                State::Deleting => "deleting",
                State::Suspended => "suspended",
                _ => "active",
            };
            json!({ "handle": account.handle, "name": account.name, "is": if account.kind == Kind::Page { "page" } else { "person" }, "state": state, "seen": last_seen })
        });
        order.out(all.collect::<Value>());
        return Ok(());
    }
    if all.is_empty() {
        order.say("No users yet. Create an invite with: invite");
        return Ok(());
    }
    // The number is the name of the account's folders in the hub's data.
    let mut rows = vec![["HANDLE", "NAME", "TOKEN", "RUNNER LAST SEEN", "CREATED", "NUMBER"].map(str::to_owned)];
    rows.extend(all.into_iter().map(|(state, listed)| {
        let account = listed.account;
        let mut name = account.name;
        if account.kind == Kind::Page {
            name.push_str(" [page account]");
        }
        name.push_str(match state {
            State::Deleting => " [being deleted]",
            State::Suspended => " [suspended]",
            _ => "",
        });
        let token = if listed.has_token { "yes" } else { "no" };
        [account.handle, name, token.to_owned(), moment(listed.last_seen.as_deref()), moment(Some(&account.created_at)), account.id]
    }));
    columns(&rows).into_iter().for_each(|line| order.out(line));
    Ok(())
}

async fn reset_password(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let (handle, code) = (account.handle, random_secret());
    let kept = hash(&code);
    if !order.kit.change_all(move |everyone| Ok(ways_in::start_reset(everyone, &account.id, &kept)?)).await? {
        return Err(Failed::Because(format!("\"{handle}\" is a page account: it has no password, and nobody signs in to it")));
    }
    order.out(order.kit.settings.first_link(&format!("/reset/{code}")));
    order.say(format!("One-time link for \"{handle}\" to set a new password, valid for 24 hours. Earlier links stop working."));
    Ok(())
}

async fn suspend(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let handle = account.handle;
    let Down { was, unnoted, .. } = tilee_gallery::take_down(&order.kit, Subject::Account(account.id)).await?;
    order.say(if was == Was::Down {
        format!("\"{handle}\" was suspended already.")
    } else {
        format!(
            "Suspended \"{handle}\": it cannot sign in, its sessions ended, its page, links and sites answer as if they did not exist, its runner is disconnected within \
             seconds, and it gets no mail. Nothing was deleted; unsuspend {handle} undoes it."
        )
    });
    unnoted.into_iter().for_each(|unnoted| order.say(unnoted));
    Ok(())
}

async fn unsuspend(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let handle = account.handle;
    let lifted = tilee_gallery::lift(&order.kit, Subject::Account(account.id)).await?;
    order.say(if lifted.is_empty() { format!("\"{handle}\" is not suspended.") } else { format!("Lifted the suspension of \"{handle}\": everything is as it was before.") });
    Ok(())
}

async fn sign_out_everyone(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let ended = order.kit.change_all(|everyone| Ok(ways_in::sign_out_everyone(everyone)?)).await?;
    order.say(format!(
        "Signed everyone out: ended {}, the notifications of {}, {} for a new password, the access of {} and the tokens of {}. Everybody signs in again, allows \
         notifications again, lets their apps in again (Settings, Apps with access) and makes their connectors a new token. The workspaces' tokens stay.",
        many(ended.sessions, "session"),
        many(ended.devices, "device"),
        many(ended.resets, "link"),
        many(ended.apps, "app"),
        many(ended.connectors, "connector")
    ));
    Ok(())
}

/// The page cannot do this.
async fn remove_address(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let handle = account.handle;
    order.say(if order.kit.change_all(move |everyone| Ok(ways_in::remove_address(everyone, &account.id)?)).await? {
        format!("Removed the e-mail address of \"{handle}\". It signs in with its handle; a new password comes from reset-password.")
    } else {
        format!("\"{handle}\" has no e-mail address; nothing to remove.")
    });
    Ok(())
}

/// `1 session`, `2 sessions`.
pub(crate) fn many(count: usize, of: &str) -> String {
    format!("{count} {of}{}", if count == 1 { "" } else { "s" })
}
