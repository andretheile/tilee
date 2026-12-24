//! What an operator does about workspaces on the server itself.

use rusqlite::params;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::{Commands, Failed, Order, Refusal, moment};
use tilee_storage::WorkspaceMode;

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "workspace-token <handle>",
            "Create a new workspace token and print it once. The previous token stops working, a token the person made too, and the account becomes managed: a \
             workspace the server runs.",
            make_token,
        )
        .at("revoke-token <handle>", "Revoke the workspace token without creating a new one. A connected runner is disconnected within a few seconds.", revoke_token)
        .at(
            "separate-users [<handle> on|off]",
            "Mark a workspace as running with separate users (on), or take the mark away (off); without a handle, list the marked workspaces. Secrets, Connect and \
             Check need the mark and the runner's report. scripts/add-workspace sets it.",
            separate_users,
        )
}

async fn make_token(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let (handle, was) = (&account.handle, account.workspace_mode);
    let token = format!("bw_{}", random_secret());
    let (id, hashed) = (account.id, hash(&token));
    let made = order.kit.change_all(move |everyone| {
        let before = everyone.workspace_token(&id)?;
        everyone.set_workspace_token(&id, &hashed, false)?;
        // A board on the hub waits then for the workspace to take it over.
        everyone.move_workspace(&id, WorkspaceMode::Provisioned)?;
        Ok(before.is_some_and(|before| before.own))
    });
    let ended_their_own = made.await?;
    order.out(token);
    order.say(format!("New workspace token for \"{handle}\". It is shown only this once; the previous token no longer works."));
    if ended_their_own {
        order.say(format!("It ends the token \"{handle}\" made for a workspace of their own; that workspace is disconnected within a few seconds."));
    }
    if was != WorkspaceMode::Provisioned {
        let was = if was == WorkspaceMode::Hub { "a board on the hub" } else { "an account with a workspace of its own" };
        order.say(format!("\"{handle}\" was {was}; it is managed now, a workspace the server runs, and uses a place (MAX_WORKSPACES)."));
    }
    // A workspace that the server runs reads its token from a file of its own and refuses one in its environment.
    order.say(format!(
        "Give it to its workspace on standard input: scripts/add-workspace {handle} --recreate --token-stdin writes it into the runner's own file. \
         scripts/add-workspace without --token-stdin makes a token itself and needs none from here."
    ));
    Ok(())
}

async fn revoke_token(order: Order) -> Result<(), Failed> {
    let handle = order.handle()?;
    let of = handle.clone();
    let revoked = order.kit.change_all(move |everyone| match everyone.called(&of)? {
        Some(account) => Ok(Some(everyone.end_workspace_token(&account.id, None)?)),
        // scripts/remove-workspace revokes the token also of an account that was deleted.
        None if everyone.was_deleted(&of)? => Ok(None),
        None => Err(Refusal::missing("not_found", format!("there is no user \"{of}\""))),
    });
    order.say(match revoked.await? {
        Some(true) => format!("Revoked the workspace token of \"{handle}\". A connected runner is disconnected within a few seconds."),
        Some(false) => format!("\"{handle}\" has no workspace token; nothing to revoke."),
        None => format!("\"{handle}\" was deleted; its workspace token ended with it, nothing to revoke."),
    });
    Ok(())
}

async fn separate_users(order: Order) -> Result<(), Failed> {
    if let Ok([]) = order.words() {
        let marked = order.kit.look_at_all(|everyone| {
            let mut marked = everyone.db().prepare("SELECT handle, marked_at FROM separate_users JOIN users ON id = user_id ORDER BY user_id")?;
            let marked = marked.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
            Ok(marked.collect::<Result<Vec<_>, _>>()?)
        });
        let marked = marked.await?;
        if marked.is_empty() {
            order.say("No workspace is marked as running with separate users.");
        }
        for (handle, at) in marked {
            order.out(format!("{handle}  {}", moment(Some(&at))));
        }
        return Ok(());
    }
    let [handle, how] = order.words()?;
    let on = match how {
        "on" => true,
        "off" => false,
        _ => return Err(Failed::Misgiven("it is given a handle, and on or off".into())),
    };
    let account = order.account_of(handle).await?;
    let changed = order.kit.change_all(move |everyone| {
        let changed = if on {
            let mark = "INSERT INTO separate_users (user_id, marked_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING";
            everyone.db().execute(mark, params![account.id, everyone.now().to_string()])?
        } else {
            everyone.db().execute("DELETE FROM separate_users WHERE user_id = ?", [account.id])?
        };
        Ok(changed > 0)
    });
    order.say(match (on, changed.await?) {
        (true, true) => format!("Marked the workspace of \"{handle}\" as running with separate users. Secrets, Connect and Check open once its runner reports the same."),
        (true, false) => format!("The workspace of \"{handle}\" was marked already."),
        (false, true) => format!("Took the mark away from the workspace of \"{handle}\": it offers no secrets, Connect or Check."),
        (false, false) => format!("The workspace of \"{handle}\" was not marked."),
    });
    Ok(())
}
