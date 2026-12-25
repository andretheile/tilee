//! What an operator does about passkeys on the server itself.

use tilee_kit::settings::Wrong;
use tilee_kit::{Commands, Failed, Order, columns, moment};
use tilee_net::Net;
use tilee_rules::mails::Mail;

use super::settings::{Problem, Settings};
use super::store::{self, Passkey};
use crate::operating::many;

/// `net` is the way to the relay, through which a person hears of it.
pub(crate) fn commands(net: &Net) -> Commands {
    let net = net.clone();
    Commands::new()
        .at(
            "passkeys [<handle>]",
            "The passkeys of an account: id, name, when made and last used, the address it was made for, its algorithm, whether it is synced, and whether it signs in \
             here now. Without a handle, how many each account has, and those made for another address.",
            list,
        )
        .at(
            "remove-passkeys <handle> [<passkey id>]",
            "Remove every passkey of the account, or the one with that id (pk_...). The person signs in with the password. When mail is set up and the account has an \
             address, the person is told by mail at once. The account's sessions stay; reset-password's link ends both.",
            move |order| remove(order, net.clone()),
        )
}

async fn list(order: Order) -> Result<(), Failed> {
    let settings = Settings::read(&order.env, &order.kit.settings.origin).map_err(|Wrong(why)| Failed::Because(why))?;
    if settings.is_none() {
        order.say("Passkeys are off on this server (PASSKEYS): none of them signs in now.");
    }
    if let Ok([]) = order.words() {
        return list_accounts(&order).await;
    }
    let account = order.account().await?;
    let own = order.kit.look_at_all(move |everyone| Ok(store::of(everyone, &account.id)?)).await?;
    if own.is_empty() {
        order.say(format!("\"{}\" has no passkey.", account.handle));
        return Ok(());
    }
    let signs_in = |passkey: &Passkey| match settings.as_ref().map(|settings| settings.problem(passkey)) {
        None => "no: passkeys are off".to_owned(),
        Some(None) => "yes".to_owned(),
        Some(Some(Problem::Address)) => format!("no: made for {}", passkey.host),
        Some(Some(Problem::Algorithm)) => format!("no: {} is not in PASSKEY_ALGORITHMS", passkey.algorithm_name()),
    };
    let mut rows = vec![["ID", "NAME", "MADE", "LAST USED", "FOR", "ALGORITHM", "SYNCED", "SIGNS IN"].map(str::to_owned)];
    rows.extend(own.into_iter().map(|passkey| {
        let (made, used) = (moment(Some(&passkey.created_at.to_string())), moment(passkey.last_used_at.map(|at| at.to_string()).as_deref()));
        let (algorithm, signs_in, synced) = (passkey.algorithm_name(), signs_in(&passkey), if passkey.synced { "yes" } else { "no" });
        [passkey.id, passkey.name, made, used, passkey.host, algorithm, synced.to_owned(), signs_in]
    }));
    columns(&rows).into_iter().for_each(|line| order.out(line));
    Ok(())
}

async fn list_accounts(order: &Order) -> Result<(), Failed> {
    let origin = &order.kit.settings.origin;
    let host = origin.name().unwrap_or(origin.host()).to_owned();
    let here = host.clone();
    let (accounts, others) = order.kit.look_at_all(move |everyone| Ok((store::of_each(everyone)?, store::of_other_hosts(everyone, &here)?))).await?;
    if accounts.is_empty() {
        order.say("No account has a passkey.");
    }
    for (handle, passkeys, used) in accounts {
        order.out(format!("{handle}  {}  last used {}", many(passkeys as usize, "passkey"), moment(used.as_deref())));
    }
    for (other, passkeys, accounts) in others {
        order.out(format!("made for {other}, not {host}: {} of {}, which no longer sign in", many(passkeys as usize, "passkey"), many(accounts as usize, "account")));
    }
    Ok(())
}

async fn remove(order: Order, net: Net) -> Result<(), Failed> {
    let (handle, id) = match order.words() {
        Ok([handle]) => (handle, None),
        _ => order.words().map(|[handle, id]| (handle, Some(id.to_owned())))?,
    };
    if id.as_deref().is_some_and(|id| !store::is_id(id)) {
        return Err(Failed::Misgiven("a passkey's id is pk_ and 16 characters, as `passkeys <handle>` lists it".into()));
    }
    let account = order.account_of(handle).await?;
    let (person, one, handle) = (account.id.clone(), id.clone(), &account.handle);
    let removed = order.kit.change_all(move |everyone| {
        Ok(match one {
            Some(id) => store::remove(everyone, &person, &id)?.into(),
            None => store::remove_all(everyone, &person)?,
        })
    });
    let mail = match (removed.await?, id) {
        (0, Some(id)) => return Err(Failed::Because(format!("\"{handle}\" has no passkey {id}"))),
        (0, None) => {
            order.say(format!("\"{handle}\" has no passkey; nothing to remove."));
            return Ok(());
        }
        (_, Some(id)) => {
            order.out(format!("Removed the passkey {id} of \"{handle}\"."));
            Mail::PasskeyRemoved { handle }
        }
        (removed, None) => {
            order.out(format!("Removed {} of \"{handle}\". The account signs in with its password.", many(removed, "passkey")));
            Mail::PasskeysRemoved { handle }
        }
    };
    order.say(format!(
        "The account's sessions stay as they are. To end them too, give the person a link from reset-password {handle}: a new password ends every session and removes \
         every passkey and every sign-in with another service."
    ));
    tilee_mail::tell_now(&order, &net, &account.id, &mail).await
}
